import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { degrees, PDFDocument } from 'pdf-lib';
import {
  AlertTriangle,
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpToLine,
  Check,
  Copy,
  Download,
  FileText,
  FileUp,
  FolderOpen,
  Loader2,
  Lock,
  Plus,
  Printer,
  Save,
  SlidersHorizontal,
  SquarePlus,
  Trash2,
  X,
} from 'lucide-react';
import {
  AlignOperation,
  AnnotationStyle,
  AnnotationType,
  BackgroundPageCacheProgress,
  BackgroundSanitizeProgress,
  BackgroundSnapIndexProgress,
  ClipboardPayload,
  ColumnSelectionState,
  ColumnSelectMode,
  DebugHighlightSelection,
  DeskewBatchSummary,
  DeskewJobState,
  DeskewRunDiagnostics,
  DistanceScale,
  DocumentViewMode,
  ExportDiagnosticReport,
  ExportSanitizationSummary,
  FitMode,
  FormatPreset,
  GeneralAppSettings,
  ImportedPageGroup,
  InspectZoomSettings,
  LayerDirection,
  LineCapAlign,
  LineCapLinkSettings,
  LineCapListConfig,
  LineCapStyle,
  MeasureSettings,
  MemoryBreakdownSnapshot,
  OcrJobState,
  OcrPageState,
  OcrResultBlock,
  OcrRunDiagnostics,
  OcrSpeedMode,
  PageDimension,
  PageQueue,
  PageTriageInfo,
  PdfAnnotation,
  PdfDocumentTab,
  PendingCursorPaste,
  PredefinedStamp,
  QuickTagSettings,
  RibbonTab,
  PrintCustomPaperSize,
  PrintHistoryEntry,
  PrintSettings,
  RichTextSelectionRange,
  SavedTextEntry,
  ScanColorMode,
  SearchMatch,
  SnapOffsetSettings,
  SnapProximitySettings,
  StraightenInspectionItem,
  StraightenInspectionState,
  StructuralCacheOp,
  StructuralUndoPayload,
  StyleOverrideKey,
  TextCaseMode,
  TextListType,
  TextSelectCopyFormat,
  ToolActivePresetMap,
  ToolCapLinkSettingsMap,
  ToolId,
  ToolLineCapListMap,
  ToolPresetsMap,
  ToolSnapSettings,
  ToolSnapSettingsMap,
  ToolStyleMap,
  PerformanceDiagnosticsSnapshot,
  UndoHistoryEntry,
  VectorLineSnapTarget,
  ViewHistoryEntry,
  ZoomMode,
  isStructuralUndoPayload,
} from './types/pdf';
import { getOcrGeometryEngine } from './utils/ocrEngine';
import {
  SKEW_DEADBAND_DEG,
  buildSkewNotice,
  classifyExtractedTextPagesAsScan,
  estimateSkewFromOcrBlocks,
  restorePdfPageFromSnapshot,
  restorePdfPagesFromSnapshot,
  straightenPdfPage,
  transformAnnotationsForArbitraryRotation,
} from './utils/scanDeskew';
import {
  buildCleanClipboardHtml,
  extractNormalizedTextLayerSelection,
  writeCleanClipboardPayload,
} from './utils/ocrTextLayout';
import {
  DEFAULT_MEASURE_SETTINGS,
  DEFAULT_SYMBOL_ALIGNMENTS,
  INITIAL_TOOL_CAP_LINK_SETTINGS,
  applyMeasureSettingsPatch,
  expandCapPatchWithLink,
  getCapLinkSettingsForTool,
  getEffectiveAnnotEndCap,
  getEffectiveAnnotStartCap,
} from './utils/lineCaps';
import {
  DEFAULT_SNAP_OFFSET_SETTINGS,
  DEFAULT_SNAP_PROXIMITY,
  DEFAULT_TOOL_SNAP,
  extractPageDebugData,
} from './utils/snapEngine';
import {
  DEFAULT_BLUEPRINT_DISTANCE_SCALE,
  DEFAULT_GENERAL_APP_SETTINGS,
  DEFAULT_QUICK_TAG_SETTINGS,
  PagesPanelState,
  SavedTextPinSettings,
  getDefaultPrintSettingsForMode,
  loadBlueprintDistanceScale,
  loadBlueprintDistanceToolStyle,
  loadBlueprintMeasureSettings,
  loadDistanceScale,
  loadGeneralAppSettings,
  loadGlobalSnapEnabled,
  loadInspectZoomSettings,
  loadMeasureSettings,
  loadNudgeStepPt,
  loadPageQueueHotkeys,
  loadPagesPanelState,
  loadPrintDefaults,
  loadQuickTagSettings,
  loadSavedTextEntries,
  loadSavedTextPins,
  loadSnapOffsetSettings,
  loadSnapProximity,
  loadStamps,
  loadSymbolAlignments,
  loadToolActivePresets,
  loadToolCapLinkSettings,
  loadToolLineCapLists,
  loadToolPresets,
  loadToolSnapSettings,
  loadToolStyles,
  normalizePageQueueHotkey,
  resolveOutputPdfFilename,
  saveBlueprintDistanceScale,
  saveBlueprintDistanceToolStyle,
  saveBlueprintMeasureSettings,
  saveDistanceScale,
  saveGeneralAppSettings,
  saveGlobalSnapEnabled,
  saveInspectZoomSettings,
  saveMeasureSettings,
  saveNudgeStepPt,
  savePageQueueHotkeys,
  savePagesPanelState,
  saveQuickTagSettings,
  saveSavedTextEntries,
  saveSavedTextPins,
  saveSnapOffsetSettings,
  saveSnapProximity,
  saveStamps,
  saveSymbolAlignments,
  saveToolActivePresets,
  saveToolCapLinkSettings,
  saveToolLineCapLists,
  saveToolPresets,
  saveToolSnapSettings,
  saveToolStyles,
  sanitizeToolSnapPatch,
} from './utils/settingsPersistence';
import {
  buildAlignedColumnGrid,
  buildStyledSelectionHtml,
  collectColumnTextAtoms,
  copyColumnSelectionToClipboard,
  extractRowsFromAtoms,
} from './utils/columnSelect';
import {
  DEFAULT_STYLE,
  DEFAULT_TOOL_PRESETS,
  INITIAL_TOOL_STYLES,
  LOCKED_TYPEWRITER_PRESET,
  alignAnnotations,
  applyTextCase,
  filterStylePatchForType,
  formatToolOrTypeLabel,
  generatePresetAutoName,
  getPresetTargetBucketTool,
  getPresetsForTool,
  isLineCapToolOrType,
  isTextCapableToolOrType,
} from './utils/styleCapabilities';
import { applyTextboxAutoGrow } from './utils/textboxLayout';
import {
  applyTypewriterLayoutAfterStyleChange,
  applyTypewriterTextLayout,
  getTypewriterScaledOuterHeightPt,
  measureTypewriterNaturalOuterWidthPt,
} from './utils/typewriterLayout';
import {
  exportPdfWithHezProject,
  hydrateHezPayloadFromJson,
  loadPdfOrHezProject,
  sanitizePrintHistory,
} from './utils/hezProject';
import { ingestPdfAnnotations } from './utils/pdfIngestion';
import { createPdfJsLoadingTask, ensurePdfJsWorkerConfigured } from './utils/pdfJsConfig';
import { PdfPasswordCancelledError, sanitizeAndNormalizePdf } from './utils/pdfSanitizer';
import {
  checkAndStageUpdateSilently,
  getAppUpdateState,
  installStagedUpdateOnExit,
  isLastTauriWindow,
  isTauriRuntime,
  refreshCurrentAppVersion,
} from './utils/appUpdater';
import {
  cancelDocSnapTasks,
  evictSnapTargetsForBudget,
  getSnapCacheMemoryStats,
  getSnapIndexProgress,
  invalidateDocSnapTargets,
  setSnapTargetRamPageCap,
  subscribeSnapIndexProgress,
} from './utils/snapTargetQueue';
import { computeInspectZoomScale, pageRenderCache } from './utils/pageRenderCache';
import {
  deleteUndoBlob,
  deleteUndoBlobs,
  deleteUndoBlobsForTab,
  getUndoBlob,
  makeUndoBlobKey,
  putUndoBlob,
  sweepStaleUndoBlobs,
} from './utils/undoBlobStore';
import {
  deletePersistedTab as deletePersistedTabRaw,
  extractTabStateForStorage,
  loadPersistedWorkspace,
  savePersistedSessionMeta as savePersistedSessionMetaRaw,
  savePersistedTabBinary as savePersistedTabBinaryRaw,
  savePersistedTabState as savePersistedTabStateRaw,
} from './utils/workspacePersistence';
import {
  DEFAULT_DISTANCE_SCALE,
  PdfFlattenError,
  deletePdfPages,
  extractPdfPages,
  flattenAnnotationsToPdf,
  insertBlankPdfPage,
  mergeExternalPdf,
  mergeExternalPdfsAtPosition,
  parsePageRange,
  reorderAnnotations,
  reorderPdfPages,
  rotateAnnotationsForPages,
  rotatePdfPages,
} from './utils/pdfOperations';
import {
  collapseAutoSplitGroups,
  createPageGroupFromRange,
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
} from './utils/pageGroups';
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
} from './utils/richText';
import { RibbonToolbar, isCreationToolId } from './components/RibbonToolbar';
import { UndoRedoControls } from './components/UndoRedoControls';
import { PdfPageCanvas } from './components/PdfPageCanvas';
import { CachedGroupThumbnail, PagesFloatingPanel } from './components/PagesFloatingPanel';
import { PageQueueWidget } from './components/PageQueueWidget';
import {
  formatPageRange,
  normalizeQueuePages,
  remapPageQueuesOnExtract,
  remapPageQueuesOnReorder,
  sanitizePageQueues,
  shiftPageQueuesOnDelete,
  shiftPageQueuesOnInsert,
} from './utils/pageQueues';
import {
  DEFAULT_BLUEPRINT_CACHE_SORT_ORDER,
  clearBlueprintSheetMetaCache,
  extractBlueprintSheetMetaFromHub,
  getCachedBlueprintSheetMeta,
  hydrateBlueprintSheetMeta,
  loadBlueprintOutlineAndSampleSidebar,
  runNeighborGuidedTitleBlockOcr,
  subscribeBlueprintSheetMeta,
} from './utils/blueprintSheetIndex';
import {
  type SplitExportEntry,
  type SplitExportProgress,
  type SplitExportResult,
  buildSmartExtractFilename,
  exportIndividualPdfs,
} from './utils/splitPdfExport';
import {
  buildPageUniversalData,
  clearPageDataHubRevision,
  clearPageDataHubTab,
  evictInactivePageDataHubTabs,
  getPageDataHubMemoryBytes,
  getPageUniversalData,
  startUniversalIndexPass,
} from './utils/pageDataHub';
import { FormatPresetModal } from './components/FormatPresetModal';
import { SignatureStampsModal } from './components/SignatureStampsModal';
import { BackgroundActivityPill } from './components/BackgroundActivityPill';
import { ExportIndividualPdfsModal } from './components/ExportIndividualPdfsModal';
import {
  PrintStudioModal,
  applyHighContrastBlackAndWhitePass,
  applyPrintSubsetAndReverse,
  computeEffectiveScalePct,
  computeLargestRangePageSizeIn,
  computePagePlacementOffsetIn,
  computeTileGrid,
  computeUniformFitScalePct,
  detectInkBoundingBoxNorm,
  filterAnnotationsForPrintWhat,
  getPaperSpecById,
  getSafePrinterMarginIn,
  resolveEffectivePagePlacement,
  resolvePageEffectiveScalePct,
  resolveSheetDimensionsForPageIn,
  type NormRect,
} from './components/PrintStudioModal';
import { loadImageElement } from './utils/signatureCleanup';
import { drawAnnotationsOnThumbnailCanvas } from './utils/thumbnailAnnotations';
import {
  type DesktopHardwareInfo,
  type DesktopOpenedFile,
  type DesktopRenderEngineStatus,
  dirnameFromPath,
  getDesktopBridge,
} from './utils/desktopBridge';
import { buildNativePrintPdfBytes } from './utils/nativePrintPdf';
import {
  EmailCompressModal,
  type EmailExtractedSaveResult,
  type EmailOpenTabOption,
  type EmailSaveActionResult,
  type EmailScopeBytesResult,
} from './components/EmailCompressModal';
import {
  AdjustSnapModal,
  ClipboardModal,
  DeskewProgressCard,
  ExportDiagnosticModal,
  ExportSanitizationModal,
  FixScanModal,
  FormFieldPropertiesModal,
  InsertionModeModal,
  LineCapListModal,
  OcrOptionsModal,
  OcrProgressCard,
  PageActionModal,
  PdfPasswordModal,
  RotatePagesModal,
  SavedTextFloatingWidget,
  SavedTextListModal,
  SearchHighlightBar,
  SelectedSavedTextSelection,
  SnapSettingsModal,
  StraightenInspectionBar,
} from './components/ModalsAndDrawers';
import {
  BASE_TIER_Z,
  OVERLAY_TIER_Z,
  OverlayPortal,
  OverlayStackProvider,
  TOOLBAR_TIER_Z,
} from './utils/uiStacking';

void ensurePdfJsWorkerConfigured();

// PORTABILITY-AUDIT [Linux, macOS]: File System Access API types for direct Save/Save As in Chromium browsers; unsupported browsers fall back to browser download.
interface BrowserFileSystemWritable {
  write: (data: Blob | Uint8Array | ArrayBuffer) => Promise<void>;
  close: () => Promise<void>;
}
interface BrowserFileSystemFileHandle {
  name?: string;
  createWritable: () => Promise<BrowserFileSystemWritable>;
}
interface WindowWithFileSavePicker extends Window {
  showSaveFilePicker?: (options?: {
    suggestedName?: string;
    types?: Array<{ description?: string; accept: Record<string, string[]> }>;
  }) => Promise<BrowserFileSystemFileHandle>;
}

function isBlueprintPageDimension(
  dim: { width: number; height: number } | undefined | null
): boolean {
  if (!dim) return false;
  return Math.min(dim.width, dim.height) > 648 || Math.max(dim.width, dim.height) > 1044;
}

function hasBlueprintPageDimensions(
  dims: Record<number, PageDimension> | undefined | null
): boolean {
  if (!dims) return false;
  for (const dim of Object.values(dims)) {
    if (isBlueprintPageDimension(dim)) return true;
  }
  return false;
}

function shouldOverwritePageDimension(
  existing: PageDimension | undefined,
  next: PageDimension
): boolean {
  if (!existing) return true;
  return (
    Math.abs(existing.width - next.width) > 1.5 ||
    Math.abs(existing.height - next.height) > 1.5 ||
    existing.rotation !== next.rotation
  );
}

function mergePageDimensionsWithTolerance(
  existingDims: Record<number, PageDimension> | undefined | null,
  incomingDims: Record<number, PageDimension> | undefined | null
): Record<number, PageDimension> {
  const merged: Record<number, PageDimension> = { ...(existingDims || {}) };
  if (!incomingDims) return merged;
  for (const [kStr, next] of Object.entries(incomingDims)) {
    const pNum = Number(kStr);
    if (!next || next.width <= 0 || next.height <= 0) continue;
    if (shouldOverwritePageDimension(merged[pNum], next)) {
      merged[pNum] = next;
    }
  }
  return merged;
}

/**
 * Reads authoritative scale-1 viewports directly from a freshly loaded PDF.js document
 * for the specified 1-based page numbers so React pageDimensions immediately match
 * deskewed, rotated, or reverted page bounds without waiting for lazy page metadata loads.
 */
async function readFreshPageDimensionsFromDoc(
  doc: PDFDocumentProxy,
  pageNumbers: number[]
): Promise<Record<number, PageDimension>> {
  const uniquePages = Array.from(
    new Set(pageNumbers.filter((p) => Number.isInteger(p) && p >= 1 && p <= doc.numPages))
  );
  const fresh: Record<number, PageDimension> = {};
  await Promise.all(
    uniquePages.map(async (pNum) => {
      try {
        const page = await doc.getPage(pNum);
        const vp = page.getViewport({ scale: 1 });
        if (vp.width > 0 && vp.height > 0) {
          fresh[pNum] = {
            pageNumber: pNum,
            width: vp.width,
            height: vp.height,
            rotation: page.rotate || 0,
          };
        }
      } catch {
        // Non-fatal: PdfPageCanvas will fall back to querying page viewport directly
      }
    })
  );
  return fresh;
}

const RAM_TARGET_STORAGE_KEY = 'hezpdf_ram_target_mb_v1';
const DEFAULT_RAM_TARGET_MB = 1024;
const MIN_RAM_TARGET_MB = 256;
const MAX_RAM_TARGET_MB = 3072;

function clampRamTargetMb(mb: number): number {
  if (!Number.isFinite(mb)) return DEFAULT_RAM_TARGET_MB;
  return Math.max(MIN_RAM_TARGET_MB, Math.min(MAX_RAM_TARGET_MB, Math.round(mb)));
}

function computeAutoRamTargetMb(hw: DesktopHardwareInfo): number {
  const ratio = hw.isIntegratedGpu ? 0.25 : 0.35;
  const availMb = Math.max(0, hw.availRamBytes || 0) / (1024 * 1024);
  const rawMb = Math.round(availMb * ratio);
  return Math.max(512, Math.min(3072, rawMb));
}

function loadInitialGeneralAppSettings(): GeneralAppSettings {
  const base = loadGeneralAppSettings();
  const defaultRamBudgetMode: 'auto' | 'manual' = getDesktopBridge()?.getHardwareInfo
    ? 'auto'
    : 'manual';
  const ramBudgetMode = base.ramBudgetMode ?? defaultRamBudgetMode;
  try {
    const savedRaw = localStorage.getItem(RAM_TARGET_STORAGE_KEY);
    if (savedRaw !== null) {
      const parsed = Number(savedRaw);
      if (Number.isFinite(parsed) && parsed >= MIN_RAM_TARGET_MB) {
        return { ...base, ramBudgetMode, pageCacheBudgetMb: clampRamTargetMb(parsed) };
      }
    }
  } catch {
    // ignore storage read errors
  }
  if (base.pageCacheBudgetMb !== 512) {
    return {
      ...base,
      ramBudgetMode,
      pageCacheBudgetMb: clampRamTargetMb(base.pageCacheBudgetMb),
    };
  }
  return { ...base, ramBudgetMode, pageCacheBudgetMb: DEFAULT_RAM_TARGET_MB };
}

interface PdfPageErrorBoundaryProps {
  resetKey: string;
  pageNumber: number;
  widthPx: number;
  heightPx: number;
  children: React.ReactNode;
}

interface PdfPageErrorBoundaryState {
  hasError: boolean;
  retryNonce: number;
  lastResetKey: string;
}

class PdfPageErrorBoundary extends React.Component<
  PdfPageErrorBoundaryProps,
  PdfPageErrorBoundaryState
> {
  constructor(props: PdfPageErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      retryNonce: 0,
      lastResetKey: props.resetKey,
    };
  }

  static getDerivedStateFromError(): Partial<PdfPageErrorBoundaryState> {
    return { hasError: true };
  }

  static getDerivedStateFromProps(
    nextProps: PdfPageErrorBoundaryProps,
    prevState: PdfPageErrorBoundaryState
  ): Partial<PdfPageErrorBoundaryState> | null {
    if (nextProps.resetKey !== prevState.lastResetKey) {
      return {
        hasError: false,
        lastResetKey: nextProps.resetKey,
      };
    }
    return null;
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error(`Page ${this.props.pageNumber} render boundary caught error:`, error, info);
  }

  private handleRetry = (): void => {
    this.setState((prev) => ({
      hasError: false,
      retryNonce: prev.retryNonce + 1,
    }));
  };

  render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div
          style={{ width: this.props.widthPx, height: this.props.heightPx }}
          className="bg-white border border-slate-200 shadow-sm flex flex-col items-center justify-center gap-2.5 p-4 text-center select-none"
        >
          <p className="text-sm font-medium text-slate-700">
            Page {this.props.pageNumber} failed to render
          </p>
          <button
            type="button"
            onClick={this.handleRetry}
            className="px-3 py-1.5 text-xs font-medium rounded bg-blue-600 text-white hover:bg-blue-700 transition-colors cursor-pointer"
          >
            Retry
          </button>
        </div>
      );
    }
    return (
      <React.Fragment key={this.state.retryNonce}>
        {this.props.children}
      </React.Fragment>
    );
  }
}

interface VirtualizedPagePlaceholderProps {
  tabId: string;
  revision: number;
  pageNumber: number;
  widthPx: number;
  heightPx: number;
}

const VirtualizedPagePlaceholder = React.memo<VirtualizedPagePlaceholderProps>(
  ({ tabId, revision, pageNumber, widthPx, heightPx }) => {
    const [previewUrl, setPreviewUrl] = useState<string | null>(null);

    // Revoke previous blob URL only after React commits a new src or unmounts the <img>
    useEffect(() => {
      if (!previewUrl) return;
      return () => {
        URL.revokeObjectURL(previewUrl);
      };
    }, [previewUrl]);

    useEffect(() => {
      let cancelled = false;
      let applied = false;

      const applyBlob = (blob: Blob | null): boolean => {
        if (cancelled || applied || !blob || blob.size === 0) return false;
        applied = true;
        const url = URL.createObjectURL(blob);
        setPreviewUrl(url);
        return true;
      };

      const syncBlob = pageRenderCache.getCachedPreviewBlobSync(tabId, revision, pageNumber);
      if (!applyBlob(syncBlob)) {
        setPreviewUrl(null);
        void pageRenderCache.getPreviewBlob(tabId, revision, pageNumber).then((blob) => {
          applyBlob(blob);
        });
      }

      const unsubscribe = pageRenderCache.subscribeCacheProgress((prog) => {
        if (cancelled || applied || prog.tabId !== tabId) return;
        const readyBlob = pageRenderCache.getCachedPreviewBlobSync(tabId, revision, pageNumber);
        if (readyBlob) {
          applyBlob(readyBlob);
        }
      });

      return () => {
        cancelled = true;
        unsubscribe();
      };
    }, [tabId, revision, pageNumber]);

    return (
      <div
        style={{ width: widthPx, height: heightPx }}
        className="relative bg-white shadow-md border border-slate-300/80 overflow-hidden select-none flex items-center justify-center"
        aria-label={`Page ${pageNumber}`}
      >
        {previewUrl ? (
          <img
            src={previewUrl}
            alt={`Page ${pageNumber}`}
            decoding="async"
            draggable={false}
            onError={() => setPreviewUrl(null)}
            className="w-full h-full block object-contain pointer-events-none select-none"
          />
        ) : (
          <span className="text-xs font-medium text-slate-400">Page {pageNumber}</span>
        )}
      </div>
    );
  }
);

const MAX_RAM_UNDO_ENTRIES = 50;
const MAX_STRUCTURAL_UNDO_ENTRIES = 10;

function collectStructuralBlobKeys(entries: UndoHistoryEntry[]): string[] {
  const keys: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (isStructuralUndoPayload(entry) && entry.blobKey) {
      keys.push(entry.blobKey);
    }
  }
  return keys;
}

function trimUndoRedoStack(
  stack: UndoHistoryEntry[],
  evictFrom: 'oldest' | 'newest'
): { nextStack: UndoHistoryEntry[]; evictedBlobKeys: string[] } {
  let structuralCount = 0;
  let ramCount = 0;
  const keepIndices = new Set<number>();
  const evictedBlobKeys: string[] = [];

  if (evictFrom === 'oldest') {
    for (let i = stack.length - 1; i >= 0; i--) {
      const entry = stack[i];
      if (isStructuralUndoPayload(entry)) {
        if (structuralCount < MAX_STRUCTURAL_UNDO_ENTRIES) {
          structuralCount += 1;
          keepIndices.add(i);
        } else if (entry.blobKey) {
          evictedBlobKeys.push(entry.blobKey);
        }
      } else if (ramCount < MAX_RAM_UNDO_ENTRIES) {
        ramCount += 1;
        keepIndices.add(i);
      }
    }
  } else {
    for (let i = 0; i < stack.length; i++) {
      const entry = stack[i];
      if (isStructuralUndoPayload(entry)) {
        if (structuralCount < MAX_STRUCTURAL_UNDO_ENTRIES) {
          structuralCount += 1;
          keepIndices.add(i);
        } else if (entry.blobKey) {
          evictedBlobKeys.push(entry.blobKey);
        }
      } else if (ramCount < MAX_RAM_UNDO_ENTRIES) {
        ramCount += 1;
        keepIndices.add(i);
      }
    }
  }

  const nextStack = stack.filter((_, idx) => keepIndices.has(idx));
  return { nextStack, evictedBlobKeys };
}

function clonePageQueuesSnapshot(queues: PageQueue[]): PageQueue[] {
  return queues.map((q) => ({
    ...q,
    pages: [...q.pages],
  }));
}

function cloneImportedPageGroupsSnapshot(groups: ImportedPageGroup[]): ImportedPageGroup[] {
  return groups.map((g) => ({
    ...g,
    pageNumbers: [...g.pageNumbers],
    pageIds: [...g.pageIds],
  }));
}

function findAffectedAnnotationPage(
  before: PdfAnnotation[],
  after: PdfAnnotation[]
): number | null {
  const beforeMap = new Map<string, PdfAnnotation>();
  for (let i = 0; i < before.length; i++) {
    beforeMap.set(before[i].id, before[i]);
  }
  const afterMap = new Map<string, PdfAnnotation>();
  for (let i = 0; i < after.length; i++) {
    afterMap.set(after[i].id, after[i]);
  }
  for (let i = 0; i < after.length; i++) {
    const a = after[i];
    const b = beforeMap.get(a.id);
    if (!b || JSON.stringify(b) !== JSON.stringify(a)) {
      return a.pageNumber;
    }
  }
  for (let i = 0; i < before.length; i++) {
    const b = before[i];
    if (!afterMap.has(b.id)) {
      return b.pageNumber;
    }
  }
  return null;
}

interface BackgroundActivityPillHostProps {
  activeTabId: string | null;
  hasDocument: boolean;
  sanitizeProgress: BackgroundSanitizeProgress | null;
  structuralUndoStatus?: string | null;
  isCachePaused?: boolean;
  onToggleCachePaused?: () => void;
  getMemoryBreakdown?: () => MemoryBreakdownSnapshot;
  onResetGpuCrashCap?: () => void;
  manualOpen?: boolean;
  onDismissManual?: () => void;
  hardwareInfo?: DesktopHardwareInfo | null;
  renderEngineStatus?: DesktopRenderEngineStatus | null;
  ramBudgetMode?: 'auto' | 'manual';
  onPopoverOpenChange?: (open: boolean) => void;
}

const BackgroundActivityPillHost: React.FC<BackgroundActivityPillHostProps> = React.memo(
  ({
    activeTabId,
    hasDocument,
    sanitizeProgress,
    structuralUndoStatus = null,
    isCachePaused,
    onToggleCachePaused,
    getMemoryBreakdown,
    onResetGpuCrashCap,
    manualOpen = false,
    onDismissManual,
    hardwareInfo = null,
    renderEngineStatus = null,
    ramBudgetMode,
    onPopoverOpenChange,
  }) => {
    const tabKey = activeTabId || 'default';
    const [cacheProgress, setCacheProgress] = useState<BackgroundPageCacheProgress | null>(() =>
      hasDocument ? pageRenderCache.getProgress(tabKey) : null
    );
    const [snapProgress, setSnapProgress] = useState<BackgroundSnapIndexProgress | null>(() =>
      hasDocument ? getSnapIndexProgress(tabKey) : null
    );
    const [memoryBreakdown, setMemoryBreakdown] = useState<MemoryBreakdownSnapshot | null>(() =>
      hasDocument && getMemoryBreakdown ? getMemoryBreakdown() : null
    );

    useEffect(() => {
      if (!hasDocument) {
        setCacheProgress(null);
        setSnapProgress(null);
        setMemoryBreakdown(null);
        return;
      }
      setCacheProgress(pageRenderCache.getProgress(tabKey));
      setSnapProgress(getSnapIndexProgress(tabKey));
      const refreshBreakdown = () => {
        if (getMemoryBreakdown) {
          setMemoryBreakdown(getMemoryBreakdown());
        }
      };
      refreshBreakdown();

      const unsubCache = pageRenderCache.subscribeCacheProgress((prog) => {
        if (prog.tabId === tabKey) {
          setCacheProgress(prog);
          refreshBreakdown();
        }
      });
      const unsubSnap = subscribeSnapIndexProgress((byDoc) => {
        setSnapProgress(byDoc[tabKey] ?? getSnapIndexProgress(tabKey));
        refreshBreakdown();
      });
      const pollId = window.setInterval(refreshBreakdown, 1200);
      return () => {
        unsubCache();
        unsubSnap();
        window.clearInterval(pollId);
      };
    }, [tabKey, hasDocument, getMemoryBreakdown]);

    const handleResetGpuCap = useCallback(() => {
      onResetGpuCrashCap?.();
      if (getMemoryBreakdown) {
        setMemoryBreakdown(getMemoryBreakdown());
      }
    }, [onResetGpuCrashCap, getMemoryBreakdown]);

    return (
      <div className="flex flex-col items-end gap-1.5">
        {structuralUndoStatus && (
          <div
            role="status"
            aria-live="polite"
            className="pointer-events-auto flex items-center gap-2 px-3 py-1.5 bg-white border border-blue-300 shadow-lg rounded-lg text-[11px] font-semibold text-slate-800 whitespace-nowrap select-none"
          >
            <span
              aria-hidden="true"
              className="w-2.5 h-2.5 rounded-full border-2 border-blue-600 border-t-transparent animate-spin shrink-0"
            />
            <span>{structuralUndoStatus}</span>
          </div>
        )}
        <BackgroundActivityPill
          sanitizeProgress={sanitizeProgress}
          cacheProgress={cacheProgress}
          snapProgress={snapProgress}
          memoryBreakdown={memoryBreakdown}
          onResetGpuCrashCap={onResetGpuCrashCap ? handleResetGpuCap : undefined}
          hasDocument={hasDocument}
          isCachePaused={isCachePaused}
          onToggleCachePaused={onToggleCachePaused}
          manualOpen={manualOpen}
          onDismissManual={onDismissManual}
          hardwareInfo={hardwareInfo}
          renderEngineStatus={renderEngineStatus}
          ramBudgetMode={ramBudgetMode}
          onPopoverOpenChange={onPopoverOpenChange}
        />
      </div>
    );
  }
);

BackgroundActivityPillHost.displayName = 'BackgroundActivityPillHost';

function toolKeyForAnnotation(annot: PdfAnnotation): ToolId {
  if (annot.type === 'signature') return 'signature';
  if (annot.type === 'image-stamp') return 'stamp';
  if (annot.type === 'ink') return 'rect';
  return annot.type;
}

function getAnnotBoundsNorm(a: PdfAnnotation): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} {
  if (a.type === 'line' || a.type === 'arrow' || a.type === 'distance') {
    const x2 = a.x2 ?? a.x + a.width;
    const y2 = a.y2 ?? a.y + a.height;
    return {
      minX: Math.min(a.x, x2),
      minY: Math.min(a.y, y2),
      maxX: Math.max(a.x, x2),
      maxY: Math.max(a.y, y2),
    };
  }
  if (a.type === 'callout' && a.pointerX !== undefined && a.pointerY !== undefined) {
    return {
      minX: Math.min(a.x, a.pointerX),
      minY: Math.min(a.y, a.pointerY),
      maxX: Math.max(a.x + a.width, a.pointerX),
      maxY: Math.max(a.y + a.height, a.pointerY),
    };
  }
  return {
    minX: a.x,
    minY: a.y,
    maxX: a.x + a.width,
    maxY: a.y + a.height,
  };
}

function getGroupBoundsNorm(items: PdfAnnotation[]): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const item of items) {
    const b = getAnnotBoundsNorm(item);
    minX = Math.min(minX, b.minX);
    minY = Math.min(minY, b.minY);
    maxX = Math.max(maxX, b.maxX);
    maxY = Math.max(maxY, b.maxY);
  }
  if (!Number.isFinite(minX)) {
    return { minX: 0, minY: 0, maxX: 0.1, maxY: 0.1 };
  }
  return { minX, minY, maxX, maxY };
}

function cloneAnnotationDeep(a: PdfAnnotation): PdfAnnotation {
  return {
    ...a,
    style: { ...a.style },
    runs: a.runs
      ? a.runs.map((r) => ({ ...r, style: r.style ? { ...r.style } : undefined }))
      : undefined,
    rects: a.rects ? a.rects.map((r) => ({ ...r })) : undefined,
    inkPaths: a.inkPaths ? a.inkPaths.map((path) => path.map((pt) => ({ ...pt }))) : undefined,
    distanceScale: a.distanceScale ? { ...a.distanceScale } : undefined,
    measureSettings: a.measureSettings ? { ...a.measureSettings } : undefined,
  };
}

function shiftAndCloneAnnotation(
  a: PdfAnnotation,
  targetPage: number,
  dx: number,
  dy: number,
  newId: string,
  timestamp: number
): PdfAnnotation {
  const cloned = cloneAnnotationDeep(a);
  return {
    ...cloned,
    id: newId,
    pageNumber: targetPage,
    x: cloned.x + dx,
    y: cloned.y + dy,
    x2: cloned.x2 !== undefined ? cloned.x2 + dx : undefined,
    y2: cloned.y2 !== undefined ? cloned.y2 + dy : undefined,
    pointerX: cloned.pointerX !== undefined ? cloned.pointerX + dx : undefined,
    pointerY: cloned.pointerY !== undefined ? cloned.pointerY + dy : undefined,
    rects: cloned.rects ? cloned.rects.map((r) => ({ ...r, x: r.x + dx, y: r.y + dy })) : undefined,
    inkPaths: cloned.inkPaths
      ? cloned.inkPaths.map((path) => path.map((pt) => ({ x: pt.x + dx, y: pt.y + dy })))
      : undefined,
    createdAt: timestamp,
  };
}

const DEFAULT_STAMPS: PredefinedStamp[] = [
  {
    id: 'stamp-wd2-check',
    label: 'Checkmark',
    kind: 'symbol-stamp',
    symbolId: 'wd2-check',
    color: '#0F172A',
    borderColor: 'transparent',
    fillColor: 'transparent',
    textColor: '#0F172A',
    borderOpacity: 0,
    fillOpacity: 0,
    textOpacity: 1,
    borderWidth: 0,
    visible: true,
    defaultWidthPt: 48,
    defaultHeightPt: 48,
    centerOffsetX: 0.38,
    writingLineOffsetY: 0.9,
    cellCenterOffsetX: 0.36,
    cellCenterOffsetY: 0.67,
  },
  {
    id: 'stamp-date',
    label: 'Today Date Stamp',
    kind: 'text-stamp',
    text: new Date().toISOString().slice(0, 10),
    color: '#0F172A',
    borderColor: '#0F172A',
    fillColor: '#FFFFFF',
    textColor: '#0F172A',
    borderOpacity: 1,
    fillOpacity: 1,
    textOpacity: 1,
    borderWidth: 2,
  },
  {
    id: 'stamp-approved',
    label: 'Approved Stamp',
    kind: 'text-stamp',
    text: 'APPROVED',
    color: '#16A34A',
    borderColor: '#16A34A',
    fillColor: '#FFFFFF',
    textColor: '#16A34A',
    borderOpacity: 1,
    fillOpacity: 1,
    textOpacity: 1,
    borderWidth: 2,
  },
];

const detectIsSecondaryWindow = (): boolean =>
  typeof window !== 'undefined' &&
  (Boolean(getDesktopBridge()?.isSecondaryWindow) ||
    new URLSearchParams(window.location.search).get('hez_window') === 'blank');

const savePersistedSessionMeta: typeof savePersistedSessionMetaRaw = (...args) =>
  detectIsSecondaryWindow() ? Promise.resolve() : savePersistedSessionMetaRaw(...args);

const savePersistedTabBinary: typeof savePersistedTabBinaryRaw = (...args) =>
  detectIsSecondaryWindow() ? Promise.resolve() : savePersistedTabBinaryRaw(...args);

const savePersistedTabState: typeof savePersistedTabStateRaw = (...args) =>
  detectIsSecondaryWindow() ? Promise.resolve() : savePersistedTabStateRaw(...args);

const deletePersistedTab: typeof deletePersistedTabRaw = (...args) =>
  detectIsSecondaryWindow() ? Promise.resolve() : deletePersistedTabRaw(...args);

type PendingCloseAction =
  | {
      kind: 'window';
      isLastWindow: boolean;
      dirtyTabIds: string[];
    }
  | {
      kind: 'tabs';
      mode: 'single' | 'right' | 'other' | 'all';
      targetTabId?: string;
      dirtyTabIds: string[];
    };

interface TabScopedUiState {
  pagesPanelOpen: boolean;
  pageQueueOpen: boolean;
  emailModalOpen: boolean;
  rotateModalOpen: boolean;
  pageModalMode: 'insert' | 'delete' | 'extract' | null;
  exportIndividualModalState: { open: boolean; initialCustomRange?: string };
  fixScanModalOpen: boolean;
  ocrOptionsModalOpen: boolean;
  searchOpen: boolean;
  printModalOpen: boolean;
  insertionModalOpen: boolean;
  formFieldPropsAnnotId: string | null;
}

const DEFAULT_TAB_SCOPED_UI: TabScopedUiState = {
  pagesPanelOpen: false,
  pageQueueOpen: false,
  emailModalOpen: false,
  rotateModalOpen: false,
  pageModalMode: null,
  exportIndividualModalState: { open: false },
  fixScanModalOpen: false,
  ocrOptionsModalOpen: false,
  searchOpen: false,
  printModalOpen: false,
  insertionModalOpen: false,
  formFieldPropsAnnotId: null,
};

export default function App() {
  const isSecondaryWindow =
    Boolean(getDesktopBridge()?.isSecondaryWindow) ||
    new URLSearchParams(window.location.search).get('hez_window') === 'blank';

  // Multi-tab document workspace state
  const [docTabs, setDocTabs] = useState<PdfDocumentTab[]>([]);
  const [activeDocTabId, setActiveDocTabId] = useState<string | null>(null);
  const activeDocTabIdRef = useRef<string | null>(activeDocTabId);
  activeDocTabIdRef.current = activeDocTabId;

  // Per-tab document-scoped modal & drawer open states (preserved across tab switches, cleaned up on tab close)
  const [tabUiByTabId, setTabUiByTabId] = useState<Record<string, TabScopedUiState>>({});
  const activeTabUi = (activeDocTabId && tabUiByTabId[activeDocTabId]) || DEFAULT_TAB_SCOPED_UI;

  const setTabUiFieldForTab = useCallback(
    <K extends keyof TabScopedUiState>(
      tabId: string | null | undefined,
      key: K,
      valueOrUpdater: React.SetStateAction<TabScopedUiState[K]>
    ) => {
      if (!tabId) return;
      setTabUiByTabId((prev) => {
        const cur = prev[tabId] || DEFAULT_TAB_SCOPED_UI;
        const nextVal =
          typeof valueOrUpdater === 'function'
            ? (valueOrUpdater as (prevVal: TabScopedUiState[K]) => TabScopedUiState[K])(cur[key])
            : valueOrUpdater;
        if (Object.is(cur[key], nextVal)) return prev;
        return {
          ...prev,
          [tabId]: {
            ...cur,
            [key]: nextVal,
          },
        };
      });
    },
    []
  );

  const pagesPanelOpen = activeTabUi.pagesPanelOpen;
  const setPagesPanelOpen: React.Dispatch<React.SetStateAction<boolean>> = useCallback(
    (v) => setTabUiFieldForTab(activeDocTabIdRef.current, 'pagesPanelOpen', v),
    [setTabUiFieldForTab]
  );

  const rotateModalOpen = activeTabUi.rotateModalOpen;
  const setRotateModalOpen: React.Dispatch<React.SetStateAction<boolean>> = useCallback(
    (v) => setTabUiFieldForTab(activeDocTabIdRef.current, 'rotateModalOpen', v),
    [setTabUiFieldForTab]
  );

  const emailModalOpen = activeTabUi.emailModalOpen;
  const setEmailModalOpenForTab = useCallback(
    (tabId: string | null | undefined, open: boolean) => {
      setTabUiFieldForTab(tabId, 'emailModalOpen', open);
    },
    [setTabUiFieldForTab]
  );
  const setEmailModalOpen: React.Dispatch<React.SetStateAction<boolean>> = useCallback(
    (v) => setTabUiFieldForTab(activeDocTabIdRef.current, 'emailModalOpen', v),
    [setTabUiFieldForTab]
  );

  const pageModalMode = activeTabUi.pageModalMode;
  const setPageModalMode: React.Dispatch<
    React.SetStateAction<'insert' | 'delete' | 'extract' | null>
  > = useCallback(
    (v) => setTabUiFieldForTab(activeDocTabIdRef.current, 'pageModalMode', v),
    [setTabUiFieldForTab]
  );

  const exportIndividualModalState = activeTabUi.exportIndividualModalState;
  const setExportIndividualModalState: React.Dispatch<
    React.SetStateAction<{ open: boolean; initialCustomRange?: string }>
  > = useCallback(
    (v) => setTabUiFieldForTab(activeDocTabIdRef.current, 'exportIndividualModalState', v),
    [setTabUiFieldForTab]
  );

  const fixScanModalOpen = activeTabUi.fixScanModalOpen;
  const setFixScanModalOpen: React.Dispatch<React.SetStateAction<boolean>> = useCallback(
    (v) => setTabUiFieldForTab(activeDocTabIdRef.current, 'fixScanModalOpen', v),
    [setTabUiFieldForTab]
  );

  const ocrOptionsModalOpen = activeTabUi.ocrOptionsModalOpen;
  const setOcrOptionsModalOpen: React.Dispatch<React.SetStateAction<boolean>> = useCallback(
    (v) => setTabUiFieldForTab(activeDocTabIdRef.current, 'ocrOptionsModalOpen', v),
    [setTabUiFieldForTab]
  );

  const searchOpen = activeTabUi.searchOpen;
  const setSearchOpen: React.Dispatch<React.SetStateAction<boolean>> = useCallback(
    (v) => setTabUiFieldForTab(activeDocTabIdRef.current, 'searchOpen', v),
    [setTabUiFieldForTab]
  );

  const insertionModalOpen = activeTabUi.insertionModalOpen;
  const setInsertionModalOpen: React.Dispatch<React.SetStateAction<boolean>> = useCallback(
    (v) => setTabUiFieldForTab(activeDocTabIdRef.current, 'insertionModalOpen', v),
    [setTabUiFieldForTab]
  );

  const formFieldPropsAnnotId = activeTabUi.formFieldPropsAnnotId;
  const setFormFieldPropsAnnotId: React.Dispatch<React.SetStateAction<string | null>> = useCallback(
    (v) => setTabUiFieldForTab(activeDocTabIdRef.current, 'formFieldPropsAnnotId', v),
    [setTabUiFieldForTab]
  );

  const printModalOpen = activeTabUi.printModalOpen;
  const setPrintModalOpenForTab = useCallback(
    (tabId: string | null | undefined, open: boolean) => {
      setTabUiFieldForTab(tabId, 'printModalOpen', open);
    },
    [setTabUiFieldForTab]
  );
  const setPrintModalOpen = useCallback(
    (open: boolean) => {
      setPrintModalOpenForTab(activeDocTabIdRef.current, open);
    },
    [setPrintModalOpenForTab]
  );
  const [isRestoringWorkspace, setIsRestoringWorkspace] = useState<boolean>(
    () => !isSecondaryWindow && loadGeneralAppSettings().restoreTabsOnStartup
  );
  const isRestoringWorkspaceRef = useRef<boolean>(isRestoringWorkspace);
  isRestoringWorkspaceRef.current = isRestoringWorkspace;
  const pendingStartupOpenFilesRef = useRef<
    Array<{
      files: DesktopOpenedFile[];
      options?: {
        targetCurrentWindow?: boolean;
        sourceKind?: 'os' | 'drag-drop';
        dropPosition?: { x: number; y: number };
      };
    }>
  >([]);
  const [isDropZoneActive, setIsDropZoneActive] = useState<boolean>(false);

  // Core active PDF state
  const [originalRawPdfBytes, setOriginalRawPdfBytes] = useState<Uint8Array | null>(null);
  const originalRawPdfBytesRef = useRef<Uint8Array | null>(originalRawPdfBytes);
  originalRawPdfBytesRef.current = originalRawPdfBytes;
  const [pdfBytes, setPdfBytes] = useState<Uint8Array | null>(null);
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const pdfDocRef = useRef<PDFDocumentProxy | null>(pdfDoc);
  pdfDocRef.current = pdfDoc;
  const [pdfDocRevision, setPdfDocRevision] = useState<number>(0);
  const pdfDocRevisionRef = useRef<number>(pdfDocRevision);
  pdfDocRevisionRef.current = pdfDocRevision;
  const pdfDocForBytesRef = useRef<Uint8Array | null>(null);
  const silentSanitizedBytesRef = useRef<Uint8Array | null>(null);
  const [bgSanitizeProgressByTab, setBgSanitizeProgressByTab] = useState<
    Record<string, BackgroundSanitizeProgress>
  >({});
  const bgSanitizeProgressByTabRef = useRef<Record<string, BackgroundSanitizeProgress>>(
    bgSanitizeProgressByTab
  );
  bgSanitizeProgressByTabRef.current = bgSanitizeProgressByTab;
  const bgSanitizePromisesRef = useRef<Record<string, Promise<Uint8Array | null>>>({});
  const [fileName, setFileName] = useState<string>('');
  const fileNameRef = useRef<string>('');
  fileNameRef.current = fileName;
  const [numPages, setNumPages] = useState<number>(0);
  const numPagesRef = useRef<number>(numPages);
  numPagesRef.current = numPages;
  const [currentPage, setCurrentPage] = useState<number>(1);
  const currentPageRef = useRef<number>(currentPage);
  currentPageRef.current = currentPage;
  const [virtualWindow, setVirtualWindow] = useState<{ start: number; end: number }>({
    start: 1,
    end: 3,
  });
  const virtualWindowRef = useRef<{ start: number; end: number }>(virtualWindow);
  virtualWindowRef.current = virtualWindow;
  const jumpExpandTimer1Ref = useRef<number | null>(null);
  const jumpExpandTimer2Ref = useRef<number | null>(null);
  const pendingJumpTargetRef = useRef<number | null>(null);
  const jumpProgrammaticScrollTopRef = useRef<number | null>(null);
  const [viewMode, setViewMode] = useState<DocumentViewMode>('default');
  const viewModeRef = useRef<DocumentViewMode>(viewMode);
  viewModeRef.current = viewMode;
  const [viewModeUserOverridden, setViewModeUserOverridden] = useState<boolean>(false);
  const [tabModeMenu, setTabModeMenu] = useState<{
    tabId: string;
    left: number;
    top: number;
  } | null>(null);
  const tabModeMenuRef = useRef<HTMLDivElement | null>(null);
  const [tabContextMenu, setTabContextMenu] = useState<{
    tabId: string;
    filePath: string | null;
    left: number;
    top: number;
  } | null>(null);
  const tabContextMenuRef = useRef<HTMLDivElement | null>(null);
  const tabStripContainerRef = useRef<HTMLDivElement | null>(null);
  const tabElementRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const [tabStripWidth, setTabStripWidth] = useState<number>(0);
  const [tabDragVisual, setTabDragVisual] = useState<{
    tabId: string;
    offsetX: number;
    isDetaching?: boolean;
  } | null>(null);
  const [tabDetachPreview, setTabDetachPreview] = useState<{
    tabId: string;
    fileName: string;
    x: number;
    y: number;
  } | null>(null);
  const detachTabToNewWindowRef = useRef<((tabId: string) => Promise<void>) | null>(null);
  const tabPointerDragRef = useRef<{
    tabId: string;
    fileName: string;
    pointerId: number;
    startClientX: number;
    startClientY: number;
    originClientX: number;
    isDragging: boolean;
    didReorder: boolean;
    canDetach: boolean;
    isDetaching: boolean;
    stripRect: { left: number; right: number; top: number; bottom: number } | null;
    tabWidth: number;
    gapPx: number;
    stripMinLeft: number;
    stripMaxRight: number;
    widthsById: Record<string, number>;
    prevBodyUserSelect: string;
  } | null>(null);
  const tabPointerCleanupRef = useRef<(() => void) | null>(null);
  const suppressNextTabClickRef = useRef<boolean>(false);
  const pendingTabFlipsRef = useRef<Array<{ tabId: string; fromDeltaX: number }>>([]);
  const tabTextMeasureCtxRef = useRef<CanvasRenderingContext2D | null>(null);
  const [pageDimensions, setPageDimensions] = useState<Record<number, PageDimension>>({});
  const pageDimensionsRef = useRef<Record<number, PageDimension>>(pageDimensions);
  pageDimensionsRef.current = pageDimensions;
  const [importedPageGroups, setImportedPageGroups] = useState<ImportedPageGroup[]>([]);
  const importedPageGroupsRef = useRef<ImportedPageGroup[]>(importedPageGroups);
  importedPageGroupsRef.current = importedPageGroups;
  const pagesAutoSplitByTabRef = useRef<Record<string, boolean>>({});
  const [pageQueues, setPageQueues] = useState<PageQueue[]>([]);
  const pageQueuesRef = useRef<PageQueue[]>(pageQueues);
  pageQueuesRef.current = pageQueues;
  const [activePageQueueId, setActivePageQueueId] = useState<string | null>(null);
  const activePageQueueIdRef = useRef<string | null>(activePageQueueId);
  activePageQueueIdRef.current = activePageQueueId;
  const [printHistory, setPrintHistory] = useState<PrintHistoryEntry[]>([]);
  const printHistoryRef = useRef<PrintHistoryEntry[]>(printHistory);
  printHistoryRef.current = printHistory;
  const [pageQueueHotkeys, setPageQueueHotkeys] = useState<string[]>(() => loadPageQueueHotkeys());
  const [autoAddOnScroll, setAutoAddOnScroll] = useState<boolean>(false);
  const [autoAddAnchorPage, setAutoAddAnchorPage] = useState<number | null>(null);
  const [lastAutoAddSkippedPage, setLastAutoAddSkippedPage] = useState<number | null>(null);
  const [lastQueuedPage, setLastQueuedPage] = useState<number | null>(null);
  const autoAddSessionRef = useRef<{
    basePages: number[];
    anchorPage: number;
    excludedPages: Set<number>;
  } | null>(null);
  const resetAutoAddSession = useCallback(() => {
    setAutoAddOnScroll(false);
    autoAddSessionRef.current = null;
    setAutoAddAnchorPage(null);
    setLastAutoAddSkippedPage(null);
  }, []);
  const [isBusy, setIsBusy] = useState<boolean>(false);
  const isBusyRef = useRef<boolean>(false);
  isBusyRef.current = isBusy;

  // Ribbon & tool state (per-tool independent settings memory + double-click sticky lock + persistence)
  const [activeTab, setActiveTab] = useState<RibbonTab>('home');
  const [activeTool, setActiveTool] = useState<ToolId>('hand');
  const [lockedTool, setLockedTool] = useState<ToolId | null>(null);
  const lockedToolRef = useRef<ToolId | null>(lockedTool);
  lockedToolRef.current = lockedTool;
  const [lastCreationTool, setLastCreationTool] = useState<ToolId | null>(null);
  const [toolStyles, setToolStyles] = useState<ToolStyleMap>(() =>
    loadToolStyles(INITIAL_TOOL_STYLES)
  );
  const defaultDistanceStyleRef = useRef<AnnotationStyle>(
    toolStyles.distance || INITIAL_TOOL_STYLES.distance || DEFAULT_STYLE
  );
  const [distanceScale, setDistanceScale] = useState<DistanceScale>(() =>
    loadDistanceScale(DEFAULT_DISTANCE_SCALE)
  );
  const [measureSettings, setMeasureSettings] = useState<MeasureSettings>(() =>
    loadMeasureSettings(DEFAULT_MEASURE_SETTINGS)
  );

  // Mode-isolated Measure persistence helpers (Blueprint Mode vs Default Mode never overwrite each other)
  const persistToolStylesForMode = useCallback(
    (styles: ToolStyleMap, mode: DocumentViewMode = viewModeRef.current) => {
      if (mode === 'blueprint') {
        if (styles.distance) {
          saveBlueprintDistanceToolStyle(styles.distance);
        }
        saveToolStyles({
          ...styles,
          distance: defaultDistanceStyleRef.current,
        });
      } else {
        if (styles.distance) {
          defaultDistanceStyleRef.current = styles.distance;
        }
        saveToolStyles(styles);
      }
    },
    []
  );

  const persistDistanceScaleForMode = useCallback(
    (nextScale: DistanceScale, mode: DocumentViewMode = viewModeRef.current) => {
      if (mode === 'blueprint') {
        saveBlueprintDistanceScale(nextScale);
      } else {
        saveDistanceScale(nextScale);
      }
    },
    []
  );

  const persistMeasureSettingsForMode = useCallback(
    (nextSettings: MeasureSettings, mode: DocumentViewMode = viewModeRef.current) => {
      if (mode === 'blueprint') {
        saveBlueprintMeasureSettings(nextSettings);
      } else {
        saveMeasureSettings(nextSettings);
      }
    },
    []
  );

  const loadMeasureBundleForMode = useCallback((mode: DocumentViewMode) => {
    if (mode === 'blueprint') {
      return {
        distanceScale: loadBlueprintDistanceScale(DEFAULT_BLUEPRINT_DISTANCE_SCALE),
        measureSettings: loadBlueprintMeasureSettings(DEFAULT_MEASURE_SETTINGS),
        distanceStyle: loadBlueprintDistanceToolStyle(defaultDistanceStyleRef.current),
      };
    }
    return {
      distanceScale: loadDistanceScale(DEFAULT_DISTANCE_SCALE),
      measureSettings: loadMeasureSettings(DEFAULT_MEASURE_SETTINGS),
      distanceStyle: { ...defaultDistanceStyleRef.current },
    };
  }, []);
  const [fitMode, setFitMode] = useState<FitMode>('fit-width');
  const [zoomMode, setZoomMode] = useState<ZoomMode>('fit-width');
  const [scale, setScale] = useState<number>(1.15);
  const [renderScale, setRenderScale] = useState<number>(1.15);
  const [neighborRenderScale, setNeighborRenderScale] = useState<number>(1.15);
  const isWheelZoomRef = useRef<boolean>(false);
  const neighborPromoteTimerRef = useRef<number | null>(null);
  const neighborFallbackTimerRef = useRef<number | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const [nudgeStepPt, setNudgeStepPt] = useState<number>(() => loadNudgeStepPt(2));
  const [globalSnapEnabled, setGlobalSnapEnabled] = useState<boolean>(() =>
    loadGlobalSnapEnabled()
  );
  const [toolSnapSettings, setToolSnapSettings] = useState<ToolSnapSettingsMap>(() =>
    loadToolSnapSettings()
  );
  const [snapProximity, setSnapProximity] = useState<SnapProximitySettings>(() =>
    loadSnapProximity()
  );
  const [snapOffsetSettings, setSnapOffsetSettings] = useState<SnapOffsetSettings>(() =>
    loadSnapOffsetSettings()
  );
  const [showUnsnappedCrosshairs, setShowUnsnappedCrosshairs] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('hezpdf_show_unsnapped_crosshairs');
      return saved === null ? true : saved !== 'false';
    } catch {
      return true;
    }
  });
  const handleToggleUnsnappedCrosshairs = useCallback(() => {
    setShowUnsnappedCrosshairs((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('hezpdf_show_unsnapped_crosshairs', String(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }, []);
  const [ctrlPressed, setCtrlPressed] = useState<boolean>(false);
  const [shiftPressed, setShiftPressed] = useState<boolean>(false);
  const [altPressed, setAltPressed] = useState<boolean>(false);
  const [columnSelectMode, setColumnSelectMode] = useState<ColumnSelectMode>('none');
  const [columnSelection, setColumnSelection] = useState<ColumnSelectionState | null>(null);
  const [textSelectIncludeTextAnnots, setTextSelectIncludeTextAnnots] = useState<boolean>(() => {
    try {
      return localStorage.getItem('hezpdf_text_select_include_text_annots') === 'true';
    } catch {
      return false;
    }
  });
  const handleToggleTextSelectIncludeTextAnnots = useCallback(() => {
    setTextSelectIncludeTextAnnots((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('hezpdf_text_select_include_text_annots', String(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }, []);
  const [textSelectCopyFormat, setTextSelectCopyFormat] = useState<TextSelectCopyFormat>(() => {
    try {
      const stored = localStorage.getItem('hezpdf_text_select_copy_format');
      return stored === 'rich' ? 'rich' : 'plain';
    } catch {
      return 'plain';
    }
  });
  const handleChangeTextSelectCopyFormat = useCallback((format: TextSelectCopyFormat) => {
    setTextSelectCopyFormat(format);
    try {
      localStorage.setItem('hezpdf_text_select_copy_format', format);
    } catch {
      // Ignore storage errors
    }
  }, []);
  const hoveredAnnotRef = useRef<{ pageNumber: number; annotId: string } | null>(null);
  const isHoveringPdfTextRef = useRef<boolean>(false);
  const lastHandTargetRef = useRef<'annotation' | 'text' | null>(null);
  const handleHoveredAnnotChange = useCallback(
    (pageNum: number, annotId: string | null) => {
      if (annotId) {
        hoveredAnnotRef.current = { pageNumber: pageNum, annotId };
      } else if (hoveredAnnotRef.current?.pageNumber === pageNum) {
        hoveredAnnotRef.current = null;
      }
    },
    []
  );
  const handleHandInteractionTarget = useCallback((target: 'annotation' | 'text') => {
    lastHandTargetRef.current = target;
  }, []);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    annotId: string;
    annotType: AnnotationType;
    typeLabel: string;
  } | null>(null);

  const activeStyle = toolStyles[activeTool] || DEFAULT_STYLE;

  // Tool-Specific Presets & Alignment state
  const [toolPresets, setToolPresets] = useState<ToolPresetsMap>(() =>
    loadToolPresets(DEFAULT_TOOL_PRESETS)
  );
  const [toolActivePresets, setToolActivePresets] = useState<ToolActivePresetMap>(() =>
    loadToolActivePresets()
  );
  const [toolCapLinkSettings, setToolCapLinkSettings] = useState<ToolCapLinkSettingsMap>(() =>
    loadToolCapLinkSettings(INITIAL_TOOL_CAP_LINK_SETTINGS)
  );
  const [symbolAlignments, setSymbolAlignments] = useState<Record<LineCapStyle, LineCapAlign>>(() =>
    loadSymbolAlignments(DEFAULT_SYMBOL_ALIGNMENTS)
  );
  const [toolLineCapLists, setToolLineCapLists] = useState<ToolLineCapListMap>(() =>
    loadToolLineCapLists()
  );
  const [savedTextEntries, setSavedTextEntries] = useState<SavedTextEntry[]>(() =>
    loadSavedTextEntries()
  );

  useEffect(() => {
    saveToolCapLinkSettings(toolCapLinkSettings);
  }, [toolCapLinkSettings]);

  useEffect(() => {
    saveSymbolAlignments(symbolAlignments);
  }, [symbolAlignments]);

  useEffect(() => {
    saveToolLineCapLists(toolLineCapLists);
  }, [toolLineCapLists]);

  useEffect(() => {
    saveSavedTextEntries(savedTextEntries);
  }, [savedTextEntries]);

  const [savedTextPins, setSavedTextPins] = useState<SavedTextPinSettings>(() =>
    loadSavedTextPins()
  );

  useEffect(() => {
    saveSavedTextPins(savedTextPins);
  }, [savedTextPins]);

  const [presetModalOpen, setPresetModalOpen] = useState<boolean>(false);
  const [capListModalTool, setCapListModalTool] = useState<ToolId | null>(null);
  const [savedTextModalOpen, setSavedTextModalOpen] = useState<boolean>(false);
  const [pendingTypewriterText, setPendingTypewriterText] = useState<string | null>(null);
  const [selectedSavedChunk, setSelectedSavedChunk] =
    useState<SelectedSavedTextSelection | null>(null);
  const [savedTextWidget, setSavedTextWidget] = useState<{
    open: boolean;
    isDetached: boolean;
    x: number;
    y: number;
    anchorX: number;
    anchorY: number;
  }>({
    open: false,
    isDetached: false,
    x: 160,
    y: 120,
    anchorX: 160,
    anchorY: 120,
  });
  const activeSavedTextPin = savedTextWidget.isDetached
    ? savedTextPins.detached
    : savedTextPins.docked;
  const [treatAlignAsIndividuals, setTreatAlignAsIndividuals] = useState<boolean>(false);

  // Floating Pages management panel (Page section) with docked anchor + persisted detached/pin/collapsed state
  const [pagesPanelState, setPagesPanelState] = useState<PagesPanelState>(() =>
    loadPagesPanelState()
  );
  const [quickTagSettings, setQuickTagSettings] = useState<QuickTagSettings>(() =>
    loadQuickTagSettings()
  );
  const [generalSettings, setGeneralSettings] = useState<GeneralAppSettings>(() =>
    loadInitialGeneralAppSettings()
  );
  const generalSettingsRef = useRef<GeneralAppSettings>(generalSettings);
  generalSettingsRef.current = generalSettings;
  const [inspectZoomSettings, setInspectZoomSettings] = useState<InspectZoomSettings>(() =>
    loadInspectZoomSettings()
  );
  const handleUpdateInspectZoomSettings = useCallback((patch: Partial<InspectZoomSettings>) => {
    setInspectZoomSettings((prev) => {
      const next: InspectZoomSettings = {
        default12ptPx: Math.max(
          12,
          Math.min(
            48,
            Math.round(
              typeof patch.default12ptPx === 'number' && Number.isFinite(patch.default12ptPx)
                ? patch.default12ptPx
                : prev.default12ptPx
            )
          )
        ),
        blueprint12ptPx: Math.max(
          12,
          Math.min(
            48,
            Math.round(
              typeof patch.blueprint12ptPx === 'number' && Number.isFinite(patch.blueprint12ptPx)
                ? patch.blueprint12ptPx
                : prev.blueprint12ptPx
            )
          )
        ),
        linked: typeof patch.linked === 'boolean' ? patch.linked : prev.linked,
      };
      saveInspectZoomSettings(next);
      return next;
    });
  }, []);
  const activeInspect12ptPx =
    viewMode === 'blueprint'
      ? inspectZoomSettings.blueprint12ptPx
      : inspectZoomSettings.default12ptPx;
  const inspectScale = useMemo(
    () => computeInspectZoomScale(activeInspect12ptPx),
    [activeInspect12ptPx]
  );
  const [isInspectPeekActive, setIsInspectPeekActive] = useState<boolean>(false);
  const activeZInspectRef = useRef<{
    startedAt: number;
    prevScale: number;
    prevFitMode: FitMode;
    prevZoomMode: ZoomMode;
    prevScrollLeft: number;
    prevScrollTop: number;
    prevPage: number;
  } | null>(null);
  const lockedInspectReturnRef = useRef<{
    prevScale: number;
    prevFitMode: FitMode;
    prevZoomMode: ZoomMode;
  } | null>(null);
  const mouseInViewportRef = useRef<boolean>(false);
  const lastViewportCursorClientRef = useRef<{ clientX: number; clientY: number } | null>(null);
  const [pagesPanelAnchor, setPagesPanelAnchor] = useState<{ x: number; y: number }>({
    x: 320,
    y: 120,
  });
  const pageGroupThumbnailCacheRef = useRef<Map<string, CachedGroupThumbnail>>(new Map());
  // PORTABILITY-AUDIT [Linux, macOS]: Caches per-tab FileSystemFileHandle from File System Access API so repeated Save overwrites silently without prompting.
  const savedFileHandleByTabRef = useRef<Record<string, BrowserFileSystemFileHandle>>({});

  useEffect(() => {
    savePagesPanelState(pagesPanelState);
  }, [pagesPanelState]);

  useEffect(() => {
    saveQuickTagSettings(quickTagSettings);
  }, [quickTagSettings]);

  const handleUpdateGeneralSettings = useCallback((next: GeneralAppSettings) => {
    const normalized: GeneralAppSettings = {
      ...next,
      pageCacheBudgetMb: clampRamTargetMb(next.pageCacheBudgetMb),
    };
    setGeneralSettings(normalized);
    saveGeneralAppSettings(normalized);
    if (normalized.permanentInsertionMode) {
      setInsertionMode(false);
      setInsertionModalOpen(false);
    }
    try {
      localStorage.setItem(RAM_TARGET_STORAGE_KEY, String(normalized.pageCacheBudgetMb));
    } catch {
      // ignore storage write errors
    }
  }, []);

  useEffect(() => {
    pageRenderCache.setBlueprintCacheSortConfig(
      Boolean(generalSettings.blueprintCacheSortEnabled),
      generalSettings.blueprintCacheSortOrder ?? [...DEFAULT_BLUEPRINT_CACHE_SORT_ORDER]
    );
  }, [generalSettings.blueprintCacheSortEnabled, generalSettings.blueprintCacheSortOrder]);

  useEffect(() => {
    pageRenderCache.registerExternalRamHooks({
      getStats: () => {
        const snapStats = getSnapCacheMemoryStats();
        return {
          textHubBytes: getPageDataHubMemoryBytes(),
          snapBytes: snapStats.bytes,
          snapCachedPages: snapStats.cachedPages,
          snapSpilledPages: snapStats.spilledPages,
        };
      },
      evictInactive: (activeTabIdForEvict) => {
        evictInactivePageDataHubTabs(activeTabIdForEvict);
        evictSnapTargetsForBudget(activeTabIdForEvict);
      },
    });
  }, []);

  const hasDesktopHardwareTelemetry = Boolean(getDesktopBridge()?.getHardwareInfo);
  const [desktopHardwareInfo, setDesktopHardwareInfo] = useState<DesktopHardwareInfo | null>(null);
  const [renderEngineStatus, setRenderEngineStatus] = useState<DesktopRenderEngineStatus | null>(
    () => pageRenderCache.getRenderEngineStatus()
  );
  const [activityPillPopoverOpen, setActivityPillPopoverOpen] = useState<boolean>(false);
  const diskSyncedBytesByTabRef = useRef<
    Record<string, { filePath: string; bytes: Uint8Array; isCleanHezPath?: boolean }>
  >({});

  const registerTabWithPdfium = useCallback(
    (
      tabId: string,
      revision: number,
      workingBytes: Uint8Array | null,
      filePath?: string | null,
      hasEmbeddedHez?: boolean
    ) => {
      if (!tabId || !workingBytes || workingBytes.byteLength === 0) return;
      const tabObj = docTabsRef.current.find((t) => t.id === tabId);
      const isHezTab = Boolean(hasEmbeddedHez || tabObj?.hasEmbeddedHez);
      const diskEntry = diskSyncedBytesByTabRef.current[tabId];
      const trimmedPath = filePath?.trim() || '';
      const syncedDiskPath =
        diskEntry &&
        diskEntry.bytes === workingBytes &&
        diskEntry.filePath.trim() &&
        (diskEntry.isCleanHezPath ||
          (!isHezTab && diskEntry.filePath === trimmedPath && !dirtyTabIdsRef.current[tabId]))
          ? diskEntry.filePath.trim()
          : '';
      const effectiveRev = Math.max(revision, pageRenderCache.getTabRevision(tabId));
      void pageRenderCache.registerPdfiumDocument({
        docKey: tabId,
        revision: effectiveRev,
        filePath: syncedDiskPath || (isHezTab ? null : trimmedPath || null),
        bytes: workingBytes,
        useDiskPath: Boolean(syncedDiskPath),
      });
    },
    []
  );

  const refreshDesktopHardwareInfo = useCallback(async () => {
    const desktop = getDesktopBridge();
    if (!desktop?.getHardwareInfo && !desktop?.getRenderEngineStatus) return;

    const tasks: Promise<void>[] = [];

    if (desktop.getHardwareInfo) {
      tasks.push(
        (async () => {
          try {
            const hw = await desktop.getHardwareInfo?.();
            if (!hw) return;
            setDesktopHardwareInfo(hw);
            const vramCapBytes = hw.isIntegratedGpu
              ? Math.min(hw.vramBudgetBytes || hw.sharedSystemMemoryBytes, 512 * 1024 * 1024)
              : hw.vramBudgetBytes || hw.dedicatedVramBytes;
            if (vramCapBytes > 0) {
              pageRenderCache.configureRuntimeMemoryLimits({
                mode: 'tauri-auto',
                vramCapBytes,
              });
            }
          } catch (err) {
            console.warn('[HezPDF] Failed to query desktop hardware info:', err);
          }
        })()
      );
    }

    if (desktop.getRenderEngineStatus) {
      tasks.push(
        (async () => {
          const status = await pageRenderCache.refreshRenderEngineStatus();
          setRenderEngineStatus(status);
        })()
      );
    }

    await Promise.all(tasks);
  }, []);

  useEffect(() => {
    const desktop = getDesktopBridge();
    if (desktop?.getHardwareInfo || desktop?.getRenderEngineStatus) {
      void refreshDesktopHardwareInfo();
    }
  }, [refreshDesktopHardwareInfo]);

  const effectiveRamBudgetMode: 'auto' | 'manual' =
    generalSettings.ramBudgetMode ?? (hasDesktopHardwareTelemetry ? 'auto' : 'manual');
  const computedAutoRamTargetMb = desktopHardwareInfo
    ? computeAutoRamTargetMb(desktopHardwareInfo)
    : null;
  const effectiveRamBudgetMb =
    effectiveRamBudgetMode === 'auto' && computedAutoRamTargetMb !== null
      ? computedAutoRamTargetMb
      : clampRamTargetMb(generalSettings.pageCacheBudgetMb);

  useEffect(() => {
    pageRenderCache.setBudgetMb(effectiveRamBudgetMb);
    setSnapTargetRamPageCap(
      effectiveRamBudgetMb <= 512 ? 6 : effectiveRamBudgetMb <= 1024 ? 12 : 24
    );
    setRenderEngineStatus(pageRenderCache.getRenderEngineStatus());
    const desktop = getDesktopBridge();
    if (desktop?.getRenderEngineStatus) {
      void pageRenderCache.refreshRenderEngineStatus().then((status) => {
        setRenderEngineStatus(status);
      });
    }
  }, [effectiveRamBudgetMb]);

  useEffect(() => {
    const tabBytesMap: Record<string, number> = {};
    for (let i = 0; i < docTabs.length; i++) {
      const tab = docTabs[i];
      const isActive = tab.id === activeDocTabId;
      const working = isActive ? pdfBytes ?? tab.pdfBytes : tab.pdfBytes;
      const raw = isActive
        ? originalRawPdfBytes ?? tab.originalRawPdfBytes
        : tab.originalRawPdfBytes;
      let bytes = working ? working.byteLength : 0;
      if (raw && raw !== working) {
        bytes += raw.byteLength;
      }
      if (bytes > 0) {
        tabBytesMap[tab.id] = bytes;
      }
    }
    if (activeDocTabId && !(activeDocTabId in tabBytesMap)) {
      let bytes = pdfBytes ? pdfBytes.byteLength : 0;
      if (originalRawPdfBytes && originalRawPdfBytes !== pdfBytes) {
        bytes += originalRawPdfBytes.byteLength;
      }
      if (bytes > 0) {
        tabBytesMap[activeDocTabId] = bytes;
      }
    }
    pageRenderCache.reportTabDocumentBytes(tabBytesMap, activeDocTabId);
  }, [docTabs, activeDocTabId, pdfBytes, originalRawPdfBytes]);

  const getLiveMemoryBreakdown = useCallback((): MemoryBreakdownSnapshot => {
    const snapStats = getSnapCacheMemoryStats();
    return pageRenderCache.getMemoryBreakdown({
      textHubBytes: getPageDataHubMemoryBytes(),
      snapBytes: snapStats.bytes,
      snapCachedPages: snapStats.cachedPages,
      snapSpilledPages: snapStats.spilledPages,
    });
  }, []);

  const getLivePerformanceDiagnostics = useCallback(
    (): PerformanceDiagnosticsSnapshot => pageRenderCache.getPerformanceDiagnostics(),
    []
  );

  const handleResetTileDiagnostics = useCallback(() => {
    pageRenderCache.resetZoomTileDiagnostics();
  }, []);

  const handleResetGpuCrashCap = useCallback(() => {
    pageRenderCache.resetGpuCrashCap();
  }, []);

  // Keep docked Pages panel aligned with the Pages ribbon trigger across window & panel resizes
  useEffect(() => {
    if (!pagesPanelOpen || pagesPanelState.isDetached) return;
    const syncToTrigger = () => {
      const panelWidth = pagesPanelState.width ?? 312;
      const btn = document.querySelector<HTMLElement>('[data-pages-panel-trigger="true"]');
      if (btn) {
        const rect = btn.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          const left = Math.max(8, Math.min(rect.left, window.innerWidth - panelWidth - 8));
          const top = Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 64));
          setPagesPanelAnchor({ x: left, y: top });
          return;
        }
      }
      setPagesPanelAnchor((prev) => ({
        x: Math.max(8, Math.min(Math.max(8, window.innerWidth - panelWidth - 8), prev.x)),
        y: Math.max(8, Math.min(Math.max(8, window.innerHeight - 64), prev.y)),
      }));
    };
    syncToTrigger();
    window.addEventListener('resize', syncToTrigger);
    return () => window.removeEventListener('resize', syncToTrigger);
  }, [pagesPanelOpen, pagesPanelState.isDetached, pagesPanelState.width]);

  const handleTogglePagesPanel = useCallback(
    (anchorRect: { left: number; top: number }) => {
      if (!pdfBytes || numPages === 0) return;
      const panelWidth = pagesPanelState.width ?? 312;
      const clampedLeft = Math.max(
        8,
        Math.min(anchorRect.left, window.innerWidth - panelWidth - 8)
      );
      setPagesPanelAnchor({ x: clampedLeft, y: anchorRect.top });
      setPagesPanelOpen((prev) => !prev);
    },
    [pdfBytes, numPages, pagesPanelState.width]
  );

  const handleDockPagesPanel = useCallback(() => {
    const panelWidth = pagesPanelState.width ?? 312;
    const btn = document.querySelector<HTMLElement>('[data-pages-panel-trigger="true"]');
    if (btn) {
      const rect = btn.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const left = Math.max(8, Math.min(rect.left, window.innerWidth - panelWidth - 8));
        const top = Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 64));
        setPagesPanelAnchor({ x: left, y: top });
      }
    }
    setPagesPanelState((prev) => ({ ...prev, isDetached: false }));
  }, [pagesPanelState.width]);

  // Modals (per-tab open states stored in tabUiByTabId)
  const [exportSheetMetaVersion, setExportSheetMetaVersion] = useState<number>(0);
  const universalIndexCompletedKeyRef = useRef<string | null>(null);
  const [signatureStampsModalScope, setSignatureStampsModalScope] = useState<
    'signature' | 'stamp' | null
  >(null);
  const [openSignatureDropdownNonce, setOpenSignatureDropdownNonce] = useState<number>(0);
  const [openStampDropdownNonce, setOpenStampDropdownNonce] = useState<number>(0);
  const [clipboardModalOpen, setClipboardModalOpen] = useState<boolean>(false);
  const [snapSettingsOpen, setSnapSettingsOpen] = useState<boolean>(false);
  const [snapModalTab, setSnapModalTab] = useState<
    'general' | 'proximity' | 'groups' | 'inspector' | 'ocr' | 'performance'
  >(() => {
    try {
      return localStorage.getItem('hezpdf_settings_default_tab') === 'performance'
        ? 'performance'
        : 'general';
    } catch {
      return 'general';
    }
  });
  const [activityMonitorManualOpen, setActivityMonitorManualOpen] = useState<boolean>(false);
  const handleToggleActivityMonitor = useCallback(() => {
    setActivityMonitorManualOpen((prev) => !prev);
  }, []);
  const handleDismissActivityMonitor = useCallback(() => {
    setActivityMonitorManualOpen(false);
  }, []);

  const isHardwareTelemetryWatchOpen =
    (snapSettingsOpen && snapModalTab === 'performance') ||
    activityPillPopoverOpen ||
    activityMonitorManualOpen;

  useEffect(() => {
    if (!isHardwareTelemetryWatchOpen) return;
    const desktop = getDesktopBridge();
    if (!desktop?.getHardwareInfo && !desktop?.getRenderEngineStatus) return;
    void refreshDesktopHardwareInfo();
    const id = window.setInterval(() => {
      void refreshDesktopHardwareInfo();
    }, 3000);
    return () => window.clearInterval(id);
  }, [isHardwareTelemetryWatchOpen, refreshDesktopHardwareInfo]);
  const [adjustSnapModalState, setAdjustSnapModalState] = useState<{
    open: boolean;
    initialTool: 'typewriter' | 'signature';
  }>({ open: false, initialTool: 'typewriter' });
  const [activeDebugHighlight, setActiveDebugHighlight] =
    useState<DebugHighlightSelection | null>(null);
  const [insertionMode, setInsertionMode] = useState<boolean>(false);
  const effectiveInsertionMode = Boolean(generalSettings.permanentInsertionMode) || insertionMode;
  const showManualInsertionGlow = !generalSettings.permanentInsertionMode && insertionMode;
  const [hoveredInsertZone, setHoveredInsertZone] = useState<
    'start' | 'middle' | 'end' | null
  >(null);
  const hoveredInsertZoneRef = useRef<'start' | 'middle' | 'end' | null>(null);
  hoveredInsertZoneRef.current = hoveredInsertZone;
  const topRibbonDropZoneRef = useRef<HTMLDivElement | null>(null);
  const [isTopRibbonDropHovered, setIsTopRibbonDropHovered] = useState<boolean>(false);
  const isTopRibbonDropHoveredRef = useRef<boolean>(false);
  isTopRibbonDropHoveredRef.current = isTopRibbonDropHovered;
  const nativeDragRejectedRef = useRef<boolean>(false);
  const [activeDropSeam, setActiveDropSeam] = useState<{
    afterPage: number;
    seamFraction: number;
  } | null>(null);
  const lastDragClientYRef = useRef<number | null>(null);
  const [pendingInsertPlacement, setPendingInsertPlacement] = useState<
    'start' | 'after-current' | 'end'
  >('end');
  const [exportDiagnostic, setExportDiagnostic] = useState<ExportDiagnosticReport | null>(null);
  const [exportSanitizationNotice, setExportSanitizationNotice] =
    useState<ExportSanitizationSummary | null>(null);
  const isPrintModalVisibleOnActiveTab = Boolean(printModalOpen && pdfDoc && numPages > 0);
  const isPrintModalVisibleOnActiveTabRef = useRef<boolean>(false);
  isPrintModalVisibleOnActiveTabRef.current = isPrintModalVisibleOnActiveTab;

  const [printProgress, setPrintProgress] = useState<{ current: number; total: number } | null>(
    null
  );
  const [isRenderingExactPrint, setIsRenderingExactPrint] = useState<boolean>(false);
  const printAbortControllerRef = useRef<AbortController | null>(null);
  const printSettingsByTabRef = useRef<Record<string, PrintSettings>>({});
  const [activePrintSettings, setActivePrintSettings] = useState<PrintSettings>(() =>
    getDefaultPrintSettingsForMode('default')
  );
  useEffect(() => {
    return () => {
      printAbortControllerRef.current?.abort();
    };
  }, []);
  useEffect(() => {
    getDesktopBridge()?.setWindowCloseDisabled?.(isPrintModalVisibleOnActiveTab);
  }, [isPrintModalVisibleOnActiveTab]);
  useEffect(() => {
    return () => {
      getDesktopBridge()?.setWindowCloseDisabled?.(false);
    };
  }, []);
  const prevPrintActiveTabIdRef = useRef<string | null>(activeDocTabId);
  useEffect(() => {
    if (prevPrintActiveTabIdRef.current !== activeDocTabId) {
      prevPrintActiveTabIdRef.current = activeDocTabId;
      printAbortControllerRef.current?.abort();
      if (activeDocTabId && tabUiByTabId[activeDocTabId]?.printModalOpen) {
        const savedForTab = printSettingsByTabRef.current[activeDocTabId];
        if (savedForTab) {
          setActivePrintSettings({ ...savedForTab });
        }
      }
    }
  }, [activeDocTabId, tabUiByTabId]);
  const [passwordPromptState, setPasswordPromptState] = useState<{
    fileName: string;
    isRetry: boolean;
  } | null>(null);
  const passwordPromptResolverRef = useRef<((password: string | null) => void) | null>(null);

  const requestPdfPassword = useCallback(
    (targetFileName: string) =>
      (isRetry: boolean): Promise<string | null> =>
        new Promise((resolve) => {
          if (passwordPromptResolverRef.current) {
            passwordPromptResolverRef.current(null);
          }
          passwordPromptResolverRef.current = resolve;
          setPasswordPromptState({ fileName: targetFileName, isRetry });
        }),
    []
  );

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
    if (last && !isStructuralUndoPayload(last) && JSON.stringify(last) === JSON.stringify(current)) {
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
    if (last && !isStructuralUndoPayload(last) && JSON.stringify(last) === JSON.stringify(next)) {
      const popped = prevUndo.slice(0, -1);
      undoStackRef.current = popped;
      setUndoStackState(popped);
    }
  }, []);
  const [stamps, setStamps] = useState<PredefinedStamp[]>(() => loadStamps(DEFAULT_STAMPS));
  const [activeSignature, setActiveSignature] = useState<PredefinedStamp | null>(() => {
    const initial = loadStamps(DEFAULT_STAMPS).filter((s) => s.kind === 'signature-image');
    return initial.find((s) => s.visible !== false) || initial[0] || null;
  });
  const [activeStamp, setActiveStamp] = useState<PredefinedStamp | null>(() => {
    const initial = loadStamps(DEFAULT_STAMPS).filter((s) => s.kind !== 'signature-image');
    return initial.find((s) => s.visible !== false) || initial[0] || null;
  });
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

  useEffect(() => {
    saveStamps(stamps);
  }, [stamps]);

  useEffect(() => {
    const sigItems = stamps.filter((s) => s.kind === 'signature-image');
    if (sigItems.length === 0) {
      if (activeSignature !== null) setActiveSignature(null);
    } else if (!activeSignature) {
      setActiveSignature(sigItems.find((s) => s.visible !== false) || sigItems[0]);
    } else {
      const latestSig = sigItems.find((s) => s.id === activeSignature.id);
      if (!latestSig) {
        setActiveSignature(sigItems.find((s) => s.visible !== false) || sigItems[0]);
      } else if (latestSig !== activeSignature) {
        setActiveSignature(latestSig);
      }
    }

    const stampItems = stamps.filter((s) => s.kind !== 'signature-image');
    if (stampItems.length === 0) {
      if (activeStamp !== null) setActiveStamp(null);
    } else if (!activeStamp) {
      setActiveStamp(stampItems.find((s) => s.visible !== false) || stampItems[0]);
    } else {
      const latestStamp = stampItems.find((s) => s.id === activeStamp.id);
      if (!latestStamp) {
        setActiveStamp(stampItems.find((s) => s.visible !== false) || stampItems[0]);
      } else if (latestStamp !== activeStamp) {
        setActiveStamp(latestStamp);
      }
    }
  }, [stamps, activeSignature, activeStamp]);

  // Cross-window settings sync: reload persisted settings whenever another HezPDF window updates localStorage
  useEffect(() => {
    const syncGeneralSettings = () => {
      const nextGeneral = loadInitialGeneralAppSettings();
      setGeneralSettings(nextGeneral);
      if (nextGeneral.permanentInsertionMode) {
        setInsertionMode(false);
        setInsertionModalOpen(false);
      }
    };

    const syncToolStyles = () => {
      const loadedStyles = loadToolStyles(INITIAL_TOOL_STYLES);
      defaultDistanceStyleRef.current =
        loadedStyles.distance || INITIAL_TOOL_STYLES.distance || DEFAULT_STYLE;
      if (viewModeRef.current === 'blueprint') {
        setToolStyles({
          ...loadedStyles,
          distance: loadBlueprintDistanceToolStyle(defaultDistanceStyleRef.current),
        });
      } else {
        setToolStyles(loadedStyles);
      }
    };

    const handleStorage = (e: StorageEvent) => {
      const key = e.key;
      const syncAll = key === null;

      if (syncAll || key === 'hezpdf.generalSettings.v1' || key === RAM_TARGET_STORAGE_KEY) {
        syncGeneralSettings();
      }
      if (syncAll || key === 'hezpdf.toolSnapSettings.v1') {
        setToolSnapSettings(loadToolSnapSettings());
      }
      if (syncAll || key === 'hezpdf.globalSnapEnabled.v1') {
        setGlobalSnapEnabled(loadGlobalSnapEnabled());
      }
      if (syncAll || key === 'hezpdf.snapProximity.v1') {
        setSnapProximity(loadSnapProximity());
      }
      if (syncAll || key === 'hezpdf.snapOffsets.v1') {
        setSnapOffsetSettings(loadSnapOffsetSettings());
      }
      if (syncAll || key === 'hezpdf.toolStyles.v1') {
        syncToolStyles();
      }
      if (syncAll || key === 'hezpdf.blueprintDistanceToolStyle.v1') {
        if (viewModeRef.current === 'blueprint') {
          const nextBpDist = loadBlueprintDistanceToolStyle(defaultDistanceStyleRef.current);
          setToolStyles((prev) => ({ ...prev, distance: nextBpDist }));
        }
      }
      if (syncAll || key === 'hezpdf.nudgeStepPt.v1') {
        setNudgeStepPt(loadNudgeStepPt(2));
      }
      if (syncAll || key === 'hezpdf.distanceScale.v1') {
        if (viewModeRef.current !== 'blueprint') {
          setDistanceScale(loadDistanceScale(DEFAULT_DISTANCE_SCALE));
        }
      }
      if (syncAll || key === 'hezpdf.blueprintDistanceScale.v1') {
        if (viewModeRef.current === 'blueprint') {
          setDistanceScale(loadBlueprintDistanceScale(DEFAULT_BLUEPRINT_DISTANCE_SCALE));
        }
      }
      if (syncAll || key === 'hezpdf.measureSettings.v1') {
        if (viewModeRef.current !== 'blueprint') {
          setMeasureSettings(loadMeasureSettings(DEFAULT_MEASURE_SETTINGS));
        }
      }
      if (syncAll || key === 'hezpdf.blueprintMeasureSettings.v1') {
        if (viewModeRef.current === 'blueprint') {
          setMeasureSettings(loadBlueprintMeasureSettings(DEFAULT_MEASURE_SETTINGS));
        }
      }
      if (syncAll || key === 'hezpdf.toolPresets.v1') {
        setToolPresets(loadToolPresets(DEFAULT_TOOL_PRESETS));
      }
      if (syncAll || key === 'hezpdf.toolActivePresets.v1') {
        setToolActivePresets(loadToolActivePresets());
      }
      if (syncAll || key === 'hezpdf.toolCapLinkSettings.v1') {
        setToolCapLinkSettings(loadToolCapLinkSettings(INITIAL_TOOL_CAP_LINK_SETTINGS));
      }
      if (syncAll || key === 'hezpdf.symbolAlignments.v1') {
        setSymbolAlignments(loadSymbolAlignments(DEFAULT_SYMBOL_ALIGNMENTS));
      }
      if (syncAll || key === 'hezpdf.toolLineCapLists.v1') {
        setToolLineCapLists(loadToolLineCapLists());
      }
      if (syncAll || key === 'hezpdf.savedTextEntries.v1') {
        setSavedTextEntries(loadSavedTextEntries());
      }
      if (syncAll || key === 'hezpdf.savedTextPins.v1') {
        setSavedTextPins(loadSavedTextPins());
      }
      if (syncAll || key === 'hezpdf.pagesPanel.v1') {
        setPagesPanelState(loadPagesPanelState());
      }
      if (syncAll || key === 'hezpdf.quickTagSettings.v1') {
        setQuickTagSettings(loadQuickTagSettings());
      }
      if (syncAll || key === 'hezpdf.pageQueueHotkeys.v1') {
        setPageQueueHotkeys(loadPageQueueHotkeys());
      }
      if (syncAll || key === 'hezpdf.stamps.v1') {
        setStamps(loadStamps(DEFAULT_STAMPS));
      }
      if (syncAll || key === 'hezpdf_show_unsnapped_crosshairs') {
        try {
          const saved = syncAll ? localStorage.getItem('hezpdf_show_unsnapped_crosshairs') : e.newValue;
          setShowUnsnappedCrosshairs(saved === null ? true : saved !== 'false');
        } catch {
          setShowUnsnappedCrosshairs(true);
        }
      }
      if (syncAll || key === 'hezpdf_text_select_include_text_annots') {
        try {
          const saved = syncAll
            ? localStorage.getItem('hezpdf_text_select_include_text_annots')
            : e.newValue;
          setTextSelectIncludeTextAnnots(saved === 'true');
        } catch {
          setTextSelectIncludeTextAnnots(false);
        }
      }
      if (syncAll || key === 'hezpdf_text_select_copy_format') {
        try {
          const saved = syncAll
            ? localStorage.getItem('hezpdf_text_select_copy_format')
            : e.newValue;
          setTextSelectCopyFormat(saved === 'rich' ? 'rich' : 'plain');
        } catch {
          setTextSelectCopyFormat('plain');
        }
      }
      if (syncAll || key === 'hezpdf.inspectZoomSettings.v1') {
        setInspectZoomSettings(loadInspectZoomSettings());
      }
    };

    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  // Search & Highlight
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [searchMatches, setSearchMatches] = useState<SearchMatch[]>([]);
  const [activeMatchIdx, setActiveMatchIdx] = useState<number>(0);
  const [searchFocusNonce, setSearchFocusNonce] = useState<number>(0);
  const [searchHasUnocrdScannedPage, setSearchHasUnocrdScannedPage] = useState<boolean>(false);
  const [userCachePaused, setUserCachePaused] = useState<boolean>(false);
  const handleToggleCachePaused = useCallback(() => {
    setUserCachePaused((p) => !p);
  }, []);
  const [straightenInspectionByTab, setStraightenInspectionByTab] = useState<
    Record<string, StraightenInspectionState | null>
  >({});
  const [deskewDiagnosticsByTab, setDeskewDiagnosticsByTab] = useState<
    Record<string, Record<number, DeskewRunDiagnostics>>
  >({});
  const [deskewBatchSummaryByTab, setDeskewBatchSummaryByTab] = useState<
    Record<string, DeskewBatchSummary>
  >({});
  const [deskewJobsByTab, setDeskewJobsByTab] = useState<Record<string, DeskewJobState>>({});
  const deskewJobsByTabRef = useRef<Record<string, DeskewJobState>>(deskewJobsByTab);
  deskewJobsByTabRef.current = deskewJobsByTab;
  const [isRevertingStraighten, setIsRevertingStraighten] = useState<boolean>(false);
  const deskewJobAbortRefs = useRef<Record<string, AbortController>>({});
  const deskewKeepAllWhenDoneByTabRef = useRef<Record<string, boolean>>({});
  const deskewRevertedPagesByTabRef = useRef<Record<string, Set<number>>>({});
  const deskewKeptPagesByTabRef = useRef<Record<string, Set<number>>>({});
  const deskewPdfLockRef = useRef<Record<string, Promise<void>>>({});
  const pdfBytesRef = useRef<Uint8Array | null>(pdfBytes);
  pdfBytesRef.current = pdfBytes;

  // Background OCR, Triage & Raster Line Detection
  const [ocrOptionsDefaultSpeedMode, setOcrOptionsDefaultSpeedMode] =
    useState<OcrSpeedMode>('accurate');
  const autoScanTriggeredTabsRef = useRef<Set<string>>(new Set());
  const pendingDigitalAutoRotateTabsRef = useRef<Set<string>>(new Set());
  const digitalAutoRotateTriggeredTabsRef = useRef<Set<string>>(new Set());
  const runDigitalAutoRotateForTabRef = useRef<(tabId: string) => void>(() => {});
  const [autoScanRunningByTab, setAutoScanRunningByTab] = useState<Record<string, boolean>>({});
  const [floatingWindowResetNonce, setFloatingWindowResetNonce] = useState<number>(0);
  const pageTransformHistoryByTabRef = useRef<
    Record<
      string,
      Record<
        number,
        { coarseDeg: number; manualDeg: number; isDeskewed: boolean; isColorCleaned: boolean }
      >
    >
  >({});
  const [pageTransformRevision, setPageTransformRevision] = useState<number>(0);
  const [ocrBlocks, setOcrBlocks] = useState<OcrResultBlock[]>([]);
  const ocrBlocksRef = useRef<OcrResultBlock[]>(ocrBlocks);
  ocrBlocksRef.current = ocrBlocks;
  const [ocrPageMeta, setOcrPageMeta] = useState<Record<number, OcrPageState>>({});
  const [detectedLinesByPage, setDetectedLinesByPage] = useState<
    Record<number, VectorLineSnapTarget[]>
  >({});
  const [pageTriageByPage, setPageTriageByPage] = useState<Record<number, PageTriageInfo>>({});
  const [ocrJobsByTab, setOcrJobsByTab] = useState<Record<string, OcrJobState>>({});
  const ocrJobsByTabRef = useRef<Record<string, OcrJobState>>(ocrJobsByTab);
  ocrJobsByTabRef.current = ocrJobsByTab;
  const [postOcrHeadsUpByTab, setPostOcrHeadsUpByTab] = useState<Record<string, boolean>>({});
  const [ocrDiagnosticsByTab, setOcrDiagnosticsByTab] = useState<
    Record<string, Record<number, OcrRunDiagnostics>>
  >({});
  const [prevOcrDiagnosticsByTab, setPrevOcrDiagnosticsByTab] = useState<
    Record<string, Record<number, OcrRunDiagnostics>>
  >({});
  const [lastOcrDiagnosticsByTab, setLastOcrDiagnosticsByTab] = useState<
    Record<string, OcrRunDiagnostics>
  >({});
  const [ocrSpaceGapMultiplier, setOcrSpaceGapMultiplier] = useState<number>(0.75);
  const ocrSpaceGapMultiplierRef = useRef<number>(0.75);
  ocrSpaceGapMultiplierRef.current = ocrSpaceGapMultiplier;
  const [showRasterLineDebugOverlay, setShowRasterLineDebugOverlay] = useState<boolean>(false);
  const ocrJobAbortRefs = useRef<Record<string, AbortController>>({});
  const ocrPageMetaRef = useRef<Record<number, OcrPageState>>(ocrPageMeta);
  ocrPageMetaRef.current = ocrPageMeta;
  const detectedLinesByPageRef = useRef<Record<number, VectorLineSnapTarget[]>>(detectedLinesByPage);
  detectedLinesByPageRef.current = detectedLinesByPage;

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void getOcrGeometryEngine().warmupIfCached?.();
    }, 700);
    return () => window.clearTimeout(timer);
  }, []);
  const pageTriageByPageRef = useRef<Record<number, PageTriageInfo>>(pageTriageByPage);
  pageTriageByPageRef.current = pageTriageByPage;

  // Feedback toast
  const [toast, setToast] = useState<string | null>(null);
  const [toastAction, setToastAction] = useState<{ label: string; onClick: () => void } | null>(
    null
  );

  // Per-tab unsaved/dirty state tracking (used for desktop window close guard)
  const [dirtyTabIds, setDirtyTabIds] = useState<Record<string, boolean>>({});
  const dirtyTabIdsRef = useRef<Record<string, boolean>>(dirtyTabIds);
  dirtyTabIdsRef.current = dirtyTabIds;
  const [ingestedTabIds, setIngestedTabIds] = useState<Record<string, boolean>>({});
  const [openElsewherePaths, setOpenElsewherePaths] = useState<Set<string>>(() => new Set());
  const [pendingCloseAction, setPendingCloseAction] = useState<PendingCloseAction | null>(null);
  const closeConfirmModalOpen = pendingCloseAction !== null;
  const [closeConfirmSaving, setCloseConfirmSaving] = useState<boolean>(false);
  const cleanBaselineByTabRef = useRef<
    Record<
      string,
      {
        pdfBytes: Uint8Array | null;
        annotations: PdfAnnotation[];
        ocrBlocks: OcrResultBlock[];
        pageQueuesKey: string;
      }
    >
  >({});

  // Refs
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const pageRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const openFileInputRef = useRef<HTMLInputElement | null>(null);
  const insertFileInputRef = useRef<HTMLInputElement | null>(null);
  const scaleRef = useRef<number>(scale);
  scaleRef.current = scale;
  const pendingZoomAnchorRef = useRef<{
    pageNum: number;
    relX: number;
    relY: number;
    mouseXInVp: number;
    mouseYInVp: number;
    fallbackScrollLeft: number;
    fallbackScrollTop: number;
  } | null>(null);
  const programmaticZoomSettleRef = useRef<number>(0);
  const [globalPanX, setGlobalPanX] = useState<number>(0);
  const globalPanXRef = useRef<number>(0);
  globalPanXRef.current = globalPanX;
  const [localPanByPage, setLocalPanByPage] = useState<Record<number, number>>({});
  const localPanByPageRef = useRef<Record<number, number>>({});
  localPanByPageRef.current = localPanByPage;

  const getEffectivePagePanX = useCallback((pageNum: number, maxPanPx: number): number => {
    if (maxPanPx <= 0.5) return 0;
    const localVal = localPanByPageRef.current[pageNum];
    if (localVal !== undefined) {
      return Math.max(-maxPanPx, Math.min(maxPanPx, localVal));
    }
    return Math.max(-maxPanPx, Math.min(maxPanPx, globalPanXRef.current));
  }, []);

  const clearLocalPanByPage = useCallback(() => {
    if (Object.keys(localPanByPageRef.current).length > 0) {
      localPanByPageRef.current = {};
      setLocalPanByPage({});
    }
  }, []);

  const panStateRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    scrollTop: number;
    startPanX: number;
    dragPageNum: number;
    dragPageMaxPan: number;
    isLocalPan: boolean;
  } | null>(null);
  const panPendingPosRef = useRef<{ clientX: number; clientY: number } | null>(null);
  const panRafRef = useRef<number | null>(null);
  const lastScrollActivityNotifyRef = useRef<number>(-Infinity);

  useEffect(() => {
    const vp = viewportRef.current;
    if (vp) {
      vp.dispatchEvent(new CustomEvent('hez-viewport-pan'));
    }
  }, [globalPanX, localPanByPage]);

  const typewriterFromSavedTextRef = useRef<boolean>(false);
  const savedTextPopulatedAnnotIdRef = useRef<string | null>(null);
  const [savedTextSelectionResetNonce, setSavedTextSelectionResetNonce] = useState<number>(0);
  const [focusTextareaRequest, setFocusTextareaRequest] = useState<{
    annotId: string;
    nonce: number;
  } | null>(null);
  const [restoreRichTextFocusNonce, setRestoreRichTextFocusNonce] = useState<number>(0);
  const handleRestoreRichTextFocus = useCallback(() => {
    setRestoreRichTextFocusNonce((n) => n + 1);
  }, []);

  // Hybrid RAM + Disk undo/redo helpers are defined right after showToast below so all refs/toast are initialized.

  const tabScrollMapRef = useRef<Record<string, { left: number; top: number }>>({});
  const pendingScrollRestoreRef = useRef<{
    tabId: string;
    scrollLeft: number;
    scrollTop: number;
    prevPage?: number;
  } | null>(null);
  const isHydratingTabRef = useRef<boolean>(false);
  const backgroundHydratingTabsRef = useRef<Set<string>>(new Set());
  const docTabsRef = useRef<PdfDocumentTab[]>(docTabs);
  docTabsRef.current = docTabs;

  // Per-tab View History (Previous View / Next View)
  const MAX_VIEW_HISTORY_ENTRIES = 60;
  const viewHistoryByTabRef = useRef<
    Record<string, { entries: ViewHistoryEntry[]; index: number }>
  >({});
  const [viewHistory, setViewHistory] = useState<ViewHistoryEntry[]>([]);
  const [viewHistoryIndex, setViewHistoryIndex] = useState<number>(-1);
  const isRestoringViewRef = useRef<boolean>(false);
  const viewHistoryRestoreNonceRef = useRef<number>(0);
  const viewHistoryRestoreTimerRef = useRef<number | null>(null);
  const viewHistoryScrollDebounceRef = useRef<number | null>(null);
  const viewHistoryDiscreteTimerRef = useRef<number | null>(null);
  const mouseNavHandledRef = useRef<{ button: number; ts: number } | null>(null);

  const clearViewHistoryTimers = useCallback(() => {
    if (viewHistoryScrollDebounceRef.current !== null) {
      window.clearTimeout(viewHistoryScrollDebounceRef.current);
      viewHistoryScrollDebounceRef.current = null;
    }
    if (viewHistoryDiscreteTimerRef.current !== null) {
      window.clearTimeout(viewHistoryDiscreteTimerRef.current);
      viewHistoryDiscreteTimerRef.current = null;
    }
    if (viewHistoryRestoreTimerRef.current !== null) {
      window.clearTimeout(viewHistoryRestoreTimerRef.current);
      viewHistoryRestoreTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => clearViewHistoryTimers(), [clearViewHistoryTimers]);

  const syncActiveTabViewHistoryState = useCallback((tabId: string | null) => {
    if (!tabId) {
      setViewHistory([]);
      setViewHistoryIndex(-1);
      return;
    }
    const bucket = viewHistoryByTabRef.current[tabId];
    if (bucket) {
      setViewHistory(bucket.entries);
      setViewHistoryIndex(bucket.index);
    } else {
      setViewHistory([]);
      setViewHistoryIndex(-1);
    }
  }, []);

  const setTabViewHistory = useCallback(
    (tabId: string, entries: ViewHistoryEntry[], index: number) => {
      viewHistoryByTabRef.current[tabId] = { entries, index };
      if (activeDocTabIdRef.current === tabId) {
        setViewHistory(entries);
        setViewHistoryIndex(index);
      }
    },
    []
  );

  const showToast = useCallback(
    (msg: string, action?: { label: string; onClick: () => void } | null) => {
      setToast(msg);
      setToastAction(action ?? null);
    },
    []
  );

  useEffect(() => {
    if (!toast) return;
    const duration = toastAction ? 5500 : 3200;
    const t = setTimeout(() => {
      setToast(null);
      setToastAction(null);
    }, duration);
    return () => clearTimeout(t);
  }, [toast, toastAction]);

  // Lightweight localStorage persistence for desktop tab file paths (never writes in browser or secondary window mode)
  const TAB_FILE_PATHS_STORAGE_KEY = 'hezpdf_desktop_tab_file_paths_v1';
  const loadPersistedTabFilePaths = useCallback((): Record<string, string> => {
    if (isSecondaryWindow) return {};
    try {
      const raw = window.localStorage.getItem(TAB_FILE_PATHS_STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
    } catch {
      return {};
    }
  }, [isSecondaryWindow]);

  const persistTabFilePath = useCallback(
    (tabId: string, filePath?: string | null) => {
      if (isSecondaryWindow || !filePath) return;
      try {
        const map = loadPersistedTabFilePaths();
        map[tabId] = filePath;
        window.localStorage.setItem(TAB_FILE_PATHS_STORAGE_KEY, JSON.stringify(map));
      } catch {
        // ignore storage errors
      }
    },
    [isSecondaryWindow, loadPersistedTabFilePaths]
  );

  const deletePersistedTabFilePath = useCallback(
    (tabId: string) => {
      if (isSecondaryWindow) return;
      try {
        const map = loadPersistedTabFilePaths();
        if (!(tabId in map)) return;
        delete map[tabId];
        if (Object.keys(map).length === 0) {
          window.localStorage.removeItem(TAB_FILE_PATHS_STORAGE_KEY);
        } else {
          window.localStorage.setItem(TAB_FILE_PATHS_STORAGE_KEY, JSON.stringify(map));
        }
      } catch {
        // ignore storage errors
      }
    },
    [isSecondaryWindow, loadPersistedTabFilePaths]
  );

  // Raw persistence helpers that bypass the isSecondaryWindow guard for Chrome-style last-window exit
  const flushWindowSessionForNextStartup = useCallback(
    async (snapshotTabs: PdfDocumentTab[], activeId: string | null) => {
      const tabsWithBytes = snapshotTabs.filter(
        (t): t is PdfDocumentTab & { pdfBytes: Uint8Array } => Boolean(t.pdfBytes)
      );
      const filePathMap: Record<string, string> = {};
      for (const tab of tabsWithBytes) {
        if (tab.filePath) {
          filePathMap[tab.id] = tab.filePath;
        }
      }
      try {
        if (Object.keys(filePathMap).length === 0) {
          window.localStorage.removeItem(TAB_FILE_PATHS_STORAGE_KEY);
        } else {
          window.localStorage.setItem(TAB_FILE_PATHS_STORAGE_KEY, JSON.stringify(filePathMap));
        }
      } catch {
        // ignore storage errors
      }
      for (const tab of tabsWithBytes) {
        await savePersistedTabBinaryRaw(
          tab.id,
          tab.originalRawPdfBytes || tab.pdfBytes,
          tab.pdfBytes
        );
        await savePersistedTabStateRaw(extractTabStateForStorage(tab));
      }
      const persistedIds = tabsWithBytes.map((t) => t.id);
      const activePersistedId =
        activeId && persistedIds.includes(activeId) ? activeId : persistedIds[0] ?? null;
      await savePersistedSessionMetaRaw(activePersistedId, persistedIds);
    },
    []
  );

  const clearPersistedSessionForBlankStartup = useCallback(async () => {
    try {
      window.localStorage.removeItem(TAB_FILE_PATHS_STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
    await savePersistedSessionMetaRaw(null, []);
  }, []);

  const markTabClean = useCallback(
    (
      tabId: string,
      snapshot?: {
        pdfBytes: Uint8Array | null;
        annotations: PdfAnnotation[];
        ocrBlocks: OcrResultBlock[];
        pageQueues: PageQueue[];
      }
    ) => {
      const bytesVal = snapshot ? snapshot.pdfBytes : pdfBytesRef.current;
      const annotsVal = snapshot ? snapshot.annotations : annotationsRef.current;
      const ocrVal = snapshot ? snapshot.ocrBlocks : ocrBlocksRef.current;
      const queuesVal = snapshot ? snapshot.pageQueues : pageQueuesRef.current;
      cleanBaselineByTabRef.current[tabId] = {
        pdfBytes: bytesVal,
        annotations: annotsVal,
        ocrBlocks: ocrVal,
        pageQueuesKey: JSON.stringify(queuesVal || []),
      };
      dirtyTabIdsRef.current = { ...dirtyTabIdsRef.current, [tabId]: false };
      setDirtyTabIds((prev) => {
        if (!prev[tabId]) return prev;
        return { ...prev, [tabId]: false };
      });
      setIngestedTabIds((prev) => {
        if (!prev[tabId]) return prev;
        return { ...prev, [tabId]: false };
      });
    },
    []
  );

  const applyRestoredAnnotationsState = useCallback((restored: PdfAnnotation[]) => {
    const cloned = restored.map(cloneAnnotationDeep);
    annotationsRef.current = cloned;
    setAnnotationsState(cloned);

    const restoredIds = new Set(cloned.map((a) => a.id));
    const nextSelected = selectedAnnotationIdsRef.current.filter((id) => restoredIds.has(id));
    selectedAnnotationIdsRef.current = nextSelected;
    setSelectedAnnotationIdsState(nextSelected);

    setRichTextSelection(null);
    setContextMenu(null);
    setFormFieldPropsAnnotId((prev) => (prev && !restoredIds.has(prev) ? null : prev));

    if (
      savedTextPopulatedAnnotIdRef.current &&
      !restoredIds.has(savedTextPopulatedAnnotIdRef.current)
    ) {
      savedTextPopulatedAnnotIdRef.current = null;
      setSavedTextSelectionResetNonce((n) => n + 1);
    }

    if (nextSelected.length === 1) {
      setActiveTab('format');
    } else if (nextSelected.length > 1) {
      setActiveTab('align');
    } else if (lockedToolRef.current === null) {
      setActiveTab((prev) => (prev === 'format' || prev === 'align' ? 'home' : prev));
    }
  }, []);

  const isPageVisibleInViewport = useCallback((pageNum: number): boolean => {
    const vp = viewportRef.current;
    const el = pageRefs.current[pageNum];
    if (!vp || !el) return false;
    const vpRect = vp.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const overlapTop = Math.max(vpRect.top, elRect.top);
    const overlapBottom = Math.min(vpRect.bottom, elRect.bottom);
    const visibleHeight = overlapBottom - overlapTop;
    const minThreshold = Math.min(40, Math.max(12, elRect.height * 0.15));
    return visibleHeight >= minThreshold;
  }, []);

  const pushStructuralUndoPoint = useCallback(
    async (params: {
      tabId: string;
      label: string;
      preBytes: Uint8Array;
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
    }): Promise<StructuralUndoPayload | null> => {
      const {
        tabId,
        label,
        preBytes,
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
      } = params;
      if (!tabId || !preBytes || preBytes.byteLength === 0) return null;

      const blobKey = makeUndoBlobKey(tabId);
      let persistFailed = false;
      await putUndoBlob(blobKey, preBytes, () => {
        persistFailed = true;
      });
      if (persistFailed) {
        showToast('Could not save undo snapshot (storage quota exceeded).');
        return null;
      }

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
      };

      if (activeDocTabIdRef.current === tabId) {
        const discardedRedoKeys = collectStructuralBlobKeys(redoStackRef.current);
        if (discardedRedoKeys.length > 0) {
          void deleteUndoBlobs(discardedRedoKeys);
        }
        const { nextStack, evictedBlobKeys } = trimUndoRedoStack(
          [...undoStackRef.current, payload],
          'oldest'
        );
        if (evictedBlobKeys.length > 0) {
          void deleteUndoBlobs(evictedBlobKeys);
        }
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
            const { nextStack, evictedBlobKeys } = trimUndoRedoStack(
              [...(t.undoStack || []), payload],
              'oldest'
            );
            if (evictedBlobKeys.length > 0) {
              void deleteUndoBlobs(evictedBlobKeys);
            }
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
    [showToast]
  );

  const rollbackStructuralUndoPoint = useCallback((tabId: string | null, blobKey: string | null) => {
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
  }, []);

  const applySingleRamStep = useCallback(
    (direction: 'undo' | 'redo'): boolean => {
      if (direction === 'undo') {
        const prevUndo = undoStackRef.current;
        if (prevUndo.length === 0) return false;
        const entry = prevUndo[prevUndo.length - 1];
        if (isStructuralUndoPayload(entry)) return false;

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
        const affectedPage = findAffectedAnnotationPage(prevAnnots, entry);
        if (affectedPage !== null && !isPageVisibleInViewport(affectedPage)) {
          jumpToPageRef.current(affectedPage, { skipHistory: true });
        }
        return true;
      } else {
        const prevRedo = redoStackRef.current;
        if (prevRedo.length === 0) return false;
        const entry = prevRedo[0];
        if (isStructuralUndoPayload(entry)) return false;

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
        const affectedPage = findAffectedAnnotationPage(prevAnnots, entry);
        if (affectedPage !== null && !isPageVisibleInViewport(affectedPage)) {
          jumpToPageRef.current(affectedPage, { skipHistory: true });
        }
        return true;
      }
    },
    [applyRestoredAnnotationsState, isPageVisibleInViewport]
  );

  const applySingleStructuralStep = useCallback(
    async (direction: 'undo' | 'redo'): Promise<boolean> => {
      const tabId = activeDocTabIdRef.current;
      const currentBytes = pdfBytesRef.current;
      if (!tabId || !currentBytes) return false;

      const isUndo = direction === 'undo';
      const sourceStack = isUndo ? undoStackRef.current : redoStackRef.current;
      if (sourceStack.length === 0) return false;
      const entry = isUndo ? sourceStack[sourceStack.length - 1] : sourceStack[0];
      if (!isStructuralUndoPayload(entry)) return false;

      setStructuralUndoStatus(isUndo ? `Undoing ${entry.label}...` : `Redoing ${entry.label}...`);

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

      let nextDoc: PDFDocumentProxy;
      try {
        nextDoc = await pageRenderCache.getOrLoadTabPdfDoc(tabId, targetBytes);
      } catch (err) {
        console.error('Failed to reload PDF during structural undo/redo:', err);
        void deleteUndoBlob(oppositeBlobKey);
        showToast(`Could not ${isUndo ? 'undo' : 'redo'} "${entry.label}".`);
        return false;
      }

      if (activeDocTabIdRef.current !== tabId) {
        void deleteUndoBlob(oppositeBlobKey);
        return false;
      }

      // Apply reversible L1/L2/L3 page render cache transform (zero rebuild for untouched pages)
      await pageRenderCache.applyStructuralCacheTransform(
        tabId,
        entry.cacheOp,
        isUndo ? 'reverse' : 'forward'
      );
      const nextRev = pageRenderCache.getTabRevision(tabId);
      clearPageDataHubRevision(tabId, nextRev);
      invalidateDocSnapTargets(tabId);
      if (
        entry.cacheOp.kind === 'delete' ||
        entry.cacheOp.kind === 'insert' ||
        entry.cacheOp.kind === 'reorder' ||
        entry.cacheOp.kind === 'rotate' ||
        viewModeRef.current === 'blueprint'
      ) {
        clearBlueprintSheetMetaCache(tabId);
      }
      getOcrGeometryEngine().clearDocCache(tabId);

      const oppositePayload: StructuralUndoPayload = {
        kind: 'structural',
        label: entry.label,
        blobKey: oppositeBlobKey,
        cacheOp: entry.cacheOp,
        annotations: annotationsRef.current.map(cloneAnnotationDeep),
        pageQueues: clonePageQueuesSnapshot(pageQueuesRef.current),
        activePageQueueId: activePageQueueIdRef.current,
        focusPage: currentPageRef.current,
        pageDimensions: { ...pageDimensionsRef.current },
        importedPageGroups: cloneImportedPageGroupsSnapshot(importedPageGroupsRef.current),
        ocrBlocks: [...ocrBlocksRef.current],
        ocrPageMeta: { ...ocrPageMetaRef.current },
        detectedLinesByPage: { ...detectedLinesByPageRef.current },
      };

      if (isUndo) {
        const nextUndo = undoStackRef.current.slice(0, -1);
        const { nextStack: nextRedo, evictedBlobKeys } = trimUndoRedoStack(
          [oppositePayload, ...redoStackRef.current],
          'newest'
        );
        if (evictedBlobKeys.length > 0) {
          void deleteUndoBlobs(evictedBlobKeys);
        }
        undoStackRef.current = nextUndo;
        redoStackRef.current = nextRedo;
        setUndoStackState(nextUndo);
        setRedoStackState(nextRedo);
      } else {
        const nextRedo = redoStackRef.current.slice(1);
        const { nextStack: nextUndo, evictedBlobKeys } = trimUndoRedoStack(
          [...undoStackRef.current, oppositePayload],
          'oldest'
        );
        if (evictedBlobKeys.length > 0) {
          void deleteUndoBlobs(evictedBlobKeys);
        }
        undoStackRef.current = nextUndo;
        redoStackRef.current = nextRedo;
        setUndoStackState(nextUndo);
        setRedoStackState(nextRedo);
      }

      // Re-fetch authoritative page viewports for deskewed/rotated pages so Undo/Redo never stretches a page
      const freshRestoredDims =
        entry.cacheOp.kind === 'deskew' || entry.cacheOp.kind === 'rotate'
          ? await readFreshPageDimensionsFromDoc(nextDoc, entry.cacheOp.pages)
          : {};

      // Commit reloaded document and restored state atomically
      const totalPages = nextDoc.numPages;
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
      setPageQueues(restoredQueues);
      const validActiveQueue =
        entry.activePageQueueId && restoredQueues.some((q) => q.id === entry.activePageQueueId)
          ? entry.activePageQueueId
          : restoredQueues[0]?.id ?? null;
      setActivePageQueueId(validActiveQueue);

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
        setOcrBlocks([...entry.ocrBlocks]);
      }
      if (entry.ocrPageMeta) {
        setOcrPageMeta({ ...entry.ocrPageMeta });
      }
      if (entry.detectedLinesByPage) {
        setDetectedLinesByPage({ ...entry.detectedLinesByPage });
      }
      setSearchMatches([]);
      setStraightenInspectionByTab((prev) =>
        prev[tabId] ? { ...prev, [tabId]: null } : prev
      );

      if (needsJump) {
        setCurrentPage(clampedFocusPage);
        setVirtualWindow({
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
        setVirtualWindow((prev) => ({
          start: Math.max(1, Math.min(prev.start, totalPages)),
          end: Math.max(1, Math.min(prev.end, totalPages)),
        }));
      }

      void savePersistedTabBinary(tabId, nextOrigBytes, targetBytes);
      // Delete consumed disk snapshot once replaced so zero orphaned files accumulate
      void deleteUndoBlob(entry.blobKey);
      return true;
    },
    [applyRestoredAnnotationsState, isPageVisibleInViewport, showToast]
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
                applySingleRamStep(job.dir);
              } else {
                const ok = await applySingleStructuralStep(job.dir);
                if (!ok) break;
              }
            }
            if (pendingUndoRedoQueueRef.current.length > 0) {
              queue.push(...pendingUndoRedoQueueRef.current.splice(0));
            }
          }
        } finally {
          pendingUndoRedoQueueRef.current = [];
          setStructuralUndoStatus(null);
          isApplyingStructuralUndoRef.current = false;
        }
      })();
    },
    [applySingleRamStep, applySingleStructuralStep]
  );

  const handleUndoSteps = useCallback(
    (steps = 1) => runUndoRedoSteps('undo', steps),
    [runUndoRedoSteps]
  );

  const handleRedoSteps = useCallback(
    (steps = 1) => runUndoRedoSteps('redo', steps),
    [runUndoRedoSteps]
  );

  const handleUndo = useCallback(() => handleUndoSteps(1), [handleUndoSteps]);
  const handleUndoRef = useRef(handleUndo);
  handleUndoRef.current = handleUndo;
  const handleRedo = useCallback(() => handleRedoSteps(1), [handleRedoSteps]);

  const undoStackForControls = useMemo<PdfAnnotation[][]>(
    () => undoStack.map((entry) => (isStructuralUndoPayload(entry) ? entry.annotations : entry)),
    [undoStack]
  );
  const redoStackForControls = useMemo<PdfAnnotation[][]>(
    () => redoStack.map((entry) => (isStructuralUndoPayload(entry) ? entry.annotations : entry)),
    [redoStack]
  );

  // Pin OFF (docked or floating): closes menu upon any outside click or Escape.
  // Docked + Pin ON & Floating + Pin ON: do not close on outside click or Escape.
  useEffect(() => {
    if (!savedTextWidget.open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (activeSavedTextPin) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (
        target.closest('[data-saved-text-widget="true"]') ||
        target.closest('[data-saved-text-trigger="true"]') ||
        savedTextModalOpen
      ) {
        return;
      }
      setSavedTextWidget((prev) => ({ ...prev, open: false }));
    };
    window.addEventListener('mousedown', onMouseDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
    };
  }, [savedTextWidget.open, activeSavedTextPin, savedTextModalOpen]);

  // Pages floating panel outside-click closing when unpinned
  useEffect(() => {
    if (!pagesPanelOpen || pagesPanelState.isPinned) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (
        target.closest('[data-pages-floating-panel="true"]') ||
        target.closest('[data-pages-panel-trigger="true"]') ||
        target.closest('[data-pages-panel-search-trigger="true"]') ||
        target.closest('[data-page-queue-widget="true"]') ||
        target.closest('[data-page-queue-trigger="true"]')
      ) {
        return;
      }
      setPagesPanelOpen(false);
    };
    window.addEventListener('mousedown', onMouseDown);
    return () => window.removeEventListener('mousedown', onMouseDown);
  }, [pagesPanelOpen, pagesPanelState.isPinned]);

  // Close Pages panel cleanly if no document is open
  useEffect(() => {
    if (!pdfBytes || docTabs.length === 0) {
      setPagesPanelOpen(false);
    }
  }, [pdfBytes, docTabs.length]);

  // Persist user preferences and snapping settings across reloads
  // (toolStyles, distanceScale, and measureSettings are persisted mode-safely inside their edit handlers
  // so tab switches and Blueprint/Default mode toggles never overwrite the other mode's saved defaults)
  useEffect(() => {
    saveNudgeStepPt(nudgeStepPt);
  }, [nudgeStepPt]);

  useEffect(() => {
    saveGlobalSnapEnabled(globalSnapEnabled);
  }, [globalSnapEnabled]);

  useEffect(() => {
    saveToolSnapSettings(toolSnapSettings);
  }, [toolSnapSettings]);

  useEffect(() => {
    saveSnapProximity(snapProximity);
  }, [snapProximity]);

  useEffect(() => {
    saveSnapOffsetSettings(snapOffsetSettings);
  }, [snapOffsetSettings]);

  useEffect(() => {
    saveToolPresets(toolPresets);
  }, [toolPresets]);

  useEffect(() => {
    saveToolActivePresets(toolActivePresets);
  }, [toolActivePresets]);

  const clearJumpExpandTimers = useCallback(() => {
    if (jumpExpandTimer1Ref.current !== null) {
      window.clearTimeout(jumpExpandTimer1Ref.current);
      jumpExpandTimer1Ref.current = null;
    }
    if (jumpExpandTimer2Ref.current !== null) {
      window.clearTimeout(jumpExpandTimer2Ref.current);
      jumpExpandTimer2Ref.current = null;
    }
    pendingJumpTargetRef.current = null;
    jumpProgrammaticScrollTopRef.current = null;
  }, []);

  const runJumpExpandStep1 = useCallback((clamped: number, totalPages: number) => {
    if (jumpExpandTimer1Ref.current !== null) {
      window.clearTimeout(jumpExpandTimer1Ref.current);
      jumpExpandTimer1Ref.current = null;
    }
    if (pendingJumpTargetRef.current !== clamped) return;
    pendingJumpTargetRef.current = null;
    const safeTotal = Math.max(1, totalPages);
    setVirtualWindow({
      start: Math.max(1, clamped - 1),
      end: Math.min(safeTotal, clamped + 1),
    });
    if (jumpExpandTimer2Ref.current !== null) {
      window.clearTimeout(jumpExpandTimer2Ref.current);
    }
    jumpExpandTimer2Ref.current = window.setTimeout(() => {
      jumpExpandTimer2Ref.current = null;
      setVirtualWindow({
        start: Math.max(1, clamped - 2),
        end: Math.min(safeTotal, clamped + 2),
      });
    }, 180);
  }, []);

  const hydrateTabToWorkspace = useCallback(
    (tab: PdfDocumentTab) => {
      isHydratingTabRef.current = true;
      pendingUndoRedoQueueRef.current = [];
      clearJumpExpandTimers();
      clearViewHistoryTimers();
      viewHistoryRestoreNonceRef.current += 1;
      isRestoringViewRef.current = false;
      syncActiveTabViewHistoryState(tab.id);
      setTabModeMenu(null);
      localPanByPageRef.current = {};
      setLocalPanByPage({});
      const savedScroll = tabScrollMapRef.current[tab.id] || {
        left: tab.scrollLeft || 0,
        top: tab.scrollTop || 0,
      };
      pendingScrollRestoreRef.current = {
        tabId: tab.id,
        scrollLeft: savedScroll.left,
        scrollTop: savedScroll.top,
      };

      const cachedDoc = tab.pdfBytes
        ? pageRenderCache.getCachedTabPdfDoc(tab.id, tab.pdfBytes)
        : null;
      if (cachedDoc) {
        const targetPage = Math.max(1, Math.min(cachedDoc.numPages, tab.currentPage || 1));
        pdfDocForBytesRef.current = tab.pdfBytes;
        setPdfDoc(cachedDoc);
        setPdfDocRevision(pageRenderCache.getTabRevision(tab.id));
        setNumPages(cachedDoc.numPages);
        setVirtualWindow({
          start: Math.max(1, targetPage - 2),
          end: Math.min(cachedDoc.numPages, targetPage + 2),
        });
      } else if (tab.numPages && tab.numPages > 0) {
        const targetPage = Math.max(1, Math.min(tab.numPages, tab.currentPage || 1));
        pdfDocForBytesRef.current = null;
        setPdfDoc(null);
        setPdfDocRevision(pageRenderCache.getTabRevision(tab.id));
        setNumPages(tab.numPages);
        setVirtualWindow({
          start: Math.max(1, targetPage - 2),
          end: Math.min(tab.numPages, targetPage + 2),
        });
      } else {
        setPdfDoc(null);
        setPdfDocRevision(pageRenderCache.getTabRevision(tab.id));
        setNumPages(0);
        setVirtualWindow({ start: 1, end: 3 });
      }
      setActiveDocTabId(tab.id);
      setFileName(tab.fileName);
      setOriginalRawPdfBytes(tab.originalRawPdfBytes);
      setPdfBytes(tab.pdfBytes);
      setAnnotations(tab.annotations || []);
      setUndoStack(tab.undoStack || []);
      setRedoStack(tab.redoStack || []);
      setOcrBlocks(tab.ocrBlocks || []);
      setOcrPageMeta(tab.ocrPageMeta || {});
      setDetectedLinesByPage(tab.detectedLinesByPage || {});
      setPageTriageByPage({});
      setPageDimensions(tab.pageDimensions || {});
      setImportedPageGroups(tab.importedPageGroups || []);
      const restoredQueues =
        tab.pageQueues && tab.pageQueues.length === 0
          ? tab.pageQueues
          : sanitizePageQueues(tab.pageQueues || []);
      setPageQueues(restoredQueues);
      const validActiveQueueId =
        tab.activePageQueueId && restoredQueues.some((q) => q.id === tab.activePageQueueId)
          ? tab.activePageQueueId
          : restoredQueues[0]?.id ?? null;
      setActivePageQueueId(validActiveQueueId);
      setPrintHistory(sanitizePrintHistory(tab.printHistory || []));
      resetAutoAddSession();
      setLastQueuedPage(null);
      setCurrentPage(tab.currentPage || 1);
      const resolvedUserOverridden = Boolean(tab.viewModeUserOverridden);
      const resolvedViewMode: DocumentViewMode = resolvedUserOverridden
        ? tab.viewMode || 'default'
        : tab.viewMode === 'blueprint' || hasBlueprintPageDimensions(tab.pageDimensions)
        ? 'blueprint'
        : 'default';
      viewModeRef.current = resolvedViewMode;
      setViewMode(resolvedViewMode);
      setViewModeUserOverridden(resolvedUserOverridden);
      const modeMeasureBundle = loadMeasureBundleForMode(resolvedViewMode);
      setToolStyles((prev) => ({
        ...prev,
        distance: modeMeasureBundle.distanceStyle,
      }));
      const nextTabScale = tab.scale || 1.15;
      scaleRef.current = nextTabScale;
      setScale(nextTabScale);
      setRenderScale(nextTabScale);
      setFitMode(tab.fitMode || 'fit-width');
      setZoomMode(tab.zoomMode || 'fit-width');
      setDistanceScale(tab.distanceScale || modeMeasureBundle.distanceScale);
      setMeasureSettings(tab.measureSettings || modeMeasureBundle.measureSettings);
      setSelectedAnnotationIds([]);
      setRichTextSelection(null);
      setSearchMatches([]);
      setSearchHasUnocrdScannedPage(false);
      setSnapSettingsOpen(false);
      setActiveDebugHighlight(null);
      setContextMenu(null);
      setPendingCursorPaste(null);
      setPendingTypewriterText(null);
      setSelectedSavedChunk(null);
      if (!tab.pdfBytes && !(tab.numPages && tab.numPages > 0) && lockedToolRef.current === null) {
        setActiveTab((prev) => (prev === 'format' || prev === 'align' ? 'home' : prev));
      }
      queueMicrotask(() => {
        isHydratingTabRef.current = false;
      });
    },
    [
      clearJumpExpandTimers,
      clearViewHistoryTimers,
      syncActiveTabViewHistoryState,
      loadMeasureBundleForMode,
      setAnnotations,
      setUndoStack,
      setRedoStack,
      setSelectedAnnotationIds,
    ]
  );

  const buildActiveTabSnapshot = useCallback(
    (tabsList: PdfDocumentTab[]): PdfDocumentTab[] => {
      const currentTabId = activeDocTabIdRef.current;
      if (!currentTabId) return tabsList;
      const vp = viewportRef.current;
      const liveScroll =
        vp && !pendingScrollRestoreRef.current
          ? { left: globalPanXRef.current, top: vp.scrollTop }
          : tabScrollMapRef.current[currentTabId] || { left: 0, top: 0 };
      tabScrollMapRef.current[currentTabId] = liveScroll;

      return tabsList.map((tab) =>
        tab.id === currentTabId
          ? tab.isLoading
            ? tab
            : {
                ...tab,
                fileName: fileName || tab.fileName,
                originalRawPdfBytes: originalRawPdfBytes || tab.originalRawPdfBytes,
                pdfBytes: pdfBytes || tab.pdfBytes,
                numPages: numPages || tab.numPages,
              annotations,
              undoStack,
              redoStack,
              ocrBlocks,
              ocrPageMeta,
              detectedLinesByPage,
              pageDimensions,
              importedPageGroups,
              pageQueues,
              activePageQueueId,
              printHistory,
              currentPage,
              scale,
              fitMode,
              zoomMode,
              scrollLeft: liveScroll.left,
              scrollTop: liveScroll.top,
              distanceScale,
              measureSettings,
              viewMode,
              viewModeUserOverridden,
              updatedAt: Date.now(),
            }
          : tab
      );
    },
    [
      fileName,
      originalRawPdfBytes,
      pdfBytes,
      numPages,
      annotations,
      undoStack,
      redoStack,
      ocrBlocks,
      ocrPageMeta,
      detectedLinesByPage,
      pageDimensions,
      importedPageGroups,
      pageQueues,
      activePageQueueId,
      printHistory,
      currentPage,
      scale,
      fitMode,
      zoomMode,
      distanceScale,
      measureSettings,
      viewMode,
      viewModeUserOverridden,
    ]
  );

  // Restore persisted IndexedDB workspace tabs on startup (skip in secondary windows or when restoreTabsOnStartup is off)
  useEffect(() => {
    if (isSecondaryWindow || !generalSettingsRef.current.restoreTabsOnStartup) {
      isRestoringWorkspaceRef.current = false;
      setIsRestoringWorkspace(false);
      if (pendingStartupOpenFilesRef.current.length > 0) {
        const queued = pendingStartupOpenFilesRef.current.splice(0);
        for (const item of queued) {
          handleDesktopOpenFileRequestRef.current(item.files, item.options);
        }
      }
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const snapshot = await loadPersistedWorkspace();
        if (cancelled) return;
        let activeTabListForSweep = docTabsRef.current;
        if (snapshot.tabs.length > 0) {
          const restoredBlueprintMeta = snapshot.blueprintSheetMetaByTab || {};
          const savedFilePaths = loadPersistedTabFilePaths();
          const normalizedTabs = snapshot.tabs.map((t) => {
            tabScrollMapRef.current[t.id] = {
              left: t.scrollLeft || 0,
              top: t.scrollTop || 0,
            };
            const restoredFilePath = t.filePath ?? savedFilePaths[t.id] ?? null;
            cleanBaselineByTabRef.current[t.id] = {
              pdfBytes: t.pdfBytes,
              annotations: t.annotations || [],
              ocrBlocks: t.ocrBlocks || [],
              pageQueuesKey: JSON.stringify(t.pageQueues || []),
            };
            const savedSheetMeta = restoredBlueprintMeta[t.id];
            if (savedSheetMeta && savedSheetMeta.length > 0) {
              hydrateBlueprintSheetMeta(t.id, pageRenderCache.getTabRevision(t.id), savedSheetMeta);
            }
            if (!t.viewModeUserOverridden && hasBlueprintPageDimensions(t.pageDimensions)) {
              return {
                ...t,
                ...(restoredFilePath ? { filePath: restoredFilePath } : {}),
                viewMode: 'blueprint' as DocumentViewMode,
              };
            }
            return restoredFilePath ? { ...t, filePath: restoredFilePath } : t;
          });
          const existingTabs = docTabsRef.current;
          const existingIds = new Set(existingTabs.map((t) => t.id));
          const existingPaths = new Set(
            existingTabs
              .map((t) => t.filePath?.trim())
              .filter((p): p is string => Boolean(p))
          );
          const restoredToAdd = normalizedTabs.filter((t) => {
            if (existingIds.has(t.id)) return false;
            const normPath = t.filePath?.trim();
            if (normPath && existingPaths.has(normPath)) return false;
            return true;
          });
          const mergedTabs =
            existingTabs.length > 0 ? [...restoredToAdd, ...existingTabs] : normalizedTabs;
          docTabsRef.current = mergedTabs;
          activeTabListForSweep = mergedTabs;
          setDocTabs(mergedTabs);
          if (!activeDocTabIdRef.current) {
            const initialActive =
              mergedTabs.find((t) => t.id === snapshot.activeTabId) || mergedTabs[0];
            if (initialActive) {
              hydrateTabToWorkspace(initialActive);
            }
          }
        }
        // Sweep orphaned structural undo blobs left behind by prior crashes or closed tabs
        void sweepStaleUndoBlobs(activeTabListForSweep.map((t) => t.id));
      } finally {
        if (!cancelled) {
          isRestoringWorkspaceRef.current = false;
          setIsRestoringWorkspace(false);
          if (pendingStartupOpenFilesRef.current.length > 0) {
            const queued = pendingStartupOpenFilesRef.current.splice(0);
            for (const item of queued) {
              handleDesktopOpenFileRequestRef.current(item.files, item.options);
            }
          }
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isSecondaryWindow, hydrateTabToWorkspace, loadPersistedTabFilePaths]);

  // Track active tab dirty/unsaved state and notify desktop wrapper bridge
  useEffect(() => {
    if (
      isRestoringWorkspace ||
      isHydratingTabRef.current ||
      !activeDocTabId ||
      backgroundHydratingTabsRef.current.has(activeDocTabId) ||
      !pdfBytes
    ) {
      return;
    }
    const pageQueuesKey = JSON.stringify(pageQueues || []);
    const baseline = cleanBaselineByTabRef.current[activeDocTabId];
    if (!baseline) {
      cleanBaselineByTabRef.current[activeDocTabId] = {
        pdfBytes,
        annotations,
        ocrBlocks,
        pageQueuesKey,
      };
      return;
    }
    const isDirty =
      baseline.pdfBytes !== pdfBytes ||
      baseline.annotations !== annotations ||
      baseline.ocrBlocks !== ocrBlocks ||
      baseline.pageQueuesKey !== pageQueuesKey;
    setDirtyTabIds((prev) => {
      if (Boolean(prev[activeDocTabId]) === isDirty) return prev;
      return { ...prev, [activeDocTabId]: isDirty };
    });
  }, [isRestoringWorkspace, activeDocTabId, pdfBytes, annotations, ocrBlocks, pageQueues]);

  useEffect(() => {
    const desktop = getDesktopBridge();
    if (!desktop?.setHasUnsavedChanges) return;
    const shouldPrompt = generalSettings.confirmCloseUnsavedTabs !== false;
    const hasAnyDirty = shouldPrompt && Object.values(dirtyTabIds).some(Boolean);
    desktop.setHasUnsavedChanges(hasAnyDirty);
  }, [dirtyTabIds, generalSettings.confirmCloseUnsavedTabs]);

  const finalizeDesktopWindowClose = async (hintIsLastWindow?: boolean) => {
    try {
      if (isTauriRuntime() && getAppUpdateState().status === 'ready') {
        const lastWindow = await isLastTauriWindow(hintIsLastWindow);
        if (lastWindow) {
          await installStagedUpdateOnExit();
        }
      }
    } catch {
      // Never block window closing if silent update installation fails
    }
    await getDesktopBridge()?.forceCloseWindow?.();
  };

  const handleWindowCloseRequestedRef = useRef<(info?: { isLastWindow?: boolean }) => void>(
    () => {}
  );
  handleWindowCloseRequestedRef.current = (info?: { isLastWindow?: boolean }) => {
    if (isPrintModalVisibleOnActiveTabRef.current) {
      return;
    }
    void (async () => {
      const isLastWindow = Boolean(info?.isLastWindow);
      const snapshotTabs = buildActiveTabSnapshot(docTabsRef.current);

      // Case 1: Closing the last window with "Restore open tabs on startup" ON -> silently save session and close
      if (isLastWindow && generalSettingsRef.current.restoreTabsOnStartup) {
        try {
          await flushWindowSessionForNextStartup(snapshotTabs, activeDocTabIdRef.current);
        } catch (err) {
          console.error('Failed to flush last-window session before close:', err);
        }
        await finalizeDesktopWindowClose(isLastWindow);
        return;
      }

      // Case 2: Non-last window OR "Restore open tabs on startup" OFF -> check for dirty tabs
      const shouldPromptUnsaved = generalSettingsRef.current.confirmCloseUnsavedTabs !== false;
      const dirtyTabs = shouldPromptUnsaved
        ? snapshotTabs.filter((t) => Boolean(dirtyTabIdsRef.current[t.id]) && Boolean(t.pdfBytes))
        : [];
      if (dirtyTabs.length === 0) {
        if (isLastWindow && !generalSettingsRef.current.restoreTabsOnStartup) {
          try {
            await clearPersistedSessionForBlankStartup();
          } catch (err) {
            console.error('Failed to clear persisted session before close:', err);
          }
        }
        await finalizeDesktopWindowClose(isLastWindow);
        return;
      }

      setPendingCloseAction({
        kind: 'window',
        isLastWindow,
        dirtyTabIds: dirtyTabs.map((t) => t.id),
      });
    })();
  };

  // Intercept desktop window close requests (Chrome-style last-window session persistence + dirty save guard)
  useEffect(() => {
    const desktop = getDesktopBridge();
    if (!desktop?.onCloseRequested) return;
    const unsubscribe = desktop.onCloseRequested((info) => {
      handleWindowCloseRequestedRef.current(info);
    });
    return () => {
      if (typeof unsubscribe === 'function') {
        unsubscribe();
      }
    };
  }, []);

  // Idle-gated silent background auto-update check in Tauri (60s initial delay + 60s retry while busy, runs once per session)
  useEffect(() => {
    if (!isTauriRuntime()) return;
    void refreshCurrentAppVersion();

    const IDLE_UPDATE_CHECK_INTERVAL_MS = 60_000;
    let timerId: number | null = null;
    let cancelled = false;
    let hasTriggeredUpdateCheck = false;

    const isHezPdfIdleForUpdateCheck = (): boolean => {
      if (isBusyRef.current) return false;
      if (docTabsRef.current.some((t) => Boolean(t.isLoading))) return false;
      if (
        Object.values(bgSanitizeProgressByTabRef.current).some(
          (entry) => entry?.status === 'running'
        )
      ) {
        return false;
      }
      if (Object.keys(ocrJobsByTabRef.current).length > 0) return false;
      if (Object.keys(deskewJobsByTabRef.current).length > 0) return false;
      const activeTabId = activeDocTabIdRef.current;
      if (activeTabId) {
        const cacheProgress = pageRenderCache.getProgress(activeTabId);
        if (cacheProgress.isRunning || cacheProgress.stage !== 'idle') {
          return false;
        }
      }
      return true;
    };

    const scheduleIdleUpdateCheck = (delayMs: number) => {
      if (cancelled || hasTriggeredUpdateCheck) return;
      timerId = window.setTimeout(() => {
        timerId = null;
        if (cancelled || hasTriggeredUpdateCheck) return;
        if (generalSettingsRef.current.autoInstallUpdatesSilently === false) {
          return;
        }
        if (!isHezPdfIdleForUpdateCheck()) {
          scheduleIdleUpdateCheck(IDLE_UPDATE_CHECK_INTERVAL_MS);
          return;
        }
        hasTriggeredUpdateCheck = true;
        void checkAndStageUpdateSilently({ manual: false });
      }, delayMs);
    };

    scheduleIdleUpdateCheck(IDLE_UPDATE_CHECK_INTERVAL_MS);

    return () => {
      cancelled = true;
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
    };
  }, []);

  // Synchronize active document state edits back into docTabs and debounce-persist to IndexedDB
  useEffect(() => {
    if (isRestoringWorkspace || isHydratingTabRef.current || !activeDocTabId || !pdfBytes) {
      return;
    }
    const existingTab = docTabsRef.current.find((t) => t.id === activeDocTabId);
    const scrollEntry = tabScrollMapRef.current[activeDocTabId] || { left: 0, top: 0 };
    const updatedTab: PdfDocumentTab = {
      id: activeDocTabId,
      fileName,
      filePath: existingTab?.filePath ?? null,
      originalRawPdfBytes: originalRawPdfBytes || pdfBytes,
      pdfBytes,
      annotations,
      undoStack,
      redoStack,
      ocrBlocks,
      ocrPageMeta,
      detectedLinesByPage,
      pageDimensions,
      importedPageGroups,
      pageQueues,
      activePageQueueId,
      printHistory,
      currentPage,
      scale,
      fitMode,
      zoomMode,
      scrollLeft: scrollEntry.left,
      scrollTop: scrollEntry.top,
      distanceScale,
      measureSettings,
      hasEmbeddedHez: existingTab?.hasEmbeddedHez,
      hasHezDistanceScale: existingTab?.hasHezDistanceScale,
      viewMode,
      viewModeUserOverridden,
      createdAt: existingTab?.createdAt || Date.now(),
      updatedAt: Date.now(),
    };

    const tabHeaderOrBytesChanged =
      !existingTab ||
      existingTab.fileName !== fileName ||
      existingTab.pdfBytes !== pdfBytes ||
      existingTab.viewMode !== viewMode ||
      Boolean(existingTab.viewModeUserOverridden) !== viewModeUserOverridden;

    if (tabHeaderOrBytesChanged) {
      setDocTabs((prev) =>
        prev.map((t) => (t.id === activeDocTabId ? updatedTab : t))
      );
    }

    const timer = window.setTimeout(() => {
      if (!tabHeaderOrBytesChanged) {
        const latestScroll = tabScrollMapRef.current[activeDocTabId] || scrollEntry;
        const finalTab: PdfDocumentTab = {
          ...updatedTab,
          scrollLeft: latestScroll.left,
          scrollTop: latestScroll.top,
          updatedAt: Date.now(),
        };
        setDocTabs((prev) =>
          prev.map((t) => (t.id === activeDocTabId ? finalTab : t))
        );
        savePersistedTabState(extractTabStateForStorage(finalTab));
      } else {
        savePersistedTabState(extractTabStateForStorage(updatedTab));
      }
    }, 220);
    return () => window.clearTimeout(timer);
  }, [
    isRestoringWorkspace,
    activeDocTabId,
    fileName,
    originalRawPdfBytes,
    pdfBytes,
    annotations,
    undoStack,
    redoStack,
    ocrBlocks,
    ocrPageMeta,
    detectedLinesByPage,
    pageDimensions,
    importedPageGroups,
    pageQueues,
    activePageQueueId,
    printHistory,
    currentPage,
    scale,
    fitMode,
    zoomMode,
    distanceScale,
    measureSettings,
    viewMode,
    viewModeUserOverridden,
  ]);

  // Auto-detect Blueprint Mode for large-format sheets (> 9" x 14.5" / 648pt x 1044pt) unless user overrode mode
  useEffect(() => {
    if (!activeDocTabId || isHydratingTabRef.current || viewModeUserOverridden) return;
    if (viewMode === 'blueprint') return;
    if (hasBlueprintPageDimensions(pageDimensions)) {
      const existingTab = docTabsRef.current.find((t) => t.id === activeDocTabId);
      const bpBundle = loadMeasureBundleForMode('blueprint');
      const nextDistScale =
        existingTab?.hasHezDistanceScale && existingTab.distanceScale
          ? existingTab.distanceScale
          : bpBundle.distanceScale;
      const nextMeasure = bpBundle.measureSettings;

      viewModeRef.current = 'blueprint';
      setViewMode('blueprint');
      setDistanceScale(nextDistScale);
      setMeasureSettings(nextMeasure);
      setToolStyles((prev) => ({
        ...prev,
        distance: bpBundle.distanceStyle,
      }));
      setDocTabs((prev) =>
        prev.map((t) =>
          t.id === activeDocTabId && !t.viewModeUserOverridden
            ? {
                ...t,
                viewMode: 'blueprint',
                distanceScale: nextDistScale,
                measureSettings: nextMeasure,
              }
            : t
        )
      );
    }
  }, [activeDocTabId, pageDimensions, viewMode, viewModeUserOverridden, loadMeasureBundleForMode]);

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
  }, [tabModeMenu]);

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
  }, [tabContextMenu]);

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
  }, []);

  const handleSelectTabViewMode = useCallback(
    (nextMode: DocumentViewMode) => {
      const targetTabId = activeDocTabIdRef.current;
      setTabModeMenu(null);
      if (!targetTabId) return;
      const modeChanged = nextMode !== viewModeRef.current;
      viewModeRef.current = nextMode;
      setViewMode(nextMode);
      setViewModeUserOverridden(true);

      if (modeChanged) {
        const existingTab = docTabsRef.current.find((t) => t.id === targetTabId);
        const modeBundle = loadMeasureBundleForMode(nextMode);
        const nextDistScale =
          nextMode === 'blueprint' && existingTab?.hasHezDistanceScale && existingTab.distanceScale
            ? existingTab.distanceScale
            : modeBundle.distanceScale;
        const nextMeasure = modeBundle.measureSettings;

        setDistanceScale(nextDistScale);
        setMeasureSettings(nextMeasure);
        setToolStyles((prev) => ({
          ...prev,
          distance: modeBundle.distanceStyle,
        }));
        setDocTabs((prev) =>
          prev.map((t) =>
            t.id === targetTabId
              ? {
                  ...t,
                  viewMode: nextMode,
                  viewModeUserOverridden: true,
                  distanceScale: nextDistScale,
                  measureSettings: nextMeasure,
                }
              : t
          )
        );
      } else {
        setDocTabs((prev) =>
          prev.map((t) =>
            t.id === targetTabId
              ? { ...t, viewMode: nextMode, viewModeUserOverridden: true }
              : t
          )
        );
      }
      showToast(
        nextMode === 'blueprint'
          ? 'Switched to Blueprint Mode'
          : 'Switched to Default Mode'
      );
    },
    [loadMeasureBundleForMode, showToast]
  );

  // Flush active tab scroll/state before browser unload or refresh
  useEffect(() => {
    const flushActiveTab = () => {
      if (!generalSettingsRef.current.restoreTabsOnStartup) return;
      const currentTabId = activeDocTabIdRef.current;
      if (!currentTabId) return;
      const existing = docTabsRef.current.find((t) => t.id === currentTabId);
      if (!existing) return;
      if (existing.pdfBytes) {
        const vp = viewportRef.current;
        const liveScroll =
          vp && !pendingScrollRestoreRef.current
            ? { left: globalPanXRef.current, top: vp.scrollTop }
            : tabScrollMapRef.current[currentTabId] || {
                left: existing.scrollLeft || 0,
                top: existing.scrollTop || 0,
              };
        void savePersistedTabState(
          extractTabStateForStorage({
            ...existing,
            scrollLeft: liveScroll.left,
            scrollTop: liveScroll.top,
            updatedAt: Date.now(),
          })
        );
      }
      const persistedIds = docTabsRef.current
        .filter((t) => Boolean(t.pdfBytes))
        .map((t) => t.id);
      const persistedActiveId = existing.pdfBytes ? currentTabId : persistedIds[0] ?? null;
      void savePersistedSessionMeta(persistedActiveId, persistedIds);
    };

    window.addEventListener('pagehide', flushActiveTab);
    window.addEventListener('beforeunload', flushActiveTab);
    return () => {
      window.removeEventListener('pagehide', flushActiveTab);
      window.removeEventListener('beforeunload', flushActiveTab);
    };
  }, []);

  // Parse pdfBytes into PDF.js document proxy via live multi-tab cache (instant tab switching)
  useEffect(() => {
    if (!pdfBytes || !activeDocTabId) {
      pdfDocForBytesRef.current = null;
      setPdfDoc(null);
      const activeTab = docTabsRef.current.find((t) => t.id === activeDocTabId);
      if (!activeTab?.numPages) {
        setNumPages(0);
      }
      return;
    }
    if (pdfBytes === silentSanitizedBytesRef.current && pdfDocRef.current) {
      silentSanitizedBytesRef.current = null;
      pdfDocForBytesRef.current = pdfBytes;
      pageRenderCache.updateTabBytesRefSilently(activeDocTabId, pdfBytes);
      return;
    }

    const tabIdAtStart = activeDocTabId;
    const targetBytes = pdfBytes;
    const alreadyCached = pageRenderCache.getCachedTabPdfDoc(tabIdAtStart, targetBytes);
    if (alreadyCached) {
      pdfDocForBytesRef.current = targetBytes;
      if (pdfDocRef.current !== alreadyCached) {
        setPdfDoc(alreadyCached);
      }
      setPdfDocRevision(pageRenderCache.getTabRevision(tabIdAtStart));
      setNumPages(alreadyCached.numPages);
      const clampedPage = Math.min(Math.max(1, currentPageRef.current), alreadyCached.numPages);
      setCurrentPage(clampedPage);
      setVirtualWindow((prev) => {
        const nextStart = Math.max(1, clampedPage - 2);
        const nextEnd = Math.min(alreadyCached.numPages, clampedPage + 2);
        if (prev.start >= 1 && prev.end <= alreadyCached.numPages && prev.start <= clampedPage && prev.end >= clampedPage) {
          return prev;
        }
        return { start: nextStart, end: nextEnd };
      });
      setImportedPageGroups((prev) =>
        normalizeImportedPageGroups(prev, alreadyCached.numPages, fileNameRef.current || 'Document.pdf')
      );
      return;
    }

    let cancelled = false;

    async function loadDoc() {
      try {
        const pdfJsLoadStart = performance.now();
        const doc = await pageRenderCache.getOrLoadTabPdfDoc(tabIdAtStart, targetBytes);
        pageRenderCache.recordPdfJsLoadComplete(tabIdAtStart, performance.now() - pdfJsLoadStart);
        if (cancelled || activeDocTabIdRef.current !== tabIdAtStart) {
          return;
        }
        pdfDocForBytesRef.current = targetBytes;
        setPdfDoc(doc);
        setPdfDocRevision(pageRenderCache.getTabRevision(tabIdAtStart));
        setNumPages(doc.numPages);
        const clampedPage = Math.min(Math.max(1, currentPageRef.current), doc.numPages);
        setCurrentPage(clampedPage);
        setVirtualWindow({
          start: Math.max(1, clampedPage - 2),
          end: Math.min(doc.numPages, clampedPage + 2),
        });
        setImportedPageGroups((prev) =>
          normalizeImportedPageGroups(prev, doc.numPages, fileNameRef.current || 'Document.pdf')
        );
      } catch (err) {
        if (!cancelled) {
          console.error('Failed to load PDF:', err);
          showToast('Unable to parse PDF file.');
        }
      }
    }

    void loadDoc();
    return () => {
      cancelled = true;
    };
  }, [pdfBytes, activeDocTabId, showToast]);

  // Register active tab with multi-process C++ PDFium backend whenever it opens or its revision changes
  useEffect(() => {
    if (!activeDocTabId || !pdfBytes || pdfBytes.byteLength === 0) return;
    if (!renderEngineStatus?.pdfiumAvailable && !pageRenderCache.isPdfiumAvailable()) return;
    const activeTabObj = docTabsRef.current.find((t) => t.id === activeDocTabId);
    const isHezTab = Boolean(activeTabObj?.hasEmbeddedHez);
    const diskEntry = diskSyncedBytesByTabRef.current[activeDocTabId];
    const effectiveRev = Math.max(pdfDocRevision, pageRenderCache.getTabRevision(activeDocTabId));
    const effectivePath =
      diskEntry && diskEntry.isCleanHezPath && diskEntry.bytes === pdfBytes
        ? diskEntry.filePath
        : isHezTab
        ? null
        : activeTabObj?.filePath ?? null;
    registerTabWithPdfium(
      activeDocTabId,
      effectiveRev,
      pdfBytes,
      effectivePath,
      isHezTab
    );
  }, [
    activeDocTabId,
    pdfDocRevision,
    pdfBytes,
    renderEngineStatus?.pdfiumAvailable,
    registerTabWithPdfium,
  ]);

  // Ephemeral Worker 2 Universal Page Data Hub pass: indexes text & viewports for all pages
  // in parallel with Worker 1 (never pausing L2 WebP snapshots) and destroys Worker 2 on completion.
  useEffect(() => {
    if (!pdfDoc || !pdfBytes || !activeDocTabId) return;
    if (pdfDocForBytesRef.current !== pdfBytes) return;
    const totalPages = pdfDoc.numPages;
    if (totalPages <= 0) return;

    const tabId = activeDocTabId;
    const revision = pdfDocRevision;
    clearPageDataHubRevision(tabId, revision);

    let disposed = false;
    const syncPageDimensionsFromHub = (pageNumbers: number[]) => {
      if (disposed || pageNumbers.length === 0) return;
      const updates: Record<number, PageDimension> = {};
      let hasUpdates = false;
      for (let i = 0; i < pageNumbers.length; i++) {
        const p = pageNumbers[i];
        const data = getPageUniversalData(tabId, revision, p);
        if (!data || data.width <= 0 || data.height <= 0) continue;
        updates[p] = {
          pageNumber: p,
          width: data.width,
          height: data.height,
          rotation: data.rotation || 0,
        };
        hasUpdates = true;
      }
      if (!hasUpdates) return;
      setPageDimensions((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const [kStr, dim] of Object.entries(updates)) {
          const p = Number(kStr);
          const existing = prev[p];
          if (
            !existing ||
            Math.abs(existing.width - dim.width) > 1.5 ||
            Math.abs(existing.height - dim.height) > 1.5 ||
            existing.rotation !== dim.rotation
          ) {
            next[p] = dim;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    };

    const fallbackAbortController = new AbortController();
    const isPageProtected = (pageNum: number) => {
      const win = virtualWindowRef.current;
      return win ? pageNum >= win.start && pageNum <= win.end : pageNum === currentPageRef.current;
    };

    const stopIndexPass = startUniversalIndexPass({
      tabId,
      revision,
      pdfBytes,
      numPages: totalPages,
      onBatchReady: (batchPageNumbers) => {
        syncPageDimensionsFromHub(batchPageNumbers);
        if (viewModeRef.current === 'blueprint') {
          extractBlueprintSheetMetaFromHub(tabId, revision, batchPageNumbers);
        }
      },
      onComplete: () => {
        if (disposed || fallbackAbortController.signal.aborted) return;
        universalIndexCompletedKeyRef.current = `${tabId}:${revision}`;
        const allPages: number[] = [];
        for (let p = 1; p <= totalPages; p++) {
          allPages.push(p);
        }
        syncPageDimensionsFromHub(allPages);
        if (viewModeRef.current === 'blueprint') {
          extractBlueprintSheetMetaFromHub(tabId, revision, undefined, { forceRefine: true });
          void runNeighborGuidedTitleBlockOcr({
            pdfDoc,
            tabId,
            revision,
            numPages: totalPages,
            signal: fallbackAbortController.signal,
            isPageProtected,
          });
        }
      },
    });

    return () => {
      disposed = true;
      fallbackAbortController.abort();
      stopIndexPass();
    };
  }, [pdfDoc, pdfBytes, activeDocTabId, pdfDocRevision]);

  // Blueprint Mode: immediate outline + page labels + 1-2 sample-page sidebar detection & debounced IndexedDB persistence
  useEffect(() => {
    if (viewMode !== 'blueprint' || !pdfDoc || !activeDocTabId) return;
    const totalPages = pdfDoc.numPages;
    if (totalPages <= 0) return;

    const tabId = activeDocTabId;
    const revision = pdfDocRevision;
    const controller = new AbortController();
    const isPageProtected = (pageNum: number) => {
      const win = virtualWindowRef.current;
      return win ? pageNum >= win.start && pageNum <= win.end : pageNum === currentPageRef.current;
    };

    // Immediately extract from any pages already indexed in the hub (e.g. if user switched into Blueprint Mode)
    extractBlueprintSheetMetaFromHub(tabId, revision, undefined, { forceRefine: true });

    void loadBlueprintOutlineAndSampleSidebar({
      pdfDoc,
      tabId,
      revision,
      numPages: totalPages,
      signal: controller.signal,
      isPageProtected,
    }).then((updated) => {
      if (controller.signal.aborted) return;
      if (updated) {
        extractBlueprintSheetMetaFromHub(tabId, revision, undefined, { forceRefine: false });
      }
      // If Worker 2 already completed before user entered Blueprint Mode, run Tier 2/3 fallback now
      if (universalIndexCompletedKeyRef.current === `${tabId}:${revision}`) {
        extractBlueprintSheetMetaFromHub(tabId, revision, undefined, { forceRefine: true });
        void runNeighborGuidedTitleBlockOcr({
          pdfDoc,
          tabId,
          revision,
          numPages: totalPages,
          signal: controller.signal,
          isPageProtected,
        });
      }
    });

    let persistTimer: number | null = null;
    const unsubMeta = subscribeBlueprintSheetMeta(tabId, revision, () => {
      if (persistTimer !== null) {
        window.clearTimeout(persistTimer);
      }
      persistTimer = window.setTimeout(() => {
        persistTimer = null;
        if (controller.signal.aborted) return;
        const targetTab = docTabsRef.current.find((t) => t.id === tabId);
        if (targetTab && targetTab.pdfBytes) {
          void savePersistedTabState(extractTabStateForStorage(targetTab));
        }
      }, 450);
    });

    return () => {
      controller.abort();
      unsubMeta();
      if (persistTimer !== null) {
        window.clearTimeout(persistTimer);
      }
    };
  }, [viewMode, pdfDoc, activeDocTabId, pdfDocRevision]);

  // Keep floating Export Individual PDFs widget synced live if background OCR finishes while it is open
  useEffect(() => {
    if (!exportIndividualModalState.open || !activeDocTabId) return;
    return subscribeBlueprintSheetMeta(activeDocTabId, pdfDocRevision, () => {
      setExportSheetMetaVersion((v) => v + 1);
    });
  }, [exportIndividualModalState.open, activeDocTabId, pdfDocRevision]);

  const exportIndividualSheetMetaMap = useMemo(() => {
    void exportSheetMetaVersion;
    if (!exportIndividualModalState.open) return null;
    return new Map(getCachedBlueprintSheetMeta(activeDocTabId || 'default', pdfDocRevision));
  }, [exportIndividualModalState.open, activeDocTabId, pdfDocRevision, exportSheetMetaVersion]);

  // Fast Page 1 dimension probe (only if pageDimensions[1] is missing) so initial Fit Width
  // computes immediately without flooding Worker 1; remaining page dimensions stream from Worker 2's pageDataHub.
  useEffect(() => {
    if (!pdfDoc || !activeDocTabId) return;
    if (pdfDoc.numPages <= 0) return;
    const existingP1 = pageDimensionsRef.current[1];
    if (existingP1 && existingP1.width > 0 && existingP1.height > 0) return;

    let cancelled = false;
    async function probePageOneDimension() {
      try {
        const p1 = await pdfDoc!.getPage(1);
        if (cancelled) return;
        const vp1 = p1.getViewport({ scale: 1 });
        const dim1: PageDimension = {
          pageNumber: 1,
          width: vp1.width,
          height: vp1.height,
          rotation: p1.rotate || 0,
        };
        setPageDimensions((prev) => {
          const existing = prev[1];
          if (
            existing &&
            !(
              Math.abs(existing.width - dim1.width) > 1.5 ||
              Math.abs(existing.height - dim1.height) > 1.5 ||
              existing.rotation !== dim1.rotation
            )
          ) {
            return prev;
          }
          return { ...prev, 1: dim1 };
        });
      } catch {
        // ignore probe cancellation
      }
    }

    void probePageOneDimension();
    return () => {
      cancelled = true;
    };
  }, [pdfDoc, activeDocTabId, pdfDocRevision]);

  const scheduleNeighborScalePromotion = useCallback((targetScale: number, delayMs: number) => {
    if (neighborPromoteTimerRef.current !== null) {
      window.clearTimeout(neighborPromoteTimerRef.current);
    }
    neighborPromoteTimerRef.current = window.setTimeout(() => {
      neighborPromoteTimerRef.current = null;
      if (Math.abs(scaleRef.current - targetScale) <= 0.005) {
        setNeighborRenderScale((prev) =>
          Math.abs(prev - targetScale) < 0.001 ? prev : targetScale
        );
      }
    }, delayMs);
  }, []);

  const handlePrimaryPageRenderComplete = useCallback(
    (pageNumber: number, completedScale: number) => {
      if (pendingJumpTargetRef.current === pageNumber) {
        runJumpExpandStep1(pageNumber, numPagesRef.current);
      }
      const activeTabId = activeDocTabIdRef.current;
      if (activeTabId) {
        pageRenderCache.recordFirstPagePaint(activeTabId);
      }
      if (
        pageNumber === 1 &&
        activeTabId &&
        pendingDigitalAutoRotateTabsRef.current.has(activeTabId) &&
        !digitalAutoRotateTriggeredTabsRef.current.has(activeTabId)
      ) {
        pendingDigitalAutoRotateTabsRef.current.delete(activeTabId);
        digitalAutoRotateTriggeredTabsRef.current.add(activeTabId);
        runDigitalAutoRotateForTabRef.current(activeTabId);
      }
      if (pageNumber !== currentPageRef.current) return;
      if (Math.abs(completedScale - scaleRef.current) > 0.005) return;
      if (neighborFallbackTimerRef.current !== null) {
        window.clearTimeout(neighborFallbackTimerRef.current);
        neighborFallbackTimerRef.current = null;
      }
      scheduleNeighborScalePromotion(completedScale, completedScale > 1.5 ? 420 : 120);
    },
    [runJumpExpandStep1, scheduleNeighborScalePromotion]
  );

  // Separate adaptive wheel zoom (35ms on fast pages, 120-150ms on heavy pages) from discrete zoom buttons/presets (0ms)
  useEffect(() => {
    if (neighborPromoteTimerRef.current !== null) {
      window.clearTimeout(neighborPromoteTimerRef.current);
      neighborPromoteTimerRef.current = null;
    }
    if (neighborFallbackTimerRef.current !== null) {
      window.clearTimeout(neighborFallbackTimerRef.current);
      neighborFallbackTimerRef.current = null;
    }
    const fromWheel = isWheelZoomRef.current;
    isWheelZoomRef.current = false;
    if (!fromWheel) {
      setRenderScale(scale);
      return;
    }
    const debounceMs = pageRenderCache.getAdaptiveWheelZoomDebounceMs(
      activeDocTabIdRef.current,
      currentPageRef.current
    );
    const timer = window.setTimeout(() => {
      setRenderScale(scale);
    }, debounceMs);
    return () => window.clearTimeout(timer);
  }, [scale]);

  // Gate ±2 neighbor page re-renders behind primary page completion when zoomed in (renderScale > 1.5)
  useEffect(() => {
    if (neighborFallbackTimerRef.current !== null) {
      window.clearTimeout(neighborFallbackTimerRef.current);
      neighborFallbackTimerRef.current = null;
    }
    if (renderScale <= 1.5) {
      scheduleNeighborScalePromotion(renderScale, 150);
    } else {
      neighborFallbackTimerRef.current = window.setTimeout(() => {
        neighborFallbackTimerRef.current = null;
        scheduleNeighborScalePromotion(renderScale, 250);
      }, 900);
    }
    return () => {
      if (neighborFallbackTimerRef.current !== null) {
        window.clearTimeout(neighborFallbackTimerRef.current);
        neighborFallbackTimerRef.current = null;
      }
    };
  }, [renderScale, currentPage, activeDocTabId, scheduleNeighborScalePromotion]);

  useEffect(() => {
    return () => {
      if (neighborPromoteTimerRef.current !== null) {
        window.clearTimeout(neighborPromoteTimerRef.current);
      }
      if (neighborFallbackTimerRef.current !== null) {
        window.clearTimeout(neighborFallbackTimerRef.current);
      }
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
      }
      if (panRafRef.current !== null) {
        cancelAnimationFrame(panRafRef.current);
        panRafRef.current = null;
      }
      clearJumpExpandTimers();
    };
  }, [clearJumpExpandTimers]);

  // Pre-group per-page slices so PdfPageCanvas props stay referentially stable across scroll/pan
  const emptyAnnotationsRef = useRef<PdfAnnotation[]>([]);
  const emptySearchMatchesRef = useRef<SearchMatch[]>([]);
  const emptyOcrBlocksRef = useRef<OcrResultBlock[]>([]);

  const annotationsByPage = useMemo(() => {
    const map: Record<number, PdfAnnotation[]> = {};
    for (let i = 0; i < annotations.length; i++) {
      const a = annotations[i];
      let list = map[a.pageNumber];
      if (!list) {
        list = [];
        map[a.pageNumber] = list;
      }
      list.push(a);
    }
    return map;
  }, [annotations]);

  const searchMatchesByPage = useMemo(() => {
    const map: Record<number, SearchMatch[]> = {};
    for (let i = 0; i < searchMatches.length; i++) {
      const m = searchMatches[i];
      let list = map[m.pageNumber];
      if (!list) {
        list = [];
        map[m.pageNumber] = list;
      }
      list.push(m);
    }
    return map;
  }, [searchMatches]);

  const ocrBlocksByPage = useMemo(() => {
    const map: Record<number, OcrResultBlock[]> = {};
    for (let i = 0; i < ocrBlocks.length; i++) {
      const b = ocrBlocks[i];
      let list = map[b.pageNumber];
      if (!list) {
        list = [];
        map[b.pageNumber] = list;
      }
      list.push(b);
    }
    return map;
  }, [ocrBlocks]);

  // Global UI interaction priority: pause background page caching for 1200ms on any click or keystroke
  useEffect(() => {
    const handleGlobalUiInteraction = () => {
      pageRenderCache.notifyUserActivity(1200);
    };
    window.addEventListener('pointerdown', handleGlobalUiInteraction, {
      capture: true,
      passive: true,
    });
    window.addEventListener('keydown', handleGlobalUiInteraction, {
      capture: true,
      passive: true,
    });
    return () => {
      window.removeEventListener('pointerdown', handleGlobalUiInteraction, { capture: true });
      window.removeEventListener('keydown', handleGlobalUiInteraction, { capture: true });
    };
  }, []);

  // Drive progressive 3-tier background page pre-rendering (L2 previews -> L1 RAM budget)
  useEffect(() => {
    if (!activeDocTabId || !pdfDoc || numPages <= 0) {
      pageRenderCache.configureBackgroundPrerender(null);
      return;
    }
    const paused = Boolean(
      userCachePaused ||
        deskewJobsByTab[activeDocTabId] ||
        ocrJobsByTab[activeDocTabId] ||
        autoScanRunningByTab[activeDocTabId]
    );
    const protectedPages: number[] = [];
    const winStart = Math.max(1, virtualWindow.start);
    const winEnd = Math.min(numPages, virtualWindow.end);
    for (let p = winStart; p <= winEnd; p++) {
      protectedPages.push(p);
    }
    pageRenderCache.configureBackgroundPrerender({
      tabId: activeDocTabId,
      revision: pdfDocRevision,
      pdfDoc,
      numPages,
      currentPage,
      activeScale: renderScale,
      paused,
      isBlueprintMode: viewMode === 'blueprint',
      protectedPages,
      pageDimensions,
    });
  }, [
    activeDocTabId,
    pdfDoc,
    pdfDocRevision,
    numPages,
    currentPage,
    renderScale,
    viewMode,
    virtualWindow.start,
    virtualWindow.end,
    userCachePaused,
    deskewJobsByTab,
    ocrJobsByTab,
    autoScanRunningByTab,
    pageDimensions,
  ]);

  useEffect(() => {
    return () => {
      pageRenderCache.configureBackgroundPrerender(null);
    };
  }, []);

  // Track page dimensions reported by PdfPageCanvas
  const handlePageDimensions = useCallback(
    (pageNumber: number, width: number, height: number, rotation: number) => {
      setPageDimensions((prev) => {
        const existing = prev[pageNumber];
        const next: PageDimension = { pageNumber, width, height, rotation };
        if (
          existing &&
          !(
            Math.abs(existing.width - next.width) > 1.5 ||
            Math.abs(existing.height - next.height) > 1.5 ||
            existing.rotation !== next.rotation
          )
        ) {
          return prev;
        }
        return { ...prev, [pageNumber]: next };
      });
    },
    []
  );

  // Capture the page and relative coordinates at the viewport center before programmatic zoom changes
  const captureViewportCenterZoomAnchor = useCallback((nextScale: number, force = false) => {
    if (pendingScrollRestoreRef.current) return;
    const vp = viewportRef.current;
    if (!vp) return;
    const oldScale = scaleRef.current;
    if (!force && Math.abs(nextScale - oldScale) < 0.0005) return;

    if (scrollRafRef.current !== null) {
      cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = null;
    }
    programmaticZoomSettleRef.current = performance.now() + 120;

    const vpRect = vp.getBoundingClientRect();
    const centerXInVp = vp.clientWidth / 2;
    const centerYInVp = vp.clientHeight / 2;
    const centerClientX = vpRect.left + centerXInVp;
    const centerClientY = vpRect.top + centerYInVp;

    const safeOldScale = Math.max(0.01, oldScale);
    const pointY = (centerYInVp + vp.scrollTop) / safeOldScale;
    const fallbackScrollLeft = (globalPanXRef.current / safeOldScale) * nextScale;
    const fallbackScrollTop = Math.max(0, pointY * nextScale - centerYInVp);

    let targetPage = -1;
    let bestDist = Infinity;
    for (const [pStr, el] of Object.entries(pageRefs.current)) {
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (centerClientY >= r.top && centerClientY <= r.bottom) {
        targetPage = Number(pStr);
        bestDist = 0;
        break;
      }
      const dist = centerClientY < r.top ? r.top - centerClientY : centerClientY - r.bottom;
      if (dist < bestDist) {
        bestDist = dist;
        targetPage = Number(pStr);
      }
    }

    const targetEl = targetPage > 0 ? pageRefs.current[targetPage] : null;
    if (targetEl) {
      const pRect = targetEl.getBoundingClientRect();
      pendingZoomAnchorRef.current = {
        pageNum: targetPage,
        relX: (centerClientX - pRect.left) / Math.max(1, pRect.width),
        relY: (centerClientY - pRect.top) / Math.max(1, pRect.height),
        mouseXInVp: centerXInVp,
        mouseYInVp: centerYInVp,
        fallbackScrollLeft,
        fallbackScrollTop,
      };
    } else {
      pendingZoomAnchorRef.current = {
        pageNum: -1,
        relX: 0,
        relY: 0,
        mouseXInVp: centerXInVp,
        mouseYInVp: centerYInVp,
        fallbackScrollLeft,
        fallbackScrollTop,
      };
    }

    const anchorPageNum = pendingZoomAnchorRef.current.pageNum;
    if (anchorPageNum > 0 && anchorPageNum !== currentPageRef.current) {
      currentPageRef.current = anchorPageNum;
      setCurrentPage(anchorPageNum);
    }

    pageRenderCache.notifyUserActivity();
  }, []);

  const captureCursorOrCenterZoomAnchor = useCallback(
    (nextScale: number, force = false) => {
      if (pendingScrollRestoreRef.current) return;
      const vp = viewportRef.current;
      if (!vp) return;
      const oldScale = scaleRef.current;
      if (!force && Math.abs(nextScale - oldScale) < 0.0005) return;

      const vpRect = vp.getBoundingClientRect();
      const cursor = lastViewportCursorClientRef.current;
      const isCursorInsideVp =
        mouseInViewportRef.current &&
        cursor !== null &&
        cursor.clientX >= vpRect.left &&
        cursor.clientX <= vpRect.right &&
        cursor.clientY >= vpRect.top &&
        cursor.clientY <= vpRect.bottom;

      if (!isCursorInsideVp || !cursor) {
        captureViewportCenterZoomAnchor(nextScale, force);
        return;
      }

      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
      programmaticZoomSettleRef.current = performance.now() + 120;

      const mouseX = cursor.clientX - vpRect.left;
      const mouseY = cursor.clientY - vpRect.top;
      const safeOldScale = Math.max(0.01, oldScale);
      const dxFromCenter = mouseX - vp.clientWidth / 2;
      const pointY = (mouseY + vp.scrollTop) / safeOldScale;
      const fallbackScrollLeft =
        ((globalPanXRef.current + dxFromCenter) / safeOldScale) * nextScale - dxFromCenter;
      const fallbackScrollTop = Math.max(0, pointY * nextScale - mouseY);

      let targetPage = -1;
      let bestDist = Infinity;
      for (const [pStr, el] of Object.entries(pageRefs.current)) {
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (cursor.clientY >= r.top && cursor.clientY <= r.bottom) {
          targetPage = Number(pStr);
          bestDist = 0;
          break;
        }
        const dist = cursor.clientY < r.top ? r.top - cursor.clientY : cursor.clientY - r.bottom;
        if (dist < bestDist) {
          bestDist = dist;
          targetPage = Number(pStr);
        }
      }

      const targetEl = targetPage > 0 ? pageRefs.current[targetPage] : null;
      if (targetEl) {
        const pRect = targetEl.getBoundingClientRect();
        pendingZoomAnchorRef.current = {
          pageNum: targetPage,
          relX: (cursor.clientX - pRect.left) / Math.max(1, pRect.width),
          relY: (cursor.clientY - pRect.top) / Math.max(1, pRect.height),
          mouseXInVp: mouseX,
          mouseYInVp: mouseY,
          fallbackScrollLeft,
          fallbackScrollTop,
        };
      } else {
        pendingZoomAnchorRef.current = {
          pageNum: -1,
          relX: 0,
          relY: 0,
          mouseXInVp: mouseX,
          mouseYInVp: mouseY,
          fallbackScrollLeft,
          fallbackScrollTop,
        };
      }

      pageRenderCache.notifyUserActivity();
    },
    [captureViewportCenterZoomAnchor]
  );

  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });

  // Dynamic minimum manual zoom = min(Fit Width, Fit Page) for current page & viewport (fallback 0.5)
  const getMinManualScale = useCallback((): number => {
    const vpEl = viewportRef.current;
    if (!vpEl || vpEl.clientWidth <= 0 || vpEl.clientHeight <= 0) {
      return 0.5;
    }
    const dims = pageDimensionsRef.current;
    const dim = dims[currentPageRef.current] || dims[1] || { width: 612, height: 792 };
    const safeW = Math.max(1, dim.width);
    const safeH = Math.max(1, dim.height);
    const fitWidthScale = Math.max(0.05, Math.min(32.0, Math.max(240, vpEl.clientWidth - 20) / safeW));
    const fitPageScale = Math.max(
      0.05,
      Math.min(
        32.0,
        Math.min(
          Math.max(240, vpEl.clientWidth - 96) / safeW,
          Math.max(240, vpEl.clientHeight - 96) / safeH
        )
      )
    );
    return Number(Math.max(0.05, Math.min(fitWidthScale, fitPageScale)).toFixed(3));
  }, []);

  const minScale = useMemo(() => {
    if (viewportSize.width <= 0 || viewportSize.height <= 0) {
      return getMinManualScale();
    }
    const dim = pageDimensions[currentPage] || pageDimensions[1] || { width: 612, height: 792 };
    const safeW = Math.max(1, dim.width);
    const safeH = Math.max(1, dim.height);
    const fitWidthScale = Math.max(
      0.05,
      Math.min(32.0, Math.max(240, viewportSize.width - 20) / safeW)
    );
    const fitPageScale = Math.max(
      0.05,
      Math.min(
        32.0,
        Math.min(
          Math.max(240, viewportSize.width - 96) / safeW,
          Math.max(240, viewportSize.height - 96) / safeH
        )
      )
    );
    return Number(Math.max(0.05, Math.min(fitWidthScale, fitPageScale)).toFixed(3));
  }, [viewportSize, pageDimensions, currentPage, getMinManualScale]);

  const centerPageHorizontally = useCallback((_pageNum?: number) => {
    const vp = viewportRef.current;
    globalPanXRef.current = 0;
    setGlobalPanX(0);
    if (Object.keys(localPanByPageRef.current).length > 0) {
      localPanByPageRef.current = {};
      setLocalPanByPage({});
    }
    if (vp) {
      vp.scrollLeft = 0;
    }
    const tabId = activeDocTabIdRef.current;
    if (tabId) {
      const existing = tabScrollMapRef.current[tabId];
      tabScrollMapRef.current[tabId] = {
        left: 0,
        top: existing ? existing.top : vp ? vp.scrollTop : 0,
      };
    }
  }, []);

  // Compute scale for dynamic fit modes ('fit-width' | 'fit-page')
  const recalculateFitScale = useCallback(
    (mode: FitMode, forceAnchor = false) => {
      if (mode === 'custom') return;
      if (pendingScrollRestoreRef.current) return;
      const vpEl = viewportRef.current;
      if (!vpEl) return;

      let targetPage = currentPageRef.current || currentPage;
      if (!pendingScrollRestoreRef.current && !isRestoringViewRef.current) {
        const vpRect = vpEl.getBoundingClientRect();
        const centerClientY = vpRect.top + vpEl.clientHeight / 2;
        let bestPage = -1;
        let bestDist = Infinity;
        for (const [pStr, el] of Object.entries(pageRefs.current)) {
          if (!el) continue;
          const r = el.getBoundingClientRect();
          if (centerClientY >= r.top && centerClientY <= r.bottom) {
            bestPage = Number(pStr);
            bestDist = 0;
            break;
          }
          const dist = centerClientY < r.top ? r.top - centerClientY : centerClientY - r.bottom;
          if (dist < bestDist) {
            bestDist = dist;
            bestPage = Number(pStr);
          }
        }
        if (bestPage > 0) {
          targetPage = bestPage;
        }
      }

      const dim = pageDimensions[targetPage] || pageDimensions[1] || { width: 612, height: 792 };
      // Fit Width uses p-2 (8px per side + 4px buffer = 20px) so the PDF hugs window edges cleanly
      const padOffset = mode === 'fit-width' ? 20 : 96;
      const availW = Math.max(240, vpEl.clientWidth - padOffset);
      const availH = Math.max(240, vpEl.clientHeight - padOffset);

      let next: number | null = null;
      if (mode === 'fit-width') {
        next = Number(Math.max(0.05, Math.min(32.0, availW / dim.width)).toFixed(3));
      } else if (mode === 'fit-page') {
        const s = Math.min(availW / dim.width, availH / dim.height);
        next = Number(Math.max(0.05, Math.min(32.0, s)).toFixed(3));
      }

      if (next !== null) {
        const changed = Math.abs(scaleRef.current - next) >= 0.005;
        if (changed || forceAnchor) {
          captureViewportCenterZoomAnchor(next, forceAnchor);
        }
        if (changed) {
          isWheelZoomRef.current = false;
          scaleRef.current = next;
          setScale(next);
          setRenderScale(next);
        } else if ((mode === 'fit-width' || mode === 'fit-page') && !isRestoringViewRef.current) {
          centerPageHorizontally(targetPage);
        }
      }
    },
    [currentPage, pageDimensions, captureViewportCenterZoomAnchor, centerPageHorizontally]
  );

  // Compute zoom scale for fit modes
  const applyZoomMode = useCallback(
    (mode: ZoomMode) => {
      setZoomMode(mode);
      if (mode === 'actual') {
        captureViewportCenterZoomAnchor(1.0);
        isWheelZoomRef.current = false;
        scaleRef.current = 1.0;
        setFitMode('custom');
        setScale(1.0);
        setRenderScale(1.0);
        return;
      }
      if (mode === 'fit-width') {
        const modeChanging = fitMode !== 'fit-width';
        setFitMode('fit-width');
        recalculateFitScale('fit-width', modeChanging);
        return;
      }
      if (mode === 'fit-page') {
        const modeChanging = fitMode !== 'fit-page';
        setFitMode('fit-page');
        recalculateFitScale('fit-page', modeChanging);
        return;
      }
      if (mode === 'fit-visible') {
        setFitMode('custom');
        const vpEl = viewportRef.current;
        const dim = pageDimensions[currentPage] || pageDimensions[1] || { width: 612, height: 792 };
        if (!vpEl) return;
        const availW = Math.max(240, vpEl.clientWidth - 96);
        const next = Number(Math.max(0.05, Math.min(32.0, (availW * 0.94) / dim.width)).toFixed(3));
        captureViewportCenterZoomAnchor(next);
        isWheelZoomRef.current = false;
        scaleRef.current = next;
        setScale(next);
        setRenderScale(next);
        return;
      }
      setFitMode('custom');
    },
    [currentPage, pageDimensions, fitMode, recalculateFitScale, captureViewportCenterZoomAnchor]
  );

  const focusViewport = useCallback(() => {
    viewportRef.current?.focus({ preventScroll: true });
  }, []);

  const handleInspectZoom = useCallback(() => {
    lockedInspectReturnRef.current = {
      prevScale: scaleRef.current,
      prevFitMode: fitMode,
      prevZoomMode: zoomMode,
    };
    captureViewportCenterZoomAnchor(inspectScale, true);
    isWheelZoomRef.current = false;
    scaleRef.current = inspectScale;
    setFitMode('custom');
    setZoomMode('custom');
    setScale(inspectScale);
    setRenderScale(inspectScale);
    focusViewport();
  }, [inspectScale, fitMode, zoomMode, captureViewportCenterZoomAnchor, focusViewport]);

  // ResizeObserver for responsive Fit Width / Fit Page recalculation and dynamic minScale tracking
  useEffect(() => {
    const vpEl = viewportRef.current;
    if (!vpEl) return;
    const syncVpSize = () => {
      const w = vpEl.clientWidth;
      const h = vpEl.clientHeight;
      setViewportSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
    };
    syncVpSize();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      syncVpSize();
      if (fitMode === 'fit-width' || fitMode === 'fit-page') {
        recalculateFitScale(fitMode);
      }
    });
    ro.observe(vpEl);
    return () => ro.disconnect();
  }, [fitMode, numPages, activeDocTabId, recalculateFitScale]);

  // Auto-recalculate Fit Width / Fit Page on PDF upload, page navigation, or page rotation/dimension updates
  useEffect(() => {
    if (fitMode === 'fit-width' || fitMode === 'fit-page') {
      globalPanXRef.current = 0;
      setGlobalPanX(0);
      clearLocalPanByPage();
      recalculateFitScale(fitMode);
    }
  }, [
    fitMode,
    pdfDoc,
    numPages,
    activeDocTabId,
    currentPage,
    pageDimensions,
    recalculateFitScale,
    clearLocalPanByPage,
  ]);

  // Mouse-centered Ctrl+Wheel zoom (non-passive so browser page zoom is cleanly intercepted)
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;

    const handleWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) {
        if (e.shiftKey || Math.abs(e.deltaX) > 0) {
          const deltaX = e.deltaX !== 0 ? e.deltaX : e.shiftKey ? e.deltaY : 0;
          if (deltaX !== 0) {
            const curPage = currentPageRef.current;
            const curDim =
              pageDimensionsRef.current[curPage] ||
              pageDimensionsRef.current[1] || { width: 612, height: 792 };
            const activePageWidthPx =
              pageRefs.current[curPage]?.offsetWidth ?? curDim.width * scaleRef.current;
            const activeMaxPan = Math.max(0, (activePageWidthPx - vp.clientWidth) / 2);
            if (activeMaxPan > 0.5) {
              e.preventDefault();
              const isLocalPan =
                Math.abs(globalPanXRef.current) > activeMaxPan + 0.5 ||
                localPanByPageRef.current[curPage] !== undefined;
              const basePanX = getEffectivePagePanX(curPage, activeMaxPan);
              const nextPanX = Math.max(
                -activeMaxPan,
                Math.min(activeMaxPan, basePanX + deltaX)
              );
              if (isLocalPan) {
                localPanByPageRef.current = {
                  ...localPanByPageRef.current,
                  [curPage]: nextPanX,
                };
                setLocalPanByPage(localPanByPageRef.current);
              } else {
                globalPanXRef.current = nextPanX;
                setGlobalPanX(nextPanX);
                const liveTabId = activeDocTabIdRef.current;
                if (liveTabId) {
                  tabScrollMapRef.current[liveTabId] = {
                    left: nextPanX,
                    top: vp.scrollTop,
                  };
                }
              }
              pageRenderCache.notifyUserActivity(1200);
            }
          }
        }
        return;
      }
      e.preventDefault();

      const oldScale = scaleRef.current;
      const rawFactor = Math.exp(-e.deltaY * 0.0022);
      const factor = Math.max(0.75, Math.min(1.35, rawFactor));
      const minManual = getMinManualScale();
      const nextScale = Number(Math.max(minManual, Math.min(32.0, oldScale * factor)).toFixed(3));
      if (Math.abs(nextScale - oldScale) < 0.0005) return;

      const rect = vp.getBoundingClientRect();
      const mouseX = e.clientX - rect.left;
      const mouseY = e.clientY - rect.top;
      const dxFromCenter = mouseX - vp.clientWidth / 2;
      const pointY = (mouseY + vp.scrollTop) / oldScale;
      const newScrollLeft =
        ((globalPanXRef.current + dxFromCenter) / oldScale) * nextScale - dxFromCenter;
      const newScrollTop = pointY * nextScale - mouseY;

      let targetPage = 1;
      let bestDist = Infinity;
      for (const [pStr, el] of Object.entries(pageRefs.current)) {
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (e.clientY >= r.top && e.clientY <= r.bottom) {
          targetPage = Number(pStr);
          bestDist = 0;
          break;
        }
        const dist = e.clientY < r.top ? r.top - e.clientY : e.clientY - r.bottom;
        if (dist < bestDist) {
          bestDist = dist;
          targetPage = Number(pStr);
        }
      }

      const targetEl = pageRefs.current[targetPage];
      if (targetEl) {
        const pRect = targetEl.getBoundingClientRect();
        pendingZoomAnchorRef.current = {
          pageNum: targetPage,
          relX: (e.clientX - pRect.left) / Math.max(1, pRect.width),
          relY: (e.clientY - pRect.top) / Math.max(1, pRect.height),
          mouseXInVp: mouseX,
          mouseYInVp: mouseY,
          fallbackScrollLeft: newScrollLeft,
          fallbackScrollTop: newScrollTop,
        };
      } else {
        pendingZoomAnchorRef.current = {
          pageNum: -1,
          relX: 0,
          relY: 0,
          mouseXInVp: mouseX,
          mouseYInVp: mouseY,
          fallbackScrollLeft: newScrollLeft,
          fallbackScrollTop: newScrollTop,
        };
      }

      pageRenderCache.notifyUserActivity();
      isWheelZoomRef.current = true;
      scaleRef.current = nextScale;
      setFitMode('custom');
      setZoomMode('custom');
      setScale(nextScale);
    };

    vp.addEventListener('wheel', handleWheel, { passive: false });
    return () => vp.removeEventListener('wheel', handleWheel);
  }, [pdfDoc, numPages, activeDocTabId, getMinManualScale, getEffectivePagePanX]);

  // Compute visible page window with ±2 buffer for viewport virtualization
  const recomputeVirtualWindow = useCallback(() => {
    if (pendingJumpTargetRef.current !== null || jumpExpandTimer2Ref.current !== null) return;
    const vp = viewportRef.current;
    const hasRenderableDoc =
      numPages > 0 &&
      (Boolean(pdfDoc) ||
        Boolean(
          activeDocTabId && pageRenderCache.isPdfiumDocRegistered(activeDocTabId, pdfDocRevision)
        ));
    if (!vp || !hasRenderableDoc) return;

    const viewTop = vp.scrollTop;
    const viewBottom = viewTop + Math.max(1, vp.clientHeight);
    let firstVisible: number | null = null;
    let lastVisible: number | null = null;

    for (let p = 1; p <= numPages; p++) {
      const el = pageRefs.current[p];
      if (!el) continue;
      const top = el.offsetParent === vp ? el.offsetTop : el.offsetTop - vp.offsetTop;
      const bottom = top + el.offsetHeight;
      if (bottom >= viewTop && top <= viewBottom) {
        if (firstVisible === null) firstVisible = p;
        lastVisible = p;
      } else if (firstVisible !== null && top > viewBottom) {
        break;
      }
    }

    const localKeys = Object.keys(localPanByPageRef.current);
    if (localKeys.length > 0) {
      let removedAny = false;
      const nextLocalMap = { ...localPanByPageRef.current };
      for (const k of localKeys) {
        const pNum = Number(k);
        const el = pageRefs.current[pNum];
        if (!el) continue;
        const top = el.offsetParent === vp ? el.offsetTop : el.offsetTop - vp.offsetTop;
        const bottom = top + el.offsetHeight;
        if (bottom < viewTop || top > viewBottom) {
          delete nextLocalMap[pNum];
          removedAny = true;
        }
      }
      if (removedAny) {
        localPanByPageRef.current = nextLocalMap;
        setLocalPanByPage(nextLocalMap);
      }
    }

    const anchorFirst = firstVisible ?? currentPageRef.current;
    const anchorLast = lastVisible ?? anchorFirst;
    const nextStart = Math.max(1, anchorFirst - 2);
    const nextEnd = Math.min(numPages, anchorLast + 2);

    setVirtualWindow((prev) =>
      prev.start === nextStart && prev.end === nextEnd ? prev : { start: nextStart, end: nextEnd }
    );
  }, [numPages, pdfDoc, activeDocTabId, pdfDocRevision]);

  const syncCurrentPageToViewportCenter = useCallback(
    (fallbackPage?: number) => {
      const vp = viewportRef.current;
      if (!vp || numPages <= 0) return;
      const vpCenterY = vp.scrollTop + vp.clientHeight * 0.5;
      let resolvedPage =
        fallbackPage && fallbackPage > 0 ? fallbackPage : currentPageRef.current;
      let foundContaining = false;
      let nearestPage = -1;
      let bestDist = Infinity;

      for (let p = 1; p <= numPages; p++) {
        const el = pageRefs.current[p];
        if (!el) continue;
        const top = el.offsetParent === vp ? el.offsetTop : el.offsetTop - vp.offsetTop;
        const bottom = top + el.offsetHeight;
        if (vpCenterY >= top && vpCenterY <= bottom) {
          resolvedPage = p;
          foundContaining = true;
          break;
        }
        const dist = vpCenterY < top ? top - vpCenterY : vpCenterY - bottom;
        if (dist < bestDist) {
          bestDist = dist;
          nearestPage = p;
        }
      }

      if (!foundContaining && nearestPage > 0) {
        resolvedPage = nearestPage;
      }

      if (resolvedPage > 0) {
        resolvedPage = Math.max(1, Math.min(numPages, resolvedPage));
        currentPageRef.current = resolvedPage;
        setCurrentPage(resolvedPage);
        recomputeVirtualWindow();
      }
    },
    [numPages, recomputeVirtualWindow]
  );

  // Synchronize scroll offset right after zoom layout commits OR restore cached tab scroll position
  useLayoutEffect(() => {
    const anchor = pendingZoomAnchorRef.current;
    const vp = viewportRef.current;
    const hasRenderableDoc =
      numPages > 0 &&
      (Boolean(pdfDoc) ||
        Boolean(
          activeDocTabId && pageRenderCache.isPdfiumDocRegistered(activeDocTabId, pdfDocRevision)
        ));
    if (anchor && vp) {
      pendingZoomAnchorRef.current = null;
      if (fitMode === 'fit-width' || fitMode === 'fit-page') {
        programmaticZoomSettleRef.current = performance.now() + 120;
      } else {
        programmaticZoomSettleRef.current = 0;
      }
      const pageEl = anchor.pageNum > 0 ? pageRefs.current[anchor.pageNum] : null;
      if (pageEl) {
        const vpRect = vp.getBoundingClientRect();
        const pRect = pageEl.getBoundingClientRect();
        const currClientX = pRect.left + anchor.relX * pRect.width;
        const currClientY = pRect.top + anchor.relY * pRect.height;
        const targetClientX = vpRect.left + anchor.mouseXInVp;
        const targetClientY = vpRect.top + anchor.mouseYInVp;
        const dx = currClientX - targetClientX;
        const targetMaxPan = Math.max(0, (pRect.width - vp.clientWidth) / 2);
        const basePanX = getEffectivePagePanX(anchor.pageNum, targetMaxPan);
        if (fitMode === 'fit-width' || fitMode === 'fit-page') {
          globalPanXRef.current = 0;
          setGlobalPanX(0);
          clearLocalPanByPage();
        } else {
          const nextPanX = Math.max(-targetMaxPan, Math.min(targetMaxPan, basePanX + dx));
          const isLocalAnchor =
            Math.abs(globalPanXRef.current) > targetMaxPan + 0.5 ||
            localPanByPageRef.current[anchor.pageNum] !== undefined;
          if (isLocalAnchor) {
            if (targetMaxPan > 0.5) {
              localPanByPageRef.current = {
                ...localPanByPageRef.current,
                [anchor.pageNum]: nextPanX,
              };
              setLocalPanByPage(localPanByPageRef.current);
            } else if (localPanByPageRef.current[anchor.pageNum] !== undefined) {
              const nextMap = { ...localPanByPageRef.current };
              delete nextMap[anchor.pageNum];
              localPanByPageRef.current = nextMap;
              setLocalPanByPage(nextMap);
            }
          } else {
            globalPanXRef.current = nextPanX;
            setGlobalPanX(nextPanX);
          }
        }
        vp.scrollLeft = 0;

        let nextScrollTop = vp.scrollTop + (currClientY - targetClientY);
        if (fitMode === 'fit-width' || fitMode === 'fit-page') {
          const pageTop = vp.scrollTop + (pRect.top - vpRect.top);
          const pageBottom = pageTop + pRect.height;
          if (pRect.height <= vp.clientHeight) {
            nextScrollTop = pageTop + pRect.height / 2 - vp.clientHeight / 2;
          } else {
            const minCenterY = Math.min(pageTop + 4, pageTop + pRect.height / 2);
            const maxCenterY = Math.max(pageBottom - 4, pageTop + pRect.height / 2);
            nextScrollTop = Math.max(
              minCenterY - vp.clientHeight / 2,
              Math.min(maxCenterY - vp.clientHeight / 2, nextScrollTop)
            );
          }
        }
        vp.scrollTop = Math.max(0, nextScrollTop);
      } else {
        const nextPanX =
          fitMode === 'fit-width' || fitMode === 'fit-page' ? 0 : anchor.fallbackScrollLeft;
        globalPanXRef.current = nextPanX;
        setGlobalPanX(nextPanX);
        if (fitMode === 'fit-width' || fitMode === 'fit-page') {
          clearLocalPanByPage();
        }
        vp.scrollLeft = 0;
        vp.scrollTop = anchor.fallbackScrollTop;
      }

      syncCurrentPageToViewportCenter(anchor.pageNum);

      const targetAnchorPage =
        anchor.pageNum > 0 ? anchor.pageNum : currentPageRef.current || currentPage;
      if ((fitMode === 'fit-width' || fitMode === 'fit-page') && !isRestoringViewRef.current) {
        centerPageHorizontally(targetAnchorPage);
      }
      if (activeDocTabId) {
        tabScrollMapRef.current[activeDocTabId] = {
          left: globalPanXRef.current,
          top: vp.scrollTop,
        };
      }
      return;
    }

    const pendingRestore = pendingScrollRestoreRef.current;
    if (
      pendingRestore &&
      pendingRestore.tabId === activeDocTabId &&
      vp &&
      hasRenderableDoc
    ) {
      const savedPrevPage = pendingRestore.prevPage;
      vp.scrollTop = pendingRestore.scrollTop;
      vp.scrollLeft = 0;
      clearLocalPanByPage();
      globalPanXRef.current = pendingRestore.scrollLeft;
      setGlobalPanX(pendingRestore.scrollLeft);
      pendingScrollRestoreRef.current = null;
      syncCurrentPageToViewportCenter(savedPrevPage);
      const rafId = requestAnimationFrame(() => {
        if (viewportRef.current) {
          viewportRef.current.scrollTop = pendingRestore.scrollTop;
          viewportRef.current.scrollLeft = 0;
          clearLocalPanByPage();
          globalPanXRef.current = pendingRestore.scrollLeft;
          setGlobalPanX(pendingRestore.scrollLeft);
          pendingScrollRestoreRef.current = null;
          syncCurrentPageToViewportCenter(savedPrevPage);
        }
      });
      return () => cancelAnimationFrame(rafId);
    }

    if (
      !anchor &&
      !pendingRestore &&
      hasRenderableDoc &&
      (fitMode === 'fit-width' || fitMode === 'fit-page') &&
      !isRestoringViewRef.current
    ) {
      centerPageHorizontally(currentPage);
    }
  }, [
    scale,
    fitMode,
    pdfDoc,
    pdfDocRevision,
    numPages,
    pageDimensions,
    activeDocTabId,
    currentPage,
    centerPageHorizontally,
    recomputeVirtualWindow,
    syncCurrentPageToViewportCenter,
    getEffectivePagePanX,
    clearLocalPanByPage,
  ]);

  useEffect(() => {
    const hasRenderableDoc =
      numPages > 0 &&
      (Boolean(pdfDoc) ||
        Boolean(
          activeDocTabId && pageRenderCache.isPdfiumDocRegistered(activeDocTabId, pdfDocRevision)
        ));
    if (!hasRenderableDoc) return;
    const rafId = requestAnimationFrame(() => {
      recomputeVirtualWindow();
    });
    const vp = viewportRef.current;
    let ro: ResizeObserver | null = null;
    if (vp && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        recomputeVirtualWindow();
      });
      ro.observe(vp);
    }
    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
    };
  }, [
    pdfDoc,
    pdfDocRevision,
    numPages,
    scale,
    pageDimensions,
    activeDocTabId,
    recomputeVirtualWindow,
  ]);

  const getMainViewportSnapshot = useCallback(
    (
      overridePageNumber?: number
    ): {
      pageNumber: number;
      scale: number;
      centerXNorm: number;
      centerYNorm: number;
    } | null => {
      const livePdfDoc = pdfDocRef.current;
      const liveNumPages = numPagesRef.current;
      if (!livePdfDoc || liveNumPages < 1) return null;
      const requestedPage = overridePageNumber ?? currentPageRef.current;
      const targetPage = Math.min(Math.max(1, requestedPage), liveNumPages);
      const currentScale = scaleRef.current || 1;
      const vp = viewportRef.current;
      if (!vp) {
        return {
          pageNumber: targetPage,
          scale: currentScale,
          centerXNorm: 0.5,
          centerYNorm: 0.5,
        };
      }
      const vpRect = vp.getBoundingClientRect();
      const pageEl =
        (vp.querySelector(`[data-page-number="${targetPage}"]`) as HTMLElement | null) ||
        pageRefs.current[targetPage] ||
        null;
      if (!pageEl) {
        return {
          pageNumber: targetPage,
          scale: currentScale,
          centerXNorm: 0.5,
          centerYNorm: 0.5,
        };
      }
      const pageRect = pageEl.getBoundingClientRect();
      if (pageRect.width <= 0 || pageRect.height <= 0) {
        return {
          pageNumber: targetPage,
          scale: currentScale,
          centerXNorm: 0.5,
          centerYNorm: 0.5,
        };
      }
      const vpCenterX = vpRect.left + vpRect.width / 2;
      const vpCenterY = vpRect.top + vpRect.height / 2;
      const centerXNorm = Math.max(0, Math.min(1, (vpCenterX - pageRect.left) / pageRect.width));
      const centerYNorm = Math.max(0, Math.min(1, (vpCenterY - pageRect.top) / pageRect.height));
      return {
        pageNumber: targetPage,
        scale: currentScale,
        centerXNorm,
        centerYNorm,
      };
    },
    []
  );

  const buildViewHistoryEntry = useCallback(
    (label?: string, overridePageNumber?: number): ViewHistoryEntry | null => {
      const snap = getMainViewportSnapshot(overridePageNumber);
      if (!snap) return null;
      let sheetNumber: string | null = null;
      const tabId = activeDocTabIdRef.current;
      if (viewModeRef.current === 'blueprint' && tabId) {
        const metaMap = getCachedBlueprintSheetMeta(tabId, pdfDocRevisionRef.current);
        sheetNumber = metaMap.get(snap.pageNumber)?.sheetNumber ?? null;
      }
      return {
        id: `vh-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        pageNumber: snap.pageNumber,
        scale: snap.scale,
        centerXNorm: snap.centerXNorm,
        centerYNorm: snap.centerYNorm,
        ...(label ? { label } : {}),
        sheetNumber,
        timestamp: Date.now(),
      };
    },
    [getMainViewportSnapshot]
  );

  const recordViewHistorySnapshot = useCallback(
    (
      mode: 'debounced' | 'flush-departure' | 'discrete-destination',
      label?: string,
      overridePageNumber?: number
    ) => {
      if (isRestoringViewRef.current || isHydratingTabRef.current) return;
      if (mode === 'debounced' && pendingScrollRestoreRef.current !== null) return;
      const tabId = activeDocTabIdRef.current;
      if (!tabId || !pdfDocRef.current || numPagesRef.current < 1) return;

      const snapshot = buildViewHistoryEntry(label, overridePageNumber);
      if (!snapshot) return;

      const bucket = viewHistoryByTabRef.current[tabId];
      if (!bucket || bucket.entries.length === 0 || bucket.index < 0) {
        setTabViewHistory(tabId, [snapshot], 0);
        return;
      }

      const curIndex = Math.max(0, Math.min(bucket.entries.length - 1, bucket.index));
      const cur = bucket.entries[curIndex];
      const pageChanged = snapshot.pageNumber !== cur.pageNumber;
      const zoomDeltaRatio = Math.abs(snapshot.scale - cur.scale) / Math.max(0.1, cur.scale);
      const vp = viewportRef.current;
      const vpW = Math.max(1, vp?.clientWidth || 1);
      const vpH = Math.max(1, vp?.clientHeight || 1);
      const dim =
        pageDimensionsRef.current[snapshot.pageNumber] ||
        pageDimensionsRef.current[1] || { width: 612, height: 792 };
      const significantPan =
        Math.abs(snapshot.centerXNorm - cur.centerXNorm) * dim.width * snapshot.scale >=
          vpW * 0.25 ||
        Math.abs(snapshot.centerYNorm - cur.centerYNorm) * dim.height * snapshot.scale >=
          vpH * 0.25;

      if (pageChanged || zoomDeltaRatio >= 0.15 || significantPan) {
        const enrichedSnapshot: ViewHistoryEntry =
          !snapshot.label && mode === 'debounced' && !pageChanged && zoomDeltaRatio >= 0.15
            ? { ...snapshot, label: 'Zoom' }
            : snapshot;
        const nextEntries = [...bucket.entries.slice(0, curIndex + 1), enrichedSnapshot];
        if (nextEntries.length > MAX_VIEW_HISTORY_ENTRIES) {
          nextEntries.splice(0, nextEntries.length - MAX_VIEW_HISTORY_ENTRIES);
        }
        setTabViewHistory(tabId, nextEntries, nextEntries.length - 1);
      } else {
        const nextEntries = bucket.entries.slice();
        nextEntries[curIndex] = {
          ...cur,
          centerXNorm: snapshot.centerXNorm,
          centerYNorm: snapshot.centerYNorm,
          scale: snapshot.scale,
          sheetNumber: snapshot.sheetNumber ?? cur.sheetNumber,
        };
        setTabViewHistory(tabId, nextEntries, curIndex);
      }
    },
    [buildViewHistoryEntry, setTabViewHistory]
  );

  const scheduleDebouncedViewHistoryCapture = useCallback(() => {
    if (
      isRestoringViewRef.current ||
      isHydratingTabRef.current ||
      pendingScrollRestoreRef.current !== null ||
      !activeDocTabIdRef.current ||
      !pdfDocRef.current
    ) {
      return;
    }
    if (viewHistoryScrollDebounceRef.current !== null) {
      window.clearTimeout(viewHistoryScrollDebounceRef.current);
    }
    viewHistoryScrollDebounceRef.current = window.setTimeout(() => {
      viewHistoryScrollDebounceRef.current = null;
      recordViewHistorySnapshot('debounced');
    }, 700);
  }, [recordViewHistorySnapshot]);

  const scheduleDiscreteDestinationCapture = useCallback(
    (targetPage: number, label?: string, delayMs = 90) => {
      if (viewHistoryScrollDebounceRef.current !== null) {
        window.clearTimeout(viewHistoryScrollDebounceRef.current);
        viewHistoryScrollDebounceRef.current = null;
      }
      if (viewHistoryDiscreteTimerRef.current !== null) {
        window.clearTimeout(viewHistoryDiscreteTimerRef.current);
      }
      viewHistoryDiscreteTimerRef.current = window.setTimeout(() => {
        viewHistoryDiscreteTimerRef.current = null;
        if (viewHistoryScrollDebounceRef.current !== null) {
          window.clearTimeout(viewHistoryScrollDebounceRef.current);
          viewHistoryScrollDebounceRef.current = null;
        }
        if (isRestoringViewRef.current) return;
        recordViewHistorySnapshot('discrete-destination', label, targetPage);
      }, delayMs);
    },
    [recordViewHistorySnapshot]
  );

  // Jump to page instantly with staggered ±2 mounting when jumping outside the current virtual window
  const jumpToPage = useCallback(
    (
      pageNum: number,
      options?: {
        skipHistory?: boolean;
        historyLabel?: string;
        totalPagesOverride?: number;
      }
    ) => {
      if (!options?.skipHistory && !isRestoringViewRef.current) {
        if (viewHistoryScrollDebounceRef.current !== null) {
          window.clearTimeout(viewHistoryScrollDebounceRef.current);
          viewHistoryScrollDebounceRef.current = null;
        }
        if (viewHistoryDiscreteTimerRef.current !== null) {
          window.clearTimeout(viewHistoryDiscreteTimerRef.current);
          viewHistoryDiscreteTimerRef.current = null;
        }
        recordViewHistorySnapshot('flush-departure');
      }

      clearJumpExpandTimers();
      const prevPageNum = currentPageRef.current;
      const effectiveTotalPages = options?.totalPagesOverride ?? numPagesRef.current ?? numPages;
      const clamped = Math.max(1, Math.min(effectiveTotalPages || 1, pageNum));
      setCurrentPage(clamped);

      const curWin = virtualWindowRef.current;
      const isOutsideWindow =
        effectiveTotalPages > 0 && (clamped < curWin.start || clamped > curWin.end);

      if (isOutsideWindow) {
        // Mount destination page alone first so it gets 100% GPU/CPU headroom, then stagger ±1 -> ±2
        setVirtualWindow({ start: clamped, end: clamped });
        pendingJumpTargetRef.current = clamped;
        jumpExpandTimer1Ref.current = window.setTimeout(() => {
          runJumpExpandStep1(clamped, effectiveTotalPages);
        }, 160);
      } else if (effectiveTotalPages > 0) {
        const nextStart = Math.max(1, clamped - 2);
        const nextEnd = Math.min(effectiveTotalPages, clamped + 2);
        setVirtualWindow((prev) =>
          prev.start === nextStart && prev.end === nextEnd
            ? prev
            : { start: nextStart, end: nextEnd }
        );
      }

      const destEl = pageRefs.current[clamped];
      if (destEl) {
        const vp = viewportRef.current;
        if (viewModeRef.current === 'blueprint') {
          const curEl = pageRefs.current[prevPageNum];
          if (vp && curEl && curEl.offsetWidth > 0 && curEl.offsetHeight > 0) {
            const curTop =
              curEl.offsetParent === vp ? curEl.offsetTop : curEl.offsetTop - vp.offsetTop;
            const relY = Math.max(
              0,
              Math.min(
                1,
                (vp.scrollTop + vp.clientHeight * 0.5 - curTop) / Math.max(1, curEl.offsetHeight)
              )
            );
            const destTop =
              destEl.offsetParent === vp ? destEl.offsetTop : destEl.offsetTop - vp.offsetTop;
            const targetScrollTop = Math.max(
              0,
              Math.min(
                Math.max(0, vp.scrollHeight - vp.clientHeight),
                destTop + relY * destEl.offsetHeight - vp.clientHeight * 0.5
              )
            );
            vp.scrollTop = targetScrollTop;
          } else {
            destEl.scrollIntoView({ behavior: 'auto', block: 'center' });
          }
        } else {
          destEl.scrollIntoView({ behavior: 'auto', block: 'start' });
        }
        if (isOutsideWindow && vp) {
          jumpProgrammaticScrollTopRef.current = vp.scrollTop;
        }
      }

      if (!options?.skipHistory && !isRestoringViewRef.current) {
        scheduleDiscreteDestinationCapture(clamped, options?.historyLabel || 'Page Jump', 90);
      }
    },
    [
      clearJumpExpandTimers,
      numPages,
      recordViewHistorySnapshot,
      runJumpExpandStep1,
      scheduleDiscreteDestinationCapture,
    ]
  );
  jumpToPageRef.current = jumpToPage;

  // Restore a saved ViewHistoryEntry by index without recording duplicate history entries
  const restoreViewHistoryIndex = useCallback(
    (targetIndex: number) => {
      const tabId = activeDocTabIdRef.current;
      if (!tabId || !pdfDocRef.current) return;
      const bucket = viewHistoryByTabRef.current[tabId];
      if (!bucket || targetIndex < 0 || targetIndex >= bucket.entries.length) return;
      const entry = bucket.entries[targetIndex];
      if (!entry) return;

      clearViewHistoryTimers();
      isRestoringViewRef.current = true;
      const restoreNonce = ++viewHistoryRestoreNonceRef.current;
      setTabViewHistory(tabId, bucket.entries, targetIndex);

      const safeNumPages = Math.max(1, numPagesRef.current || pdfDocRef.current.numPages || 1);
      const targetPage = Math.max(1, Math.min(safeNumPages, entry.pageNumber));
      const restoredScale = Number(Math.max(0.05, Math.min(32.0, entry.scale)).toFixed(3));

      pendingZoomAnchorRef.current = null;
      clearLocalPanByPage();
      isWheelZoomRef.current = false;
      scaleRef.current = restoredScale;
      setFitMode('custom');
      setZoomMode('custom');
      setScale(restoredScale);
      setRenderScale(restoredScale);

      jumpToPage(targetPage, { skipHistory: true });

      const applyRestoredCenter = () => {
        const vp = viewportRef.current;
        if (!vp) return;
        const pageEl =
          (vp.querySelector(`[data-page-number="${targetPage}"]`) as HTMLElement | null) ||
          pageRefs.current[targetPage] ||
          null;
        if (!pageEl) return;
        const vpRect = vp.getBoundingClientRect();
        const pageRect = pageEl.getBoundingClientRect();
        if (pageRect.width <= 0 || pageRect.height <= 0) return;

        const targetClientX = pageRect.left + entry.centerXNorm * pageRect.width;
        const targetClientY = pageRect.top + entry.centerYNorm * pageRect.height;
        const vpCenterX = vpRect.left + vpRect.width / 2;
        const vpCenterY = vpRect.top + vpRect.height / 2;

        const targetMaxPan = Math.max(0, (pageRect.width - vp.clientWidth) / 2);
        const basePanX =
          targetMaxPan > 0
            ? Math.max(-targetMaxPan, Math.min(targetMaxPan, globalPanXRef.current))
            : 0;
        const nextPanX = Math.max(
          -targetMaxPan,
          Math.min(targetMaxPan, basePanX + (targetClientX - vpCenterX))
        );
        clearLocalPanByPage();
        globalPanXRef.current = nextPanX;
        setGlobalPanX(nextPanX);
        vp.scrollLeft = 0;

        const maxScrollTop = Math.max(0, vp.scrollHeight - vp.clientHeight);
        vp.scrollTop = Math.max(
          0,
          Math.min(maxScrollTop, vp.scrollTop + (targetClientY - vpCenterY))
        );
        if (pendingJumpTargetRef.current === targetPage) {
          jumpProgrammaticScrollTopRef.current = vp.scrollTop;
        }
        if (activeDocTabIdRef.current) {
          tabScrollMapRef.current[activeDocTabIdRef.current] = {
            left: globalPanXRef.current,
            top: vp.scrollTop,
          };
        }
      };

      requestAnimationFrame(() => {
        if (viewHistoryRestoreNonceRef.current !== restoreNonce) return;
        requestAnimationFrame(() => {
          if (viewHistoryRestoreNonceRef.current !== restoreNonce) return;
          applyRestoredCenter();
          viewHistoryRestoreTimerRef.current = window.setTimeout(() => {
            viewHistoryRestoreTimerRef.current = null;
            if (viewHistoryRestoreNonceRef.current === restoreNonce) {
              isRestoringViewRef.current = false;
            }
          }, 250);
        });
      });
    },
    [clearViewHistoryTimers, jumpToPage, setTabViewHistory, clearLocalPanByPage]
  );

  const handlePreviousView = useCallback(() => {
    const tabId = activeDocTabIdRef.current;
    if (!tabId) return;
    if (viewHistoryScrollDebounceRef.current !== null && !isRestoringViewRef.current) {
      window.clearTimeout(viewHistoryScrollDebounceRef.current);
      viewHistoryScrollDebounceRef.current = null;
      recordViewHistorySnapshot('flush-departure');
    }
    const bucket = viewHistoryByTabRef.current[tabId];
    if (!bucket || bucket.index <= 0) return;
    restoreViewHistoryIndex(bucket.index - 1);
  }, [recordViewHistorySnapshot, restoreViewHistoryIndex]);

  const handleNextView = useCallback(() => {
    const tabId = activeDocTabIdRef.current;
    if (!tabId) return;
    const bucket = viewHistoryByTabRef.current[tabId];
    if (!bucket || bucket.index < 0 || bucket.index >= bucket.entries.length - 1) return;
    restoreViewHistoryIndex(bucket.index + 1);
  }, [restoreViewHistoryIndex]);

  // Debounced view-history recording on scale changes and initial document settle
  useEffect(() => {
    if (!pdfDoc || numPages < 1 || !activeDocTabId) return;
    if (isRestoringViewRef.current || isHydratingTabRef.current) return;
    scheduleDebouncedViewHistoryCapture();
  }, [scale, pdfDoc, numPages, activeDocTabId, scheduleDebouncedViewHistoryCapture]);

  // Two-way Debug Inspector: click an element on the PDF canvas -> select & scroll to its row
  const handleDebugCanvasPick = useCallback(
    async (pageNumber: number, xPt: number, yPt: number) => {
      if (!pdfDoc) return;
      try {
        const page = await pdfDoc.getPage(pageNumber);
        const data = await extractPageDebugData(
          page,
          detectedLinesByPageRef.current[pageNumber] || []
        );
        setCurrentPage(pageNumber);

        // 1. Check prose & line-equiv text items containing the click point
        let bestProse: (typeof data.textItems)[number] | null = null;
        let bestProseArea = Infinity;
        let bestLineEquivText: (typeof data.textItems)[number] | null = null;
        let bestLineEquivDist = Infinity;

        for (const t of data.textItems) {
          if (t.classification === 'prose') {
            const pad = 2.5;
            if (
              xPt >= t.xMinPt - pad &&
              xPt <= t.xMaxPt + pad &&
              yPt >= t.yMinPt - pad &&
              yPt <= t.yMaxPt + pad
            ) {
              const area = Math.max(1, (t.xMaxPt - t.xMinPt) * (t.yMaxPt - t.yMinPt));
              if (area < bestProseArea) {
                bestProseArea = area;
                bestProse = t;
              }
            }
          } else {
            if (xPt >= t.xMinPt - 4 && xPt <= t.xMaxPt + 4) {
              const cy = (t.yMinPt + t.yMaxPt) / 2;
              const dy = Math.abs(yPt - cy);
              if (dy <= 6 && dy < bestLineEquivDist) {
                bestLineEquivDist = dy;
                bestLineEquivText = t;
              }
            }
          }
        }

        // 2. Check extracted vector / grid / line-equiv lines
        let bestVector: (typeof data.vectorLines)[number] | null = null;
        let bestVectorDist = Infinity;
        for (const vl of data.vectorLines) {
          if (vl.orientation === 'h') {
            if (xPt >= vl.startPt - 5 && xPt <= vl.endPt + 5) {
              const d = Math.abs(yPt - vl.posPt);
              if (d <= 7 && d < bestVectorDist) {
                bestVectorDist = d;
                bestVector = vl;
              }
            }
          } else {
            if (yPt >= vl.startPt - 5 && yPt <= vl.endPt + 5) {
              const d = Math.abs(xPt - vl.posPt);
              if (d <= 7 && d < bestVectorDist) {
                bestVectorDist = d;
                bestVector = vl;
              }
            }
          }
        }

        if (bestProse) {
          setActiveDebugHighlight({
            pageNumber,
            kind: 'text',
            index: bestProse.index,
            xMinPt: bestProse.xMinPt,
            yMinPt: bestProse.yMinPt,
            xMaxPt: bestProse.xMaxPt,
            yMaxPt: bestProse.yMaxPt,
            label: `#${bestProse.index} Prose: ${bestProse.str}`,
            classification: bestProse.classification,
          });
          return;
        }

        if (bestLineEquivText && (!bestVector || bestVector.origin === 'line-equiv-text')) {
          setActiveDebugHighlight({
            pageNumber,
            kind: 'text',
            index: bestLineEquivText.index,
            xMinPt: bestLineEquivText.xMinPt,
            yMinPt: bestLineEquivText.yMinPt,
            xMaxPt: bestLineEquivText.xMaxPt,
            yMaxPt: bestLineEquivText.yMaxPt,
            label: `#${bestLineEquivText.index} Line-Equiv: ${bestLineEquivText.str}`,
            classification: bestLineEquivText.classification,
          });
          return;
        }

        if (bestVector) {
          setActiveDebugHighlight({
            pageNumber,
            kind: 'line',
            index: bestVector.index,
            xMinPt: bestVector.orientation === 'h' ? bestVector.startPt : bestVector.posPt,
            yMinPt: bestVector.orientation === 'h' ? bestVector.posPt : bestVector.startPt,
            xMaxPt: bestVector.orientation === 'h' ? bestVector.endPt : bestVector.posPt,
            yMaxPt: bestVector.orientation === 'h' ? bestVector.posPt : bestVector.endPt,
            label: `#${bestVector.index} ${bestVector.orientation.toUpperCase()} (${bestVector.origin}) @ ${bestVector.posPt.toFixed(1)}pt`,
            classification: bestVector.origin,
          });
          return;
        }

        // 3. Fallback: nearest text item within 18pt
        let nearestText: (typeof data.textItems)[number] | null = null;
        let nearestDist = 18;
        for (const t of data.textItems) {
          const dx = xPt < t.xMinPt ? t.xMinPt - xPt : xPt > t.xMaxPt ? xPt - t.xMaxPt : 0;
          const dy = yPt < t.yMinPt ? t.yMinPt - yPt : yPt > t.yMaxPt ? yPt - t.yMaxPt : 0;
          const d = Math.hypot(dx, dy);
          if (d < nearestDist) {
            nearestDist = d;
            nearestText = t;
          }
        }

        if (nearestText) {
          setActiveDebugHighlight({
            pageNumber,
            kind: 'text',
            index: nearestText.index,
            xMinPt: nearestText.xMinPt,
            yMinPt: nearestText.yMinPt,
            xMaxPt: nearestText.xMaxPt,
            yMaxPt: nearestText.yMaxPt,
            label: `#${nearestText.index} ${nearestText.str}`,
            classification: nearestText.classification,
          });
        } else {
          setActiveDebugHighlight(null);
        }
      } catch {
        // ignore debug pick errors
      }
    },
    [pdfDoc]
  );

  const handleSelectDebugHighlight = useCallback(
    (sel: DebugHighlightSelection | null) => {
      setActiveDebugHighlight(sel);
      if (!sel) return;
      if (sel.pageNumber !== currentPage) {
        jumpToPage(sel.pageNumber);
        return;
      }
      const vp = viewportRef.current;
      const pageEl = pageRefs.current[sel.pageNumber];
      if (vp && pageEl) {
        const targetY = pageEl.offsetTop + sel.yMinPt * scaleRef.current;
        if (targetY < vp.scrollTop + 32 || targetY > vp.scrollTop + vp.clientHeight - 48) {
          vp.scrollTo({
            top: Math.max(0, targetY - vp.clientHeight * 0.35),
            behavior: 'smooth',
          });
        }
      }
    },
    [currentPage, jumpToPage]
  );

  // Scroll tracking for currentPage indicator + per-tab scroll position cache + virtualization
  const handleViewportScroll = () => {
    const vp = viewportRef.current;
    const hasRenderableDoc = Boolean(
      pdfDoc ||
        (activeDocTabId && pageRenderCache.isPdfiumDocRegistered(activeDocTabId, pdfDocRevision))
    );
    if (
      !vp ||
      numPages === 0 ||
      !hasRenderableDoc ||
      !activeDocTabId ||
      pendingScrollRestoreRef.current
    ) {
      return;
    }
    if (jumpProgrammaticScrollTopRef.current !== null) {
      const expectedTop = jumpProgrammaticScrollTopRef.current;
      jumpProgrammaticScrollTopRef.current = null;
      if (Math.abs(vp.scrollTop - expectedTop) <= 2) {
        tabScrollMapRef.current[activeDocTabId] = {
          left: globalPanXRef.current,
          top: vp.scrollTop,
        };
        return;
      }
    }
    if (pendingJumpTargetRef.current !== null || jumpExpandTimer2Ref.current !== null) {
      clearJumpExpandTimers();
    }
    const nowMs = performance.now();
    if (nowMs - lastScrollActivityNotifyRef.current >= 200) {
      lastScrollActivityNotifyRef.current = nowMs;
      pageRenderCache.notifyUserActivity(1200);
    }
    if (scaleRef.current > 1.5 && neighborPromoteTimerRef.current !== null) {
      scheduleNeighborScalePromotion(scaleRef.current, 420);
    }
    tabScrollMapRef.current[activeDocTabId] = {
      left: globalPanXRef.current,
      top: vp.scrollTop,
    };
    if (!isRestoringViewRef.current && !isHydratingTabRef.current) {
      scheduleDebouncedViewHistoryCapture();
    }

    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const vpNow = viewportRef.current;
      const liveTabId = activeDocTabIdRef.current;
      const hasRenderableDocNow = Boolean(
        pdfDocRef.current ||
          (liveTabId &&
            pageRenderCache.isPdfiumDocRegistered(liveTabId, pdfDocRevisionRef.current))
      );
      if (
        !vpNow ||
        numPagesRef.current === 0 ||
        !hasRenderableDocNow ||
        pendingScrollRestoreRef.current
      ) {
        return;
      }

      const curPage = currentPageRef.current;
      const vpCenterY = vpNow.scrollTop + vpNow.clientHeight * 0.5;
      const viewTop = vpNow.scrollTop;
      const viewBottom = viewTop + Math.max(1, vpNow.clientHeight);

      let nextPage = curPage;
      let foundContainingPage = false;
      let nearestPage = curPage;
      let minEdgeDist = Infinity;
      let gapPrevPage: number | null = null;
      let gapNextPage: number | null = null;
      let firstVisible: number | null = null;
      let lastVisible: number | null = null;

      for (let p = 1; p <= numPages; p++) {
        const el = pageRefs.current[p];
        if (!el) continue;
        const top = el.offsetParent === vpNow ? el.offsetTop : el.offsetTop - vpNow.offsetTop;
        const bottom = top + el.offsetHeight;

        if (bottom >= viewTop && top <= viewBottom) {
          if (firstVisible === null) firstVisible = p;
          lastVisible = p;
        }

        if (!foundContainingPage) {
          if (vpCenterY >= top && vpCenterY <= bottom) {
            nextPage = p;
            foundContainingPage = true;
          } else {
            const edgeDist = vpCenterY < top ? top - vpCenterY : vpCenterY - bottom;
            if (edgeDist < minEdgeDist) {
              minEdgeDist = edgeDist;
              nearestPage = p;
            }
            if (bottom < vpCenterY) {
              gapPrevPage = p;
            } else if (top > vpCenterY && gapNextPage === null) {
              gapNextPage = p;
            }
          }
        }
      }

      const localKeys = Object.keys(localPanByPageRef.current);
      if (localKeys.length > 0) {
        let removedAny = false;
        const nextLocalMap = { ...localPanByPageRef.current };
        for (const k of localKeys) {
          const pNum = Number(k);
          const el = pageRefs.current[pNum];
          if (!el) continue;
          const top = el.offsetParent === vpNow ? el.offsetTop : el.offsetTop - vpNow.offsetTop;
          const bottom = top + el.offsetHeight;
          if (bottom < viewTop || top > viewBottom) {
            delete nextLocalMap[pNum];
            removedAny = true;
          }
        }
        if (removedAny) {
          localPanByPageRef.current = nextLocalMap;
          setLocalPanByPage(nextLocalMap);
        }
      }

      if (!foundContainingPage) {
        const bordersGap =
          (gapPrevPage !== null && curPage === gapPrevPage) ||
          (gapNextPage !== null && curPage === gapNextPage);
        nextPage = bordersGap ? curPage : nearestPage;
      }

      const isProgrammaticZoomSettling =
        (fitMode === 'fit-width' || fitMode === 'fit-page') &&
        performance.now() < programmaticZoomSettleRef.current;
      if (!isProgrammaticZoomSettling && nextPage !== curPage) {
        currentPageRef.current = nextPage;
        setCurrentPage(nextPage);
      }

      const effectivePage = isProgrammaticZoomSettling ? curPage : nextPage;
      const anchorFirst = firstVisible ?? effectivePage;
      const anchorLast = lastVisible ?? anchorFirst;
      const nextStart = Math.max(1, anchorFirst - 2);
      const nextEnd = Math.min(numPages, anchorLast + 2);
      setVirtualWindow((prev) =>
        prev.start === nextStart && prev.end === nextEnd ? prev : { start: nextStart, end: nextEnd }
      );
    });
  };

  // Hand tool panning on viewport + delete empty typewriter box when clicking viewport outside it
  const handleViewportPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (
      activeEmptyTypewriter &&
      !target?.closest(`[data-editing-annot-id="${activeEmptyTypewriter.id}"]`)
    ) {
      const deadId = activeEmptyTypewriter.id;
      if (savedTextPopulatedAnnotIdRef.current === deadId) {
        savedTextPopulatedAnnotIdRef.current = null;
        setSavedTextSelectionResetNonce((n) => n + 1);
      }
      discardEmptyTypewriter(deadId);
      setSelectedAnnotationIds([]);
      if (lockedTool === null) {
        setActiveTab('home');
      }
    } else if (
      savedTextPopulatedAnnotIdRef.current &&
      !target?.closest(`[data-editing-annot-id="${savedTextPopulatedAnnotIdRef.current}"]`)
    ) {
      savedTextPopulatedAnnotIdRef.current = null;
      setSavedTextSelectionResetNonce((n) => n + 1);
    }

    if (activeTool !== 'hand' || e.button !== 0) return;
    const vp = viewportRef.current;
    if (!vp) return;
    const pageContainer = target?.closest<HTMLElement>('[data-page-number]');
    const parsedDragPage = pageContainer
      ? Number(pageContainer.getAttribute('data-page-number'))
      : NaN;
    const dragPageNum =
      Number.isFinite(parsedDragPage) && parsedDragPage > 0
        ? parsedDragPage
        : currentPageRef.current;
    const dim = pageDimensions[dragPageNum] || pageDimensions[1] || { width: 612, height: 792 };
    const dragPageWidthPx = pageRefs.current[dragPageNum]?.offsetWidth ?? dim.width * scale;
    const dragPageMaxPan = Math.max(0, (dragPageWidthPx - vp.clientWidth) / 2);
    const isLocalPan =
      Math.abs(globalPanXRef.current) > dragPageMaxPan + 0.5 ||
      localPanByPageRef.current[dragPageNum] !== undefined;
    panStateRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      scrollTop: vp.scrollTop,
      startPanX: isLocalPan
        ? getEffectivePagePanX(dragPageNum, dragPageMaxPan)
        : globalPanXRef.current,
      dragPageNum,
      dragPageMaxPan,
      isLocalPan,
    };
  };

  const handleViewportPointerEnter = (e: React.PointerEvent<HTMLDivElement>) => {
    mouseInViewportRef.current = true;
    lastViewportCursorClientRef.current = { clientX: e.clientX, clientY: e.clientY };
  };

  const handleViewportPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    mouseInViewportRef.current = true;
    lastViewportCursorClientRef.current = { clientX: e.clientX, clientY: e.clientY };
    const pan = panStateRef.current;
    if (!pan?.active) return;
    panPendingPosRef.current = { clientX: e.clientX, clientY: e.clientY };
    if (panRafRef.current !== null) return;
    panRafRef.current = window.requestAnimationFrame(() => {
      panRafRef.current = null;
      const activePan = panStateRef.current;
      const pending = panPendingPosRef.current;
      const vp = viewportRef.current;
      if (!activePan?.active || !pending || !vp) return;
      vp.scrollTop = activePan.scrollTop - (pending.clientY - activePan.startY);
      if (activePan.dragPageMaxPan > 0.5 && Math.abs(pending.clientX - activePan.startX) >= 4) {
        const nextPanX = Math.max(
          -activePan.dragPageMaxPan,
          Math.min(
            activePan.dragPageMaxPan,
            activePan.startPanX - (pending.clientX - activePan.startX)
          )
        );
        if (activePan.isLocalPan) {
          if (localPanByPageRef.current[activePan.dragPageNum] !== nextPanX) {
            localPanByPageRef.current = {
              ...localPanByPageRef.current,
              [activePan.dragPageNum]: nextPanX,
            };
            setLocalPanByPage(localPanByPageRef.current);
            const nowMs = performance.now();
            if (nowMs - lastScrollActivityNotifyRef.current >= 200) {
              lastScrollActivityNotifyRef.current = nowMs;
              pageRenderCache.notifyUserActivity(1200);
            }
            if (!isRestoringViewRef.current && !isHydratingTabRef.current) {
              scheduleDebouncedViewHistoryCapture();
            }
          }
        } else if (nextPanX !== globalPanXRef.current) {
          globalPanXRef.current = nextPanX;
          setGlobalPanX(nextPanX);
          const liveTabId = activeDocTabIdRef.current;
          if (liveTabId) {
            tabScrollMapRef.current[liveTabId] = {
              left: nextPanX,
              top: vp.scrollTop,
            };
          }
          const nowMs = performance.now();
          if (nowMs - lastScrollActivityNotifyRef.current >= 200) {
            lastScrollActivityNotifyRef.current = nowMs;
            pageRenderCache.notifyUserActivity(1200);
          }
          if (!isRestoringViewRef.current && !isHydratingTabRef.current) {
            scheduleDebouncedViewHistoryCapture();
          }
        }
      }
    });
  };

  const handleViewportPointerUp = () => {
    panStateRef.current = null;
    panPendingPosRef.current = null;
    if (panRafRef.current !== null) {
      window.cancelAnimationFrame(panRafRef.current);
      panRafRef.current = null;
    }
  };

  const handleViewportPointerLeave = () => {
    mouseInViewportRef.current = false;
    handleViewportPointerUp();
  };

  // Switch between open PDF document tabs while preserving per-tab state & scroll
  const handleSwitchDocTab = useCallback(
    (targetTabId: string) => {
      if (targetTabId === activeDocTabIdRef.current) return;
      const updatedTabs = buildActiveTabSnapshot(docTabsRef.current);
      const prevActive = updatedTabs.find((t) => t.id === activeDocTabIdRef.current);
      if (prevActive && prevActive.pdfBytes) {
        void savePersistedTabState(extractTabStateForStorage(prevActive));
      }
      const nextTab = updatedTabs.find((t) => t.id === targetTabId);
      if (!nextTab) return;
      setDocTabs(updatedTabs);
      const persistedIds = updatedTabs.filter((t) => Boolean(t.pdfBytes)).map((t) => t.id);
      void savePersistedSessionMeta(
        nextTab.pdfBytes ? nextTab.id : persistedIds[0] ?? null,
        persistedIds
      );
      hydrateTabToWorkspace(nextTab);
    },
    [buildActiveTabSnapshot, hydrateTabToWorkspace]
  );

  // Open a new tab displaying the initial drag-and-drop target view
  const handleCreateEmptyTab = useCallback(() => {
    const updatedTabs = buildActiveTabSnapshot(docTabsRef.current);
    const prevActive = updatedTabs.find((t) => t.id === activeDocTabIdRef.current);
    if (prevActive && prevActive.pdfBytes) {
      void savePersistedTabState(extractTabStateForStorage(prevActive));
    }
    const now = Date.now();
    const tabId = `doc-${now}-${Math.random().toString(36).slice(2, 8)}`;
    const emptyTab: PdfDocumentTab = {
      id: tabId,
      fileName: 'New Tab',
      originalRawPdfBytes: null,
      pdfBytes: null,
      annotations: [],
      undoStack: [],
      redoStack: [],
      ocrBlocks: [],
      ocrPageMeta: {},
      detectedLinesByPage: {},
      pageDimensions: {},
      importedPageGroups: [],
      pageQueues: [],
      activePageQueueId: null,
      printHistory: [],
      currentPage: 1,
      scale: 1.15,
      fitMode: 'fit-width',
      zoomMode: 'fit-width',
      scrollLeft: 0,
      scrollTop: 0,
      distanceScale: loadDistanceScale(DEFAULT_DISTANCE_SCALE),
      measureSettings: loadMeasureSettings(DEFAULT_MEASURE_SETTINGS),
      createdAt: now,
      updatedAt: now,
    };
    const nextTabs = [...updatedTabs, emptyTab];
    setDocTabs(nextTabs);
    hydrateTabToWorkspace(emptyTab);
  }, [buildActiveTabSnapshot, hydrateTabToWorkspace]);

  // Open a fresh blank window via native desktop bridge (or new browser tab fallback)
  const handleOpenNewBlankWindow = useCallback(async () => {
    const desktop = getDesktopBridge();
    if (desktop?.openNewBlankWindow) {
      try {
        await desktop.openNewBlankWindow();
      } catch (err) {
        console.error('Failed to open new blank window:', err);
        showToast('Failed to open new blank window.');
      }
      return;
    }
    const blankUrl = `${window.location.origin}${window.location.pathname}?hez_window=blank`;
    const popup = window.open(blankUrl, '_blank', 'noopener');
    if (!popup) {
      showToast('Pop-up blocked — allow pop-ups to open a new blank window.');
    }
  }, [showToast]);

  // Animate sibling tabs smoothly into their new slots after a live pointer-drag swap (FLIP)
  useLayoutEffect(() => {
    const flips = pendingTabFlipsRef.current;
    if (flips.length === 0) return;
    pendingTabFlipsRef.current = [];
    for (const flip of flips) {
      const el = tabElementRefs.current[flip.tabId];
      if (el && typeof el.animate === 'function') {
        el.animate(
          [{ transform: `translateX(${flip.fromDeltaX}px)` }, { transform: 'translateX(0px)' }],
          { duration: 150, easing: 'cubic-bezier(0.2, 0, 0, 1)' }
        );
      }
    }
  }, [docTabs]);

  // Ensure any active pointer-drag window listeners are cleaned up on unmount
  useEffect(() => {
    return () => {
      tabPointerCleanupRef.current?.();
      tabPointerCleanupRef.current = null;
    };
  }, []);

  // Chrome-style pointer-event live dragging to reorder open document tabs & Drop-to-Detach (avoids HTML5 DnD conflicts on WebView2)
  const handleTabPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, tabId: string) => {
      if (e.button !== 0) return;
      if ((e.target as HTMLElement | null)?.closest('[data-tab-close-btn="true"]')) return;
      if (docTabsRef.current.length <= 1) return;

      tabPointerCleanupRef.current?.();
      tabPointerCleanupRef.current = null;

      const draggedTab = docTabsRef.current.find((t) => t.id === tabId);
      const canDetach =
        docTabsRef.current.length >= 2 && Boolean(getDesktopBridge()?.openFilesInNewWindow);

      const dragState = {
        tabId,
        fileName: draggedTab?.fileName || 'Document.pdf',
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        originClientX: e.clientX,
        isDragging: false,
        didReorder: false,
        canDetach,
        isDetaching: false,
        stripRect: null as { left: number; right: number; top: number; bottom: number } | null,
        tabWidth: 0,
        gapPx: 4,
        stripMinLeft: 0,
        stripMaxRight: 0,
        widthsById: {} as Record<string, number>,
        prevBodyUserSelect: '',
      };
      tabPointerDragRef.current = dragState;

      const onPointerMove = (moveEvent: PointerEvent) => {
        const drag = tabPointerDragRef.current;
        if (!drag || moveEvent.pointerId !== drag.pointerId) return;

        if (!drag.isDragging) {
          const moveDist = drag.canDetach
            ? Math.hypot(
                moveEvent.clientX - drag.startClientX,
                moveEvent.clientY - drag.startClientY
              )
            : Math.abs(moveEvent.clientX - drag.startClientX);
          if (moveDist < 5) {
            return;
          }
          const tabs = docTabsRef.current;
          if (tabs.length <= 1) return;

          const widthsById: Record<string, number> = {};
          let firstLeft = Number.POSITIVE_INFINITY;
          let lastRight = Number.NEGATIVE_INFINITY;
          let measuredGap: number | null = null;
          let prevRight: number | null = null;

          for (const t of tabs) {
            const el = tabElementRefs.current[t.id];
            if (!el) continue;
            const rect = el.getBoundingClientRect();
            widthsById[t.id] = rect.width;
            if (rect.left < firstLeft) firstLeft = rect.left;
            if (rect.right > lastRight) lastRight = rect.right;
            if (prevRight !== null && measuredGap === null) {
              const g = rect.left - prevRight;
              if (g >= 0 && g <= 24) {
                measuredGap = g;
              }
            }
            prevRight = rect.right;
          }

          const draggedWidth = widthsById[drag.tabId];
          if (!draggedWidth || !Number.isFinite(firstLeft) || !Number.isFinite(lastRight)) {
            return;
          }

          const rawStripRect = tabStripContainerRef.current?.getBoundingClientRect();
          drag.stripRect = rawStripRect
            ? {
                left: rawStripRect.left,
                right: rawStripRect.right,
                top: rawStripRect.top,
                bottom: rawStripRect.bottom,
              }
            : null;
          drag.isDragging = true;
          drag.tabWidth = draggedWidth;
          drag.gapPx = measuredGap ?? 4;
          drag.stripMinLeft = firstLeft;
          drag.stripMaxRight = lastRight;
          drag.widthsById = widthsById;
          drag.prevBodyUserSelect = document.body.style.userSelect;
          document.body.style.userSelect = 'none';
          setTabModeMenu(null);
          setTabContextMenu(null);
        }

        // Check Drop-to-Detach thresholds when dragging with >= 2 tabs on desktop
        if (drag.canDetach && drag.stripRect && docTabsRef.current.length >= 2) {
          const pastDown = moveEvent.clientY > drag.stripRect.bottom + 36;
          const pastLeft = moveEvent.clientX < drag.stripRect.left - 48;
          const pastRight = moveEvent.clientX > drag.stripRect.right + 48;
          const shouldDetach = pastDown || pastLeft || pastRight;

          if (shouldDetach) {
            drag.isDetaching = true;
            setTabDragVisual({ tabId: drag.tabId, offsetX: 0, isDetaching: true });
            setTabDetachPreview({
              tabId: drag.tabId,
              fileName: drag.fileName,
              x: moveEvent.clientX,
              y: moveEvent.clientY,
            });
            return;
          }

          if (drag.isDetaching) {
            drag.isDetaching = false;
            setTabDetachPreview(null);
          }
        }

        const currentTabs = docTabsRef.current;
        let idx = currentTabs.findIndex((t) => t.id === drag.tabId);
        if (idx === -1) return;

        const computeNaturalLeft = (tabsList: PdfDocumentTab[], targetIdx: number): number => {
          let x = drag.stripMinLeft;
          for (let i = 0; i < targetIdx; i++) {
            const w = drag.widthsById[tabsList[i].id] ?? drag.tabWidth;
            x += w + drag.gapPx;
          }
          return x;
        };

        let workingTabs = currentTabs;
        let naturalLeft = computeNaturalLeft(workingTabs, idx);
        let rawDeltaX = moveEvent.clientX - drag.originClientX;
        let unclampedMidX = naturalLeft + rawDeltaX + drag.tabWidth / 2;

        let swappedThisMove = false;
        const flipsToQueue: Array<{ tabId: string; fromDeltaX: number }> = [];

        // Live swap right whenever dragged tab's unclamped midpoint or pointer crosses the right neighbor's midpoint
        while (idx < workingTabs.length - 1) {
          const rightTab = workingTabs[idx + 1];
          const rightW = drag.widthsById[rightTab.id] ?? drag.tabWidth;
          const rightMidX = naturalLeft + drag.tabWidth + drag.gapPx + rightW / 2;
          if (unclampedMidX > rightMidX || moveEvent.clientX > rightMidX) {
            if (!swappedThisMove) {
              workingTabs = buildActiveTabSnapshot(workingTabs);
              swappedThisMove = true;
            }
            const next = [...workingTabs];
            const tmp = next[idx];
            next[idx] = next[idx + 1];
            next[idx + 1] = tmp;
            workingTabs = next;

            const shift = rightW + drag.gapPx;
            drag.originClientX += shift;
            naturalLeft += shift;
            idx += 1;
            flipsToQueue.push({ tabId: rightTab.id, fromDeltaX: drag.tabWidth + drag.gapPx });

            rawDeltaX = moveEvent.clientX - drag.originClientX;
            unclampedMidX = naturalLeft + rawDeltaX + drag.tabWidth / 2;
          } else {
            break;
          }
        }

        // Live swap left whenever dragged tab's unclamped midpoint or pointer crosses the left neighbor's midpoint
        while (idx > 0) {
          const leftTab = workingTabs[idx - 1];
          const leftW = drag.widthsById[leftTab.id] ?? drag.tabWidth;
          const leftMidX = naturalLeft - drag.gapPx - leftW / 2;
          if (unclampedMidX < leftMidX || moveEvent.clientX < leftMidX) {
            if (!swappedThisMove) {
              workingTabs = buildActiveTabSnapshot(workingTabs);
              swappedThisMove = true;
            }
            const next = [...workingTabs];
            const tmp = next[idx];
            next[idx] = next[idx - 1];
            next[idx - 1] = tmp;
            workingTabs = next;

            const shift = leftW + drag.gapPx;
            drag.originClientX -= shift;
            naturalLeft -= shift;
            idx -= 1;
            flipsToQueue.push({ tabId: leftTab.id, fromDeltaX: -(drag.tabWidth + drag.gapPx) });

            rawDeltaX = moveEvent.clientX - drag.originClientX;
            unclampedMidX = naturalLeft + rawDeltaX + drag.tabWidth / 2;
          } else {
            break;
          }
        }

        const minDeltaX = drag.stripMinLeft - naturalLeft;
        const maxDeltaX = drag.stripMaxRight - drag.tabWidth - naturalLeft;
        const clampedDeltaX = Math.max(minDeltaX, Math.min(maxDeltaX, rawDeltaX));

        if (swappedThisMove) {
          drag.didReorder = true;
          pendingTabFlipsRef.current.push(...flipsToQueue);
          docTabsRef.current = workingTabs;
          setDocTabs(workingTabs);
        }

        setTabDragVisual({ tabId: drag.tabId, offsetX: clampedDeltaX, isDetaching: false });
      };

      const finishDrag = (endEvent?: PointerEvent, cancelled = false) => {
        const drag = tabPointerDragRef.current;
        if (!drag) return;
        if (endEvent && endEvent.pointerId !== drag.pointerId) return;

        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerCancel);
        window.removeEventListener('keydown', onKeyDown, true);
        tabPointerCleanupRef.current = null;
        tabPointerDragRef.current = null;

        if (drag.isDragging) {
          document.body.style.userSelect = drag.prevBodyUserSelect;
          setTabDragVisual(null);
          setTabDetachPreview(null);
          suppressNextTabClickRef.current = true;
          window.setTimeout(() => {
            suppressNextTabClickRef.current = false;
          }, 0);

          if (!cancelled && drag.isDetaching) {
            void detachTabToNewWindowRef.current?.(drag.tabId);
            return;
          }

          if (drag.didReorder) {
            const finalTabs = docTabsRef.current;
            const persistedIds = finalTabs.filter((t) => Boolean(t.pdfBytes)).map((t) => t.id);
            const activeTab = finalTabs.find((t) => t.id === activeDocTabIdRef.current);
            void savePersistedSessionMeta(
              activeTab?.pdfBytes ? activeTab.id : persistedIds[0] ?? null,
              persistedIds
            );
          }
        }
      };

      const onPointerUp = (upEvent: PointerEvent) => finishDrag(upEvent, false);
      const onPointerCancel = (cancelEvent: PointerEvent) => finishDrag(cancelEvent, true);
      const onKeyDown = (keyEvent: KeyboardEvent) => {
        if (keyEvent.key !== 'Escape') return;
        const drag = tabPointerDragRef.current;
        if (!drag || !drag.isDragging) return;
        keyEvent.preventDefault();
        keyEvent.stopPropagation();
        finishDrag(undefined, true);
      };

      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerCancel);
      window.addEventListener('keydown', onKeyDown, true);
      tabPointerCleanupRef.current = () => finishDrag(undefined, true);
    },
    [buildActiveTabSnapshot]
  );

  // Cancel any active background OCR job scoped to a tab
  const cancelOcrJobForTab = useCallback((tabId: string | null) => {
    if (!tabId) return;
    const ctrl = ocrJobAbortRefs.current[tabId];
    if (ctrl) {
      ctrl.abort();
      delete ocrJobAbortRefs.current[tabId];
    }
    setOcrJobsByTab((prev) => {
      const existing = prev[tabId];
      if (!existing) return prev;
      return {
        ...prev,
        [tabId]: { ...existing, status: 'cancelling' },
      };
    });
  }, []);

  const cancelDeskewJobForTab = useCallback((tabId: string | null | undefined) => {
    if (!tabId) return;
    const ctrl = deskewJobAbortRefs.current[tabId];
    if (ctrl) {
      ctrl.abort();
    }
    deskewKeepAllWhenDoneByTabRef.current[tabId] = false;
    setDeskewJobsByTab((prev) => {
      const existing = prev[tabId];
      if (!existing) return prev;
      getOcrGeometryEngine().cancelJob(existing.jobId);
      return {
        ...prev,
        [tabId]: { ...existing, status: 'cancelling', keepAllWhenDone: false },
      };
    });
  }, []);

  // Shared per-tab resource cleanup for single and batch tab closes
  const cleanupClosedTabResources = useCallback(
    (tabIds: string[]) => {
      if (tabIds.length === 0) return;
      const closedIdSet = new Set(tabIds);
      for (const tabId of tabIds) {
        cancelOcrJobForTab(tabId);
        cancelDeskewJobForTab(tabId);
        cancelDocSnapTasks(tabId);
        invalidateDocSnapTargets(tabId);
        pageRenderCache.destroyTabPdfDoc(tabId);
        pageRenderCache.invalidateTab(tabId);
        pageRenderCache.unregisterPdfiumDocument(tabId);
        delete diskSyncedBytesByTabRef.current[tabId];
        void deleteUndoBlobsForTab(tabId);
        clearBlueprintSheetMetaCache(tabId);
        clearPageDataHubTab(tabId);
        getOcrGeometryEngine().clearDocCache(tabId);
        delete bgSanitizePromisesRef.current[tabId];
        delete tabScrollMapRef.current[tabId];
        delete viewHistoryByTabRef.current[tabId];
        delete pageTransformHistoryByTabRef.current[tabId];
        delete savedFileHandleByTabRef.current[tabId];
        delete printSettingsByTabRef.current[tabId];
        delete cleanBaselineByTabRef.current[tabId];
        deletePersistedTabFilePath(tabId);
        autoScanTriggeredTabsRef.current.delete(tabId);
        pendingDigitalAutoRotateTabsRef.current.delete(tabId);
        digitalAutoRotateTriggeredTabsRef.current.delete(tabId);
        void deletePersistedTab(tabId);
      }

      const omitClosedTabs = <T,>(prev: Record<string, T>): Record<string, T> => {
        let changed = false;
        for (const id of closedIdSet) {
          if (id in prev) {
            changed = true;
            break;
          }
        }
        if (!changed) return prev;
        const next = { ...prev };
        for (const id of closedIdSet) {
          delete next[id];
        }
        return next;
      };

      setBgSanitizeProgressByTab(omitClosedTabs);
      setOcrJobsByTab(omitClosedTabs);
      setDeskewJobsByTab(omitClosedTabs);
      setPostOcrHeadsUpByTab(omitClosedTabs);
      setStraightenInspectionByTab(omitClosedTabs);
      setDeskewDiagnosticsByTab(omitClosedTabs);
      setDeskewBatchSummaryByTab(omitClosedTabs);
      setDirtyTabIds(omitClosedTabs);
      setAutoScanRunningByTab(omitClosedTabs);
      setTabUiByTabId(omitClosedTabs);
    },
    [cancelOcrJobForTab, cancelDeskewJobForTab, deletePersistedTabFilePath]
  );

  // Reset active workspace state to clean landing drop zone when zero tabs remain
  const resetWorkspaceToCleanEmpty = useCallback(() => {
    clearViewHistoryTimers();
    viewHistoryRestoreNonceRef.current += 1;
    isRestoringViewRef.current = false;
    syncActiveTabViewHistoryState(null);
    pendingScrollRestoreRef.current = null;
    setActiveDocTabId(null);
    setOriginalRawPdfBytes(null);
    setPdfBytes(null);
    setPdfDoc(null);
    setNumPages(0);
    setFileName('');
    setPageDimensions({});
    setImportedPageGroups([]);
    setPageQueues([]);
    setActivePageQueueId(null);
    resetAutoAddSession();
    setLastQueuedPage(null);
    setAnnotations([]);
    setUndoStack([]);
    setRedoStack([]);
    setSelectedAnnotationIds([]);
    setRichTextSelection(null);
    setInsertionMode(false);
    setInsertionModalOpen(false);
    setOcrBlocks([]);
    setOcrPageMeta({});
    setDetectedLinesByPage({});
    setPageTriageByPage({});
    setSearchMatches([]);
    setSearchHasUnocrdScannedPage(false);
    setSnapSettingsOpen(false);
    setActiveDebugHighlight(null);
    setCurrentPage(1);
    if (lockedToolRef.current === null) {
      setActiveTab((prev) => (prev === 'format' || prev === 'align' ? 'home' : prev));
    }
    void savePersistedSessionMeta(null, []);
  }, [
    clearViewHistoryTimers,
    syncActiveTabViewHistoryState,
    setAnnotations,
    setUndoStack,
    setRedoStack,
    setSelectedAnnotationIds,
  ]);

  // Immediately close a document tab and activate neighbor or return to clean landing drop zone
  const executeCloseDocTab = useCallback(
    (tabId: string) => {
      const currentList = buildActiveTabSnapshot(docTabsRef.current);
      const idx = currentList.findIndex((t) => t.id === tabId);
      if (idx === -1) return;

      cleanupClosedTabResources([tabId]);
      const remaining = currentList.filter((t) => t.id !== tabId);
      docTabsRef.current = remaining;
      setDocTabs(remaining);
      const persistedIds = remaining.filter((t) => Boolean(t.pdfBytes)).map((t) => t.id);

      if (activeDocTabIdRef.current === tabId) {
        if (remaining.length > 0) {
          const nextTab = remaining[Math.min(idx, remaining.length - 1)];
          void savePersistedSessionMeta(
            nextTab.pdfBytes ? nextTab.id : persistedIds[0] ?? null,
            persistedIds
          );
          hydrateTabToWorkspace(nextTab);
        } else {
          const desktop = getDesktopBridge();
          if (desktop?.forceCloseWindow) {
            void (async () => {
              try {
                const winCount = desktop.getWindowCount ? await desktop.getWindowCount() : 1;
                if (winCount > 1) {
                  await desktop.forceCloseWindow!();
                  return;
                }
              } catch (err) {
                console.warn('Failed to close empty HezPDF window:', err);
              }
              resetWorkspaceToCleanEmpty();
            })();
          } else {
            resetWorkspaceToCleanEmpty();
          }
        }
      } else {
        const activeTabObj = remaining.find((t) => t.id === activeDocTabIdRef.current);
        void savePersistedSessionMeta(
          activeTabObj?.pdfBytes ? activeTabObj.id : persistedIds[0] ?? null,
          persistedIds
        );
      }
    },
    [
      buildActiveTabSnapshot,
      cleanupClosedTabResources,
      hydrateTabToWorkspace,
      resetWorkspaceToCleanEmpty,
    ]
  );

  // Immediately batch-close all tabs to the right of anchorTabId with full per-tab resource cleanup
  const executeCloseTabsToRight = useCallback(
    (anchorTabId: string) => {
      const currentList = buildActiveTabSnapshot(docTabsRef.current);
      const anchorIdx = currentList.findIndex((t) => t.id === anchorTabId);
      if (anchorIdx === -1 || anchorIdx >= currentList.length - 1) return;

      const tabsToClose = currentList.slice(anchorIdx + 1);
      const closedIdSet = new Set(tabsToClose.map((t) => t.id));
      const remaining = currentList.slice(0, anchorIdx + 1);

      cleanupClosedTabResources(tabsToClose.map((t) => t.id));

      docTabsRef.current = remaining;
      setDocTabs(remaining);
      const persistedIds = remaining.filter((t) => Boolean(t.pdfBytes)).map((t) => t.id);

      if (activeDocTabIdRef.current && closedIdSet.has(activeDocTabIdRef.current)) {
        const anchorTab = remaining[anchorIdx];
        void savePersistedSessionMeta(
          anchorTab.pdfBytes ? anchorTab.id : persistedIds[0] ?? null,
          persistedIds
        );
        hydrateTabToWorkspace(anchorTab);
      } else {
        const activeTabObj = remaining.find((t) => t.id === activeDocTabIdRef.current);
        void savePersistedSessionMeta(
          activeTabObj?.pdfBytes ? activeTabObj.id : persistedIds[0] ?? null,
          persistedIds
        );
      }
    },
    [buildActiveTabSnapshot, cleanupClosedTabResources, hydrateTabToWorkspace]
  );

  // Immediately batch-close every tab except keepTabId with full per-tab resource cleanup
  const executeCloseOtherTabs = useCallback(
    (keepTabId: string) => {
      const currentList = buildActiveTabSnapshot(docTabsRef.current);
      const keepTab = currentList.find((t) => t.id === keepTabId);
      if (!keepTab || currentList.length <= 1) return;

      const tabsToClose = currentList.filter((t) => t.id !== keepTabId);
      if (tabsToClose.length === 0) return;
      const closedIdSet = new Set(tabsToClose.map((t) => t.id));
      const remaining = [keepTab];

      cleanupClosedTabResources(tabsToClose.map((t) => t.id));

      docTabsRef.current = remaining;
      setDocTabs(remaining);
      const persistedIds = remaining.filter((t) => Boolean(t.pdfBytes)).map((t) => t.id);
      void savePersistedSessionMeta(
        keepTab.pdfBytes ? keepTab.id : persistedIds[0] ?? null,
        persistedIds
      );

      if (activeDocTabIdRef.current && closedIdSet.has(activeDocTabIdRef.current)) {
        hydrateTabToWorkspace(keepTab);
      }
    },
    [buildActiveTabSnapshot, cleanupClosedTabResources, hydrateTabToWorkspace]
  );

  // Immediately batch-close all open tabs and reset workspace to clean empty landing state
  const executeCloseAllTabs = useCallback(() => {
    const currentList = buildActiveTabSnapshot(docTabsRef.current);
    if (currentList.length === 0) return;
    if (currentList.length === 1 && !currentList[0]?.pdfBytes) return;

    cleanupClosedTabResources(currentList.map((t) => t.id));

    docTabsRef.current = [];
    setDocTabs([]);
    const desktop = getDesktopBridge();
    if (desktop?.forceCloseWindow) {
      void (async () => {
        try {
          const winCount = desktop.getWindowCount ? await desktop.getWindowCount() : 1;
          if (winCount > 1) {
            await desktop.forceCloseWindow!();
            return;
          }
        } catch (err) {
          console.warn('Failed to close empty HezPDF window:', err);
        }
        resetWorkspaceToCleanEmpty();
      })();
    } else {
      resetWorkspaceToCleanEmpty();
    }
  }, [buildActiveTabSnapshot, cleanupClosedTabResources, resetWorkspaceToCleanEmpty]);

  // Guarded tab-close handlers that open the 3-button Save / Don't Save / Cancel modal if closing dirty tab(s)
  const handleCloseDocTab = useCallback(
    (tabId: string) => {
      const target = docTabsRef.current.find((t) => t.id === tabId);
      if (!target) return;
      if (
        generalSettingsRef.current.confirmCloseUnsavedTabs !== false &&
        Boolean(dirtyTabIdsRef.current[target.id]) &&
        Boolean(target.pdfBytes)
      ) {
        setPendingCloseAction({
          kind: 'tabs',
          mode: 'single',
          targetTabId: tabId,
          dirtyTabIds: [target.id],
        });
        return;
      }
      executeCloseDocTab(tabId);
    },
    [executeCloseDocTab]
  );

  const handleCloseTabsToRight = useCallback(
    (anchorTabId: string) => {
      const currentList = docTabsRef.current;
      const anchorIdx = currentList.findIndex((t) => t.id === anchorTabId);
      if (anchorIdx === -1 || anchorIdx >= currentList.length - 1) return;

      if (generalSettingsRef.current.confirmCloseUnsavedTabs !== false) {
        const tabsToClose = currentList.slice(anchorIdx + 1);
        const dirtyIds = tabsToClose
          .filter((t) => Boolean(dirtyTabIdsRef.current[t.id]) && Boolean(t.pdfBytes))
          .map((t) => t.id);
        if (dirtyIds.length > 0) {
          setPendingCloseAction({
            kind: 'tabs',
            mode: 'right',
            targetTabId: anchorTabId,
            dirtyTabIds: dirtyIds,
          });
          return;
        }
      }
      executeCloseTabsToRight(anchorTabId);
    },
    [executeCloseTabsToRight]
  );

  const handleCloseOtherTabs = useCallback(
    (keepTabId: string) => {
      const currentList = docTabsRef.current;
      const keepTab = currentList.find((t) => t.id === keepTabId);
      if (!keepTab || currentList.length <= 1) return;

      const tabsToClose = currentList.filter((t) => t.id !== keepTabId);
      if (tabsToClose.length === 0) return;
      if (generalSettingsRef.current.confirmCloseUnsavedTabs !== false) {
        const dirtyIds = tabsToClose
          .filter((t) => Boolean(dirtyTabIdsRef.current[t.id]) && Boolean(t.pdfBytes))
          .map((t) => t.id);
        if (dirtyIds.length > 0) {
          setPendingCloseAction({
            kind: 'tabs',
            mode: 'other',
            targetTabId: keepTabId,
            dirtyTabIds: dirtyIds,
          });
          return;
        }
      }
      executeCloseOtherTabs(keepTabId);
    },
    [executeCloseOtherTabs]
  );

  const handleCloseAllTabs = useCallback(() => {
    const currentList = docTabsRef.current;
    if (currentList.length === 0) return;
    if (currentList.length === 1 && !currentList[0]?.pdfBytes) return;

    if (generalSettingsRef.current.confirmCloseUnsavedTabs !== false) {
      const dirtyIds = currentList
        .filter((t) => Boolean(dirtyTabIdsRef.current[t.id]) && Boolean(t.pdfBytes))
        .map((t) => t.id);
      if (dirtyIds.length > 0) {
        setPendingCloseAction({
          kind: 'tabs',
          mode: 'all',
          dirtyTabIds: dirtyIds,
        });
        return;
      }
    }
    executeCloseAllTabs();
  }, [executeCloseAllTabs]);

  // Run 3-tier PDF sanitization in the background right after instant PDF.js open
  const startBackgroundSanitizationForTab = useCallback(
    (tabId: string, sourceBytes: Uint8Array, tabFileName: string, isHezProject = false) => {
      const startedAt = Date.now();
      setBgSanitizeProgressByTab((prev) => ({
        ...prev,
        [tabId]: {
          status: 'running',
          tier: 1,
          stage: 'Loading PDF structure',
          completed: 0,
          total: 1,
          fraction: 0,
          startedAt,
          finishedAt: null,
        },
      }));

      let promise: Promise<Uint8Array | null> | null = null;
      promise = (async (): Promise<Uint8Array | null> => {
        try {
          const result = await sanitizeAndNormalizePdf(
            sourceBytes,
            requestPdfPassword(tabFileName),
            (p) => {
              if (!docTabsRef.current.some((t) => t.id === tabId)) return;
              setBgSanitizeProgressByTab((prev) => ({
                ...prev,
                [tabId]: {
                  ...p,
                  startedAt,
                  finishedAt: p.status === 'done' ? Date.now() : null,
                },
              }));
            }
          );

          if (!docTabsRef.current.some((t) => t.id === tabId)) {
            return null;
          }

          const sanitizedBytes = result.cleanPdfBytes;
          let workingBytes = sanitizedBytes;
          let ingestedAnnotations: PdfAnnotation[] = [];

          if (!isHezProject && result.hasIngestableAnnotations !== false) {
            try {
              const ingested = await ingestPdfAnnotations(sanitizedBytes);
              if (ingested.ingestedAnnotations.length > 0) {
                workingBytes = ingested.cleanedBytes;
                ingestedAnnotations = ingested.ingestedAnnotations;
              }
            } catch (ingestErr) {
              console.warn(`PDF annotation ingestion skipped for "${tabFileName}":`, ingestErr);
            }
          }

          if (!docTabsRef.current.some((t) => t.id === tabId)) {
            return null;
          }

          const hasIngestedAnnots = ingestedAnnotations.length > 0;
          const isSilentTier1 =
            !hasIngestedAnnots && result.tierUsed === 1 && !result.wasRepairedOrUnlocked;

          const mergeIngestedAnnotations = (existing: PdfAnnotation[]): PdfAnnotation[] => {
            if (!hasIngestedAnnots) return existing;
            const seenIds = new Set<string>();
            const merged: PdfAnnotation[] = [];
            for (const annot of ingestedAnnotations) {
              if (!seenIds.has(annot.id)) {
                seenIds.add(annot.id);
                merged.push(annot);
              }
            }
            for (const annot of existing) {
              if (!seenIds.has(annot.id)) {
                seenIds.add(annot.id);
                merged.push(annot);
              }
            }
            return merged;
          };

          const isActiveTab = activeDocTabIdRef.current === tabId;
          const existingBaseline = cleanBaselineByTabRef.current[tabId];
          const hasPendingActiveEdits =
            isActiveTab &&
            Boolean(existingBaseline) &&
            (existingBaseline.pdfBytes !== pdfBytesRef.current ||
              existingBaseline.annotations !== annotationsRef.current ||
              existingBaseline.ocrBlocks !== ocrBlocksRef.current ||
              existingBaseline.pageQueuesKey !== JSON.stringify(pageQueuesRef.current || []));
          const wasAlreadyDirty = Boolean(dirtyTabIdsRef.current[tabId]) || hasPendingActiveEdits;
          const nextActiveAnnotations =
            isActiveTab && hasIngestedAnnots
              ? mergeIngestedAnnotations(annotationsRef.current)
              : null;

          const updatedTabs = docTabsRef.current.map((t) => {
            if (t.id !== tabId) return t;
            const nextOrig =
              !isHezProject || t.originalRawPdfBytes === sourceBytes
                ? sanitizedBytes
                : t.originalRawPdfBytes;
            const nextAnnotations = hasIngestedAnnots
              ? nextActiveAnnotations ?? mergeIngestedAnnotations(t.annotations)
              : t.annotations;
            return {
              ...t,
              pdfBytes: workingBytes,
              originalRawPdfBytes: nextOrig,
              annotations: nextAnnotations,
              updatedAt: Date.now(),
            };
          });
          docTabsRef.current = updatedTabs;
          setDocTabs(updatedTabs);
          if (hasIngestedAnnots) {
            setIngestedTabIds((prev) => (prev[tabId] ? prev : { ...prev, [tabId]: true }));
          }

          const updatedTab = updatedTabs.find((t) => t.id === tabId);
          // Re-baseline clean tabs after background sanitization/ingestion so freshly opened PDFs stay clean
          if (!wasAlreadyDirty) {
            const nextBaselineAnnotations = isActiveTab
              ? nextActiveAnnotations ?? annotationsRef.current
              : updatedTab?.annotations ?? existingBaseline?.annotations ?? [];
            cleanBaselineByTabRef.current[tabId] = {
              pdfBytes: workingBytes,
              annotations: nextBaselineAnnotations,
              ocrBlocks: existingBaseline?.ocrBlocks ?? updatedTab?.ocrBlocks ?? [],
              pageQueuesKey:
                existingBaseline?.pageQueuesKey ?? JSON.stringify(updatedTab?.pageQueues || []),
            };
          }
          void savePersistedTabBinary(
            tabId,
            updatedTab?.originalRawPdfBytes || sanitizedBytes,
            workingBytes
          );

          if (!isSilentTier1) {
            delete diskSyncedBytesByTabRef.current[tabId];
            pageRenderCache.invalidateTab(tabId);
            const sanitizedRev = pageRenderCache.getTabRevision(tabId);
            clearBlueprintSheetMetaCache(tabId);
            clearPageDataHubRevision(tabId, sanitizedRev);
            invalidateDocSnapTargets(tabId);
            registerTabWithPdfium(tabId, sanitizedRev, workingBytes, updatedTab?.filePath ?? null);
          } else {
            const diskEntry = diskSyncedBytesByTabRef.current[tabId];
            if (diskEntry && diskEntry.bytes === sourceBytes) {
              diskEntry.bytes = workingBytes;
            }
            pageRenderCache.updateTabBytesRefSilently(tabId, workingBytes);
          }

          if (isActiveTab) {
            pdfBytesRef.current = workingBytes;
            if (!isHezProject || originalRawPdfBytesRef.current === sourceBytes) {
              originalRawPdfBytesRef.current = sanitizedBytes;
              setOriginalRawPdfBytes(sanitizedBytes);
            }
            if (hasIngestedAnnots) {
              setAnnotations(nextActiveAnnotations ?? mergeIngestedAnnotations(annotationsRef.current));
              setPdfBytes(workingBytes);
              showToast(
                `Loaded ${ingestedAnnotations.length} editable PDF annotation${
                  ingestedAnnotations.length === 1 ? '' : 's'
                }`
              );
            } else if (isSilentTier1) {
              if (pdfDocRef.current && pdfDocForBytesRef.current === sourceBytes) {
                silentSanitizedBytesRef.current = workingBytes;
              }
              setPdfBytes(workingBytes);
            } else {
              setPdfBytes(workingBytes);
              if (result.tierUsed === 3) {
                showToast('Document visually repaired for compatibility');
              } else if (result.tierUsed === 2) {
                showToast('Document unlocked & repaired');
              }
            }
          } else if (hasIngestedAnnots) {
            showToast(
              `${tabFileName}: Loaded ${ingestedAnnotations.length} editable PDF annotation${
                ingestedAnnotations.length === 1 ? '' : 's'
              }`
            );
          } else if (!isSilentTier1) {
            if (result.tierUsed === 3) {
              showToast(`${tabFileName}: Document visually repaired for compatibility`);
            } else if (result.tierUsed === 2) {
              showToast(`${tabFileName}: Document unlocked & repaired`);
            }
          }

          setBgSanitizeProgressByTab((prev) => {
            const existing = prev[tabId];
            return {
              ...prev,
              [tabId]: {
                status: 'done',
                tier: result.tierUsed,
                stage: 'Complete',
                completed: existing?.total ?? 1,
                total: existing?.total ?? 1,
                fraction: 1,
                startedAt,
                finishedAt: Date.now(),
              },
            };
          });

          return workingBytes;
        } catch (err) {
          if (!docTabsRef.current.some((t) => t.id === tabId)) {
            return null;
          }
          const msg = err instanceof Error ? err.message : String(err);
          console.warn(`Background PDF sanitization failed for "${tabFileName}":`, err);
          setBgSanitizeProgressByTab((prev) => {
            const existing = prev[tabId];
            return {
              ...prev,
              [tabId]: {
                status: 'error',
                tier: existing?.tier ?? 1,
                stage: 'Error',
                completed: existing?.completed ?? 0,
                total: existing?.total ?? 1,
                fraction: existing?.fraction ?? 0,
                startedAt,
                finishedAt: Date.now(),
                errorMessage: msg,
              },
            };
          });
          return null;
        } finally {
          if (bgSanitizePromisesRef.current[tabId] === promise) {
            delete bgSanitizePromisesRef.current[tabId];
          }
        }
      })();

      bgSanitizePromisesRef.current[tabId] = promise;
    },
    [requestPdfPassword, setAnnotations, showToast]
  );

  // Wait for any in-flight background sanitization before mutating, saving, exporting, or printing
  const awaitTabSanitizationIfPending = useCallback(
    async (tabId: string | null, actionLabel: string): Promise<Uint8Array | null> => {
      if (!tabId) return pdfBytesRef.current;
      const pending = bgSanitizePromisesRef.current[tabId];
      if (pending) {
        showToast(`Finishing background PDF preparation before ${actionLabel}...`);
        const finalized = await pending;
        if (finalized) {
          return finalized;
        }
      }
      return pdfBytesRef.current;
    },
    [showToast]
  );

  // Sample up to the first 5 pages for both text and raster-vs-vector paint operators so pure
  // vector drawings (e.g. CAD blueprints) are never misclassified as scanned PDFs.
  const assessPdfScanStatus = useCallback(async (bytes: Uint8Array) => {
    const task = createPdfJsLoadingTask(bytes);
    try {
      const doc = await task.promise;
      const totalPages = doc.numPages;
      const sampleCount = Math.min(totalPages, 5);
      if (sampleCount <= 0) {
        return {
          ...classifyExtractedTextPagesAsScan([]),
          isScannedOrLowText: false,
          numPages: 0,
        };
      }

      const { OPS } = pdfjsLib;
      const nonMarkupSubtypes = new Set(['Link', 'Widget', 'Popup', 'PrinterMark', 'TrapNet']);
      const effectiveCharCounts: number[] = [];
      let scanCandidateCount = 0;

      for (let p = 1; p <= sampleCount; p++) {
        const page = await doc.getPage(p);
        try {
          const [tc, opList, pageAnnots] = await Promise.all([
            page.getTextContent(),
            page.getOperatorList(),
            page.getAnnotations(),
          ]);

          const hasMarkupAnnotation = Array.isArray(pageAnnots)
            ? pageAnnots.some(
                (annot) =>
                  typeof annot?.subtype === 'string' &&
                  annot.subtype.length > 0 &&
                  !nonMarkupSubtypes.has(annot.subtype)
              )
            : false;
          if (hasMarkupAnnotation) {
            return {
              ...classifyExtractedTextPagesAsScan([]),
              isScannedOrLowText: false,
              numPages: totalPages,
            };
          }

          let chars = 0;
          for (const item of tc.items) {
            if ('str' in item && typeof item.str === 'string') {
              chars += item.str.replace(/\s+/g, '').length;
            }
          }

          let hasImageOp = false;
          let vectorOpCount = 0;
          const fnArray = opList.fnArray;
          for (let i = 0; i < fnArray.length; i++) {
            const fn = fnArray[i];
            if (
              fn === OPS.paintImageXObject ||
              fn === OPS.paintImageXObjectRepeat ||
              fn === OPS.paintImageMaskXObject ||
              fn === OPS.paintImageMaskXObjectGroup ||
              fn === OPS.paintImageMaskXObjectRepeat
            ) {
              hasImageOp = true;
            } else if (
              fn === OPS.constructPath ||
              fn === OPS.stroke ||
              fn === OPS.closeStroke ||
              fn === OPS.fill ||
              fn === OPS.eoFill ||
              fn === OPS.fillStroke ||
              fn === OPS.eoFillStroke ||
              fn === OPS.closeFillStroke ||
              fn === OPS.closeEOFillStroke
            ) {
              vectorOpCount += 1;
            }
          }

          const isScanCandidate = chars < 40 && hasImageOp && vectorOpCount < 250;
          if (isScanCandidate) {
            scanCandidateCount += 1;
            effectiveCharCounts.push(chars);
          } else {
            effectiveCharCounts.push(Math.max(chars, 1000));
          }
        } finally {
          try {
            page.cleanup();
          } catch {
            // ignore
          }
        }
      }

      const baseClassification = classifyExtractedTextPagesAsScan(effectiveCharCounts);
      const isScannedOrLowText =
        baseClassification.isScannedOrLowText &&
        scanCandidateCount > 0 &&
        scanCandidateCount / sampleCount >= 0.5;

      return {
        ...baseClassification,
        isScannedOrLowText,
        numPages: totalPages,
      };
    } finally {
      try {
        void task.destroy();
      } catch {
        // ignore
      }
    }
  }, []);

  // Automatic hands-off scan pipeline for newly opened scanned/low-text PDFs:
  // 1) Coarse orientation -> 2) Single-pass deskew -> 3) Fast OCR (<=5p auto, >5p prompt)
  const runAutoScanFixPipeline = async (tab: PdfDocumentTab) => {
    if (!tab.pdfBytes || tab.hasEmbeddedHez) return;
    if (tab.ocrBlocks.length > 0 || Object.keys(tab.ocrPageMeta || {}).length > 0) return;
    if (autoScanTriggeredTabsRef.current.has(tab.id)) return;
    autoScanTriggeredTabsRef.current.add(tab.id);
    setAutoScanRunningByTab((prev) => ({ ...prev, [tab.id]: true }));

    try {
      const assessment = await assessPdfScanStatus(tab.pdfBytes);
      if (!assessment.isScannedOrLowText || assessment.numPages <= 0) {
        return;
      }
      if (!docTabsRef.current.some((t) => t.id === tab.id)) {
        return;
      }

      // If background sanitization is still running for this scanned tab, wait before deskew mutates bytes
      const pendingSanitize = bgSanitizePromisesRef.current[tab.id];
      const sanitizedBytes = pendingSanitize ? await pendingSanitize : null;
      if (!docTabsRef.current.some((t) => t.id === tab.id)) {
        return;
      }
      const latestTab = docTabsRef.current.find((t) => t.id === tab.id) || tab;
      if ((latestTab.annotations?.length ?? 0) > 0) {
        return;
      }
      const workingInitialBytes = sanitizedBytes || latestTab.pdfBytes || tab.pdfBytes;
      if (!workingInitialBytes) return;

      const allPages = Array.from({ length: assessment.numPages }, (_, i) => i + 1);
      const res = await estimateAndStraightenPages(allPages, {
        detectCoarseFirst: true,
        colorMode: 'auto-clean',
        explicitContext: {
          tabId: tab.id,
          initialBytes: workingInitialBytes,
          initialOriginalRawBytes: latestTab.originalRawPdfBytes ?? workingInitialBytes,
          initialAnnotations: latestTab.annotations || [],
          initialPageDimensions: latestTab.pageDimensions || {},
          initialOcrBlocks: latestTab.ocrBlocks || [],
          initialOcrPageMeta: latestTab.ocrPageMeta || {},
          initialDetectedLines: latestTab.detectedLinesByPage || {},
        },
      });
      if (!res || res.cancelled) return;
      if (!docTabsRef.current.some((t) => t.id === tab.id)) return;

      if (assessment.numPages <= 5) {
        void startBackgroundOcrJob(tab.id, allPages, 'fast', res.workingBytes);
      } else if (activeDocTabIdRef.current === tab.id) {
        setOcrOptionsDefaultSpeedMode('fast');
        setOcrOptionsModalOpen(true);
      } else {
        showToast(
          `Fixed orientation & skew on ${assessment.numPages}-page scan. Open Fix Scan to run OCR.`
        );
      }
    } catch (err) {
      console.error('Automatic scan-fix pipeline failed:', err);
    } finally {
      setAutoScanRunningByTab((prev) => {
        if (!(tab.id in prev)) return prev;
        const next = { ...prev };
        delete next[tab.id];
        return next;
      });
    }
  };

  // Lightweight digital (non-scan) PDF auto-rotation based on PDF.js text transform matrices.
  // Skips blueprint mode and any large-format page (> 17" on either side).
  const LARGE_FORMAT_MAX_SIDE_PT = 17 * 72; // 1224 pt

  const detectDigitalPageRotationDelta = async (
    page: PDFPageProxy
  ): Promise<0 | 90 | 180 | 270> => {
    const vp = page.getViewport({ scale: 1 });
    if (vp.width > LARGE_FORMAT_MAX_SIDE_PT || vp.height > LARGE_FORMAT_MAX_SIDE_PT) {
      return 0;
    }
    const textContent = await page.getTextContent();
    let totalChars = 0;
    const bucketChars: Record<0 | 90 | 180 | 270, number> = {
      0: 0,
      90: 0,
      180: 0,
      270: 0,
    };
    for (const item of textContent.items) {
      if (
        !('str' in item) ||
        typeof item.str !== 'string' ||
        !Array.isArray(item.transform) ||
        item.transform.length < 6
      ) {
        continue;
      }
      const charCount = item.str.replace(/\s+/g, '').length;
      if (charCount === 0) continue;
      const tx = pdfjsLib.Util.transform(vp.transform, item.transform);
      const mag = Math.hypot(tx[0], tx[1]);
      if (!Number.isFinite(mag) || mag <= 0.001) continue;
      totalChars += charCount;
      const angleDeg = (Math.atan2(tx[1], tx[0]) * 180) / Math.PI;
      const nearestCardinal = ((((Math.round(angleDeg / 90) * 90) % 360) + 360) % 360) as
        | 0
        | 90
        | 180
        | 270;
      const angularDiff = Math.abs((((angleDeg - nearestCardinal) + 540) % 360) - 180);
      if (angularDiff <= 15) {
        bucketChars[nearestCardinal] += charCount;
      }
    }
    if (totalChars < 40) return 0;
    // Screen-space angle -> clockwise PDF /Rotate delta to make text upright (left-to-right):
    // 90° (reads downward) -> -90° (270° CW), 180° (upside down) -> 180°, 270° (reads upward) -> +90° CW
    if (bucketChars[90] / totalChars >= 0.85) return 270;
    if (bucketChars[180] / totalChars >= 0.85) return 180;
    if (bucketChars[270] / totalChars >= 0.85) return 90;
    return 0;
  };

  const isTabBlueprintForDigitalAutoRotate = (tabId: string): boolean => {
    const tab = docTabsRef.current.find((t) => t.id === tabId);
    if (!tab) return true;
    if (activeDocTabIdRef.current === tabId && viewModeRef.current === 'blueprint') {
      return true;
    }
    if (tab.viewMode === 'blueprint') return true;
    if (!tab.viewModeUserOverridden && hasBlueprintPageDimensions(tab.pageDimensions)) {
      return true;
    }
    return false;
  };

  const applyDigitalAutoRotationsForTab = async (
    tabId: string,
    deltasByPage: Record<number, 90 | 180 | 270>
  ): Promise<void> => {
    const entries = Object.entries(deltasByPage)
      .map(([pStr, delta]) => ({ pageNumber: Number(pStr), delta }))
      .filter((e) => Number.isInteger(e.pageNumber) && e.pageNumber >= 1)
      .sort((a, b) => a.pageNumber - b.pageNumber);
    if (entries.length === 0) return;

    // Wait for any in-flight background sanitization first so clean baseline is established
    // before we rotate, keeping the tab dirty to prompt saving the upright result.
    const pendingSanitize = bgSanitizePromisesRef.current[tabId];
    if (pendingSanitize) {
      await pendingSanitize;
    }
    if (!docTabsRef.current.some((t) => t.id === tabId)) return;
    if (isTabBlueprintForDigitalAutoRotate(tabId)) return;

    const rotatedPages = entries.map((e) => e.pageNumber);
    const rotatedSet = new Set(rotatedPages);

    await runWithDeskewPdfLock(tabId, async () => {
      const currentTab = docTabsRef.current.find((t) => t.id === tabId);
      if (!currentTab) return;
      const isActive = activeDocTabIdRef.current === tabId;
      const startBytes = isActive ? pdfBytesRef.current ?? currentTab.pdfBytes : currentTab.pdfBytes;
      if (!startBytes) return;

      const pagesByDelta: Record<number, number[]> = {};
      for (const { pageNumber, delta } of entries) {
        (pagesByDelta[delta] ??= []).push(pageNumber);
      }

      let nextBytes = startBytes;
      for (const [deltaStr, pages] of Object.entries(pagesByDelta)) {
        const delta = Number(deltaStr);
        if (delta !== 0 && pages.length > 0) {
          nextBytes = await rotatePdfPages(nextBytes, pages, delta);
        }
      }

      if (!docTabsRef.current.some((t) => t.id === tabId)) return;

      const reloadedDoc = await pageRenderCache.getOrLoadTabPdfDoc(tabId, nextBytes);
      await pageRenderCache.applyStructuralCacheTransform(
        tabId,
        { kind: 'rotate', pages: rotatedPages },
        'forward'
      );
      const nextRev = pageRenderCache.getTabRevision(tabId);
      clearPageDataHubRevision(tabId, nextRev);
      invalidateDocSnapTargets(tabId);
      const freshDims = await readFreshPageDimensionsFromDoc(reloadedDoc, rotatedPages);

      const rotateAnnotList = (
        list: PdfAnnotation[],
        dimsMap: Record<number, PageDimension>,
        ms: MeasureSettings
      ): PdfAnnotation[] => {
        if (list.length === 0) return list;
        let updated = list;
        for (const [deltaStr, pages] of Object.entries(pagesByDelta)) {
          const delta = Number(deltaStr);
          if (delta !== 0 && pages.length > 0) {
            updated = rotateAnnotationsForPages(updated, pages, delta, {
              recalculateMeasureText: ms.recalculateOnRotate,
              defaultMeasureSettings: ms,
              pageDimensions: dimsMap,
            });
          }
        }
        return updated;
      };

      const mergeRotatedDims = (
        prev: Record<number, PageDimension>
      ): Record<number, PageDimension> => {
        const nextDims = { ...prev };
        for (const { pageNumber, delta } of entries) {
          if (freshDims[pageNumber]) {
            nextDims[pageNumber] = freshDims[pageNumber];
            continue;
          }
          const existing = nextDims[pageNumber];
          if (!existing) continue;
          const swapsAxes = delta === 90 || delta === 270;
          nextDims[pageNumber] = {
            ...existing,
            width: swapsAxes ? existing.height : existing.width,
            height: swapsAxes ? existing.width : existing.height,
            rotation: (((existing.rotation + delta) % 360) + 360) % 360,
          };
        }
        return nextDims;
      };

      const tabHist = (pageTransformHistoryByTabRef.current[tabId] ??= {});
      for (const { pageNumber, delta } of entries) {
        const prevHist = tabHist[pageNumber] || {
          coarseDeg: 0,
          manualDeg: 0,
          isDeskewed: false,
          isColorCleaned: false,
        };
        tabHist[pageNumber] = {
          ...prevHist,
          coarseDeg: (((prevHist.coarseDeg + delta) % 360) + 360) % 360,
        };
      }
      setPageTransformRevision((n) => n + 1);

      const liveActive = activeDocTabIdRef.current === tabId;
      if (liveActive) {
        const nextAnnots = rotateAnnotList(
          annotationsRef.current,
          pageDimensionsRef.current,
          measureSettings
        );
        if (nextAnnots !== annotationsRef.current) {
          setAnnotations(nextAnnots);
        }
        setOcrBlocks((prev) => prev.filter((b) => !rotatedSet.has(b.pageNumber)));
        setOcrPageMeta((prev) => {
          const copy = { ...prev };
          rotatedPages.forEach((p) => delete copy[p]);
          return copy;
        });
        setDetectedLinesByPage((prev) => {
          const copy = { ...prev };
          rotatedPages.forEach((p) => delete copy[p]);
          return copy;
        });
        setSearchMatches([]);
        setPageDimensions(mergeRotatedDims);
        pdfDocForBytesRef.current = nextBytes;
        pdfBytesRef.current = nextBytes;
        setPdfDoc(reloadedDoc);
        setPdfDocRevision(nextRev);
        setPdfBytes(nextBytes);
      }

      const nextTabs = docTabsRef.current.map((t) => {
        if (t.id !== tabId) return t;
        const nextDims = mergeRotatedDims(t.pageDimensions || {});
        const nextAnnots = liveActive
          ? annotationsRef.current
          : rotateAnnotList(t.annotations || [], t.pageDimensions || {}, t.measureSettings);
        const nextOcrMeta = { ...(t.ocrPageMeta || {}) };
        rotatedPages.forEach((p) => delete nextOcrMeta[p]);
        const nextLines = { ...(t.detectedLinesByPage || {}) };
        rotatedPages.forEach((p) => delete nextLines[p]);
        return {
          ...t,
          pdfBytes: nextBytes,
          annotations: nextAnnots,
          pageDimensions: nextDims,
          ocrBlocks: (t.ocrBlocks || []).filter((b) => !rotatedSet.has(b.pageNumber)),
          ocrPageMeta: nextOcrMeta,
          detectedLinesByPage: nextLines,
          updatedAt: Date.now(),
        };
      });
      docTabsRef.current = nextTabs;
      setDocTabs(nextTabs);

      setDirtyTabIds((prev) => (prev[tabId] ? prev : { ...prev, [tabId]: true }));

      const updatedTab = nextTabs.find((t) => t.id === tabId);
      void savePersistedTabBinary(
        tabId,
        updatedTab?.originalRawPdfBytes || nextBytes,
        nextBytes
      );

      if (liveActive) {
        if (rotatedPages.length === 1) {
          showToast(`Auto-rotated Page ${rotatedPages[0]} upright`);
        } else {
          showToast(`Auto-rotated ${rotatedPages.length} pages upright`);
        }
      }
    });
  };

  const runDigitalAutoRotateForTab = async (tabId: string) => {
    const initialTab = docTabsRef.current.find((t) => t.id === tabId);
    if (!initialTab || initialTab.hasEmbeddedHez || !initialTab.pdfBytes) return;
    if (isTabBlueprintForDigitalAutoRotate(tabId)) return;

    const yieldToBrowser = () =>
      new Promise<void>((resolve) => {
        const ric = (
          globalThis as {
            requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => void;
          }
        ).requestIdleCallback;
        if (typeof ric === 'function') {
          ric(() => resolve(), { timeout: 120 });
        } else {
          globalThis.setTimeout(resolve, 0);
        }
      });

    try {
      const getTabPdfDoc = async (): Promise<PDFDocumentProxy | null> => {
        const latest = docTabsRef.current.find((t) => t.id === tabId);
        if (!latest?.pdfBytes) return null;
        if (activeDocTabIdRef.current === tabId && pdfDocRef.current) {
          return pdfDocRef.current;
        }
        const cached = pageRenderCache.getCachedTabPdfDoc(tabId, latest.pdfBytes);
        if (cached) return cached;
        return pageRenderCache.getOrLoadTabPdfDoc(tabId, latest.pdfBytes);
      };

      const doc1 = await getTabPdfDoc();
      if (!doc1 || doc1.numPages <= 0) return;
      if (!docTabsRef.current.some((t) => t.id === tabId)) return;
      if (isTabBlueprintForDigitalAutoRotate(tabId)) return;

      // 1. Check Page 1 immediately after it renders
      try {
        const page1 = await doc1.getPage(1);
        const delta1 = await detectDigitalPageRotationDelta(page1);
        if (delta1 !== 0 && docTabsRef.current.some((t) => t.id === tabId)) {
          await applyDigitalAutoRotationsForTab(tabId, { 1: delta1 });
        }
      } catch (err) {
        console.warn('Digital auto-rotate Page 1 check skipped:', err);
      }

      const totalPages = doc1.numPages;
      if (totalPages <= 1) return;

      // 2. Queue remaining pages (2..N) in the background so startup speed is unaffected
      await yieldToBrowser();
      if (!docTabsRef.current.some((t) => t.id === tabId)) return;
      if (isTabBlueprintForDigitalAutoRotate(tabId)) return;

      const docBg = await getTabPdfDoc();
      if (!docBg) return;

      const bgDeltas: Record<number, 90 | 180 | 270> = {};
      for (let pNum = 2; pNum <= docBg.numPages; pNum++) {
        if (!docTabsRef.current.some((t) => t.id === tabId)) return;
        if (isTabBlueprintForDigitalAutoRotate(tabId)) return;
        if (deskewJobsByTabRef.current[tabId]) return;
        try {
          const page = await docBg.getPage(pNum);
          const delta = await detectDigitalPageRotationDelta(page);
          if (delta !== 0) {
            bgDeltas[pNum] = delta;
          }
        } catch {
          // Ignore individual page inspection errors
        }
        if (pNum % 4 === 0) {
          await yieldToBrowser();
        }
      }

      if (Object.keys(bgDeltas).length > 0 && docTabsRef.current.some((t) => t.id === tabId)) {
        await applyDigitalAutoRotationsForTab(tabId, bgDeltas);
      }
    } catch (err) {
      console.warn('Digital auto-rotate skipped:', err);
    }
  };
  runDigitalAutoRotateForTabRef.current = (tabId: string) => {
    void runDigitalAutoRotateForTab(tabId);
  };

  // Shared pipeline for opening one or multiple PDF / .hez sources (browser FileList or desktop bridge)
  const openIncomingPdfSources = async (
    incomingSources: Array<{
      name: string;
      bytes?: Uint8Array;
      readBytes?: () => Promise<Uint8Array>;
      filePath?: string | null;
    }>,
    options?: { sourceKind?: 'os' | 'drag-drop' | 'import'; forceCurrentWindow?: boolean }
  ) => {
    if (incomingSources.length === 0) {
      showToast('Please select valid PDF file(s).');
      return;
    }

    const sourceKind = options?.sourceKind;
    const forceCurrentWindow = Boolean(options?.forceCurrentWindow);
    const currentGeneralSettings = generalSettingsRef.current;
    const hasOpenPdfInWindow = docTabsRef.current.some(
      (t) => Boolean(t.pdfBytes) || Boolean(t.isLoading)
    );
    if (!forceCurrentWindow && currentGeneralSettings.openPdfsInNewWindow && hasOpenPdfInWindow) {
      const shouldRouteToNewWindow =
        sourceKind === 'os' ||
        ((sourceKind === 'drag-drop' || sourceKind === 'import') &&
          currentGeneralSettings.openDraggedImportedInNewWindow);
      if (shouldRouteToNewWindow) {
        const desktop = getDesktopBridge();
        if (desktop?.openFilesInNewWindow) {
          try {
            const resolvedForNewWindow = await Promise.all(
              incomingSources.map(async (src) => ({
                name: src.name,
                bytes:
                  src.bytes && src.bytes.byteLength > 0
                    ? src.bytes
                    : src.readBytes
                    ? await src.readBytes()
                    : new Uint8Array(),
                path: src.filePath ?? null,
              }))
            );
            const routed = await desktop.openFilesInNewWindow(resolvedForNewWindow);
            if (routed) {
              return;
            }
          } catch (err) {
            console.error('Desktop openFilesInNewWindow failed, falling back to current window:', err);
          }
        }
      }
    }

    // Abort any in-progress print preparation (Print Studio remains open per-tab on previous tabs)
    printAbortControllerRef.current?.abort();

    let tabsToAutoCheck: PdfDocumentTab[] = [];
    const tabsForBgSanitize: Array<{
      tabId: string;
      bytes: Uint8Array;
      fileName: string;
      isHezProject: boolean;
    }> = [];
    const batchPlaceholderIds = new Set<string>();
    const hydratedTabIds = new Set<string>();
    let prevActiveTabIdBeforeOpen: string | null = null;
    let lastMatchedExistingTabId: string | null = null;
    const newlyCreatedTabs: PdfDocumentTab[] = [];

    const removePendingPlaceholderTabs = (idsToRemove: Set<string>) => {
      if (idsToRemove.size === 0) return;
      const remaining = docTabsRef.current.filter((t) => !idsToRemove.has(t.id));
      docTabsRef.current = remaining;
      setDocTabs(remaining);
      const currentActive = activeDocTabIdRef.current;
      if (currentActive && idsToRemove.has(currentActive)) {
        const fallbackTab =
          (newlyCreatedTabs.length > 0
            ? remaining.find(
                (t) => t.id === newlyCreatedTabs[newlyCreatedTabs.length - 1].id
              )
            : undefined) ??
          (prevActiveTabIdBeforeOpen
            ? remaining.find((t) => t.id === prevActiveTabIdBeforeOpen)
            : undefined) ??
          (lastMatchedExistingTabId
            ? remaining.find((t) => t.id === lastMatchedExistingTabId)
            : undefined) ??
          remaining[remaining.length - 1] ??
          null;
        if (fallbackTab) {
          activeDocTabIdRef.current = fallbackTab.id;
          pdfBytesRef.current = fallbackTab.pdfBytes ?? null;
          originalRawPdfBytesRef.current = fallbackTab.originalRawPdfBytes ?? null;
          hydrateTabToWorkspace(fallbackTab);
        } else {
          resetWorkspaceToCleanEmpty();
        }
      }
    };

    setIsBusy(true);
    try {
      const snapshottedTabs = buildActiveTabSnapshot(docTabsRef.current);
      prevActiveTabIdBeforeOpen = activeDocTabIdRef.current;

      // Deduplicate incoming desktop file opens by exact filePath so OS file-open requests focus existing tabs
      const seenBatchPaths = new Set<string>();
      const sourcesToOpen: Array<{
        name: string;
        bytes?: Uint8Array;
        readBytes?: () => Promise<Uint8Array>;
        filePath?: string | null;
      }> = [];
      for (const src of incomingSources) {
        const normalizedPath = src.filePath?.trim() || null;
        if (normalizedPath) {
          const normalizedKey = normalizedPath.toLowerCase();
          const existingMatch = snapshottedTabs.find(
            (t) => t.filePath?.trim().toLowerCase() === normalizedKey
          );
          if (existingMatch) {
            lastMatchedExistingTabId = existingMatch.id;
            continue;
          }
          if (seenBatchPaths.has(normalizedKey)) {
            continue;
          }
          seenBatchPaths.add(normalizedKey);
        }
        sourcesToOpen.push({ ...src, filePath: normalizedPath });
      }

      if (sourcesToOpen.length === 0) {
        if (lastMatchedExistingTabId) {
          handleSwitchDocTab(lastMatchedExistingTabId);
          showToast('Already open in this window — switched to tab');
        }
        return;
      }

      const prevActive = snapshottedTabs.find((t) => t.id === activeDocTabIdRef.current);
      if (prevActive && prevActive.pdfBytes) {
        void savePersistedTabState(extractTabStateForStorage(prevActive));
      }

      const defaultDistScale = loadDistanceScale(DEFAULT_DISTANCE_SCALE);
      const defaultMeasureCfg = loadMeasureSettings(DEFAULT_MEASURE_SETTINGS);

      // Immediately create lightweight placeholder loading tabs and switch to the incoming tab BEFORE parsing
      const batchNow = Date.now();
      const pendingEntries = sourcesToOpen.map((source, idx) => {
        const tabId = `doc-${batchNow}-${idx}-${Math.random().toString(36).slice(2, 8)}`;
        batchPlaceholderIds.add(tabId);
        const placeholderTab: PdfDocumentTab = {
          id: tabId,
          fileName: source.name,
          filePath: source.filePath ?? null,
          originalRawPdfBytes: null,
          pdfBytes: null,
          annotations: [],
          undoStack: [],
          redoStack: [],
          ocrBlocks: [],
          ocrPageMeta: {},
          detectedLinesByPage: {},
          pageDimensions: {},
          importedPageGroups: [],
          pageQueues: [],
          activePageQueueId: null,
          printHistory: [],
          currentPage: 1,
          scale: 1.15,
          fitMode: 'fit-width',
          zoomMode: 'fit-width',
          scrollLeft: 0,
          scrollTop: 0,
          distanceScale: { ...defaultDistScale },
          measureSettings: { ...defaultMeasureCfg },
          isLoading: true,
          createdAt: batchNow + idx,
          updatedAt: batchNow + idx,
        };
        return { source, tabId, placeholderTab };
      });

      const activeIdx = snapshottedTabs.findIndex((t) => t.id === activeDocTabIdRef.current);
      const activeIsEmpty =
        activeIdx !== -1 &&
        !snapshottedTabs[activeIdx].pdfBytes &&
        !snapshottedTabs[activeIdx].isLoading;
      if (activeIsEmpty) {
        delete tabScrollMapRef.current[snapshottedTabs[activeIdx].id];
      }
      const placeholderTabs = pendingEntries.map((entry) => entry.placeholderTab);
      const tabsWithPlaceholders = activeIsEmpty
        ? [
            ...snapshottedTabs.slice(0, activeIdx),
            ...placeholderTabs,
            ...snapshottedTabs.slice(activeIdx + 1),
          ]
        : [...snapshottedTabs, ...placeholderTabs];
      const initialActivePlaceholder = placeholderTabs[placeholderTabs.length - 1];
      docTabsRef.current = tabsWithPlaceholders;
      activeDocTabIdRef.current = initialActivePlaceholder.id;
      pdfBytesRef.current = null;
      originalRawPdfBytesRef.current = null;
      setDocTabs(tabsWithPlaceholders);
      hydrateTabToWorkspace(initialActivePlaceholder);

      // Yield a paint frame so the instant loading tab & centered spinner render before heavy PDF parsing begins
      await new Promise<void>((resolve) => {
        window.requestAnimationFrame(() => {
          window.setTimeout(resolve, 0);
        });
      });

      let restoredHezCount = 0;
      let totalLoadedAnnots = 0;
      let tier2RepairedCount = 0;
      let tier3FlattenedCount = 0;
      let cancelledCount = 0;

      const openBatchStartAt = performance.now();
      const desktop = getDesktopBridge();

      for (let entryIdx = 0; entryIdx < pendingEntries.length; entryIdx++) {
        const { source, tabId } = pendingEntries[entryIdx];
        // Skip if the user already closed the placeholder tab while earlier files were loading
        if (!docTabsRef.current.some((t) => t.id === tabId)) {
          continue;
        }
        const fileOpenStartAt = entryIdx === 0 ? openBatchStartAt : performance.now();

        // Disk-Direct Cold Open Fast Path: paint Page 1 via C++ PDFium immediately while PDF.js and /HezProject hydrate lazily in the background
        const trimmedFastPath = source.filePath?.trim() || '';
        if (!pageRenderCache.isPdfiumAvailable() && desktop?.openPdfDiskFast) {
          await pageRenderCache.initRenderEngineStatus();
        }
        const canFastOpen = Boolean(
          trimmedFastPath &&
            (!source.bytes || source.bytes.byteLength === 0) &&
            source.readBytes &&
            desktop?.openPdfDiskFast &&
            pageRenderCache.isPdfiumAvailable()
        );
        if (canFastOpen) {
          let fastOpenSucceeded = false;
          try {
            const fastOpenStart = performance.now();
            const fast = await desktop!.openPdfDiskFast!(tabId, 1, trimmedFastPath);
            if (fast && fast.pageCount > 0) {
              pageRenderCache.markPdfiumDocRegisteredFromDisk(tabId, 1, trimmedFastPath);
              if (!docTabsRef.current.some((t) => t.id === tabId)) {
                continue;
              }
              const fallbackPage1Dim: PageDimension = {
                pageNumber: 1,
                width: fast.page1WidthPt > 0 ? fast.page1WidthPt : 612,
                height: fast.page1HeightPt > 0 ? fast.page1HeightPt : 792,
                rotation: fast.page1Rotation || 0,
              };
              const fastDims: Record<number, PageDimension> = {};
              const fastPages = fast.pages;
              if (fastPages && fastPages.length > 0) {
                for (let i = 0; i < fastPages.length; i++) {
                  const p = fastPages[i];
                  const pageNumber =
                    typeof p.pageNumber === 'number' && p.pageNumber >= 1 ? p.pageNumber : i + 1;
                  if (pageNumber >= 1 && pageNumber <= fast.pageCount) {
                    fastDims[pageNumber] = {
                      pageNumber,
                      width: p.widthPt > 0 ? p.widthPt : fallbackPage1Dim.width,
                      height: p.heightPt > 0 ? p.heightPt : fallbackPage1Dim.height,
                      rotation: p.rotation || 0,
                    };
                  }
                }
                for (let pageNumber = 1; pageNumber <= fast.pageCount; pageNumber++) {
                  if (!fastDims[pageNumber]) {
                    fastDims[pageNumber] = {
                      pageNumber,
                      width: fallbackPage1Dim.width,
                      height: fallbackPage1Dim.height,
                      rotation: fallbackPage1Dim.rotation,
                    };
                  }
                }
              } else {
                fastDims[1] = fallbackPage1Dim;
              }
              const page1Dim: PageDimension = fastDims[1] || fallbackPage1Dim;
              const isFastBlueprint = hasBlueprintPageDimensions(fastDims);
              const nowFast = Date.now();
              const initialFastGroups = [
                createPageGroupFromRange({
                  fileName: source.name,
                  startPage: 1,
                  pageCount: fast.pageCount,
                  insertedAt: nowFast,
                  isPinned: false,
                  isBaseDocument: true,
                }),
              ];
              const fastVpWidth =
                viewportRef.current?.clientWidth ||
                viewportSize.width ||
                (typeof window !== 'undefined' ? Math.max(360, window.innerWidth - 72) : 0);
              const initialFastScale =
                fastVpWidth > 0
                  ? Number(
                      Math.max(
                        0.05,
                        Math.min(32.0, Math.max(240, fastVpWidth - 20) / Math.max(1, page1Dim.width))
                      ).toFixed(3)
                    )
                  : 1.15;
              const initialFastAnnotations: PdfAnnotation[] = [];
              const initialFastOcrBlocks: OcrResultBlock[] = [];
              const initialFastPageQueues: PageQueue[] = [];
              const fastTab: PdfDocumentTab = {
                id: tabId,
                fileName: source.name,
                filePath: source.filePath ?? null,
                originalRawPdfBytes: null,
                pdfBytes: null,
                numPages: fast.pageCount,
                annotations: initialFastAnnotations,
                ocrBlocks: initialFastOcrBlocks,
                ocrPageMeta: {},
                detectedLinesByPage: {},
                pageDimensions: fastDims,
                importedPageGroups: initialFastGroups,
                pageQueues: initialFastPageQueues,
                activePageQueueId: null,
                printHistory: [],
                currentPage: 1,
                scale: initialFastScale,
                fitMode: 'fit-width',
                zoomMode: 'fit-width',
                scrollLeft: 0,
                scrollTop: 0,
                distanceScale: isFastBlueprint
                  ? loadBlueprintDistanceScale(DEFAULT_BLUEPRINT_DISTANCE_SCALE)
                  : { ...defaultDistScale },
                measureSettings: isFastBlueprint
                  ? loadBlueprintMeasureSettings(DEFAULT_MEASURE_SETTINGS)
                  : { ...defaultMeasureCfg },
                hasEmbeddedHez: fast.hasHezProject,
                hasHezDistanceScale: false,
                viewMode: isFastBlueprint ? 'blueprint' : undefined,
                viewModeUserOverridden: false,
                isLoading: false,
                createdAt: nowFast,
                updatedAt: nowFast,
              };

              tabScrollMapRef.current[tabId] = { left: 0, top: 0 };
              if (source.filePath) {
                persistTabFilePath(tabId, source.filePath);
              }
              markTabClean(tabId, {
                pdfBytes: null,
                annotations: initialFastAnnotations,
                ocrBlocks: initialFastOcrBlocks,
                pageQueues: initialFastPageQueues,
              });

              pageRenderCache.beginPdfOpenTiming({
                tabId,
                openStartAt: fileOpenStartAt,
                fileName: source.name,
                fileSizeBytes: fast.fileSizeBytes,
                pageCount: fast.pageCount,
                diskReadMs: Math.max(0, performance.now() - fastOpenStart),
                hezInspectMs: 0,
                hezRestored: fast.hasHezProject,
                probePdfJsMs: 0,
              });

              if (fast.hasHezProject) restoredHezCount += 1;
              hydratedTabIds.add(tabId);
              newlyCreatedTabs.push(fastTab);

              const updatedFastList = docTabsRef.current.map((t) =>
                t.id === tabId ? fastTab : t
              );
              docTabsRef.current = updatedFastList;
              setDocTabs(updatedFastList);
              if (activeDocTabIdRef.current === tabId) {
                pdfBytesRef.current = null;
                originalRawPdfBytesRef.current = null;
                hydrateTabToWorkspace(fastTab);
                setFloatingWindowResetNonce((n) => n + 1);
              }

              // Launch non-blocking background hydration for PDF.js, /HezProject, and background sanitization
              backgroundHydratingTabsRef.current.add(tabId);
              void (async () => {
                try {
                  // Allow Page 1 to mount and complete its 1st paint via PDFium before saturating IPC with readFileFromPath
                  if (activeDocTabIdRef.current === tabId) {
                    await pageRenderCache.waitForFirstPagePaintOrTimeout(tabId, 180);
                  } else {
                    await new Promise<void>((resolve) => window.setTimeout(resolve, 16));
                  }
                  if (!docTabsRef.current.some((t) => t.id === tabId)) return;

                  let fastHezHandled = false;
                  if (desktop?.extractHezProjectFast && trimmedFastPath) {
                    const requestedCleanRev = pageRenderCache.getTabRevision(tabId) + 1;
                    let fastHez: Awaited<
                      ReturnType<NonNullable<typeof desktop.extractHezProjectFast>>
                    > | null = null;
                    try {
                      fastHez = await desktop.extractHezProjectFast(
                        tabId,
                        requestedCleanRev,
                        trimmedFastPath
                      );
                    } catch (fastHezErr) {
                      console.warn(
                        `[HezPDF] extractHezProjectFast fallback to JS for ${source.name}:`,
                        fastHezErr
                      );
                      fastHez = null;
                    }
                    if (!docTabsRef.current.some((t) => t.id === tabId)) return;

                    // Case A: Rust extracted /HezProject, stripped /HezOverlay streams to cleanPdfPath (or reused original path when strippedOverlayCount === 0), and registered cleanRevision in PDFium
                    if (
                      fastHez &&
                      fastHez.status === 'restored' &&
                      fastHez.payloadJson &&
                      (fastHez.cleanPdfPath || trimmedFastPath)
                    ) {
                      const hydratedFastHez = hydrateHezPayloadFromJson(
                        fastHez.payloadJson,
                        fast.pageCount
                      );
                      if (hydratedFastHez) {
                        fastHezHandled = true;
                        const isReusedOriginalPath = Boolean(
                          fastHez.reusedOriginalPath === true || fastHez.strippedOverlayCount === 0
                        );
                        const prevRev = pageRenderCache.getTabRevision(tabId);
                        const cleanRev =
                          fastHez.cleanRevision && fastHez.cleanRevision > 0
                            ? fastHez.cleanRevision
                            : isReusedOriginalPath
                            ? prevRev
                            : requestedCleanRev;
                        const trimmedCleanPath =
                          (fastHez.cleanPdfPath && fastHez.cleanPdfPath.trim()) || trimmedFastPath;

                        if (!isReusedOriginalPath) {
                          delete diskSyncedBytesByTabRef.current[tabId];
                          pageRenderCache.invalidateTab(tabId);
                        }
                        pageRenderCache.markPdfiumDocRegisteredFromDisk(
                          tabId,
                          cleanRev,
                          trimmedCleanPath
                        );
                        pageRenderCache.recordPdfOpenHezStatus?.(
                          tabId,
                          true,
                          fastHez.hezInspectMs
                        );

                        const nowStage1 = Date.now();
                        const uModFast = hydratedFastHez.userModifications;
                        const existingTabStage1 = docTabsRef.current.find((t) => t.id === tabId);
                        if (!existingTabStage1) return;

                        const isCurrentlyActiveStage1 = activeDocTabIdRef.current === tabId;
                        const liveAnnotsStage1 = isCurrentlyActiveStage1
                          ? annotationsRef.current
                          : existingTabStage1.annotations;
                        const liveOcrStage1 = isCurrentlyActiveStage1
                          ? ocrBlocksRef.current
                          : existingTabStage1.ocrBlocks;
                        const liveQueuesStage1 = isCurrentlyActiveStage1
                          ? pageQueuesRef.current
                          : existingTabStage1.pageQueues || [];
                        const userEditedBeforeStage1 = Boolean(
                          dirtyTabIdsRef.current[tabId] ||
                            liveAnnotsStage1.length > 0 ||
                            liveOcrStage1.length > 0 ||
                            liveQueuesStage1.length > 0
                        );

                        const stage1Annotations: PdfAnnotation[] =
                          hydratedFastHez.annotations.length > 0
                            ? liveAnnotsStage1.length > 0
                              ? [
                                  ...hydratedFastHez.annotations,
                                  ...liveAnnotsStage1.filter(
                                    (a) => !hydratedFastHez.annotations.some((la) => la.id === a.id)
                                  ),
                                ]
                              : hydratedFastHez.annotations
                            : liveAnnotsStage1;
                        const stage1OcrBlocks: OcrResultBlock[] =
                          hydratedFastHez.ocrBlocks.length > 0
                            ? hydratedFastHez.ocrBlocks
                            : liveOcrStage1;
                        const stage1OcrPageMeta =
                          hydratedFastHez.ocrPageMeta &&
                          Object.keys(hydratedFastHez.ocrPageMeta).length > 0
                            ? hydratedFastHez.ocrPageMeta
                            : existingTabStage1.ocrPageMeta || {};
                        const stage1DetectedLines =
                          hydratedFastHez.detectedLinesByPage &&
                          Object.keys(hydratedFastHez.detectedLinesByPage).length > 0
                            ? hydratedFastHez.detectedLinesByPage
                            : existingTabStage1.detectedLinesByPage || {};
                        const stage1PageDimensions = mergePageDimensionsWithTolerance(
                          existingTabStage1.pageDimensions,
                          uModFast?.pageDimensions
                        );
                        const stage1Groups =
                          hydratedFastHez.importedPageGroups &&
                          hydratedFastHez.importedPageGroups.length > 0
                            ? normalizeImportedPageGroups(
                                hydratedFastHez.importedPageGroups,
                                fast.pageCount,
                                source.name,
                                nowStage1
                              )
                            : normalizeImportedPageGroups(
                                existingTabStage1.importedPageGroups,
                                fast.pageCount,
                                source.name,
                                nowStage1
                              );
                        const stage1Queues: PageQueue[] =
                          hydratedFastHez.pageQueues && hydratedFastHez.pageQueues.length > 0
                            ? sanitizePageQueues(hydratedFastHez.pageQueues, fast.pageCount)
                            : liveQueuesStage1;
                        const stage1ActiveQueueId =
                          hydratedFastHez.activePageQueueId &&
                          stage1Queues.some((q) => q.id === hydratedFastHez.activePageQueueId)
                            ? hydratedFastHez.activePageQueueId
                            : existingTabStage1.activePageQueueId ?? stage1Queues[0]?.id ?? null;
                        const stage1PrintHistory =
                          hydratedFastHez.printHistory && hydratedFastHez.printHistory.length > 0
                            ? sanitizePrintHistory(hydratedFastHez.printHistory)
                            : existingTabStage1.printHistory || [];

                        const stage1Tab: PdfDocumentTab = {
                          ...existingTabStage1,
                          annotations: stage1Annotations,
                          ocrBlocks: stage1OcrBlocks,
                          ocrPageMeta: stage1OcrPageMeta,
                          detectedLinesByPage: stage1DetectedLines,
                          pageDimensions: stage1PageDimensions,
                          importedPageGroups: stage1Groups,
                          pageQueues: stage1Queues,
                          activePageQueueId: stage1ActiveQueueId,
                          printHistory: stage1PrintHistory,
                          ...(uModFast?.distanceScale
                            ? { distanceScale: uModFast.distanceScale }
                            : {}),
                          ...(uModFast?.measureSettings
                            ? { measureSettings: uModFast.measureSettings }
                            : {}),
                          ...(uModFast?.viewMode && !existingTabStage1.viewModeUserOverridden
                            ? {
                                viewMode: uModFast.viewMode,
                                viewModeUserOverridden: Boolean(uModFast.viewModeUserOverridden),
                              }
                            : {}),
                          hasEmbeddedHez: true,
                          hasHezDistanceScale: Boolean(uModFast?.distanceScale),
                          isLoading: false,
                          updatedAt: nowStage1,
                        };

                        if (!userEditedBeforeStage1) {
                          markTabClean(tabId, {
                            pdfBytes: existingTabStage1.pdfBytes,
                            annotations: stage1Annotations,
                            ocrBlocks: stage1OcrBlocks,
                            pageQueues: stage1Queues,
                          });
                        } else {
                          cleanBaselineByTabRef.current[tabId] = {
                            pdfBytes: existingTabStage1.pdfBytes,
                            annotations: hydratedFastHez.annotations,
                            ocrBlocks: hydratedFastHez.ocrBlocks,
                            pageQueuesKey: JSON.stringify(
                              hydratedFastHez.pageQueues && hydratedFastHez.pageQueues.length > 0
                                ? sanitizePageQueues(hydratedFastHez.pageQueues, fast.pageCount)
                                : []
                            ),
                          };
                        }

                        const stage1List = docTabsRef.current.map((t) =>
                          t.id === tabId ? stage1Tab : t
                        );
                        docTabsRef.current = stage1List;
                        setDocTabs(stage1List);

                        if (activeDocTabIdRef.current === tabId) {
                          pdfDocRevisionRef.current = cleanRev;
                          annotationsRef.current = stage1Annotations;
                          ocrBlocksRef.current = stage1OcrBlocks;
                          pageQueuesRef.current = stage1Queues;
                          setPdfDocRevision(cleanRev);
                          setAnnotations(stage1Annotations);
                          setOcrBlocks(stage1OcrBlocks);
                          setPageQueues(stage1Queues);
                          setActivePageQueueId(stage1ActiveQueueId);
                          setPageDimensions((prev) =>
                            mergePageDimensionsWithTolerance(prev, uModFast?.pageDimensions)
                          );
                          setImportedPageGroups(stage1Groups);
                          if (
                            hydratedFastHez.ocrPageMeta &&
                            Object.keys(hydratedFastHez.ocrPageMeta).length > 0
                          ) {
                            setOcrPageMeta(stage1OcrPageMeta);
                          }
                          if (
                            hydratedFastHez.detectedLinesByPage &&
                            Object.keys(hydratedFastHez.detectedLinesByPage).length > 0
                          ) {
                            setDetectedLinesByPage(stage1DetectedLines);
                          }
                          if (
                            hydratedFastHez.printHistory &&
                            hydratedFastHez.printHistory.length > 0
                          ) {
                            setPrintHistory(stage1PrintHistory);
                          }
                          if (uModFast?.distanceScale) {
                            setDistanceScale(uModFast.distanceScale);
                          }
                          if (uModFast?.measureSettings) {
                            setMeasureSettings(uModFast.measureSettings);
                          }
                          if (uModFast?.viewMode && !viewModeUserOverridden) {
                            viewModeRef.current = uModFast.viewMode;
                            setViewMode(uModFast.viewMode);
                            setViewModeUserOverridden(Boolean(uModFast.viewModeUserOverridden));
                          }
                        }

                        // Stage 2: Read PDF bytes in background (directly from original source when reusedOriginalPath is true, or from cleanPdfPath), ingest external annots if present, load PDF.js doc, and commit bytes
                        let cleanBaseBytes: Uint8Array | null = null;
                        if (isReusedOriginalPath && source.bytes && source.bytes.byteLength > 0) {
                          cleanBaseBytes = source.bytes;
                        }
                        if (
                          (!cleanBaseBytes || cleanBaseBytes.byteLength === 0) &&
                          desktop?.readPdfFile
                        ) {
                          try {
                            const loadedClean = await desktop.readPdfFile(trimmedCleanPath);
                            if (loadedClean instanceof Uint8Array && loadedClean.byteLength > 0) {
                              cleanBaseBytes = loadedClean;
                            } else if (
                              loadedClean instanceof ArrayBuffer &&
                              loadedClean.byteLength > 0
                            ) {
                              cleanBaseBytes = new Uint8Array(loadedClean);
                            } else if (
                              ArrayBuffer.isView(loadedClean) &&
                              loadedClean.byteLength > 0
                            ) {
                              cleanBaseBytes = new Uint8Array(
                                loadedClean.buffer,
                                loadedClean.byteOffset,
                                loadedClean.byteLength
                              );
                            } else if (
                              loadedClean &&
                              typeof loadedClean === 'object' &&
                              'bytes' in loadedClean &&
                              loadedClean.bytes &&
                              loadedClean.bytes.byteLength > 0
                            ) {
                              cleanBaseBytes = loadedClean.bytes;
                            }
                          } catch {
                            // fall back below
                          }
                        }
                        if (
                          (!cleanBaseBytes || cleanBaseBytes.byteLength === 0) &&
                          desktop?.readFileFromPath
                        ) {
                          try {
                            const loadedFromPath = await desktop.readFileFromPath(trimmedCleanPath);
                            if (loadedFromPath?.bytes && loadedFromPath.bytes.byteLength > 0) {
                              cleanBaseBytes = loadedFromPath.bytes;
                            }
                          } catch {
                            // fall back below
                          }
                        }
                        if (!cleanBaseBytes || cleanBaseBytes.byteLength === 0) {
                          cleanBaseBytes = await source.readBytes!();
                        }
                        if (!docTabsRef.current.some((t) => t.id === tabId)) return;

                        let cleanBytes = cleanBaseBytes;
                        let externalIngestedAnnots: PdfAnnotation[] = [];
                        if (fastHez.hasExternalAnnots) {
                          try {
                            const ingested = await ingestPdfAnnotations(cleanBaseBytes);
                            if (ingested.ingestedAnnotations.length > 0) {
                              cleanBytes = ingested.cleanedBytes;
                              externalIngestedAnnots = ingested.ingestedAnnotations;
                            }
                          } catch (ingErr) {
                            console.warn(
                              '[HezPDF] Failed ingesting external PDF annotations on fast .hez restore:',
                              ingErr
                            );
                          }
                          if (!docTabsRef.current.some((t) => t.id === tabId)) return;
                        }

                        const pdfJsLoadStart = performance.now();
                        const docBg = await pageRenderCache.getOrLoadTabPdfDoc(tabId, cleanBytes);
                        pageRenderCache.recordPdfJsLoadComplete(
                          tabId,
                          performance.now() - pdfJsLoadStart
                        );
                        if (!docTabsRef.current.some((t) => t.id === tabId)) return;

                        let finalRev = cleanRev;
                        if (cleanBytes !== cleanBaseBytes) {
                          delete diskSyncedBytesByTabRef.current[tabId];
                          pageRenderCache.invalidateTab(tabId);
                          finalRev = pageRenderCache.getTabRevision(tabId);
                          await pageRenderCache.registerPdfiumDocument({
                            docKey: tabId,
                            revision: finalRev,
                            filePath: null,
                            bytes: cleanBytes,
                            useDiskPath: false,
                          });
                        } else {
                          diskSyncedBytesByTabRef.current[tabId] = {
                            filePath: trimmedCleanPath,
                            bytes: cleanBytes,
                            isCleanHezPath: true,
                          };
                        }
                        if (!docTabsRef.current.some((t) => t.id === tabId)) return;

                        const existingTabStage2 = docTabsRef.current.find((t) => t.id === tabId);
                        if (!existingTabStage2) return;

                        const isCurrentlyActiveStage2 = activeDocTabIdRef.current === tabId;
                        const liveAnnotsStage2 = isCurrentlyActiveStage2
                          ? annotationsRef.current
                          : existingTabStage2.annotations;
                        const liveOcrStage2 = isCurrentlyActiveStage2
                          ? ocrBlocksRef.current
                          : existingTabStage2.ocrBlocks;
                        const liveQueuesStage2 = isCurrentlyActiveStage2
                          ? pageQueuesRef.current
                          : existingTabStage2.pageQueues || [];
                        const userEditedDuringFastHez = Boolean(
                          userEditedBeforeStage1 ||
                            dirtyTabIdsRef.current[tabId] ||
                            liveAnnotsStage2 !== stage1Annotations ||
                            liveOcrStage2 !== stage1OcrBlocks ||
                            JSON.stringify(liveQueuesStage2) !== JSON.stringify(stage1Queues)
                        );

                        const finalStage2Annotations: PdfAnnotation[] =
                          externalIngestedAnnots.length > 0
                            ? [
                                ...liveAnnotsStage2,
                                ...externalIngestedAnnots.filter(
                                  (a) => !liveAnnotsStage2.some((la) => la.id === a.id)
                                ),
                              ]
                            : liveAnnotsStage2;
                        const baselineHezAnnotations: PdfAnnotation[] =
                          externalIngestedAnnots.length > 0
                            ? [
                                ...hydratedFastHez.annotations,
                                ...externalIngestedAnnots.filter(
                                  (a) => !hydratedFastHez.annotations.some((la) => la.id === a.id)
                                ),
                              ]
                            : hydratedFastHez.annotations;
                        const nowStage2 = Date.now();
                        const stage2Groups = normalizeImportedPageGroups(
                          existingTabStage2.importedPageGroups,
                          docBg.numPages,
                          source.name,
                          nowStage2
                        );

                        const hydratedTabStage2: PdfDocumentTab = {
                          ...existingTabStage2,
                          originalRawPdfBytes: cleanBytes,
                          pdfBytes: cleanBytes,
                          numPages: docBg.numPages,
                          annotations: finalStage2Annotations,
                          ocrBlocks: liveOcrStage2,
                          importedPageGroups: stage2Groups,
                          pageQueues: liveQueuesStage2,
                          hasEmbeddedHez: true,
                          isLoading: false,
                          updatedAt: nowStage2,
                        };

                        backgroundHydratingTabsRef.current.delete(tabId);
                        if (!userEditedDuringFastHez) {
                          markTabClean(tabId, {
                            pdfBytes: cleanBytes,
                            annotations: finalStage2Annotations,
                            ocrBlocks: liveOcrStage2,
                            pageQueues: liveQueuesStage2,
                          });
                          dirtyTabIdsRef.current = { ...dirtyTabIdsRef.current, [tabId]: false };
                          setDirtyTabIds((prev) =>
                            prev[tabId] ? { ...prev, [tabId]: false } : prev
                          );
                        } else {
                          cleanBaselineByTabRef.current[tabId] = {
                            pdfBytes: cleanBytes,
                            annotations: baselineHezAnnotations,
                            ocrBlocks: hydratedFastHez.ocrBlocks,
                            pageQueuesKey: JSON.stringify(stage1Queues),
                          };
                          dirtyTabIdsRef.current = { ...dirtyTabIdsRef.current, [tabId]: true };
                          setDirtyTabIds((prev) =>
                            prev[tabId] ? prev : { ...prev, [tabId]: true }
                          );
                        }

                        const nextListStage2 = docTabsRef.current.map((t) =>
                          t.id === tabId ? hydratedTabStage2 : t
                        );
                        docTabsRef.current = nextListStage2;
                        setDocTabs(nextListStage2);

                        if (activeDocTabIdRef.current === tabId) {
                          pdfDocForBytesRef.current = cleanBytes;
                          pdfBytesRef.current = cleanBytes;
                          originalRawPdfBytesRef.current = cleanBytes;
                          pdfDocRevisionRef.current = finalRev;
                          if (finalStage2Annotations !== annotationsRef.current) {
                            annotationsRef.current = finalStage2Annotations;
                            setAnnotations(finalStage2Annotations);
                          }
                          setOriginalRawPdfBytes(cleanBytes);
                          setPdfBytes(cleanBytes);
                          setPdfDoc(docBg);
                          setPdfDocRevision(finalRev);
                          setNumPages(docBg.numPages);
                          setImportedPageGroups(stage2Groups);
                        }

                        void savePersistedTabBinary(tabId, cleanBytes, cleanBytes).then(() =>
                          savePersistedTabState(extractTabStateForStorage(hydratedTabStage2))
                        );
                        void savePersistedSessionMeta(
                          activeDocTabIdRef.current &&
                            nextListStage2.some(
                              (t) => t.id === activeDocTabIdRef.current && t.pdfBytes
                            )
                            ? activeDocTabIdRef.current
                            : hydratedTabStage2.id,
                          nextListStage2.filter((t) => Boolean(t.pdfBytes)).map((t) => t.id)
                        );
                      }
                    } else if (fastHez && fastHez.status === 'none') {
                      // Case B: Rust confirmed no /HezProject markers exist; skip inspectAndRestoreHezProject completely
                      fastHezHandled = true;
                      pageRenderCache.recordPdfOpenHezStatus?.(
                        tabId,
                        false,
                        fastHez.hezInspectMs
                      );
                      const rawBytes = await source.readBytes!();
                      if (!docTabsRef.current.some((t) => t.id === tabId)) return;

                      let docBg: Awaited<
                        ReturnType<typeof pageRenderCache.getOrLoadTabPdfDoc>
                      > | null = null;
                      try {
                        const pdfJsLoadStart = performance.now();
                        docBg = await pageRenderCache.getOrLoadTabPdfDoc(tabId, rawBytes);
                        pageRenderCache.recordPdfJsLoadComplete(
                          tabId,
                          performance.now() - pdfJsLoadStart
                        );
                      } catch {
                        // Encrypted or malformed PDF: fall back to full loadPdfOrHezProject path below
                        fastHezHandled = false;
                        docBg = null;
                      }

                      if (fastHezHandled && docBg) {
                        if (!docTabsRef.current.some((t) => t.id === tabId)) return;

                        const existingTabBeforeCommit = docTabsRef.current.find(
                          (t) => t.id === tabId
                        );
                        if (!existingTabBeforeCommit) return;

                        const isCurrentlyActiveBeforeCommit = activeDocTabIdRef.current === tabId;
                        const liveAnnotsBeforeCommit = isCurrentlyActiveBeforeCommit
                          ? annotationsRef.current
                          : existingTabBeforeCommit.annotations;
                        const liveOcrBeforeCommit = isCurrentlyActiveBeforeCommit
                          ? ocrBlocksRef.current
                          : existingTabBeforeCommit.ocrBlocks;
                        const liveQueuesBeforeCommit = isCurrentlyActiveBeforeCommit
                          ? pageQueuesRef.current
                          : existingTabBeforeCommit.pageQueues || [];
                        const userEditedBeforeHydration = Boolean(
                          dirtyTabIdsRef.current[tabId] ||
                            liveAnnotsBeforeCommit.length > 0 ||
                            liveOcrBeforeCommit.length > 0 ||
                            liveQueuesBeforeCommit.length > 0
                        );

                        const currentRev = pageRenderCache.getTabRevision(tabId);
                        if (trimmedFastPath) {
                          diskSyncedBytesByTabRef.current[tabId] = {
                            filePath: trimmedFastPath,
                            bytes: rawBytes,
                          };
                        } else {
                          delete diskSyncedBytesByTabRef.current[tabId];
                        }

                        const nowBg = Date.now();
                        const mergedGroups = normalizeImportedPageGroups(
                          existingTabBeforeCommit.importedPageGroups,
                          docBg.numPages,
                          source.name,
                          nowBg
                        );
                        const hydratedTab: PdfDocumentTab = {
                          ...existingTabBeforeCommit,
                          originalRawPdfBytes: rawBytes,
                          pdfBytes: rawBytes,
                          numPages: docBg.numPages,
                          annotations: liveAnnotsBeforeCommit,
                          ocrBlocks: liveOcrBeforeCommit,
                          importedPageGroups: mergedGroups,
                          pageQueues: liveQueuesBeforeCommit,
                          hasEmbeddedHez: false,
                          hasHezDistanceScale: false,
                          isLoading: false,
                          updatedAt: nowBg,
                        };

                        backgroundHydratingTabsRef.current.delete(tabId);
                        if (!userEditedBeforeHydration) {
                          markTabClean(tabId, {
                            pdfBytes: rawBytes,
                            annotations: liveAnnotsBeforeCommit,
                            ocrBlocks: liveOcrBeforeCommit,
                            pageQueues: liveQueuesBeforeCommit,
                          });
                          dirtyTabIdsRef.current = { ...dirtyTabIdsRef.current, [tabId]: false };
                          setDirtyTabIds((prev) =>
                            prev[tabId] ? { ...prev, [tabId]: false } : prev
                          );
                        } else {
                          cleanBaselineByTabRef.current[tabId] = {
                            pdfBytes: rawBytes,
                            annotations: [],
                            ocrBlocks: [],
                            pageQueuesKey: JSON.stringify([]),
                          };
                        }

                        const nextList = docTabsRef.current.map((t) =>
                          t.id === tabId ? hydratedTab : t
                        );
                        docTabsRef.current = nextList;
                        setDocTabs(nextList);

                        if (activeDocTabIdRef.current === tabId) {
                          pdfDocForBytesRef.current = rawBytes;
                          pdfBytesRef.current = rawBytes;
                          originalRawPdfBytesRef.current = rawBytes;
                          pdfDocRevisionRef.current = currentRev;
                          setOriginalRawPdfBytes(rawBytes);
                          setPdfBytes(rawBytes);
                          setPdfDoc(docBg);
                          setPdfDocRevision(currentRev);
                          setNumPages(docBg.numPages);
                          setImportedPageGroups(mergedGroups);
                        }

                        void savePersistedTabBinary(tabId, rawBytes, rawBytes).then(() =>
                          savePersistedTabState(extractTabStateForStorage(hydratedTab))
                        );
                        void savePersistedSessionMeta(
                          activeDocTabIdRef.current &&
                            nextList.some((t) => t.id === activeDocTabIdRef.current && t.pdfBytes)
                            ? activeDocTabIdRef.current
                            : hydratedTab.id,
                          nextList.filter((t) => Boolean(t.pdfBytes)).map((t) => t.id)
                        );

                        pendingDigitalAutoRotateTabsRef.current.add(tabId);
                        startBackgroundSanitizationForTab(tabId, rawBytes, source.name, false);
                        if (
                          hydratedTab.ocrBlocks.length === 0 &&
                          Object.keys(hydratedTab.ocrPageMeta || {}).length === 0
                        ) {
                          void runAutoScanFixPipeline(hydratedTab);
                        }
                      }
                    }
                  }

                  // Case C: fallback_js, error, or desktop.extractHezProjectFast unavailable
                  if (!fastHezHandled) {
                    const rawBytes = await source.readBytes!();
                    if (!docTabsRef.current.some((t) => t.id === tabId)) return;

                    const hezInspectStartBg = performance.now();
                    const loadedBg = await loadPdfOrHezProject(rawBytes, {
                      onPasswordPrompt: requestPdfPassword(source.name),
                      deferSanitization: true,
                    });
                    const hezInspectMsBg = Math.max(0, performance.now() - hezInspectStartBg);
                    if (!docTabsRef.current.some((t) => t.id === tabId)) return;

                    const isHezRestoredBg = Boolean(
                      loadedBg.hasHezProject || loadedBg.isHezProject
                    );
                    pageRenderCache.recordPdfOpenHezStatus?.(
                      tabId,
                      isHezRestoredBg,
                      hezInspectMsBg
                    );
                    const cleanWorkingBytesBg =
                      loadedBg.cleanPdfBytes || loadedBg.workingPdfBytes;
                    const pdfJsLoadStart = performance.now();
                    const docBg = await pageRenderCache.getOrLoadTabPdfDoc(
                      tabId,
                      cleanWorkingBytesBg
                    );
                    pageRenderCache.recordPdfJsLoadComplete(
                      tabId,
                      performance.now() - pdfJsLoadStart
                    );
                    if (!docTabsRef.current.some((t) => t.id === tabId)) return;

                    const existingTabBeforeCommit = docTabsRef.current.find((t) => t.id === tabId);
                    if (!existingTabBeforeCommit) return;

                    const isCurrentlyActiveBeforeCommit = activeDocTabIdRef.current === tabId;
                    const liveAnnotsBeforeCommit = isCurrentlyActiveBeforeCommit
                      ? annotationsRef.current
                      : existingTabBeforeCommit.annotations;
                    const liveOcrBeforeCommit = isCurrentlyActiveBeforeCommit
                      ? ocrBlocksRef.current
                      : existingTabBeforeCommit.ocrBlocks;
                    const liveQueuesBeforeCommit = isCurrentlyActiveBeforeCommit
                      ? pageQueuesRef.current
                      : existingTabBeforeCommit.pageQueues || [];
                    const userEditedBeforeHydration = Boolean(
                      dirtyTabIdsRef.current[tabId] ||
                        liveAnnotsBeforeCommit.length > 0 ||
                        liveOcrBeforeCommit.length > 0 ||
                        liveQueuesBeforeCommit.length > 0
                    );

                    let nextRev = pageRenderCache.getTabRevision(tabId);
                    if (isHezRestoredBg || cleanWorkingBytesBg !== rawBytes) {
                      delete diskSyncedBytesByTabRef.current[tabId];
                      pageRenderCache.invalidateTab(tabId);
                      nextRev = pageRenderCache.getTabRevision(tabId);
                      await pageRenderCache.registerPdfiumDocument({
                        docKey: tabId,
                        revision: nextRev,
                        filePath: null,
                        bytes: cleanWorkingBytesBg,
                        useDiskPath: false,
                      });
                    } else if (trimmedFastPath) {
                      diskSyncedBytesByTabRef.current[tabId] = {
                        filePath: trimmedFastPath,
                        bytes: cleanWorkingBytesBg,
                      };
                    } else {
                      delete diskSyncedBytesByTabRef.current[tabId];
                    }
                    if (!docTabsRef.current.some((t) => t.id === tabId)) return;

                    const nowBg = Date.now();
                    const uModBg = loadedBg.userModifications;
                    const existingTab = docTabsRef.current.find((t) => t.id === tabId);
                    if (!existingTab) return;

                    const isCurrentlyActive = activeDocTabIdRef.current === tabId;
                    const liveAnnots = isCurrentlyActive
                      ? annotationsRef.current
                      : existingTab.annotations;
                    const restoredAnnotations: PdfAnnotation[] =
                      loadedBg.annotations.length > 0
                        ? liveAnnots.length > 0
                          ? [
                              ...loadedBg.annotations,
                              ...liveAnnots.filter(
                                (a) => !loadedBg.annotations.some((la) => la.id === a.id)
                              ),
                            ]
                          : loadedBg.annotations
                        : liveAnnots;
                    const liveOcrBlocks = isCurrentlyActive
                      ? ocrBlocksRef.current
                      : existingTab.ocrBlocks;
                    const restoredOcrBlocks: OcrResultBlock[] =
                      loadedBg.ocrBlocks.length > 0 ? loadedBg.ocrBlocks : liveOcrBlocks;
                    const mergedOcrPageMeta =
                      loadedBg.ocrPageMeta && Object.keys(loadedBg.ocrPageMeta).length > 0
                        ? loadedBg.ocrPageMeta
                        : existingTab.ocrPageMeta || {};
                    const mergedDetectedLines =
                      loadedBg.detectedLinesByPage &&
                      Object.keys(loadedBg.detectedLinesByPage).length > 0
                        ? loadedBg.detectedLinesByPage
                        : existingTab.detectedLinesByPage || {};
                    const mergedPageDimensions = mergePageDimensionsWithTolerance(
                      existingTab.pageDimensions,
                      uModBg?.pageDimensions
                    );
                    const mergedGroups =
                      loadedBg.importedPageGroups && loadedBg.importedPageGroups.length > 0
                        ? normalizeImportedPageGroups(
                            loadedBg.importedPageGroups,
                            docBg.numPages,
                            source.name,
                            nowBg
                          )
                        : normalizeImportedPageGroups(
                            existingTab.importedPageGroups,
                            docBg.numPages,
                            source.name,
                            nowBg
                          );
                    const liveQueues = isCurrentlyActive
                      ? pageQueuesRef.current
                      : existingTab.pageQueues || [];
                    const restoredQueues: PageQueue[] =
                      loadedBg.pageQueues && loadedBg.pageQueues.length > 0
                        ? sanitizePageQueues(loadedBg.pageQueues)
                        : liveQueues;
                    const resolvedActiveQueueId =
                      loadedBg.activePageQueueId &&
                      restoredQueues.some((q) => q.id === loadedBg.activePageQueueId)
                        ? loadedBg.activePageQueueId
                        : existingTab.activePageQueueId ?? restoredQueues[0]?.id ?? null;
                    const restoredPrintHistory =
                      loadedBg.printHistory && loadedBg.printHistory.length > 0
                        ? sanitizePrintHistory(loadedBg.printHistory)
                        : existingTab.printHistory || [];

                    const hydratedTab: PdfDocumentTab = {
                      ...existingTab,
                      originalRawPdfBytes: loadedBg.originalRawPdfBytes,
                      pdfBytes: cleanWorkingBytesBg,
                      numPages: docBg.numPages,
                      annotations: restoredAnnotations,
                      ocrBlocks: restoredOcrBlocks,
                      ocrPageMeta: mergedOcrPageMeta,
                      detectedLinesByPage: mergedDetectedLines,
                      pageDimensions: mergedPageDimensions,
                      importedPageGroups: mergedGroups,
                      pageQueues: restoredQueues,
                      activePageQueueId: resolvedActiveQueueId,
                      printHistory: restoredPrintHistory,
                      ...(uModBg?.distanceScale ? { distanceScale: uModBg.distanceScale } : {}),
                      ...(uModBg?.measureSettings
                        ? { measureSettings: uModBg.measureSettings }
                        : {}),
                      ...(uModBg?.viewMode && !existingTab.viewModeUserOverridden
                        ? {
                            viewMode: uModBg.viewMode,
                            viewModeUserOverridden: Boolean(uModBg.viewModeUserOverridden),
                          }
                        : {}),
                      hasEmbeddedHez: isHezRestoredBg,
                      hasHezDistanceScale: Boolean(isHezRestoredBg && uModBg?.distanceScale),
                      isLoading: false,
                      updatedAt: nowBg,
                    };

                    backgroundHydratingTabsRef.current.delete(tabId);
                    if (!userEditedBeforeHydration) {
                      markTabClean(tabId, {
                        pdfBytes: cleanWorkingBytesBg,
                        annotations: restoredAnnotations,
                        ocrBlocks: restoredOcrBlocks,
                        pageQueues: restoredQueues,
                      });
                      dirtyTabIdsRef.current = { ...dirtyTabIdsRef.current, [tabId]: false };
                      setDirtyTabIds((prev) =>
                        prev[tabId] ? { ...prev, [tabId]: false } : prev
                      );
                    } else {
                      cleanBaselineByTabRef.current[tabId] = {
                        pdfBytes: cleanWorkingBytesBg,
                        annotations: loadedBg.annotations,
                        ocrBlocks: loadedBg.ocrBlocks,
                        pageQueuesKey: JSON.stringify(
                          loadedBg.pageQueues && loadedBg.pageQueues.length > 0
                            ? sanitizePageQueues(loadedBg.pageQueues)
                            : []
                        ),
                      };
                    }

                    const nextList = docTabsRef.current.map((t) =>
                      t.id === tabId ? hydratedTab : t
                    );
                    docTabsRef.current = nextList;
                    setDocTabs(nextList);

                    if (activeDocTabIdRef.current === tabId) {
                      pdfDocForBytesRef.current = cleanWorkingBytesBg;
                      pdfBytesRef.current = cleanWorkingBytesBg;
                      originalRawPdfBytesRef.current = loadedBg.originalRawPdfBytes;
                      pdfDocRevisionRef.current = nextRev;
                      annotationsRef.current = restoredAnnotations;
                      ocrBlocksRef.current = restoredOcrBlocks;
                      pageQueuesRef.current = restoredQueues;
                      setOriginalRawPdfBytes(loadedBg.originalRawPdfBytes);
                      setPdfBytes(cleanWorkingBytesBg);
                      setPdfDoc(docBg);
                      setPdfDocRevision(nextRev);
                      setNumPages(docBg.numPages);
                      setAnnotations(restoredAnnotations);
                      setOcrBlocks(restoredOcrBlocks);
                      setPageQueues(restoredQueues);
                      setActivePageQueueId(resolvedActiveQueueId);
                      setPageDimensions((prev) =>
                        mergePageDimensionsWithTolerance(prev, uModBg?.pageDimensions)
                      );
                      setImportedPageGroups(mergedGroups);
                      if (loadedBg.ocrPageMeta && Object.keys(loadedBg.ocrPageMeta).length > 0) {
                        setOcrPageMeta(mergedOcrPageMeta);
                      }
                      if (
                        loadedBg.detectedLinesByPage &&
                        Object.keys(loadedBg.detectedLinesByPage).length > 0
                      ) {
                        setDetectedLinesByPage(mergedDetectedLines);
                      }
                      if (loadedBg.printHistory && loadedBg.printHistory.length > 0) {
                        setPrintHistory(restoredPrintHistory);
                      }
                      if (uModBg?.distanceScale) {
                        setDistanceScale(uModBg.distanceScale);
                      }
                      if (uModBg?.measureSettings) {
                        setMeasureSettings(uModBg.measureSettings);
                      }
                      if (uModBg?.viewMode && !viewModeUserOverridden) {
                        viewModeRef.current = uModBg.viewMode;
                        setViewMode(uModBg.viewMode);
                        setViewModeUserOverridden(Boolean(uModBg.viewModeUserOverridden));
                      }
                    }

                    void savePersistedTabBinary(
                      tabId,
                      loadedBg.originalRawPdfBytes,
                      cleanWorkingBytesBg
                    ).then(() => savePersistedTabState(extractTabStateForStorage(hydratedTab)));
                    void savePersistedSessionMeta(
                      activeDocTabIdRef.current &&
                        nextList.some((t) => t.id === activeDocTabIdRef.current && t.pdfBytes)
                        ? activeDocTabIdRef.current
                        : hydratedTab.id,
                      nextList.filter((t) => Boolean(t.pdfBytes)).map((t) => t.id)
                    );

                    if (!isHezRestoredBg) {
                      pendingDigitalAutoRotateTabsRef.current.add(tabId);
                    }
                    if (!isHezRestoredBg && loadedBg.needsBackgroundSanitization) {
                      startBackgroundSanitizationForTab(
                        tabId,
                        cleanWorkingBytesBg,
                        source.name,
                        false
                      );
                    }
                    if (
                      !isHezRestoredBg &&
                      hydratedTab.ocrBlocks.length === 0 &&
                      Object.keys(hydratedTab.ocrPageMeta || {}).length === 0
                    ) {
                      void runAutoScanFixPipeline(hydratedTab);
                    }
                  }
                } catch (bgErr) {
                  if (bgErr instanceof PdfPasswordCancelledError) {
                    removePendingPlaceholderTabs(new Set([tabId]));
                    showToast('Opening cancelled — password required for encrypted PDF.');
                    return;
                  }
                  console.warn(
                    `[HezPDF] Background hydration failed for ${source.name}:`,
                    bgErr
                  );
                } finally {
                  backgroundHydratingTabsRef.current.delete(tabId);
                }
              })();

              fastOpenSucceeded = true;
            }
          } catch (fastErr) {
            console.warn(
              `[HezPDF] openPdfDiskFast fallback for ${source.name}:`,
              fastErr
            );
            fastOpenSucceeded = false;
          }
          if (fastOpenSucceeded) {
            continue;
          }
        }

        let loaded;
        let diskReadMs = 0;
        let fileSizeBytes = 0;
        let fallbackInspectMs = 0;
        let rawDiskBytes: Uint8Array | null = null;
        try {
          const diskReadStart = performance.now();
          const rawBytes =
            source.bytes && source.bytes.byteLength > 0
              ? source.bytes
              : source.readBytes
              ? await source.readBytes()
              : new Uint8Array();
          rawDiskBytes = rawBytes;
          diskReadMs = Math.max(0, performance.now() - diskReadStart);
          fileSizeBytes = rawBytes.byteLength;

          const inspectStart = performance.now();
          loaded = await loadPdfOrHezProject(rawBytes, {
            onPasswordPrompt: requestPdfPassword(source.name),
            deferSanitization: true,
          });
          fallbackInspectMs = Math.max(0, performance.now() - inspectStart);
        } catch (fileErr) {
          if (fileErr instanceof PdfPasswordCancelledError) {
            cancelledCount += 1;
            removePendingPlaceholderTabs(new Set([tabId]));
            continue;
          }
          throw fileErr;
        }

        const isHezRestored = Boolean(loaded.hasHezProject || loaded.isHezProject);
        pageRenderCache.beginPdfOpenTiming({
          tabId,
          openStartAt: fileOpenStartAt,
          fileName: source.name,
          fileSizeBytes,
          pageCount: loaded.pageCount,
          diskReadMs,
          hezInspectMs: loaded.timings?.hezInspectMs ?? fallbackInspectMs,
          hezRestored: isHezRestored,
          probePdfJsMs: loaded.timings?.probePdfJsMs ?? 0,
        });

        // Verify the placeholder tab wasn't closed during parsing
        if (!docTabsRef.current.some((t) => t.id === tabId)) {
          continue;
        }

        const now = Date.now();
        const uMod = loaded.userModifications;
        const initialGroups =
          loaded.importedPageGroups && loaded.importedPageGroups.length > 0
            ? normalizeImportedPageGroups(
                loaded.importedPageGroups,
                loaded.pageCount,
                source.name,
                now
              )
            : [
                createPageGroupFromRange({
                  fileName: source.name,
                  startPage: 1,
                  pageCount: loaded.pageCount,
                  insertedAt: now,
                  isPinned: false,
                  isBaseDocument: true,
                }),
              ];

        const cleanWorkingBytes = loaded.cleanPdfBytes || loaded.workingPdfBytes;
        const trimmedOpenPath = source.filePath?.trim() || '';
        if (trimmedOpenPath && !isHezRestored && rawDiskBytes && cleanWorkingBytes === rawDiskBytes) {
          diskSyncedBytesByTabRef.current[tabId] = {
            filePath: trimmedOpenPath,
            bytes: cleanWorkingBytes,
          };
        } else {
          delete diskSyncedBytesByTabRef.current[tabId];
        }
        registerTabWithPdfium(
          tabId,
          pageRenderCache.getTabRevision(tabId),
          cleanWorkingBytes,
          trimmedOpenPath || null
        );
        const isInitialBlueprint =
          uMod?.viewMode === 'blueprint' || hasBlueprintPageDimensions(uMod?.pageDimensions || {});
        const tab: PdfDocumentTab = {
          id: tabId,
          fileName: source.name,
          filePath: source.filePath ?? null,
          originalRawPdfBytes: loaded.originalRawPdfBytes,
          pdfBytes: cleanWorkingBytes,
          annotations: loaded.annotations,
          ocrBlocks: loaded.ocrBlocks,
          ocrPageMeta: loaded.ocrPageMeta || {},
          detectedLinesByPage: loaded.detectedLinesByPage || {},
          pageDimensions: uMod?.pageDimensions || {},
          importedPageGroups: initialGroups,
          pageQueues: loaded.pageQueues || [],
          activePageQueueId: loaded.activePageQueueId ?? null,
          printHistory: sanitizePrintHistory(loaded.printHistory || []),
          currentPage: uMod?.currentPage || 1,
          scale: uMod?.scale || 1.15,
          fitMode: uMod?.fitMode || 'fit-width',
          zoomMode: uMod?.zoomMode || 'fit-width',
          scrollLeft: uMod?.scrollLeft || 0,
          scrollTop: uMod?.scrollTop || 0,
          distanceScale:
            uMod?.distanceScale ||
            (isInitialBlueprint
              ? loadBlueprintDistanceScale(DEFAULT_BLUEPRINT_DISTANCE_SCALE)
              : { ...defaultDistScale }),
          measureSettings:
            uMod?.measureSettings ||
            (isInitialBlueprint
              ? loadBlueprintMeasureSettings(DEFAULT_MEASURE_SETTINGS)
              : { ...defaultMeasureCfg }),
          hasEmbeddedHez: isHezRestored,
          hasHezDistanceScale: Boolean(isHezRestored && uMod?.distanceScale),
          viewMode: uMod?.viewMode,
          viewModeUserOverridden: uMod?.viewModeUserOverridden,
          isLoading: false,
          createdAt: now,
          updatedAt: now,
        };

        tabScrollMapRef.current[tabId] = {
          left: tab.scrollLeft,
          top: tab.scrollTop,
        };

        if (source.filePath) {
          persistTabFilePath(tabId, source.filePath);
        }
        markTabClean(tabId, {
          pdfBytes: cleanWorkingBytes,
          annotations: loaded.annotations,
          ocrBlocks: loaded.ocrBlocks,
          pageQueues: loaded.pageQueues || [],
        });

        void savePersistedTabBinary(tabId, loaded.originalRawPdfBytes, cleanWorkingBytes).then(
          () => savePersistedTabState(extractTabStateForStorage(tab))
        );

        // Only run background sanitization + Foxit/native /Annots ingestion for non-.hez PDFs
        if (!isHezRestored && loaded.needsBackgroundSanitization) {
          tabsForBgSanitize.push({
            tabId,
            bytes: cleanWorkingBytes,
            fileName: source.name,
            isHezProject: false,
          });
        }

        if (isHezRestored) restoredHezCount += 1;
        if (loaded.sanitization?.tierUsed === 2) tier2RepairedCount += 1;
        if (loaded.sanitization?.tierUsed === 3) tier3FlattenedCount += 1;
        totalLoadedAnnots += loaded.annotations.length;
        hydratedTabIds.add(tabId);
        newlyCreatedTabs.push(tab);

        // Hydrate this placeholder tab in-place
        const updatedList = docTabsRef.current.map((t) => (t.id === tabId ? tab : t));
        docTabsRef.current = updatedList;
        setDocTabs(updatedList);
        void savePersistedSessionMeta(
          activeDocTabIdRef.current && updatedList.some((t) => t.id === activeDocTabIdRef.current && t.pdfBytes)
            ? activeDocTabIdRef.current
            : tab.id,
          updatedList.filter((t) => Boolean(t.pdfBytes)).map((t) => t.id)
        );
        if (activeDocTabIdRef.current === tabId) {
          pdfBytesRef.current = tab.pdfBytes ?? null;
          originalRawPdfBytesRef.current = tab.originalRawPdfBytes ?? null;
          hydrateTabToWorkspace(tab);
          setFloatingWindowResetNonce((n) => n + 1);
        }
      }

      // Clean up any unhydrated placeholder tabs left in this batch
      const leftoverPlaceholders = new Set<string>();
      for (const id of batchPlaceholderIds) {
        if (!hydratedTabIds.has(id)) {
          leftoverPlaceholders.add(id);
        }
      }
      if (leftoverPlaceholders.size > 0) {
        removePendingPlaceholderTabs(leftoverPlaceholders);
      }

      if (newlyCreatedTabs.length === 0) {
        if (cancelledCount > 0) {
          showToast('Opening cancelled — password required for encrypted PDF.');
        } else if (lastMatchedExistingTabId) {
          handleSwitchDocTab(lastMatchedExistingTabId);
        }
        return;
      }

      const activeTabAfterLoad =
        docTabsRef.current.find((t) => t.id === activeDocTabIdRef.current) ??
        newlyCreatedTabs[newlyCreatedTabs.length - 1];

      // Launch non-blocking background sanitization (active tab first)
      const orderedBgSanitize = [
        ...tabsForBgSanitize.filter((item) => item.tabId === activeTabAfterLoad.id),
        ...tabsForBgSanitize.filter((item) => item.tabId !== activeTabAfterLoad.id),
      ];
      for (const item of orderedBgSanitize) {
        startBackgroundSanitizationForTab(
          item.tabId,
          item.bytes,
          item.fileName,
          item.isHezProject
        );
      }

      const repairNote =
        tier3FlattenedCount > 0
          ? ' — visually flattened for compatibility'
          : tier2RepairedCount > 0
          ? ' — unlocked & repaired'
          : '';

      if (newlyCreatedTabs.length === 1 && cancelledCount === 0) {
        const openedName = newlyCreatedTabs[0].fileName;
        if (restoredHezCount > 0) {
          showToast(
            `Opened ${openedName} (.hez project restored with ${totalLoadedAnnots} editable item${
              totalLoadedAnnots === 1 ? '' : 's'
            }${repairNote})`
          );
        } else if (totalLoadedAnnots > 0) {
          showToast(
            `Opened ${openedName} (${totalLoadedAnnots} interactive annotation${
              totalLoadedAnnots === 1 ? '' : 's'
            } loaded${repairNote})`
          );
        } else {
          showToast(`Opened ${openedName}${repairNote}`);
        }
      } else {
        showToast(
          `Opened ${newlyCreatedTabs.length} PDF file(s)${
            restoredHezCount > 0 ? ` (${restoredHezCount} .hez project restored)` : ''
          }${repairNote}`
        );
      }

      for (const tab of newlyCreatedTabs) {
        if (!tab.hasEmbeddedHez && Boolean(tab.pdfBytes)) {
          pendingDigitalAutoRotateTabsRef.current.add(tab.id);
        }
      }

      const candidateTabs = newlyCreatedTabs.filter(
        (t) =>
          !t.hasEmbeddedHez &&
          Boolean(t.pdfBytes) &&
          t.ocrBlocks.length === 0 &&
          Object.keys(t.ocrPageMeta || {}).length === 0
      );
      // Run active tab first so user gets immediate hands-off scan fixing
      tabsToAutoCheck = [
        ...candidateTabs.filter((t) => t.id === activeTabAfterLoad.id),
        ...candidateTabs.filter((t) => t.id !== activeTabAfterLoad.id),
      ];
    } catch (err) {
      const leftoverPlaceholders = new Set<string>();
      for (const id of batchPlaceholderIds) {
        if (!hydratedTabIds.has(id)) {
          leftoverPlaceholders.add(id);
        }
      }
      if (leftoverPlaceholders.size > 0) {
        removePendingPlaceholderTabs(leftoverPlaceholders);
      }
      console.error('Failed to open PDF file(s):', err);
      showToast('Failed to open selected PDF file(s).');
    } finally {
      setIsBusy(false);
    }

    if (tabsToAutoCheck.length > 0) {
      void (async () => {
        for (const tab of tabsToAutoCheck) {
          await runAutoScanFixPipeline(tab);
        }
      })();
    }
  };

  // Open one or multiple PDF / .hez-embedded PDF files into workspace tabs
  const handleOpenFiles = async (
    fileList: File[] | FileList,
    sourceKind: 'drag-drop' | 'import' = 'import'
  ) => {
    const validFiles = Array.from(fileList).filter((f) => {
      const lower = f.name.toLowerCase();
      return lower.endsWith('.pdf') || lower.endsWith('.hez') || f.type === 'application/pdf';
    });
    if (validFiles.length === 0) {
      showToast('Please select valid PDF file(s).');
      return;
    }

    const sources = validFiles.map((file) => ({
      name: file.name,
      readBytes: async () => new Uint8Array(await file.arrayBuffer()),
      filePath: null,
    }));
    await openIncomingPdfSources(sources, { sourceKind });
  };

  // Open files supplied by the native desktop bridge (file dialog, double-click association, or CLI args)
  const handleOpenDesktopFiles = async (
    files: DesktopOpenedFile[],
    sourceKind: 'os' | 'drag-drop' | 'import' = 'os',
    forceCurrentWindow = false
  ) => {
    const desktop = getDesktopBridge();
    const validSources = files
      .filter((f) => {
        const lower = (f.name || f.path || '').toLowerCase();
        return lower.endsWith('.pdf') || lower.endsWith('.hez');
      })
      .map((f) => {
        const hasPreloadedBytes = Boolean(f.bytes && f.bytes.byteLength > 0);
        const trimmedPath = f.path?.trim() || '';
        return {
          name: f.name || f.path.split(/[\\/]/).pop() || 'Document.pdf',
          bytes: hasPreloadedBytes ? f.bytes : undefined,
          readBytes:
            !hasPreloadedBytes && trimmedPath && desktop?.readFileFromPath
              ? async () => {
                  const loaded = await desktop.readFileFromPath!(trimmedPath);
                  if (!loaded?.bytes || loaded.bytes.byteLength === 0) {
                    throw new Error(`Failed to read desktop file: ${trimmedPath}`);
                  }
                  return loaded.bytes;
                }
              : undefined,
          filePath: f.path,
        };
      });
    if (validSources.length === 0) {
      return;
    }
    await openIncomingPdfSources(validSources, { sourceKind, forceCurrentWindow });
  };

  const handleDesktopOpenFileRequestRef = useRef<
    (
      files: DesktopOpenedFile[],
      options?: {
        targetCurrentWindow?: boolean;
        sourceKind?: 'os' | 'drag-drop';
        dropPosition?: { x: number; y: number };
      }
    ) => void
  >(() => {});
  const handleNativeFileDragRef = useRef<
    (evt: {
      type: 'enter' | 'over' | 'leave';
      x?: number;
      y?: number;
      hasPdf?: boolean;
    }) => void
  >(() => {});

  // Subscribe to OS file-open / native drag-and-drop events on desktop (no-op in browser mode)
  useEffect(() => {
    const desktop = getDesktopBridge();
    const cleanups: Array<() => void> = [];
    if (desktop?.onOpenFileRequest) {
      const unsubscribe = desktop.onOpenFileRequest((files, options) => {
        if (files && files.length > 0) {
          handleDesktopOpenFileRequestRef.current(files, options);
        }
      });
      if (typeof unsubscribe === 'function') {
        cleanups.push(unsubscribe);
      }
    }
    if (desktop?.onNativeFileDrag) {
      const unsubscribeDrag = desktop.onNativeFileDrag((evt) => {
        handleNativeFileDragRef.current(evt);
      });
      if (typeof unsubscribeDrag === 'function') {
        cleanups.push(unsubscribeDrag);
      }
    }
    if (desktop?.onOpenFilesElsewhereChanged) {
      const unsubscribeElsewhere = desktop.onOpenFilesElsewhereChanged((otherWindowPaths) => {
        const next = new Set<string>();
        if (Array.isArray(otherWindowPaths)) {
          for (const p of otherWindowPaths) {
            if (typeof p === 'string') {
              const norm = p.trim().toLowerCase();
              if (norm) next.add(norm);
            }
          }
        }
        setOpenElsewherePaths(next);
      });
      if (typeof unsubscribeElsewhere === 'function') {
        cleanups.push(unsubscribeElsewhere);
      }
    }
    return () => {
      for (const cleanup of cleanups) {
        cleanup();
      }
    };
  }, []);

  // Report all non-empty open file paths in this window to the desktop coordinator
  useEffect(() => {
    const desktop = getDesktopBridge();
    if (!desktop?.reportOpenFiles) return;
    const seen = new Set<string>();
    const paths: string[] = [];
    for (const tab of docTabs) {
      const trimmed = tab.filePath?.trim();
      if (!trimmed) continue;
      const key = trimmed.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      paths.push(trimmed);
    }
    void desktop.reportOpenFiles(paths);
  }, [docTabs]);

  // Open File trigger: uses native desktop dialog when available, else hidden <input type="file">
  const handleTriggerOpenFile = async () => {
    const desktop = getDesktopBridge();
    if (desktop?.openFileDialog) {
      const activeTab = docTabsRef.current.find((t) => t.id === activeDocTabIdRef.current);
      try {
        const picked = await desktop.openFileDialog({
          multiple: true,
          defaultDir: dirnameFromPath(activeTab?.filePath),
        });
        if (picked && picked.length > 0) {
          await handleOpenDesktopFiles(picked, 'import');
        }
      } catch (err) {
        console.error('Desktop openFileDialog failed:', err);
        showToast('Failed to open file dialog.');
      }
      return;
    }
    openFileInputRef.current?.click();
  };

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
    overrideWorkingBytes?: Uint8Array
  ): Promise<{ outBytes: Uint8Array; sanitizationSummary: ExportSanitizationSummary }> => {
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
    const livePageDimensions = pageDimensionsRef.current;
    const liveImportedPageGroups = importedPageGroupsRef.current;
    const liveNumPages = Math.max(1, numPagesRef.current || numPages);
    const liveCurrentPage = currentPageRef.current || currentPage;
    const liveFileName = fileNameRef.current || fileName;
    const liveViewMode = viewModeRef.current || viewMode;

    stepLogs.push(
      `[${new Date().toISOString()}] Preparing output "${outName}" from "${liveFileName}" (${liveNumPages} pages, ${liveAnnotations.length} annotations)`
    );
    const exportGroups = normalizeImportedPageGroups(
      liveImportedPageGroups,
      liveNumPages,
      liveFileName || 'document.pdf'
    );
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
        viewMode: liveViewMode,
        viewModeUserOverridden,
        modifiedAt: Date.now(),
      },
      stepLogs,
      exportSanitizationOut: sanitizationSummary,
    });
    return { outBytes, sanitizationSummary };
  };

  // Build export PDF bytes for any specific tab snapshot (used by batch Save-on-Close)
  const buildExportPdfBytesForTab = async (
    tab: PdfDocumentTab,
    outName: string,
    stepLogs: string[],
    overrideWorkingBytes?: Uint8Array
  ): Promise<{ outBytes: Uint8Array; sanitizationSummary: ExportSanitizationSummary }> => {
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
    stepLogs.push(
      `[${new Date().toISOString()}] Preparing close-save output "${outName}" from "${tabFileName}" (${tabPageCount} pages, ${tabAnnotations.length} annotations)`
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
        viewMode: tab.viewMode,
        viewModeUserOverridden: tab.viewModeUserOverridden,
        modifiedAt: Date.now(),
      },
      stepLogs,
      exportSanitizationOut: sanitizationSummary,
    });
    return { outBytes, sanitizationSummary };
  };

  // Detach a dragged tab into a new HezPDF desktop window while preserving unsaved editable .hez state
  const handleDetachTabToNewWindow = async (tabId: string): Promise<void> => {
    const desktop = getDesktopBridge();
    if (!desktop) return;

    const snapshotTabs = buildActiveTabSnapshot(docTabsRef.current);
    if (snapshotTabs.length < 2) return;
    const tab = snapshotTabs.find((t) => t.id === tabId);
    if (!tab) return;

    try {
      const pendingSanitize = bgSanitizePromisesRef.current[tab.id];
      const workingBytes = (pendingSanitize ? await pendingSanitize : null) ?? tab.pdfBytes;
      if (!workingBytes || workingBytes.byteLength === 0) {
        await desktop.openNewBlankWindow?.({ dropAtCursor: true });
        executeCloseDocTab(tab.id);
        return;
      }

      if (!desktop.openFilesInNewWindow) return;

      const isDirty = Boolean(dirtyTabIdsRef.current[tab.id]);
      const hasSavedPath = Boolean(tab.filePath && tab.filePath.trim());
      const outName = tab.fileName || 'Document.pdf';
      let bytesToSend: Uint8Array = workingBytes;
      let pathToSend: string | null = hasSavedPath ? tab.filePath! : null;

      if (isDirty || !hasSavedPath) {
        const stepLogs: string[] = [];
        const { outBytes } = await buildExportPdfBytesForTab(
          tab,
          outName,
          stepLogs,
          workingBytes
        );
        bytesToSend = outBytes;
        if (isDirty) {
          pathToSend = null;
        }
      }

      const opened = await desktop.openFilesInNewWindow(
        [{ name: outName, bytes: bytesToSend, path: pathToSend }],
        { dropAtCursor: true }
      );
      if (opened) {
        executeCloseDocTab(tab.id);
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
    const pendingSanitize = bgSanitizePromisesRef.current[tab.id];
    const workingBytes = (pendingSanitize ? await pendingSanitize : null) ?? tab.pdfBytes;
    if (!workingBytes) return true;

    const desktop = getDesktopBridge();
    const stepLogs: string[] = [];
    const suggestedName = resolveOutputPdfFilename(
      generalSettingsRef.current.saveAsFilenameTemplate,
      tab.fileName,
      '{name}'
    );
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
      if (desktop?.saveFileAsDialog) {
        const { outBytes } = await buildExportPdfBytesForTab(
          tab,
          suggestedName,
          stepLogs,
          workingBytes
        );
        const savedResult = await desktop.saveFileAsDialog({
          defaultName: suggestedName,
          defaultDir: dirnameFromPath(tab.filePath),
          bytes: outBytes,
        });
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
        (t) => dirtyIdSet.has(t.id) && Boolean(dirtyTabIdsRef.current[t.id]) && Boolean(t.pdfBytes)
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
    sanitizationSummary: ExportSanitizationSummary
  ) => {
    if (
      sanitizationSummary.allStrippedOutliers.length > 0 ||
      sanitizationSummary.allDiacriticFallbacks.length > 0 ||
      sanitizationSummary.totalStrippedControls > 0
    ) {
      setExportSanitizationNotice(sanitizationSummary);
    }
    const layoutWarnCount = sanitizationSummary.layoutWarnings?.length ?? 0;
    if (layoutWarnCount > 0) {
      showToast(
        `${verb} ${outName} — all text preserved, but ${layoutWarnCount} annotation${
          layoutWarnCount === 1 ? '' : 's'
        } exceeded box or page bounds.`
      );
    } else {
      showToast(`${verb} ${outName} with embedded .hez project state`);
    }
  };

  // Export PDF with embedded .hez project state (raw PDF + editable annotations/layers)
  const handleExportPdf = async () => {
    if (!pdfBytes || !activeDocTabId || isBusy || Boolean(deskewJobsByTab[activeDocTabId])) return;
    setIsBusy(true);
    const stepLogs: string[] = [];
    try {
      const freshBytes = await awaitTabSanitizationIfPending(activeDocTabId, 'exporting');
      if (!freshBytes) return;
      const outName = resolveOutputPdfFilename(
        generalSettings.exportFilenameTemplate,
        fileName,
        '{name}_edited'
      );
      const { outBytes, sanitizationSummary } = await buildExportPdfBytes(
        outName,
        stepLogs,
        freshBytes
      );
      stepLogs.push(`[${new Date().toISOString()}] Triggering browser download (${outName})`);
      triggerDownload(outBytes, outName);
      notifyExportSanitizationAndToast('Exported', outName, sanitizationSummary);
    } catch (err) {
      console.error(err);
      setExportDiagnostic(
        buildExportDiagnosticReport('export-pdf', err, stepLogs, {
          fileName: fileName || 'document.pdf',
          pageCount: numPages,
          pdfByteLength: (pdfBytesRef.current ?? pdfBytes).byteLength,
          annotations,
        })
      );
      showToast('Failed to export PDF — opened diagnostic report.');
    } finally {
      setIsBusy(false);
    }
  };

  // Save As PDF (uses native desktop dialog when available, else File System Access API / download)
  const handleSaveAsPdf = async (): Promise<EmailSaveActionResult> => {
    if (!pdfBytes || !activeDocTabId || isBusy || Boolean(deskewJobsByTab[activeDocTabId])) {
      return { saved: false };
    }
    const suggestedName = resolveOutputPdfFilename(
      generalSettings.saveAsFilenameTemplate,
      fileName,
      '{name}'
    );
    const tabId = activeDocTabId;
    const desktop = getDesktopBridge();

    // Native desktop Save As path (progressive enhancement)
    if (desktop?.saveFileAsDialog) {
      setIsBusy(true);
      const stepLogs: string[] = [];
      try {
        const freshBytes = await awaitTabSanitizationIfPending(tabId, 'saving');
        if (!freshBytes) return { saved: false };
        const { outBytes, sanitizationSummary } = await buildExportPdfBytes(
          suggestedName,
          stepLogs,
          freshBytes
        );
        const activeTab = docTabsRef.current.find((t) => t.id === tabId);
        stepLogs.push(`[${new Date().toISOString()}] Opening native Save As dialog (${suggestedName})`);
        const savedResult = await desktop.saveFileAsDialog({
          defaultName: suggestedName,
          defaultDir: dirnameFromPath(activeTab?.filePath),
          bytes: outBytes,
        });
        if (!savedResult) {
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
        markTabClean(tabId);
        notifyExportSanitizationAndToast('Saved', nextName, sanitizationSummary);
        return {
          saved: true,
          fileName: nextName,
          filePath: savedResult.path,
          savedBytes: outBytes,
        };
      } catch (err) {
        console.error(err);
        setExportDiagnostic(
          buildExportDiagnosticReport('export-pdf', err, stepLogs, {
            fileName: fileName || 'document.pdf',
            pageCount: numPages,
            pdfByteLength: (pdfBytesRef.current ?? pdfBytes).byteLength,
            annotations,
          })
        );
        showToast('Failed to save PDF — opened diagnostic report.');
        return { saved: false };
      } finally {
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

    setIsBusy(true);
    const stepLogs: string[] = [];
    try {
      const freshBytes = await awaitTabSanitizationIfPending(tabId, 'saving');
      if (!freshBytes) return { saved: false };
      const outName = pickedHandle?.name || suggestedName;
      const { outBytes, sanitizationSummary } = await buildExportPdfBytes(
        outName,
        stepLogs,
        freshBytes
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
      markTabClean(tabId);
      notifyExportSanitizationAndToast('Saved', outName, sanitizationSummary);
      return {
        saved: true,
        fileName: outName,
        filePath: null,
        savedBytes: outBytes,
      };
    } catch (err) {
      console.error(err);
      setExportDiagnostic(
        buildExportDiagnosticReport('export-pdf', err, stepLogs, {
          fileName: fileName || 'document.pdf',
          pageCount: numPages,
          pdfByteLength: (pdfBytesRef.current ?? pdfBytes).byteLength,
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
    if (!pdfBytes || !activeDocTabId || isBusy || Boolean(deskewJobsByTab[activeDocTabId])) return;
    const freshBytes = await awaitTabSanitizationIfPending(activeDocTabId, 'emailing');
    if (!freshBytes) return;
    setEmailModalOpen(true);
  }, [pdfBytes, activeDocTabId, isBusy, deskewJobsByTab]);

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
        let freshBytes: Uint8Array | null = null;
        if (isActive) {
          freshBytes = await awaitTabSanitizationIfPending(tabId, 'preparing email attachment');
        } else {
          const pending = bgSanitizePromisesRef.current[tabId];
          freshBytes = (pending ? await pending : null) ?? tabObj?.pdfBytes ?? null;
        }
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
            ? await buildExportPdfBytes(safeOutName, stepLogs, freshBytes)
            : await buildExportPdfBytesForTab(tabObj!, safeOutName, stepLogs, freshBytes);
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
        let freshBytes: Uint8Array | null = null;
        if (isActive) {
          freshBytes = await awaitTabSanitizationIfPending(tabId, 'saving');
        } else {
          const pending = bgSanitizePromisesRef.current[tabId];
          freshBytes = (pending ? await pending : null) ?? tabObj?.pdfBytes ?? null;
        }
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
            const savedResult = await desktop.saveFileAsDialog({
              defaultName: safeName,
              defaultDir: resolvedDir,
              bytes: outBytes,
            });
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
          const savedResult = await desktop.saveFileAsDialog({
            defaultName: safeName,
            defaultDir: targetDir || dirnameFromPath(tabObj?.filePath),
            bytes: outBytes,
          });
          if (!savedResult) return { saved: false };
          const nextName = savedResult.name || safeName;
          updateTabIdentity(nextName, savedResult.path, cleanSnapshot);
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
          const savedResult = await desktop.saveFileAsDialog({
            defaultName: safeName,
            defaultDir: resolvedDir,
            bytes: exportBytes,
          });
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
        if (desktop?.saveFileAsDialog) {
          const savedResult = await desktop.saveFileAsDialog({
            defaultName: suggestedFileName,
            defaultDir: defaultDir || dirnameFromPath(activeTab?.filePath),
            bytes: compressedBytes,
          });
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
  const handleSavePdf = async (): Promise<EmailSaveActionResult> => {
    if (!pdfBytes || !activeDocTabId || isBusy || Boolean(deskewJobsByTab[activeDocTabId])) {
      return { saved: false };
    }
    const tabId = activeDocTabId;
    const desktop = getDesktopBridge();
    const activeTab = docTabsRef.current.find((t) => t.id === tabId);

    // Native desktop in-place overwrite when the tab has a known filePath
    if (desktop?.saveFileInPlace && activeTab?.filePath) {
      setIsBusy(true);
      const stepLogs: string[] = [];
      try {
        const freshBytes = await awaitTabSanitizationIfPending(tabId, 'saving');
        if (!freshBytes) return { saved: false };
        const outName =
          activeTab.fileName ||
          resolveOutputPdfFilename(generalSettings.saveAsFilenameTemplate, fileName, '{name}');
        const { outBytes, sanitizationSummary } = await buildExportPdfBytes(
          outName,
          stepLogs,
          freshBytes
        );
        stepLogs.push(
          `[${new Date().toISOString()}] Saving in-place via desktop bridge (${activeTab.filePath})`
        );
        await desktop.saveFileInPlace(activeTab.filePath, outBytes);
        markTabClean(tabId);
        notifyExportSanitizationAndToast('Saved', outName, sanitizationSummary);
        return {
          saved: true,
          fileName: outName,
          filePath: activeTab.filePath,
          savedBytes: outBytes,
        };
      } catch (err) {
        console.error(err);
        setExportDiagnostic(
          buildExportDiagnosticReport('export-pdf', err, stepLogs, {
            fileName: fileName || 'document.pdf',
            pageCount: numPages,
            pdfByteLength: (pdfBytesRef.current ?? pdfBytes).byteLength,
            annotations,
          })
        );
        showToast('Failed to save PDF — opened diagnostic report.');
        return { saved: false };
      } finally {
        setIsBusy(false);
      }
    }

    // On desktop without a filePath yet (e.g. extracted/untitled tab), route straight to Save As
    if (desktop?.saveFileAsDialog && !activeTab?.filePath) {
      return handleSaveAsPdf();
    }

    const existingHandle = savedFileHandleByTabRef.current[tabId];
    if (!existingHandle) {
      return handleSaveAsPdf();
    }

    setIsBusy(true);
    const stepLogs: string[] = [];
    try {
      const freshBytes = await awaitTabSanitizationIfPending(tabId, 'saving');
      if (!freshBytes) return { saved: false };
      const outName =
        existingHandle.name ||
        resolveOutputPdfFilename(generalSettings.saveAsFilenameTemplate, fileName, '{name}');
      const { outBytes, sanitizationSummary } = await buildExportPdfBytes(
        outName,
        stepLogs,
        freshBytes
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
      markTabClean(tabId);
      notifyExportSanitizationAndToast('Saved', outName, sanitizationSummary);
      return {
        saved: true,
        fileName: outName,
        filePath: null,
        savedBytes: outBytes,
      };
    } catch (err) {
      console.error(err);
      setExportDiagnostic(
        buildExportDiagnosticReport('export-pdf', err, stepLogs, {
          fileName: fileName || 'document.pdf',
          pageCount: numPages,
          pdfByteLength: (pdfBytesRef.current ?? pdfBytes).byteLength,
          annotations,
        })
      );
      showToast('Failed to save PDF — opened diagnostic report.');
      return { saved: false };
    } finally {
      setIsBusy(false);
    }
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
      const pendingSanitize = bgSanitizePromisesRef.current[tab.id];
      const workingBytes = (pendingSanitize ? await pendingSanitize : null) ?? tab.pdfBytes;
      if (!workingBytes) return { saved: false };

      const suggestedName = resolveOutputPdfFilename(
        generalSettingsRef.current.saveAsFilenameTemplate,
        tab.fileName,
        '{name}'
      );
      const cleanSnapshot = {
        pdfBytes: workingBytes,
        annotations: tab.annotations || [],
        ocrBlocks: tab.ocrBlocks || [],
        pageQueues: tab.pageQueues || [],
      };

      if (desktop?.saveFileAsDialog) {
        const { outBytes, sanitizationSummary } = await buildExportPdfBytesForTab(
          tab,
          suggestedName,
          stepLogs,
          workingBytes
        );
        const savedResult = await desktop.saveFileAsDialog({
          defaultName: suggestedName,
          defaultDir: dirnameFromPath(tab.filePath),
          bytes: outBytes,
        });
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
        notifyExportSanitizationAndToast('Saved', nextName, sanitizationSummary);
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
      const { outBytes, sanitizationSummary } = await buildExportPdfBytesForTab(
        tab,
        outName,
        stepLogs,
        workingBytes
      );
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
      notifyExportSanitizationAndToast('Saved', outName, sanitizationSummary);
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
      const pendingSanitize = bgSanitizePromisesRef.current[tab.id];
      const workingBytes = (pendingSanitize ? await pendingSanitize : null) ?? tab.pdfBytes;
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
        const { outBytes, sanitizationSummary } = await buildExportPdfBytesForTab(
          tab,
          outName,
          stepLogs,
          workingBytes
        );
        await desktop.saveFileInPlace(tab.filePath, outBytes);
        markTabClean(tab.id, cleanSnapshot);
        notifyExportSanitizationAndToast('Saved', outName, sanitizationSummary);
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
        const { outBytes, sanitizationSummary } = await buildExportPdfBytesForTab(
          tab,
          outName,
          stepLogs,
          workingBytes
        );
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
        notifyExportSanitizationAndToast('Saved', outName, sanitizationSummary);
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

  const resolveInitialPrintSettingsForTab = (tabId: string): PrintSettings => {
    const existing = printSettingsByTabRef.current[tabId];
    if (existing) {
      return { ...existing };
    }
    const mode = viewModeRef.current;
    const loaded = loadPrintDefaults(mode);
    const nonEmptyQueues = pageQueues.filter((q) => q.pages.length > 0);
    const preferredQueueId =
      activePageQueueId && nonEmptyQueues.some((q) => q.id === activePageQueueId)
        ? activePageQueueId
        : nonEmptyQueues[0]?.id ?? '';
    const clampedCurrent = Math.min(Math.max(1, currentPage), Math.max(1, numPages));
    return {
      ...loaded,
      selectedQueueId:
        loaded.selectedQueueId && nonEmptyQueues.some((q) => q.id === loaded.selectedQueueId)
          ? loaded.selectedQueueId
          : preferredQueueId,
      customRange: loaded.customRange?.trim() ? loaded.customRange : String(clampedCurrent),
    };
  };

  const handleChangePrintSettings = useCallback(
    (next: PrintSettings) => {
      setActivePrintSettings(next);
      if (activeDocTabId) {
        printSettingsByTabRef.current[activeDocTabId] = next;
      }
    },
    [activeDocTabId]
  );

  // Open Print Studio modal (routes both top-bar Print button and Ctrl+P through HTML-iframe canvas print)
  const handlePrintPdf = () => {
    if (
      !pdfDoc ||
      !pdfBytes ||
      !activeDocTabId ||
      isBusy ||
      isRenderingExactPrint ||
      Boolean(deskewJobsByTab[activeDocTabId])
    ) {
      return;
    }
    const initial = resolveInitialPrintSettingsForTab(activeDocTabId);
    printSettingsByTabRef.current[activeDocTabId] = initial;
    setActivePrintSettings(initial);
    setPrintModalOpen(true);
  };

  const handleCancelHtmlPrint = useCallback(() => {
    printAbortControllerRef.current?.abort();
  }, []);

  // Universal memory-safe HTML-iframe canvas print pipeline (always opens native OS Print dialog, even when browser is set to "Download PDFs")
  const handleExecuteHtmlPrint = async ({
    pages,
    settings,
    customPaperSizes,
  }: {
    pages: number[];
    settings: PrintSettings;
    customPaperSizes: PrintCustomPaperSize[];
  }) => {
    if (!pdfDoc || !pdfBytes || !activeDocTabId || isRenderingExactPrint) return;
    const printTargetTabId = activeDocTabId;
    const pageCount = pdfDoc.numPages || numPages;
    const isRegionMode = Boolean(settings.scope === 'region' && settings.printRegion);
    const regionPageScope = settings.regionPageScope ?? 'current';
    const validPages = Array.from(
      new Set(pages.filter((p) => Number.isInteger(p) && p >= 1 && p <= pageCount))
    ).sort((a, b) => a - b);
    const targetPages =
      isRegionMode && settings.printRegion && regionPageScope === 'current'
        ? [Math.min(Math.max(1, settings.printRegion.pageNumber), pageCount)]
        : applyPrintSubsetAndReverse(validPages, settings.subset, settings.reversePages);
    if (targetPages.length === 0) return;

    printAbortControllerRef.current?.abort();
    const controller = new AbortController();
    printAbortControllerRef.current = controller;
    const { signal } = controller;

    setIsRenderingExactPrint(true);
    setPrintProgress({ current: 0, total: targetPages.length });

    const createdBlobUrls: string[] = [];
    const revokeAllBlobUrls = () => {
      while (createdBlobUrls.length > 0) {
        const url = createdBlobUrls.pop();
        if (url) {
          try {
            URL.revokeObjectURL(url);
          } catch {
            // ignore revoke errors
          }
        }
      }
    };

    const targetDpi =
      settings.printAsImageDpi === 'auto'
        ? targetPages.length <= 10
          ? 240
          : targetPages.length <= 30
          ? 180
          : 140
        : settings.printAsImageDpi;
    const desiredScale = targetDpi / 72;
    const MAX_SIDE_PX = 4096;
    const MAX_CANVAS_PIXELS = 200_000_000; // safely under Chromium's 268M pixel canvas limit
    const marginIn = getSafePrinterMarginIn(settings.printerMarginIn);
    const pagePlacement = resolveEffectivePagePlacement(settings);
    const isFitScaleMode =
      settings.scaleMode === 'reduce-to-fit' || settings.scaleMode === 'expand-to-fill';
    let firstPageScalePct = computeEffectiveScalePct(settings);

    interface RenderedPrintPageItem {
      blobUrl: string;
      paperWIn: number;
      paperHIn: number;
      scaledDocWIn: number;
      scaledDocHIn: number;
      isTile?: boolean;
      tileLabel?: string;
    }
    const renderedPages: RenderedPrintPageItem[] = [];
    let handedOffToIframe = false;

    const recordPrintHistoryEntry = (
      firstPaperWIn: number,
      firstPaperHIn: number,
      recordedScalePct: number
    ) => {
      const printedAt = Date.now();
      const tabIdAtPrint = activeDocTabId;
      const paperSpec = getPaperSpecById(settings.paperSizeId, customPaperSizes);
      let sourceLabel = 'Print';
      if (settings.scope === 'queue') {
        const matchedQ = pageQueues.find((q) => q.id === settings.selectedQueueId);
        if (matchedQ) {
          const savedSorted = normalizeQueuePages(matchedQ.pages, pageCount);
          const sameAsSaved =
            savedSorted.length === validPages.length &&
            savedSorted.every((p, idx) => p === validPages[idx]);
          sourceLabel = sameAsSaved
            ? `Page Queue: "${matchedQ.name}"`
            : `Page Queue: "${matchedQ.name}" (modified)`;
        } else {
          sourceLabel = 'Page Queue';
        }
      } else if (settings.scope === 'region') {
        if (regionPageScope === 'queue') {
          const rq = pageQueues.find(
            (q) => q.id === (settings.regionQueueId || settings.selectedQueueId)
          );
          sourceLabel = rq ? `Print region · Queue "${rq.name}"` : 'Print region';
        } else {
          sourceLabel = 'Print region';
        }
      } else if (settings.scope === 'current') {
        sourceLabel = 'Current page';
      } else if (settings.scope === 'all') {
        sourceLabel = 'All pages';
      } else {
        sourceLabel = 'Custom pages';
      }

      let sheetNumbers: string[] | undefined;
      if (viewModeRef.current === 'blueprint') {
        const metaMap = getCachedBlueprintSheetMeta(tabIdAtPrint, pdfDocRevisionRef.current);
        const collected: string[] = [];
        for (const p of targetPages) {
          const sn = metaMap.get(p)?.sheetNumber;
          if (sn && sn.trim()) collected.push(sn.trim());
        }
        if (collected.length > 0) {
          sheetNumbers = collected;
        }
      }

      const historyEntry: PrintHistoryEntry = {
        id: `ph-${printedAt}-${Math.random().toString(36).slice(2, 7)}`,
        printedAt,
        pages: [...targetPages],
        pageRangeLabel: formatPageRange(targetPages) || targetPages.join(', '),
        ...(sheetNumbers ? { sheetNumbers } : {}),
        sourceLabel,
        paperLabel: paperSpec.shortLabel || paperSpec.label,
        paperWidthIn: Number(firstPaperWIn.toFixed(3)),
        paperHeightIn: Number(firstPaperHIn.toFixed(3)),
        effectiveScalePct: recordedScalePct,
        settings: {
          ...settings,
          printRegion: settings.printRegion ? { ...settings.printRegion } : settings.printRegion,
        },
      };

      const nextHistory = [historyEntry, ...printHistoryRef.current].slice(0, 100);
      printHistoryRef.current = nextHistory;
      if (activeDocTabIdRef.current === tabIdAtPrint) {
        setPrintHistory(nextHistory);
      }
      setDocTabs((prevTabs) =>
        prevTabs.map((t) => {
          if (t.id !== tabIdAtPrint) return t;
          const updatedTab: PdfDocumentTab = {
            ...t,
            printHistory: nextHistory,
            updatedAt: printedAt,
          };
          void savePersistedTabState(extractTabStateForStorage(updatedTab));
          return updatedTab;
        })
      );
    };

    try {
      const freshBytes = await awaitTabSanitizationIfPending(activeDocTabId, 'printing');
      if (!freshBytes || signal.aborted) {
        revokeAllBlobUrls();
        return;
      }

      // Desktop Direct Native Print path (builds print-ready vector PDF by default; raster PDF when printAsImage/B&W/Grayscale)
      const desktop = getDesktopBridge();
      if (desktop?.printPdfNative && settings.printerName) {
        const built = await buildNativePrintPdfBytes({
          pdfDoc,
          workingPdfBytes: freshBytes,
          targetPages,
          settings,
          customPaperSizes,
          annotations,
          measureSettings,
          distanceScale,
          virtualWindow: virtualWindowRef.current,
          signal,
          onProgress: (p) => setPrintProgress(p),
        });

        if (!built || signal.aborted) {
          return;
        }
        if (built.sheetCount === 0) {
          showToast('No pages were available to print.');
          return;
        }

        const printResult = await desktop.printPdfNative({
          pdfBytes: built.pdfBytes,
          jobName: fileName || 'Document.pdf',
          printerName: settings.printerName,
          copies: Math.max(1, Math.min(999, Math.round(settings.copies ?? 1))),
          collate: settings.collate ?? true,
          duplex: settings.duplex ?? 'none',
          ...(settings.paperTray ? { paperTray: settings.paperTray } : {}),
          paperWidthIn: Number(built.firstPaperWIn.toFixed(4)),
          paperHeightIn: Number(built.firstPaperHIn.toFixed(4)),
          landscape: built.firstPaperWIn > built.firstPaperHIn,
          choosePaperSourceByPdfSize: Boolean(settings.choosePaperSourceByPdfSize),
          printAsImage: Boolean(settings.printAsImage || settings.blackAndWhite),
          printAsImageDpi: built.resolvedNumericDpi,
        });

        if (printResult?.dispatched === true) {
          recordPrintHistoryEntry(
            built.firstPaperWIn,
            built.firstPaperHIn,
            built.firstPageScalePct
          );
          setPrintModalOpenForTab(printTargetTabId, false);
          showToast(`Sent to ${settings.printerName}`);
        } else if (printResult?.error) {
          showToast(`Print failed: ${printResult.error}`);
        }
        return;
      }

      // Pre-scan target pages for largest-page sheet sizing and uniform consistent-scale calculation
      const htmlRangeSamples: Array<{ widthIn: number; heightIn: number }> = [];
      for (let i = 0; i < targetPages.length; i++) {
        if (signal.aborted) break;
        const pNum = targetPages[i];
        let probePage: PDFPageProxy | null = null;
        try {
          probePage = await pdfDoc.getPage(pNum);
          if (signal.aborted) break;
          const probeVp = probePage.getViewport({ scale: 1 });
          const baseWIn = Math.max(0.1, probeVp.width / 72);
          const baseHIn = Math.max(0.1, probeVp.height / 72);
          htmlRangeSamples.push({
            widthIn:
              isRegionMode && settings.printRegion
                ? Math.max(0.05, baseWIn * settings.printRegion.width)
                : baseWIn,
            heightIn:
              isRegionMode && settings.printRegion
                ? Math.max(0.05, baseHIn * settings.printRegion.height)
                : baseHIn,
          });
        } finally {
          if (probePage) {
            const win = virtualWindowRef.current;
            if (pNum < win.start || pNum > win.end) {
              try {
                probePage.cleanup();
              } catch {
                // ignore cleanup errors
              }
            }
          }
        }
      }
      if (signal.aborted) {
        revokeAllBlobUrls();
        return;
      }
      const htmlLargestRangePageSizeIn = computeLargestRangePageSizeIn(
        htmlRangeSamples,
        settings.orientation,
        settings.autoRotate
      );
      let htmlUniformFitScalePct: number | null = null;
      if (isFitScaleMode && settings.consistentScaleAcrossPages && targetPages.length > 1) {
        const uniformEntries = htmlRangeSamples.map((sample) => {
          const sheet = resolveSheetDimensionsForPageIn(
            sample.widthIn,
            sample.heightIn,
            settings,
            customPaperSizes,
            htmlLargestRangePageSizeIn
          );
          return {
            docWIn: sample.widthIn,
            docHIn: sample.heightIn,
            paperWIn: sheet.paperWIn,
            paperHIn: sheet.paperHIn,
          };
        });
        htmlUniformFitScalePct = computeUniformFitScalePct(
          uniformEntries,
          marginIn,
          settings.scaleMode === 'reduce-to-fit'
        );
      }

      for (let i = 0; i < targetPages.length; i++) {
        if (signal.aborted) break;

        const pageNum = targetPages[i];
        setPrintProgress({ current: i + 1, total: targetPages.length });

        let page: PDFPageProxy | null = null;
        const canvas = document.createElement('canvas');

        try {
          page = await pdfDoc.getPage(pageNum);
          if (signal.aborted) break;

          const baseVp = page.getViewport({ scale: 1 });
          const fullDocWIn = Math.max(0.1, baseVp.width / 72);
          const fullDocHIn = Math.max(0.1, baseVp.height / 72);

          const pageAnnots = annotations.filter((a) => a.pageNumber === pageNum);
          const { shouldRenderPdfPage, filteredAnnotations } = filterAnnotationsForPrintWhat(
            pageAnnots,
            settings.printWhat
          );

          // Determine sub-region crop (Print Region OR Fit-to-Content ink trim OR full page)
          let normCrop: NormRect = { x: 0, y: 0, width: 1, height: 1 };
          if (isRegionMode && settings.printRegion) {
            normCrop = {
              x: settings.printRegion.x,
              y: settings.printRegion.y,
              width: settings.printRegion.width,
              height: settings.printRegion.height,
            };
          } else if (settings.fitToContent) {
            const detectCanvas = document.createElement('canvas');
            try {
              const detectScale = Math.min(
                1.5,
                900 / Math.max(1, baseVp.width, baseVp.height)
              );
              const detectVp = page.getViewport({ scale: detectScale });
              detectCanvas.width = Math.max(1, Math.round(detectVp.width));
              detectCanvas.height = Math.max(1, Math.round(detectVp.height));
              const dCtx = detectCanvas.getContext('2d', { willReadFrequently: true });
              if (dCtx) {
                dCtx.fillStyle = '#ffffff';
                dCtx.fillRect(0, 0, detectCanvas.width, detectCanvas.height);
                if (shouldRenderPdfPage) {
                  const dTask = page.render({
                    canvas: detectCanvas,
                    canvasContext: dCtx,
                    viewport: detectVp,
                  });
                  await dTask.promise;
                }
                if (!signal.aborted && filteredAnnotations.length > 0) {
                  await drawAnnotationsOnThumbnailCanvas({
                    ctx: dCtx,
                    pageAnnotations: filteredAnnotations,
                    canvasWidth: detectCanvas.width,
                    canvasHeight: detectCanvas.height,
                    baseWidthPt: baseVp.width,
                    baseHeightPt: baseVp.height,
                    measureSettings,
                    distanceScale,
                  });
                }
                if (!signal.aborted) {
                  const detected = detectInkBoundingBoxNorm(detectCanvas, fullDocWIn, fullDocHIn);
                  if (detected) {
                    normCrop = detected;
                  }
                }
              }
            } finally {
              detectCanvas.width = 0;
              detectCanvas.height = 0;
            }
          }

          if (signal.aborted) break;

          const isCropped =
            normCrop.x > 0.001 ||
            normCrop.y > 0.001 ||
            normCrop.width < 0.999 ||
            normCrop.height < 0.999;

          const cropWIn = Math.max(0.05, fullDocWIn * normCrop.width);
          const cropHIn = Math.max(0.05, fullDocHIn * normCrop.height);
          const cropWidthPt = Math.max(1, baseVp.width * normCrop.width);
          const cropHeightPt = Math.max(1, baseVp.height * normCrop.height);

          const { paperWIn, paperHIn } = resolveSheetDimensionsForPageIn(
            cropWIn,
            cropHIn,
            settings,
            customPaperSizes,
            htmlLargestRangePageSizeIn
          );
          const pageScalePct = resolvePageEffectiveScalePct(
            cropWIn,
            cropHIn,
            paperWIn,
            paperHIn,
            settings,
            marginIn,
            htmlUniformFitScalePct
          );
          if (renderedPages.length === 0) {
            firstPageScalePct = pageScalePct;
          }

          // Scale based on the cropped region so detail boxes on huge blueprints print at full 240-300 DPI
          const maxCropSidePt = Math.max(1, cropWidthPt, cropHeightPt);
          const cropAreaPt = Math.max(1, cropWidthPt * cropHeightPt);
          const renderScale = Math.min(
            desiredScale,
            MAX_SIDE_PX / maxCropSidePt,
            Math.sqrt(MAX_CANVAS_PIXELS / cropAreaPt)
          );

          const fullScaledW = baseVp.width * renderScale;
          const fullScaledH = baseVp.height * renderScale;
          const originXPx = isCropped ? normCrop.x * fullScaledW : 0;
          const originYPx = isCropped ? normCrop.y * fullScaledH : 0;

          const vp = isCropped
            ? page.getViewport({
                scale: renderScale,
                offsetX: -originXPx,
                offsetY: -originYPx,
              })
            : page.getViewport({ scale: renderScale });

          canvas.width = Math.max(
            1,
            Math.round(isCropped ? cropWidthPt * renderScale : vp.width)
          );
          canvas.height = Math.max(
            1,
            Math.round(isCropped ? cropHeightPt * renderScale : vp.height)
          );
          const ctx = canvas.getContext('2d', { willReadFrequently: settings.blackAndWhite });
          if (!ctx) continue;

          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);

          if (shouldRenderPdfPage) {
            const renderTask = page.render({ canvas, canvasContext: ctx, viewport: vp });
            const onAbortRender = () => {
              try {
                renderTask.cancel();
              } catch {
                // ignore cancel errors
              }
            };
            signal.addEventListener('abort', onAbortRender, { once: true });
            try {
              await renderTask.promise;
            } catch (renderErr: unknown) {
              if (
                signal.aborted ||
                (renderErr instanceof Error && renderErr.name === 'RenderingCancelledException')
              ) {
                break;
              }
              throw renderErr;
            } finally {
              signal.removeEventListener('abort', onAbortRender);
            }
          }

          if (signal.aborted) break;

          if (filteredAnnotations.length > 0) {
            if (isCropped) {
              ctx.save();
              ctx.translate(-originXPx, -originYPx);
              await drawAnnotationsOnThumbnailCanvas({
                ctx,
                pageAnnotations: filteredAnnotations,
                canvasWidth: fullScaledW,
                canvasHeight: fullScaledH,
                baseWidthPt: baseVp.width,
                baseHeightPt: baseVp.height,
                measureSettings,
                distanceScale,
              });
              ctx.restore();
            } else {
              await drawAnnotationsOnThumbnailCanvas({
                ctx,
                pageAnnotations: filteredAnnotations,
                canvasWidth: canvas.width,
                canvasHeight: canvas.height,
                baseWidthPt: baseVp.width,
                baseHeightPt: baseVp.height,
                measureSettings,
                distanceScale,
              });
            }
          }

          if (signal.aborted) break;

          // Monochrome / Grayscale post-processing
          if (settings.blackAndWhite) {
            applyHighContrastBlackAndWhitePass(canvas, 228);
          } else if (settings.grayscale) {
            ctx.save();
            ctx.globalCompositeOperation = 'saturation';
            ctx.fillStyle = '#808080';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.restore();
          }

          const scaledDocWIn = cropWIn * (pageScalePct / 100);
          const scaledDocHIn = cropHIn * (pageScalePct / 100);
          const tileGrid = settings.tileLargePages
            ? computeTileGrid(
                scaledDocWIn,
                scaledDocHIn,
                paperWIn,
                paperHIn,
                settings.tileOverlapIn,
                marginIn
              )
            : null;

          if (tileGrid && tileGrid.totalTiles > 1) {
            // Slice rendered canvas into cols x rows tiles with configured overlap
            for (let r = 0; r < tileGrid.rows; r++) {
              if (signal.aborted) break;
              for (let c = 0; c < tileGrid.cols; c++) {
                if (signal.aborted) break;
                const tileOriginXIn = c * tileGrid.stepW;
                const tileOriginYIn = r * tileGrid.stepH;
                const tileSliceWIn = Math.min(
                  tileGrid.printableW,
                  Math.max(0.01, scaledDocWIn - tileOriginXIn)
                );
                const tileSliceHIn = Math.min(
                  tileGrid.printableH,
                  Math.max(0.01, scaledDocHIn - tileOriginYIn)
                );

                const sx = Math.max(
                  0,
                  Math.min(canvas.width - 1, Math.round((tileOriginXIn / scaledDocWIn) * canvas.width))
                );
                const sy = Math.max(
                  0,
                  Math.min(
                    canvas.height - 1,
                    Math.round((tileOriginYIn / scaledDocHIn) * canvas.height)
                  )
                );
                const sw = Math.max(
                  1,
                  Math.min(
                    canvas.width - sx,
                    Math.round((tileSliceWIn / scaledDocWIn) * canvas.width)
                  )
                );
                const sh = Math.max(
                  1,
                  Math.min(
                    canvas.height - sy,
                    Math.round((tileSliceHIn / scaledDocHIn) * canvas.height)
                  )
                );

                const tileCanvas = document.createElement('canvas');
                try {
                  tileCanvas.width = sw;
                  tileCanvas.height = sh;
                  const tCtx = tileCanvas.getContext('2d');
                  if (!tCtx) continue;
                  tCtx.fillStyle = '#ffffff';
                  tCtx.fillRect(0, 0, sw, sh);
                  tCtx.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);

                  const tileBlob = await new Promise<Blob | null>((res) =>
                    tileCanvas.toBlob(res, 'image/png')
                  );
                  if (signal.aborted) break;
                  if (tileBlob) {
                    const blobUrl = URL.createObjectURL(tileBlob);
                    createdBlobUrls.push(blobUrl);
                    const tileIndex = r * tileGrid.cols + c + 1;
                    renderedPages.push({
                      blobUrl,
                      paperWIn,
                      paperHIn,
                      scaledDocWIn: tileSliceWIn,
                      scaledDocHIn: tileSliceHIn,
                      isTile: true,
                      tileLabel: `Page ${pageNum} · Tile ${tileIndex}/${tileGrid.totalTiles} (R${
                        r + 1
                      }·C${c + 1})`,
                    });
                  }
                } finally {
                  tileCanvas.width = 0;
                  tileCanvas.height = 0;
                }
              }
            }
          } else {
            const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/png'));
            if (signal.aborted) break;

            if (blob) {
              const blobUrl = URL.createObjectURL(blob);
              createdBlobUrls.push(blobUrl);
              renderedPages.push({
                blobUrl,
                paperWIn,
                paperHIn,
                scaledDocWIn,
                scaledDocHIn,
              });
            }
          }
        } finally {
          canvas.width = 0;
          canvas.height = 0;
          if (page) {
            const win = virtualWindowRef.current;
            if (pageNum < win.start || pageNum > win.end) {
              try {
                page.cleanup();
              } catch {
                // ignore cleanup errors
              }
            }
          }
        }

        if (signal.aborted) break;
        await new Promise<void>((r) => window.setTimeout(r, 0));
      }

      if (signal.aborted) {
        revokeAllBlobUrls();
        return;
      }

      if (renderedPages.length === 0) {
        showToast('No pages were available to print.');
        return;
      }

      // PORTABILITY-AUDIT [Linux, macOS]: Hidden text/html iframe contentWindow.print() with Blob URL PNG <img> elements.
      const iframe = document.createElement('iframe');
      iframe.style.position = 'fixed';
      iframe.style.right = '0';
      iframe.style.bottom = '0';
      iframe.style.width = '0';
      iframe.style.height = '0';
      iframe.style.border = '0';
      iframe.setAttribute('aria-hidden', 'true');
      document.body.appendChild(iframe);

      const printDoc = iframe.contentDocument;
      const printWin = iframe.contentWindow;
      if (!printDoc || !printWin) {
        if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
        revokeAllBlobUrls();
        showToast('Could not open print frame.');
        return;
      }

      printDoc.open();
      printDoc.write(
        '<!DOCTYPE html><html><head><title>Print Document</title></head><body></body></html>'
      );
      printDoc.close();

      const firstPage = renderedPages[0];
      const namedPageRules = renderedPages
        .map(
          (item, idx) =>
            `@page hez-p-${idx} { size: ${item.paperWIn.toFixed(4)}in ${item.paperHIn.toFixed(
              4
            )}in; margin: 0; }`
        )
        .join('\n');

      const styleEl = printDoc.createElement('style');
      styleEl.textContent = `
        @page {
          size: ${firstPage.paperWIn.toFixed(4)}in ${firstPage.paperHIn.toFixed(4)}in;
          margin: 0;
        }
        ${namedPageRules}
        html, body {
          margin: 0;
          padding: 0;
          background: #ffffff;
        }
        .hez-print-page {
          position: relative;
          margin: 0;
          padding: 0;
          background: #ffffff;
          page-break-after: always;
          break-after: page;
          overflow: hidden;
        }
        .hez-print-page:last-child {
          page-break-after: auto;
          break-after: auto;
        }
        .hez-print-page img {
          position: absolute;
          display: block;
          max-width: none;
          max-height: none;
          ${settings.grayscale && !settings.blackAndWhite ? 'filter: grayscale(1);' : ''}
        }
        .hez-crop-mark {
          position: absolute;
          width: 0.18in;
          height: 0.18in;
          pointer-events: none;
          box-sizing: border-box;
        }
        .hez-tile-label {
          position: absolute;
          top: 0.06in;
          left: ${Math.max(0.12, marginIn).toFixed(4)}in;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          font-size: 7pt;
          color: #64748b;
          pointer-events: none;
        }
      `;
      printDoc.head.appendChild(styleEl);

      const loadPromises: Promise<void>[] = [];
      renderedPages.forEach((item, idx) => {
        const wrapper = printDoc.createElement('div');
        wrapper.className = 'hez-print-page';
        wrapper.style.setProperty('page', `hez-p-${idx}`);
        wrapper.style.width = `${item.paperWIn.toFixed(4)}in`;
        wrapper.style.height = `${item.paperHIn.toFixed(4)}in`;

        const img = printDoc.createElement('img');
        img.src = item.blobUrl;
        img.style.width = `${item.scaledDocWIn.toFixed(4)}in`;
        img.style.height = `${item.scaledDocHIn.toFixed(4)}in`;
        const placementOffset = item.isTile
          ? { leftIn: marginIn, topIn: marginIn }
          : computePagePlacementOffsetIn(
              item.scaledDocWIn,
              item.scaledDocHIn,
              item.paperWIn,
              item.paperHIn,
              pagePlacement
            );
        img.style.left = `${placementOffset.leftIn.toFixed(4)}in`;
        img.style.top = `${placementOffset.topIn.toFixed(4)}in`;
        wrapper.appendChild(img);

        if (item.isTile) {
          // Subtle corner alignment / cut marks around the tile printable region
          const m = marginIn;
          const tileRight = Math.max(m, item.paperWIn - (m + item.scaledDocWIn));
          const tileBottom = Math.max(m, item.paperHIn - (m + item.scaledDocHIn));
          const tileCorners: Array<Record<string, string>> = [
            {
              left: `${m.toFixed(4)}in`,
              top: `${m.toFixed(4)}in`,
              borderTop: '0.6pt solid #334155',
              borderLeft: '0.6pt solid #334155',
            },
            {
              right: `${tileRight.toFixed(4)}in`,
              top: `${m.toFixed(4)}in`,
              borderTop: '0.6pt solid #334155',
              borderRight: '0.6pt solid #334155',
            },
            {
              left: `${m.toFixed(4)}in`,
              bottom: `${tileBottom.toFixed(4)}in`,
              borderBottom: '0.6pt solid #334155',
              borderLeft: '0.6pt solid #334155',
            },
            {
              right: `${tileRight.toFixed(4)}in`,
              bottom: `${tileBottom.toFixed(4)}in`,
              borderBottom: '0.6pt solid #334155',
              borderRight: '0.6pt solid #334155',
            },
          ];
          for (const styles of tileCorners) {
            const mark = printDoc.createElement('div');
            mark.className = 'hez-crop-mark';
            Object.assign(mark.style, styles);
            wrapper.appendChild(mark);
          }
          if (item.tileLabel) {
            const lbl = printDoc.createElement('div');
            lbl.className = 'hez-tile-label';
            lbl.textContent = item.tileLabel;
            wrapper.appendChild(lbl);
          }
        } else if (settings.bleedMarks) {
          const insetX = Math.max(0.15, Math.min(item.paperWIn - 0.18, placementOffset.leftIn));
          const insetRight = Math.max(
            0.15,
            Math.min(item.paperWIn - 0.18, item.paperWIn - (placementOffset.leftIn + item.scaledDocWIn))
          );
          const insetY = Math.max(0.15, Math.min(item.paperHIn - 0.18, placementOffset.topIn));
          const insetBottom = Math.max(
            0.15,
            Math.min(item.paperHIn - 0.18, item.paperHIn - (placementOffset.topIn + item.scaledDocHIn))
          );

          const corners: Array<Record<string, string>> = [
            {
              left: `${insetX.toFixed(4)}in`,
              top: `${insetY.toFixed(4)}in`,
              borderTop: '0.75pt solid #000',
              borderLeft: '0.75pt solid #000',
            },
            {
              right: `${insetRight.toFixed(4)}in`,
              top: `${insetY.toFixed(4)}in`,
              borderTop: '0.75pt solid #000',
              borderRight: '0.75pt solid #000',
            },
            {
              left: `${insetX.toFixed(4)}in`,
              bottom: `${insetBottom.toFixed(4)}in`,
              borderBottom: '0.75pt solid #000',
              borderLeft: '0.75pt solid #000',
            },
            {
              right: `${insetRight.toFixed(4)}in`,
              bottom: `${insetBottom.toFixed(4)}in`,
              borderBottom: '0.75pt solid #000',
              borderRight: '0.75pt solid #000',
            },
          ];
          for (const styles of corners) {
            const mark = printDoc.createElement('div');
            mark.className = 'hez-crop-mark';
            Object.assign(mark.style, styles);
            wrapper.appendChild(mark);
          }
        }

        printDoc.body.appendChild(wrapper);
        loadPromises.push(
          typeof img.decode === 'function'
            ? img.decode().catch(() => undefined)
            : new Promise<void>((resolve) => {
                if (img.complete) {
                  resolve();
                } else {
                  img.onload = () => resolve();
                  img.onerror = () => resolve();
                }
              })
        );
      });

      await Promise.all(loadPromises);

      if (signal.aborted) {
        if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
        revokeAllBlobUrls();
        return;
      }

      // Record this print job into per-tab Print History (newest first, capped at 100, saved to IndexedDB & .hez)
      recordPrintHistoryEntry(firstPage.paperWIn, firstPage.paperHIn, firstPageScalePct);

      setPrintModalOpenForTab(printTargetTabId, false);

      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        if (iframe.parentNode) {
          iframe.parentNode.removeChild(iframe);
        }
        revokeAllBlobUrls();
      };
      const fallbackTimer = window.setTimeout(cleanup, 120000);
      printWin.addEventListener(
        'afterprint',
        () => {
          window.clearTimeout(fallbackTimer);
          cleanup();
        },
        { once: true }
      );
      handedOffToIframe = true;
      printWin.focus();
      printWin.print();
    } catch (err) {
      if (!signal.aborted) {
        console.error('Failed to prepare pages for printing:', err);
        showToast('Failed to prepare document for printing.');
      }
      if (!handedOffToIframe) {
        revokeAllBlobUrls();
      }
    } finally {
      if (printAbortControllerRef.current === controller) {
        printAbortControllerRef.current = null;
      }
      setIsRenderingExactPrint(false);
      setPrintProgress(null);
    }
  };

  const quickActionsRef = useRef({
    handleSavePdf,
    handleSaveAsPdf,
    handlePrintPdf,
    handleTriggerOpenFile,
  });
  quickActionsRef.current = {
    handleSavePdf,
    handleSaveAsPdf,
    handlePrintPdf,
    handleTriggerOpenFile,
  };

  // Shared page rotation handler (used by ribbon quick rotate, modal rotate, and page-group rotate)
  const rotatePagesInternal = async (
    targetPagesRaw: number[],
    delta: number,
    toastLabel?: string
  ): Promise<boolean> => {
    if (!pdfBytes) return false;
    const targetPages = Array.from(new Set(targetPagesRaw))
      .filter((p) => p >= 1 && p <= Math.max(1, numPages))
      .sort((a, b) => a - b);
    if (targetPages.length === 0) return false;

    cancelOcrJobForTab(activeDocTabId);
    if (activeDocTabId) getOcrGeometryEngine().clearDocCache(activeDocTabId);
    const targetSet = new Set(targetPages);
    setIsBusy(true);
    let pushedUndo: StructuralUndoPayload | null = null;
    try {
      const freshBytes = await awaitTabSanitizationIfPending(activeDocTabId, 'rotating pages');
      if (!freshBytes) return false;
      if (activeDocTabId) {
        pushedUndo = await pushStructuralUndoPoint({
          tabId: activeDocTabId,
          label: targetPages.length === 1 ? 'Rotate Page' : `Rotate ${targetPages.length} Pages`,
          preBytes: freshBytes,
          cacheOp: { kind: 'rotate', pages: [...targetPages] },
          preAnnotations: annotationsRef.current,
          prePageQueues: pageQueuesRef.current,
          preActiveQueueId: activePageQueueIdRef.current,
          focusPage: targetPages[0] ?? currentPageRef.current,
          prePageDimensions: pageDimensionsRef.current,
          preImportedPageGroups: importedPageGroupsRef.current,
          preOcrBlocks: ocrBlocksRef.current,
          preOcrPageMeta: ocrPageMetaRef.current,
          preDetectedLinesByPage: detectedLinesByPageRef.current,
        });
      }
      const next = await rotatePdfPages(freshBytes, targetPages, delta);
      setAnnotations((prev) =>
        rotateAnnotationsForPages(prev, targetPages, delta, {
          recalculateMeasureText: measureSettings.recalculateOnRotate,
          defaultMeasureSettings: measureSettings,
          pageDimensions,
        })
      );
      setOcrBlocks((prev) => prev.filter((b) => !targetSet.has(b.pageNumber)));
      setOcrPageMeta((prev) => {
        const copy = { ...prev };
        targetPages.forEach((p) => delete copy[p]);
        return copy;
      });
      setDetectedLinesByPage((prev) => {
        const copy = { ...prev };
        targetPages.forEach((p) => delete copy[p]);
        return copy;
      });
      setSearchMatches([]);
      let reloadedDoc: PDFDocumentProxy | null = null;
      let nextRev: number | null = null;
      let freshDims: Record<number, PageDimension> = {};
      if (activeDocTabId) {
        reloadedDoc = await pageRenderCache.getOrLoadTabPdfDoc(activeDocTabId, next);
        await pageRenderCache.applyStructuralCacheTransform(
          activeDocTabId,
          { kind: 'rotate', pages: targetPages },
          'forward'
        );
        nextRev = pageRenderCache.getTabRevision(activeDocTabId);
        clearPageDataHubRevision(activeDocTabId, nextRev);
        invalidateDocSnapTargets(activeDocTabId);
        freshDims = await readFreshPageDimensionsFromDoc(reloadedDoc, targetPages);
      }
      setPageDimensions((prev) => {
        const nextDims = { ...prev };
        const normDelta = (((Math.round(delta / 90) * 90) % 360) + 360) % 360;
        const swapsAxes = normDelta === 90 || normDelta === 270;
        targetPages.forEach((p) => {
          if (freshDims[p]) {
            nextDims[p] = freshDims[p];
            return;
          }
          const existing = nextDims[p];
          if (!existing) return;
          nextDims[p] = {
            ...existing,
            width: swapsAxes ? existing.height : existing.width,
            height: swapsAxes ? existing.width : existing.height,
            rotation: (((existing.rotation + normDelta) % 360) + 360) % 360,
          };
        });
        return nextDims;
      });
      if (reloadedDoc && nextRev !== null) {
        pdfDocForBytesRef.current = next;
        pdfBytesRef.current = next;
        setPdfDoc(reloadedDoc);
        setPdfDocRevision(nextRev);
      }
      setPdfBytes(next);
      if (activeDocTabId) {
        const tabHist = (pageTransformHistoryByTabRef.current[activeDocTabId] ??= {});
        const normManual = (((Math.round(delta / 90) * 90) % 360) + 360) % 360;
        targetPages.forEach((p) => {
          const prevHist = tabHist[p] || {
            coarseDeg: 0,
            manualDeg: 0,
            isDeskewed: false,
            isColorCleaned: false,
          };
          tabHist[p] = {
            ...prevHist,
            manualDeg: (((prevHist.manualDeg + normManual) % 360) + 360) % 360,
          };
        });
        setPageTransformRevision((n) => n + 1);
        setStraightenInspectionByTab((prev) => ({ ...prev, [activeDocTabId]: null }));
        void savePersistedTabBinary(
          activeDocTabId,
          originalRawPdfBytesRef.current || next,
          next
        );
      }
      if (toastLabel) {
        showToast(toastLabel);
      } else if (targetPages.length === 1) {
        showToast(`Rotated Page ${targetPages[0]} by ${delta > 0 ? `+${delta}` : delta}°`);
      } else {
        showToast(`Rotated ${targetPages.length} page(s) by ${delta > 0 ? `+${delta}` : delta}°`);
      }
      return true;
    } catch (err) {
      rollbackStructuralUndoPoint(activeDocTabId, pushedUndo?.blobKey ?? null);
      console.error('Rotate pages failed:', err);
      showToast('Could not rotate selected page(s).');
      return false;
    } finally {
      setIsBusy(false);
    }
  };

  // Rotate current page AND transform all overlays/annotations on that page
  const handleRotateCurrent = async (delta: number) => {
    await rotatePagesInternal([currentPage], delta);
  };

  // Revert any auto-applied rotation (scanned coarse auto-rotate or digital text-angle auto-rotate)
  const handleRevertAutoRotate = async () => {
    const targetTabId = activeDocTabIdRef.current;
    const preBytes = pdfBytesRef.current;
    if (!targetTabId || !preBytes) return;
    const tabHist = pageTransformHistoryByTabRef.current[targetTabId] || {};
    const revertEntries = Object.entries(tabHist)
      .map(([pStr, entry]) => {
        const normCoarse = (((entry.coarseDeg || 0) % 360) + 360) % 360;
        return {
          pageNumber: Number(pStr),
          revDelta: normCoarse === 0 ? 0 : (360 - normCoarse) % 360,
        };
      })
      .filter((e) => Number.isInteger(e.pageNumber) && e.pageNumber >= 1 && e.revDelta !== 0)
      .sort((a, b) => a.pageNumber - b.pageNumber);
    if (revertEntries.length === 0) return;

    const targetPages = revertEntries.map((e) => e.pageNumber);
    const targetSet = new Set(targetPages);
    cancelOcrJobForTab(targetTabId);
    getOcrGeometryEngine().clearDocCache(targetTabId);
    setIsBusy(true);
    let pushedUndo: StructuralUndoPayload | null = null;
    try {
      const freshBytes = await awaitTabSanitizationIfPending(
        targetTabId,
        'reverting auto-rotation'
      );
      if (!freshBytes) return;
      pushedUndo = await pushStructuralUndoPoint({
        tabId: targetTabId,
        label: 'Revert Auto-Rotate',
        preBytes: freshBytes,
        cacheOp: { kind: 'rotate', pages: [...targetPages] },
        preAnnotations: annotationsRef.current,
        prePageQueues: pageQueuesRef.current,
        preActiveQueueId: activePageQueueIdRef.current,
        focusPage: targetPages[0] ?? currentPageRef.current,
        prePageDimensions: pageDimensionsRef.current,
        preImportedPageGroups: importedPageGroupsRef.current,
        preOcrBlocks: ocrBlocksRef.current,
        preOcrPageMeta: ocrPageMetaRef.current,
        preDetectedLinesByPage: detectedLinesByPageRef.current,
      });

      const pagesByRevDelta: Record<number, number[]> = {};
      for (const { pageNumber, revDelta } of revertEntries) {
        (pagesByRevDelta[revDelta] ??= []).push(pageNumber);
      }

      let nextBytes = freshBytes;
      await runWithDeskewPdfLock(targetTabId, async () => {
        for (const [deltaStr, pages] of Object.entries(pagesByRevDelta)) {
          const delta = Number(deltaStr);
          if (delta !== 0 && pages.length > 0) {
            nextBytes = await rotatePdfPages(nextBytes, pages, delta);
          }
        }
        const liveHist = (pageTransformHistoryByTabRef.current[targetTabId] ??= {});
        for (const p of targetPages) {
          const prevHist = liveHist[p] || {
            coarseDeg: 0,
            manualDeg: 0,
            isDeskewed: false,
            isColorCleaned: false,
          };
          liveHist[p] = { ...prevHist, coarseDeg: 0 };
        }
      });

      let nextAnnots = annotationsRef.current;
      for (const [deltaStr, pages] of Object.entries(pagesByRevDelta)) {
        const delta = Number(deltaStr);
        if (delta !== 0 && pages.length > 0) {
          nextAnnots = rotateAnnotationsForPages(nextAnnots, pages, delta, {
            recalculateMeasureText: measureSettings.recalculateOnRotate,
            defaultMeasureSettings: measureSettings,
            pageDimensions: pageDimensionsRef.current,
          });
        }
      }
      setAnnotations(nextAnnots);
      setOcrBlocks((prev) => prev.filter((b) => !targetSet.has(b.pageNumber)));
      setOcrPageMeta((prev) => {
        const copy = { ...prev };
        targetPages.forEach((p) => delete copy[p]);
        return copy;
      });
      setDetectedLinesByPage((prev) => {
        const copy = { ...prev };
        targetPages.forEach((p) => delete copy[p]);
        return copy;
      });
      setSearchMatches([]);

      const reloadedDoc = await pageRenderCache.getOrLoadTabPdfDoc(targetTabId, nextBytes);
      await pageRenderCache.applyStructuralCacheTransform(
        targetTabId,
        { kind: 'rotate', pages: targetPages },
        'forward'
      );
      const nextRev = pageRenderCache.getTabRevision(targetTabId);
      clearPageDataHubRevision(targetTabId, nextRev);
      invalidateDocSnapTargets(targetTabId);
      const freshDims = await readFreshPageDimensionsFromDoc(reloadedDoc, targetPages);

      setPageDimensions((prev) => {
        const nextDims = { ...prev };
        for (const { pageNumber, revDelta } of revertEntries) {
          if (freshDims[pageNumber]) {
            nextDims[pageNumber] = freshDims[pageNumber];
            continue;
          }
          const existing = nextDims[pageNumber];
          if (!existing) continue;
          const swapsAxes = revDelta === 90 || revDelta === 270;
          nextDims[pageNumber] = {
            ...existing,
            width: swapsAxes ? existing.height : existing.width,
            height: swapsAxes ? existing.width : existing.height,
            rotation: (((existing.rotation + revDelta) % 360) + 360) % 360,
          };
        }
        return nextDims;
      });

      pdfDocForBytesRef.current = nextBytes;
      pdfBytesRef.current = nextBytes;
      setPdfDoc(reloadedDoc);
      setPdfDocRevision(nextRev);
      setPdfBytes(nextBytes);

      setDeskewDiagnosticsByTab((prev) => {
        const existingTab = prev[targetTabId];
        if (!existingTab) return prev;
        const nextTab = { ...existingTab };
        for (const p of targetPages) {
          const d = nextTab[p];
          if (!d) continue;
          nextTab[p] = {
            ...d,
            coarseRotationAppliedDeg: 0,
            timestamp: Date.now(),
          };
        }
        return { ...prev, [targetTabId]: nextTab };
      });
      setStraightenInspectionByTab((prev) => ({ ...prev, [targetTabId]: null }));
      setPageTransformRevision((n) => n + 1);
      void savePersistedTabBinary(
        targetTabId,
        originalRawPdfBytesRef.current || nextBytes,
        nextBytes
      );

      if (targetPages.length === 1) {
        showToast(`Reverted auto-rotation on Page ${targetPages[0]}`);
      } else {
        showToast(`Reverted auto-rotation on ${targetPages.length} pages`);
      }
    } catch (err) {
      rollbackStructuralUndoPoint(targetTabId, pushedUndo?.blobKey ?? null);
      console.error('Revert auto-rotate failed:', err);
      showToast('Could not revert auto-rotation.');
    } finally {
      setIsBusy(false);
    }
  };

  const runWithDeskewPdfLock = useCallback(
    async <T,>(tabId: string, fn: () => Promise<T>): Promise<T> => {
      const prev = deskewPdfLockRef.current[tabId] || Promise.resolve();
      let release!: () => void;
      const gate = new Promise<void>((res) => {
        release = res;
      });
      deskewPdfLockRef.current[tabId] = prev.then(() => gate, () => gate);
      await prev;
      try {
        return await fn();
      } finally {
        release();
      }
    },
    []
  );

  // Auto-Rotate & Scan Straightening (lines first -> fast DBNet text-geometry fallback + pre/post verification loop)
  const estimateAndStraightenPages = async (
    targetPages: number[],
    options: {
      detectCoarseFirst?: boolean;
      skipFineDeskew?: boolean;
      colorMode?: ScanColorMode;
      explicitContext?: {
        tabId: string;
        initialBytes: Uint8Array;
        initialOriginalRawBytes: Uint8Array | null;
        initialAnnotations: PdfAnnotation[];
        initialPageDimensions: Record<number, PageDimension>;
        initialOcrBlocks: OcrResultBlock[];
        initialOcrPageMeta: Record<number, OcrPageState>;
        initialDetectedLines: Record<number, VectorLineSnapTarget[]>;
      };
    }
  ): Promise<{
    tabId: string;
    workingBytes: Uint8Array;
    evaluatedCount: number;
    straightenedCount: number;
    coarseRotatedCount: number;
    colorCleanedCount: number;
    cancelled: boolean;
  } | null> => {
    const effectiveColorMode: ScanColorMode = options.colorMode ?? 'auto-clean';
    const tabId = options.explicitContext?.tabId ?? activeDocTabId;
    const initialBytes = options.explicitContext?.initialBytes ?? pdfBytes;
    if (!initialBytes || !tabId || targetPages.length === 0) return null;
    if (deskewJobAbortRefs.current[tabId] || deskewJobsByTab[tabId]) {
      showToast('Deskew is already running for this document.');
      return null;
    }

    const sortedPages = Array.from(new Set(targetPages)).sort((a, b) => a - b);
    cancelOcrJobForTab(tabId);
    const engine = getOcrGeometryEngine();
    engine.clearDocCache(tabId);

    const jobId = `deskew-${tabId}-${Date.now()}`;
    const abortCtrl = new AbortController();
    deskewJobAbortRefs.current[tabId] = abortCtrl;
    deskewKeepAllWhenDoneByTabRef.current[tabId] = false;
    deskewRevertedPagesByTabRef.current[tabId] = new Set<number>();
    deskewKeptPagesByTabRef.current[tabId] = new Set<number>();

    const tBatchStart = performance.now();
    const round4 = (n: number) => Number(n.toFixed(4));
    const batchPreBytes = initialBytes;
    const batchPreAnnots = options.explicitContext
      ? options.explicitContext.initialAnnotations
      : annotations;
    const batchPreDimensions = options.explicitContext
      ? { ...options.explicitContext.initialPageDimensions }
      : { ...pageDimensions };
    const batchPreOcrBlocks = options.explicitContext
      ? [...options.explicitContext.initialOcrBlocks]
      : [...ocrBlocks];
    const batchPreOcrMeta = options.explicitContext
      ? { ...options.explicitContext.initialOcrPageMeta }
      : { ...ocrPageMeta };
    const batchPreDetectedLines = options.explicitContext
      ? { ...options.explicitContext.initialDetectedLines }
      : { ...detectedLinesByPage };
    const baseRawBytes =
      (options.explicitContext
        ? options.explicitContext.initialOriginalRawBytes
        : originalRawPdfBytes) || batchPreBytes;
    const tabForSnapshot = docTabsRef.current.find((t) => t.id === tabId);
    const batchPrePageQueues =
      activeDocTabIdRef.current === tabId
        ? clonePageQueuesSnapshot(pageQueuesRef.current)
        : clonePageQueuesSnapshot(tabForSnapshot?.pageQueues || []);
    const batchPreActiveQueueId =
      activeDocTabIdRef.current === tabId
        ? activePageQueueIdRef.current
        : tabForSnapshot?.activePageQueueId ?? null;
    const batchPreImportedGroups =
      activeDocTabIdRef.current === tabId
        ? cloneImportedPageGroupsSnapshot(importedPageGroupsRef.current)
        : cloneImportedPageGroupsSnapshot(tabForSnapshot?.importedPageGroups || []);
    let deskewUndoEntry: StructuralUndoPayload | null = null;
    const deskewMutatedPages = new Set<number>();
    const ensureDeskewUndoPoint = async (mutatedPageNum: number) => {
      deskewMutatedPages.add(mutatedPageNum);
      const sortedMutated = Array.from(deskewMutatedPages).sort((a, b) => a - b);
      if (!deskewUndoEntry) {
        deskewUndoEntry = await pushStructuralUndoPoint({
          tabId,
          label: options.detectCoarseFirst ? 'Fix Scan / Deskew' : 'Deskew Pages',
          preBytes: batchPreBytes,
          cacheOp: { kind: 'deskew', pages: sortedMutated },
          preAnnotations: batchPreAnnots,
          prePageQueues: batchPrePageQueues,
          preActiveQueueId: batchPreActiveQueueId,
          focusPage: mutatedPageNum,
          prePageDimensions: batchPreDimensions,
          preImportedPageGroups: batchPreImportedGroups,
          preOcrBlocks: batchPreOcrBlocks,
          preOcrPageMeta: batchPreOcrMeta,
          preDetectedLinesByPage: batchPreDetectedLines,
        });
      } else if (deskewUndoEntry.cacheOp.kind === 'deskew') {
        deskewUndoEntry.cacheOp.pages = sortedMutated;
      }
    };

    let workingBytes = batchPreBytes;
    let workingAnnotations = batchPreAnnots;
    let workingDimensions = { ...batchPreDimensions };
    let workingOcrBlocks = [...batchPreOcrBlocks];
    let workingOcrMeta = { ...batchPreOcrMeta };
    let workingDetectedLines = { ...batchPreDetectedLines };
    let coarseRotatedCount = 0;
    let liveStraightenedCount = 0;
    let colorCleanedCount = 0;
    let colorCleanedOnlyCount = 0;
    let evaluatedCount = 0;
    let skippedDeadbandCount = 0;
    let autoRotatedOnlyCount = 0;
    let sumPageMs = 0;
    const noticesByPage: Record<number, string> = {};

    setDeskewJobsByTab((prev) => ({
      ...prev,
      [tabId]: {
        jobId,
        tabId,
        mode: options.detectCoarseFirst ? 'auto-rotate' : 'straighten',
        pages: sortedPages,
        completedCount: 0,
        totalCount: sortedPages.length,
        activePageNumber: sortedPages[0] ?? null,
        straightenedCount: 0,
        status: 'running',
        keepAllWhenDone: false,
      },
    }));

    setDeskewBatchSummaryByTab((prev) => ({
      ...prev,
      [tabId]: {
        totalPagesTargeted: sortedPages.length,
        totalPagesEvaluated: 0,
        straightenedCount: 0,
        skippedDeadbandCount: 0,
        autoRotatedOnlyCount: 0,
        revertedCount: 0,
        keptCount: 0,
        wallTotalMs: 0,
        sumPageMs: 0,
        cancelled: false,
        keepAllWhenDoneApplied: false,
        startedAt: Date.now(),
        finishedAt: null,
      },
    }));

    // Reset any prior stale inspection state for this tab before starting a fresh run
    setStraightenInspectionByTab((prev) => ({ ...prev, [tabId]: null }));

    let batchInitialTask: ReturnType<typeof createPdfJsLoadingTask> | null = null;
    let batchInitialDoc: PDFDocumentProxy | null = null;
    const ensureInitialPdfDoc = async (): Promise<PDFDocumentProxy> => {
      if (batchInitialDoc) return batchInitialDoc;
      batchInitialTask = createPdfJsLoadingTask(batchPreBytes);
      batchInitialDoc = await batchInitialTask.promise;
      return batchInitialDoc;
    };

    let workingPdfDoc: PDFDocument | null = null;
    let origPdfDoc: PDFDocument | null = null;
    const appliedRevertsInWorkingDoc = new Set<number>();
    let pendingBinaryPersistBytes: Uint8Array | null = null;

    const ensureWorkingPdfDoc = async (): Promise<PDFDocument> => {
      if (!workingPdfDoc) {
        workingPdfDoc = await PDFDocument.load(batchPreBytes, {
          ignoreEncryption: false,
          throwOnInvalidObject: false,
          updateMetadata: false,
        });
      }
      return workingPdfDoc;
    };

    const syncMidBatchRevertsIntoWorkingDoc = async (doc: PDFDocument, excludePage?: number) => {
      const pendingReverts = Array.from(
        deskewRevertedPagesByTabRef.current[tabId] || []
      ).filter((rp) => rp !== excludePage && !appliedRevertsInWorkingDoc.has(rp));
      if (pendingReverts.length === 0) return false;
      if (!origPdfDoc) {
        origPdfDoc = await PDFDocument.load(batchPreBytes, {
          ignoreEncryption: false,
          throwOnInvalidObject: false,
          updateMetadata: false,
        });
      }
      const docCount = doc.getPageCount();
      const origCount = origPdfDoc.getPageCount();
      const validTargets = pendingReverts
        .filter((rp) => rp >= 1 && rp <= docCount && rp <= origCount)
        .sort((a, b) => a - b);
      if (validTargets.length === 0) return false;
      const copiedPages = await doc.copyPages(
        origPdfDoc,
        validTargets.map((rp) => rp - 1)
      );
      validTargets.forEach((rp, idx) => {
        const targetIndex = rp - 1;
        doc.insertPage(targetIndex, copiedPages[idx]);
        doc.removePage(targetIndex + 1);
        appliedRevertsInWorkingDoc.add(rp);
      });
      return true;
    };

    const loadSingleCoarseRotatedPage = async (doc: PDFDocument, pageNum: number) => {
      const onePageDoc = await PDFDocument.create();
      const [copied] = await onePageDoc.copyPages(doc, [pageNum - 1]);
      onePageDoc.addPage(copied);
      const onePageBytes = await onePageDoc.save({ useObjectStreams: false });
      const task = createPdfJsLoadingTask(onePageBytes, undefined, { skipSlice: true });
      const pdfJsDoc = await task.promise;
      const page = await pdfJsDoc.getPage(1);
      return {
        page,
        cleanup: () => {
          try {
            page.cleanup();
          } catch {
            // ignore
          }
          try {
            void task.destroy();
          } catch {
            // ignore
          }
        },
      };
    };

    const loadInitialTransientPage = async (pageNum: number) => {
      const doc = await ensureInitialPdfDoc();
      const page: PDFPageProxy = await doc.getPage(pageNum);
      return {
        page,
        cleanup: () => {
          try {
            page.cleanup();
          } catch {
            // ignore
          }
        },
      };
    };

    try {
      for (let pageIdx = 0; pageIdx < sortedPages.length; pageIdx++) {
        if (abortCtrl.signal.aborted) break;
        const pNum = sortedPages[pageIdx];

        setDeskewJobsByTab((prev) => {
          const cur = prev[tabId];
          if (!cur || cur.jobId !== jobId) return prev;
          return {
            ...prev,
            [tabId]: {
              ...cur,
              activePageNumber: pNum,
            },
          };
        });

        const tPageStart = performance.now();
        let pageLoadMs = 0;
        let coarseOrientMs = 0;
        let lineDetectMs = 0;
        let lineRenderMs = 0;
        let lineWorkerMs = 0;
        let fallbackDetectMs = 0;
        let textSkewRenderMs = 0;
        let textSkewDetMs = 0;
        let straightenMs = 0;
        let straightenRenderMs = 0;
        let straightenCanvasMs = 0;
        let straightenPdfMs = 0;
        const verifyPreTextMs = 0;
        let verifyPostLineMs = 0;
        let verifyPostTextMs = 0;
        let verifyPostLineRenderMs = 0;
        let verifyPostTextRenderMs = 0;
        let coarseDelta: 0 | 90 | 180 | 270 = 0;

        // Per-page pre-deskew snapshot slice for selective per-page revert
        const prePageAnnotations = workingAnnotations.filter((a) => a.pageNumber === pNum);
        const prePageDimension = workingDimensions[pNum];
        const prePageDetectedLines = workingDetectedLines[pNum] || [];
        const prePageOcrBlocks = workingOcrBlocks.filter((b) => b.pageNumber === pNum);
        const prePageOcrMeta = workingOcrMeta[pNum];

        const tLoad1 = performance.now();
        let transient = await loadInitialTransientPage(pNum);
        pageLoadMs += Math.round(performance.now() - tLoad1);

        try {
          if (abortCtrl.signal.aborted) break;

          if (options.detectCoarseFirst && engine.detectPageOrientation) {
            const tCoarseStart = performance.now();
            const orient = await engine.detectPageOrientation(transient.page, abortCtrl.signal);
            if (abortCtrl.signal.aborted) break;
            if (orient.recommendedDeltaDeg !== 0) {
              coarseDelta = orient.recommendedDeltaDeg;
              const doc = await ensureWorkingPdfDoc();
              const targetPdfPage = doc.getPage(pNum - 1);
              if (targetPdfPage) {
                const curRot = targetPdfPage.getRotation().angle;
                const nextRot = (((curRot + coarseDelta) % 360) + 360) % 360;
                targetPdfPage.setRotation(degrees(nextRot));
              }
              workingAnnotations = rotateAnnotationsForPages(
                workingAnnotations,
                [pNum],
                coarseDelta,
                {
                  recalculateMeasureText: measureSettings.recalculateOnRotate,
                  defaultMeasureSettings: measureSettings,
                  pageDimensions: workingDimensions,
                }
              );
              const existingDim = workingDimensions[pNum];
              if (existingDim) {
                const swapsAxes = coarseDelta === 90 || coarseDelta === 270;
                workingDimensions[pNum] = {
                  ...existingDim,
                  width: swapsAxes ? existingDim.height : existingDim.width,
                  height: swapsAxes ? existingDim.width : existingDim.height,
                  rotation: (((existingDim.rotation + coarseDelta) % 360) + 360) % 360,
                };
              }
              workingOcrBlocks = workingOcrBlocks.filter((b) => b.pageNumber !== pNum);
              delete workingOcrMeta[pNum];
              delete workingDetectedLines[pNum];
              coarseRotatedCount++;
              engine.clearDocCache(tabId);
              coarseOrientMs += Math.round(performance.now() - tCoarseStart);

              const tCoarseReload = performance.now();
              transient.cleanup();
              transient = await loadSingleCoarseRotatedPage(doc, pNum);
              pageLoadMs += Math.round(performance.now() - tCoarseReload);
            } else {
              coarseOrientMs += Math.round(performance.now() - tCoarseStart);
            }
          }

          if (abortCtrl.signal.aborted) break;

          const baseVp = transient.page.getViewport({ scale: 1 });
          let lineDetectMs_res: Awaited<ReturnType<NonNullable<typeof engine.detectLinesWithSkew>>> | null = null;
          if (!options.skipFineDeskew) {
            const tLineStart = performance.now();
            lineDetectMs_res = engine.detectLinesWithSkew
              ? await engine.detectLinesWithSkew({
                  docKey: tabId,
                  jobId,
                  page: transient.page,
                  pageNumber: pNum,
                  force: true,
                  signal: abortCtrl.signal,
                })
              : null;
            lineDetectMs = Math.round(performance.now() - tLineStart);
            lineRenderMs = lineDetectMs_res?.rasterMs ?? 0;
            lineWorkerMs = lineDetectMs_res?.workerMs ?? 0;
          }
          const skewLineResult = lineDetectMs_res;

          if (abortCtrl.signal.aborted) break;

          const linesBefore =
            workingDetectedLines[pNum] && workingDetectedLines[pNum].length > 0
              ? workingDetectedLines[pNum]
              : skewLineResult?.lines || [];

          const preLineAngleDeg: number | null =
            skewLineResult?.skewEstimate && skewLineResult.skewEstimate.source === 'lines'
              ? round4(skewLineResult.skewEstimate.angleDeg)
              : null;
          let preTextAngleDeg: number | null = null;

          const lineSkew = skewLineResult?.skewEstimate ?? null;
          let finalSkew = lineSkew;
          let fallbackDraftBlocks: OcrResultBlock[] | null = null;

          // Only invoke DBNet text-skew fallback when line detection lacks strong consensus
          if (!options.skipFineDeskew && (!lineSkew || lineSkew.isSparseLines)) {
            const tFallbackStart = performance.now();
            let textSkew: typeof lineSkew = null;
            if (engine.detectTextSkew) {
              const textSkewRes = await engine.detectTextSkew({
                docKey: tabId,
                jobId,
                page: transient.page,
                pageNumber: pNum,
                reuseCachedRaster: true,
                force: true,
                signal: abortCtrl.signal,
              });
              textSkew = textSkewRes.skewEstimate;
              textSkewRenderMs += textSkewRes.rasterMs ?? 0;
              textSkewDetMs += textSkewRes.detMs ?? 0;
            } else {
              fallbackDraftBlocks = await engine.recognizePage({
                docKey: tabId,
                jobId,
                page: transient.page,
                speedMode: 'fast',
                spaceGapMultiplier: ocrSpaceGapMultiplierRef.current,
                force: true,
                signal: abortCtrl.signal,
              });
              textSkew = estimateSkewFromOcrBlocks(
                fallbackDraftBlocks,
                baseVp.width,
                baseVp.height
              );
            }
            fallbackDetectMs = Math.round(performance.now() - tFallbackStart);
            if (abortCtrl.signal.aborted) break;

            if (textSkew && textSkew.source !== 'none') {
              preTextAngleDeg = round4(textSkew.angleDeg);
              finalSkew = textSkew;
            } else if (lineSkew && lineSkew.source === 'lines') {
              finalSkew = lineSkew;
            } else {
              finalSkew = textSkew;
            }
          }

          if (abortCtrl.signal.aborted) break;

          if (
            options.skipFineDeskew ||
            !finalSkew ||
            Math.abs(finalSkew.angleDeg) < SKEW_DEADBAND_DEG
          ) {
            let pageColorCleaned = false;
            if (effectiveColorMode !== 'none') {
              const docForColor = await ensureWorkingPdfDoc();
              await syncMidBatchRevertsIntoWorkingDoc(docForColor, pNum);
              const tColorStart = performance.now();
              const colorRes = await straightenPdfPage(workingBytes, transient.page, 0, {
                pageNumber: pNum,
                existingPdfDoc: docForColor,
                colorMode: effectiveColorMode,
              });
              straightenMs = Math.round(performance.now() - tColorStart);
              straightenRenderMs = colorRes.renderMs;
              straightenCanvasMs = colorRes.canvasMs;
              straightenPdfMs = colorRes.pdfSaveMs;
              if (abortCtrl.signal.aborted) break;
              if (colorRes.colorCleaned) {
                pageColorCleaned = true;
                colorCleanedCount++;
                colorCleanedOnlyCount++;
                workingBytes = colorRes.nextPdfBytes;
                workingDimensions[pNum] = {
                  pageNumber: pNum,
                  width: colorRes.pageWidthPt,
                  height: colorRes.pageHeightPt,
                  rotation: 0,
                };
              }
            }

            const nextLines = linesBefore.length > 0 ? linesBefore : workingDetectedLines[pNum];
            if (nextLines && nextLines.length > 0) {
              workingDetectedLines[pNum] = nextLines;
              workingOcrMeta[pNum] = {
                ...workingOcrMeta[pNum],
                pageNumber: pNum,
                ocrCompleted: workingOcrMeta[pNum]?.ocrCompleted ?? false,
                lineDetectCompleted: true,
                lineDetectAutoSkipped: false,
                lineDetectCompletedAt: Date.now(),
              };
            }
            if (fallbackDraftBlocks && fallbackDraftBlocks.length > 0) {
              workingOcrBlocks = [
                ...workingOcrBlocks.filter((b) => b.pageNumber !== pNum),
                ...fallbackDraftBlocks,
              ];
              workingOcrMeta[pNum] = {
                ...workingOcrMeta[pNum],
                pageNumber: pNum,
                ocrCompleted: true,
                ocrSpeedMode: 'fast',
                ocrCompletedAt: Date.now(),
              };
            }

            const bytesMutated = coarseDelta !== 0 || pageColorCleaned;
            if (
              bytesMutated ||
              (nextLines && nextLines.length > 0) ||
              (fallbackDraftBlocks && fallbackDraftBlocks.length > 0)
            ) {
              await runWithDeskewPdfLock(tabId, async () => {
                if (abortCtrl.signal.aborted) return;
                if (bytesMutated) {
                  await ensureDeskewUndoPoint(pNum);
                  const doc = await ensureWorkingPdfDoc();
                  const hadNewReverts = await syncMidBatchRevertsIntoWorkingDoc(doc, pNum);
                  const commitBytes =
                    pageColorCleaned && !hadNewReverts
                      ? workingBytes
                      : await doc.save({ useObjectStreams: false });
                  workingBytes = commitBytes;
                  pendingBinaryPersistBytes = commitBytes;
                  const nextDoc = await pageRenderCache.getOrLoadTabPdfDoc(tabId, commitBytes);
                  await pageRenderCache.applyStructuralCacheTransform(
                    tabId,
                    { kind: 'deskew', pages: [pNum] },
                    'forward'
                  );
                  const nextRev = pageRenderCache.getTabRevision(tabId);
                  clearPageDataHubRevision(tabId, nextRev);
                  invalidateDocSnapTargets(tabId);
                  const freshDims = await readFreshPageDimensionsFromDoc(nextDoc, [pNum]);
                  if (freshDims[pNum]) {
                    workingDimensions[pNum] = freshDims[pNum];
                  }
                  if (activeDocTabIdRef.current === tabId) {
                    pdfDocForBytesRef.current = commitBytes;
                    pdfBytesRef.current = commitBytes;
                    setPdfDoc(nextDoc);
                    setPdfDocRevision(nextRev);
                    setPdfBytes(commitBytes);
                  }
                }
                if (activeDocTabIdRef.current === tabId) {
                  if (coarseDelta !== 0) {
                    const nextPageAnnots = workingAnnotations.filter((a) => a.pageNumber === pNum);
                    setAnnotations((prev) => [
                      ...prev.filter((a) => a.pageNumber !== pNum),
                      ...nextPageAnnots,
                    ]);
                    setSearchMatches([]);
                  }
                  if (bytesMutated && workingDimensions[pNum]) {
                    setPageDimensions((prev) => ({
                      ...prev,
                      [pNum]: workingDimensions[pNum],
                    }));
                  }
                  if (nextLines && nextLines.length > 0) {
                    setDetectedLinesByPage((prev) => ({ ...prev, [pNum]: nextLines }));
                  }
                  if (fallbackDraftBlocks && fallbackDraftBlocks.length > 0) {
                    setOcrBlocks((prev) => [
                      ...prev.filter((b) => b.pageNumber !== pNum),
                      ...fallbackDraftBlocks!,
                    ]);
                  }
                  if (workingOcrMeta[pNum]) {
                    setOcrPageMeta((prev) => ({ ...prev, [pNum]: workingOcrMeta[pNum] }));
                  }
                }
                setDocTabs((prevTabs) =>
                  prevTabs.map((t) => {
                    if (t.id !== tabId) return t;
                    const nextAnnots =
                      coarseDelta !== 0
                        ? [
                            ...t.annotations.filter((a) => a.pageNumber !== pNum),
                            ...workingAnnotations.filter((a) => a.pageNumber === pNum),
                          ]
                        : t.annotations;
                    const nextDims =
                      bytesMutated && workingDimensions[pNum]
                        ? { ...t.pageDimensions, [pNum]: workingDimensions[pNum] }
                        : t.pageDimensions;
                    const nextTabLines =
                      nextLines && nextLines.length > 0
                        ? { ...t.detectedLinesByPage, [pNum]: nextLines }
                        : t.detectedLinesByPage;
                    const nextTabOcrBlocks =
                      fallbackDraftBlocks && fallbackDraftBlocks.length > 0
                        ? [
                            ...t.ocrBlocks.filter((b) => b.pageNumber !== pNum),
                            ...fallbackDraftBlocks,
                          ]
                        : t.ocrBlocks;
                    const nextTabOcrMeta = workingOcrMeta[pNum]
                      ? { ...t.ocrPageMeta, [pNum]: workingOcrMeta[pNum] }
                      : t.ocrPageMeta;
                    const updatedTab: PdfDocumentTab = {
                      ...t,
                      pdfBytes: bytesMutated ? workingBytes : t.pdfBytes,
                      annotations: nextAnnots,
                      pageDimensions: nextDims,
                      detectedLinesByPage: nextTabLines,
                      ocrBlocks: nextTabOcrBlocks,
                      ocrPageMeta: nextTabOcrMeta,
                      updatedAt: Date.now(),
                    };
                    void savePersistedTabState(extractTabStateForStorage(updatedTab));
                    return updatedTab;
                  })
                );
              });
            }

            const verifyMs = verifyPreTextMs;
            const totalMs = Math.round(performance.now() - tPageStart);
            const renderMs = lineRenderMs + textSkewRenderMs + straightenRenderMs;
            const textSkewMs = fallbackDetectMs + verifyPreTextMs;
            const accountedMs =
              pageLoadMs +
              coarseOrientMs +
              lineDetectMs +
              fallbackDetectMs +
              straightenMs +
              verifyMs;
            const unaccountedMs = Math.max(0, totalMs - accountedMs);

            const diag: DeskewRunDiagnostics = {
              pageNumber: pNum,
              detectedAngleDeg: round4(finalSkew?.angleDeg ?? 0),
              rawDetectedAngleDeg:
                typeof finalSkew?.rawDetectedAngleDeg === 'number'
                  ? round4(finalSkew.rawDetectedAngleDeg)
                  : null,
              medianLineAngleDeg:
                typeof finalSkew?.medianLineAngleDeg === 'number'
                  ? round4(finalSkew.medianLineAngleDeg)
                  : null,
              appliedAngleDeg: 0,
              preLineAngleDeg,
              preTextAngleDeg,
              postLineAngleDeg: null,
              postTextAngleDeg: null,
              coarseRotationAppliedDeg: coarseDelta,
              source: finalSkew?.source ?? 'none',
              outcome: coarseDelta !== 0 ? 'auto-rotated-only' : 'skipped-deadband',
              reverted: false,
              colorModeApplied: pageColorCleaned ? effectiveColorMode : undefined,
              classification: 'none',
              confidence: finalSkew?.confidence ?? 0,
              lineCountUsed: finalSkew?.lineCountUsed ?? 0,
              boxCountUsed: finalSkew?.ocrBlockCountUsed ?? 0,
              pageLoadMs,
              coarseOrientMs,
              renderMs,
              lineDetectMs,
              lineRenderMs,
              lineWorkerMs,
              fallbackDetectMs,
              textSkewMs,
              textSkewRenderMs,
              textSkewDetMs,
              straightenMs,
              straightenRenderMs,
              straightenCanvasMs,
              straightenPdfMs,
              verifyMs,
              verifyPreTextMs,
              verifyPostLineMs: 0,
              verifyPostTextMs: 0,
              unaccountedMs,
              totalMs,
              timestamp: Date.now(),
            };

            evaluatedCount++;
            sumPageMs += totalMs;
            if (coarseDelta !== 0) autoRotatedOnlyCount++;
            else skippedDeadbandCount++;

            if (coarseDelta !== 0 || pageColorCleaned) {
              const tabHist = (pageTransformHistoryByTabRef.current[tabId] ??= {});
              const prevHist = tabHist[pNum] || {
                coarseDeg: 0,
                manualDeg: 0,
                isDeskewed: false,
                isColorCleaned: false,
              };
              tabHist[pNum] = {
                ...prevHist,
                coarseDeg:
                  coarseDelta !== 0
                    ? (((prevHist.coarseDeg + coarseDelta) % 360) + 360) % 360
                    : prevHist.coarseDeg,
                isColorCleaned: prevHist.isColorCleaned || pageColorCleaned,
              };
              setPageTransformRevision((n) => n + 1);
            }

            setDeskewDiagnosticsByTab((prev) => ({
              ...prev,
              [tabId]: {
                ...(prev[tabId] || {}),
                [pNum]: diag,
              },
            }));
          } else {
            const docForStraighten = await ensureWorkingPdfDoc();
            await syncMidBatchRevertsIntoWorkingDoc(docForStraighten, pNum);

            const tStraightenStart = performance.now();
            const res = await straightenPdfPage(workingBytes, transient.page, finalSkew.angleDeg, {
              pageNumber: pNum,
              existingPdfDoc: docForStraighten,
              returnCanvas: true,
              colorMode: effectiveColorMode,
            });
            const pageColorCleaned = Boolean(res.colorCleaned);
            if (pageColorCleaned) {
              colorCleanedCount++;
            }
            straightenMs = Math.round(performance.now() - tStraightenStart);
            straightenRenderMs = res.renderMs;
            straightenCanvasMs = res.canvasMs;
            straightenPdfMs = res.pdfSaveMs;

            try {
              if (abortCtrl.signal.aborted) break;

              workingBytes = res.nextPdfBytes;
              workingAnnotations = transformAnnotationsForArbitraryRotation(
                workingAnnotations,
                pNum,
                res.pageWidthPt,
                res.pageHeightPt,
                res.correctionDeg
              );
              workingDimensions[pNum] = {
                pageNumber: pNum,
                width: res.pageWidthPt,
                height: res.pageHeightPt,
                rotation: 0,
              };
              workingOcrBlocks = workingOcrBlocks.filter((b) => b.pageNumber !== pNum);
              delete workingOcrMeta[pNum];
              delete workingDetectedLines[pNum];

              // Post-rotation verification & line re-scan directly from dstCanvas (no PDF.js reload/re-render)
              let postLineAngleDeg: number | null = null;
              let postTextAngleDeg: number | null = null;
              let postLineIsSparse = true;
              engine.clearDocCache(tabId);

              const resolvedSource =
                finalSkew.source === 'text-geometry' ? 'text-geometry' : 'lines';

              if (!abortCtrl.signal.aborted && res.canvas) {
                if (engine.detectLinesWithSkew) {
                  const tPostLineStart = performance.now();
                  try {
                    const postLineRes = await engine.detectLinesWithSkew({
                      docKey: tabId,
                      jobId,
                      page: transient.page,
                      pageNumber: pNum,
                      sourceCanvas: res.canvas,
                      sourcePageSizePt: {
                        width: res.pageWidthPt,
                        height: res.pageHeightPt,
                      },
                      force: true,
                      signal: abortCtrl.signal,
                    });
                    verifyPostLineRenderMs = postLineRes.rasterMs ?? 0;
                    postLineIsSparse = postLineRes.skewEstimate.isSparseLines;
                    if (postLineRes.skewEstimate.source === 'lines') {
                      postLineAngleDeg = round4(postLineRes.skewEstimate.angleDeg);
                    }
                    if (postLineRes.lines.length > 0) {
                      workingDetectedLines[pNum] = postLineRes.lines;
                      workingOcrMeta[pNum] = {
                        ...workingOcrMeta[pNum],
                        pageNumber: pNum,
                        ocrCompleted: false,
                        lineDetectCompleted: true,
                        lineDetectAutoSkipped: false,
                        lineDetectCompletedAt: Date.now(),
                      };
                    }
                  } catch (err) {
                    if (err instanceof DOMException && err.name === 'AbortError') throw err;
                  }
                  verifyPostLineMs = Math.round(performance.now() - tPostLineStart);
                }

                // Only run post-rotation text skew check if page relied on text-geometry/OCR or post-line consensus is sparse
                if (
                  !abortCtrl.signal.aborted &&
                  engine.detectTextSkew &&
                  (resolvedSource !== 'lines' || postLineIsSparse)
                ) {
                  const tPostTextStart = performance.now();
                  try {
                    const postTextRes = await engine.detectTextSkew({
                      docKey: tabId,
                      jobId,
                      page: transient.page,
                      pageNumber: pNum,
                      sourceCanvas: res.canvas,
                      sourcePageSizePt: {
                        width: res.pageWidthPt,
                        height: res.pageHeightPt,
                      },
                      force: true,
                      signal: abortCtrl.signal,
                    });
                    verifyPostTextRenderMs = postTextRes.rasterMs ?? 0;
                    textSkewDetMs += postTextRes.detMs ?? 0;
                    if (postTextRes.skewEstimate.source !== 'none') {
                      postTextAngleDeg = round4(postTextRes.skewEstimate.angleDeg);
                    }
                  } catch (err) {
                    if (err instanceof DOMException && err.name === 'AbortError') throw err;
                  }
                  verifyPostTextMs = Math.round(performance.now() - tPostTextStart);
                }
              }

              if (abortCtrl.signal.aborted) break;

              const verifyMs = verifyPreTextMs + verifyPostLineMs + verifyPostTextMs;
              const totalMs = Math.round(performance.now() - tPageStart);
              const renderMs =
                lineRenderMs +
                textSkewRenderMs +
                straightenRenderMs +
                verifyPostLineRenderMs +
                verifyPostTextRenderMs;
              const textSkewMs = fallbackDetectMs + verifyPreTextMs + verifyPostTextMs;
              const accountedMs =
                pageLoadMs +
                coarseOrientMs +
                lineDetectMs +
                fallbackDetectMs +
                straightenMs +
                verifyMs;
              const unaccountedMs = Math.max(0, totalMs - accountedMs);

              const diag: DeskewRunDiagnostics = {
                pageNumber: pNum,
                detectedAngleDeg: round4(finalSkew.angleDeg),
                rawDetectedAngleDeg:
                  typeof finalSkew.rawDetectedAngleDeg === 'number'
                    ? round4(finalSkew.rawDetectedAngleDeg)
                    : null,
                medianLineAngleDeg:
                  typeof finalSkew.medianLineAngleDeg === 'number'
                    ? round4(finalSkew.medianLineAngleDeg)
                    : null,
                appliedAngleDeg: round4(res.correctionDeg),
                preLineAngleDeg,
                preTextAngleDeg,
                postLineAngleDeg,
                postTextAngleDeg,
                coarseRotationAppliedDeg: coarseDelta,
                source: resolvedSource,
                outcome: 'straightened',
                reverted: false,
                colorModeApplied: pageColorCleaned ? effectiveColorMode : undefined,
                classification: finalSkew.classification,
                confidence: finalSkew.confidence,
                lineCountUsed: finalSkew.lineCountUsed,
                boxCountUsed: finalSkew.ocrBlockCountUsed,
                pageLoadMs,
                coarseOrientMs,
                renderMs,
                lineDetectMs,
                lineRenderMs,
                lineWorkerMs,
                fallbackDetectMs,
                textSkewMs,
                textSkewRenderMs: textSkewRenderMs + verifyPostTextRenderMs,
                textSkewDetMs,
                straightenMs,
                straightenRenderMs,
                straightenCanvasMs,
                straightenPdfMs,
                verifyMs,
                verifyPreTextMs,
                verifyPostLineMs,
                verifyPostTextMs,
                unaccountedMs,
                totalMs,
                timestamp: Date.now(),
              };

              const notice = buildSkewNotice(finalSkew);
              noticesByPage[pNum] = notice;
              const newItem: StraightenInspectionItem = {
                pageNumber: pNum,
                skewDeg: round4(finalSkew.angleDeg),
                appliedCorrectionDeg: round4(res.correctionDeg),
                coarseRotationAppliedDeg: coarseDelta,
                severity: finalSkew.classification === 'mild' ? 'mild' : 'significant',
                source: resolvedSource,
                confidence: finalSkew.confidence,
                lineCountUsed: finalSkew.lineCountUsed,
                ocrBlockCountUsed: finalSkew.ocrBlockCountUsed,
                preLineAngleDeg,
                preTextAngleDeg,
                postLineAngleDeg,
                postTextAngleDeg,
                notice,
                colorCleaned: pageColorCleaned,
                colorModeApplied: pageColorCleaned ? effectiveColorMode : undefined,
                previousPageAnnotations: prePageAnnotations,
                previousPageDimension: prePageDimension,
                previousDetectedLines: prePageDetectedLines,
                previousOcrBlocks: prePageOcrBlocks,
                previousOcrPageMeta: prePageOcrMeta,
              };

              // Atomically commit this finished page so live Keep/Revert works immediately while later pages continue
              await runWithDeskewPdfLock(tabId, async () => {
                if (abortCtrl.signal.aborted) return;

                await ensureDeskewUndoPoint(pNum);
                let commitBytes = workingBytes;
                const hadNewReverts = await syncMidBatchRevertsIntoWorkingDoc(
                  docForStraighten,
                  pNum
                );
                if (hadNewReverts) {
                  commitBytes = await docForStraighten.save({ useObjectStreams: false });
                }
                workingBytes = commitBytes;
                pendingBinaryPersistBytes = commitBytes;
                const nextDoc = await pageRenderCache.getOrLoadTabPdfDoc(tabId, commitBytes);
                await pageRenderCache.applyStructuralCacheTransform(
                  tabId,
                  { kind: 'deskew', pages: [pNum] },
                  'forward'
                );
                const nextRev = pageRenderCache.getTabRevision(tabId);
                clearPageDataHubRevision(tabId, nextRev);
                invalidateDocSnapTargets(tabId);
                const freshDims = await readFreshPageDimensionsFromDoc(nextDoc, [pNum]);
                if (freshDims[pNum]) {
                  workingDimensions[pNum] = freshDims[pNum];
                }

                if (activeDocTabIdRef.current === tabId) {
                  pdfDocForBytesRef.current = commitBytes;
                  pdfBytesRef.current = commitBytes;
                  const nextPageAnnots = workingAnnotations.filter((a) => a.pageNumber === pNum);
                  setPdfDoc(nextDoc);
                  setPdfDocRevision(nextRev);
                  setAnnotations((prev) => [
                    ...prev.filter((a) => a.pageNumber !== pNum),
                    ...nextPageAnnots,
                  ]);
                  setPageDimensions((prev) => ({
                    ...prev,
                    [pNum]: workingDimensions[pNum],
                  }));
                  setOcrBlocks((prev) => prev.filter((b) => b.pageNumber !== pNum));
                  setOcrPageMeta((prev) => {
                    const next = { ...prev };
                    if (workingOcrMeta[pNum]) next[pNum] = workingOcrMeta[pNum];
                    else delete next[pNum];
                    return next;
                  });
                  setDetectedLinesByPage((prev) => {
                    const next = { ...prev };
                    if (workingDetectedLines[pNum]) next[pNum] = workingDetectedLines[pNum];
                    else delete next[pNum];
                    return next;
                  });
                  setSearchMatches([]);
                  setPdfBytes(commitBytes);
                }
                setDocTabs((prevTabs) =>
                  prevTabs.map((t) => {
                    if (t.id !== tabId) return t;
                    const nextAnnots = [
                      ...t.annotations.filter((a) => a.pageNumber !== pNum),
                      ...workingAnnotations.filter((a) => a.pageNumber === pNum),
                    ];
                    const nextDims = {
                      ...t.pageDimensions,
                      [pNum]: workingDimensions[pNum],
                    };
                    const nextOcrMeta = { ...t.ocrPageMeta };
                    if (workingOcrMeta[pNum]) nextOcrMeta[pNum] = workingOcrMeta[pNum];
                    else delete nextOcrMeta[pNum];
                    const nextLines = { ...t.detectedLinesByPage };
                    if (workingDetectedLines[pNum]) nextLines[pNum] = workingDetectedLines[pNum];
                    else delete nextLines[pNum];
                    const updatedTab: PdfDocumentTab = {
                      ...t,
                      pdfBytes: commitBytes,
                      annotations: nextAnnots,
                      pageDimensions: nextDims,
                      ocrBlocks: t.ocrBlocks.filter((b) => b.pageNumber !== pNum),
                      ocrPageMeta: nextOcrMeta,
                      detectedLinesByPage: nextLines,
                      updatedAt: Date.now(),
                    };
                    void savePersistedTabState(extractTabStateForStorage(updatedTab));
                    return updatedTab;
                  })
                );

                // Append this page to StraightenInspectionBar right away
                setStraightenInspectionByTab((prev) => {
                  const existing = prev[tabId];
                  const revertedArr = Array.from(deskewRevertedPagesByTabRef.current[tabId] || []);
                  const keptArr = Array.from(deskewKeptPagesByTabRef.current[tabId] || []);
                  if (!existing) {
                    return {
                      ...prev,
                      [tabId]: {
                        items: [newItem],
                        activeIndex: 0,
                        keptPageNumbers: keptArr,
                        revertedPageNumbers: revertedArr,
                        previousPdfBytes: batchPreBytes,
                        previousAllAnnotations: batchPreAnnots,
                        previousAllPageDimensions: batchPreDimensions,
                        previousAllOcrBlocks: batchPreOcrBlocks,
                        previousAllOcrPageMeta: batchPreOcrMeta,
                        previousAllDetectedLines: batchPreDetectedLines,
                      },
                    };
                  }
                  const nextItems = existing.items.some((it) => it.pageNumber === pNum)
                    ? existing.items.map((it) => (it.pageNumber === pNum ? newItem : it))
                    : [...existing.items, newItem];
                  return {
                    ...prev,
                    [tabId]: {
                      ...existing,
                      items: nextItems,
                      keptPageNumbers: keptArr,
                      revertedPageNumbers: revertedArr,
                    },
                  };
                });
              });

              evaluatedCount++;
              liveStraightenedCount++;
              sumPageMs += totalMs;

              {
                const tabHist = (pageTransformHistoryByTabRef.current[tabId] ??= {});
                const prevHist = tabHist[pNum] || {
                  coarseDeg: 0,
                  manualDeg: 0,
                  isDeskewed: false,
                  isColorCleaned: false,
                };
                tabHist[pNum] = {
                  ...prevHist,
                  coarseDeg:
                    coarseDelta !== 0
                      ? (((prevHist.coarseDeg + coarseDelta) % 360) + 360) % 360
                      : prevHist.coarseDeg,
                  isDeskewed: true,
                  isColorCleaned: prevHist.isColorCleaned || pageColorCleaned,
                };
                setPageTransformRevision((n) => n + 1);
              }

              setDeskewDiagnosticsByTab((prev) => ({
                ...prev,
                [tabId]: {
                  ...(prev[tabId] || {}),
                  [pNum]: diag,
                },
              }));
            } finally {
              if (res.canvas) {
                res.canvas.width = 0;
                res.canvas.height = 0;
              }
            }
          }

          setDeskewJobsByTab((prev) => {
            const cur = prev[tabId];
            if (!cur || cur.jobId !== jobId) return prev;
            return {
              ...prev,
              [tabId]: {
                ...cur,
                completedCount: pageIdx + 1,
                straightenedCount: liveStraightenedCount,
              },
            };
          });
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') {
            break;
          }
          throw err;
        } finally {
          transient.cleanup();
        }
      }

      // Persist consolidated PDF bytes to IndexedDB once per batch (unless a newer live revert already persisted)
      if (pendingBinaryPersistBytes) {
        await runWithDeskewPdfLock(tabId, async () => {
          const hasUnappliedLiveRevert = Array.from(
            deskewRevertedPagesByTabRef.current[tabId] || []
          ).some((rp) => !appliedRevertsInWorkingDoc.has(rp));
          if (!hasUnappliedLiveRevert && pendingBinaryPersistBytes) {
            void savePersistedTabBinary(tabId, baseRawBytes, pendingBinaryPersistBytes);
          }
        });
      }

      const wasCancelled = abortCtrl.signal.aborted;
      const wallTotalMs = Math.round(performance.now() - tBatchStart);
      let keepAllWhenDoneApplied = false;

      if (wasCancelled) {
        // On cancellation, disarm queued Keep All When Done so finished pages stay inspectable
        deskewKeepAllWhenDoneByTabRef.current[tabId] = false;
      } else if (deskewKeepAllWhenDoneByTabRef.current[tabId]) {
        const keptSet = (deskewKeptPagesByTabRef.current[tabId] ??= new Set<number>());
        const revertedSet = deskewRevertedPagesByTabRef.current[tabId] || new Set<number>();
        for (const pStr of Object.keys(noticesByPage)) {
          const pn = Number(pStr);
          if (!revertedSet.has(pn)) {
            keptSet.add(pn);
          }
        }
        setStraightenInspectionByTab((prev) => ({ ...prev, [tabId]: null }));
        keepAllWhenDoneApplied = true;
      }

      const revertedCount = deskewRevertedPagesByTabRef.current[tabId]?.size ?? 0;
      const keptCount = deskewKeptPagesByTabRef.current[tabId]?.size ?? 0;

      setDeskewBatchSummaryByTab((prev) => ({
        ...prev,
        [tabId]: {
          totalPagesTargeted: sortedPages.length,
          totalPagesEvaluated: evaluatedCount,
          straightenedCount: Math.max(0, liveStraightenedCount - revertedCount),
          skippedDeadbandCount,
          autoRotatedOnlyCount,
          revertedCount,
          keptCount,
          wallTotalMs,
          sumPageMs,
          cancelled: wasCancelled,
          keepAllWhenDoneApplied,
          startedAt: prev[tabId]?.startedAt ?? Date.now(),
          finishedAt: Date.now(),
        },
      }));

      engine.clearDocCache(tabId);

      if (wasCancelled) {
        showToast(
          liveStraightenedCount > 0
            ? `Deskew cancelled (${evaluatedCount}/${sortedPages.length} evaluated). Finished pages remain inspectable.`
            : `Deskew cancelled (${evaluatedCount}/${sortedPages.length} evaluated).`
        );
      } else if (keepAllWhenDoneApplied) {
        showToast(`Kept all ${keptCount} straightened page(s).`);
      } else if (liveStraightenedCount === 1) {
        const onlyPage = Number(Object.keys(noticesByPage)[0]);
        if (onlyPage && noticesByPage[onlyPage]) {
          showToast(noticesByPage[onlyPage]);
        } else {
          showToast('Straightened 1 page.');
        }
      } else if (liveStraightenedCount > 1) {
        showToast(
          `Straightened ${liveStraightenedCount} of ${sortedPages.length} pages. Use the inspection bar to review.`
        );
      } else if (colorCleanedOnlyCount > 0) {
        const colorToastMsg =
          effectiveColorMode === 'whiten-background'
            ? `Whitened scan background on ${colorCleanedOnlyCount} page${
                colorCleanedOnlyCount === 1 ? '' : 's'
              }`
            : effectiveColorMode === 'grayscale'
            ? `Converted ${colorCleanedOnlyCount} page${
                colorCleanedOnlyCount === 1 ? '' : 's'
              } to grayscale`
            : coarseRotatedCount > 0
            ? `Auto-rotated ${coarseRotatedCount} page(s) & auto-cleaned scan tint`
            : 'Auto-cleaned scan tint';
        showToast(colorToastMsg, {
          label: 'Undo',
          onClick: () => handleUndoRef.current(),
        });
      } else if (coarseRotatedCount > 0) {
        showToast(
          options.skipFineDeskew
            ? `Auto-rotated ${coarseRotatedCount} page(s).`
            : `Auto-rotated ${coarseRotatedCount} page(s); fine skew was below ${SKEW_DEADBAND_DEG}°.`
        );
      } else if (options.skipFineDeskew) {
        showToast(
          effectiveColorMode !== 'none'
            ? 'Pages already appear clean and upright.'
            : 'Page orientation already appears upright.'
        );
      } else {
        showToast(
          options.detectCoarseFirst
            ? `Page orientation is upright and skew is below ${SKEW_DEADBAND_DEG}°.`
            : sortedPages.length > 1
            ? `All pages have skew below ${SKEW_DEADBAND_DEG}° — already straight.`
            : `Skew is below ${SKEW_DEADBAND_DEG}° — page already appears straight.`
        );
      }

      return {
        tabId,
        workingBytes,
        evaluatedCount,
        straightenedCount: liveStraightenedCount,
        coarseRotatedCount,
        colorCleanedCount,
        cancelled: wasCancelled,
      };
    } catch (err) {
      console.error('Auto-rotate / straighten failed:', err);
      showToast('Could not straighten or auto-rotate the page.');
      return null;
    } finally {
      if (batchInitialTask) {
        try {
          void batchInitialTask.destroy();
        } catch {
          // ignore
        }
      }
      if (deskewJobAbortRefs.current[tabId] === abortCtrl) {
        delete deskewJobAbortRefs.current[tabId];
      }
      setDeskewJobsByTab((prev) => {
        if (prev[tabId]?.jobId !== jobId) return prev;
        const next = { ...prev };
        delete next[tabId];
        return next;
      });
    }
  };

  const handleToggleKeepAllWhenDone = useCallback(() => {
    if (!activeDocTabId) return;
    const tabId = activeDocTabId;
    if (!deskewJobsByTab[tabId]) return;
    const nextArmed = !deskewKeepAllWhenDoneByTabRef.current[tabId];
    deskewKeepAllWhenDoneByTabRef.current[tabId] = nextArmed;
    setDeskewJobsByTab((prev) => {
      const existing = prev[tabId];
      if (!existing) return prev;
      return {
        ...prev,
        [tabId]: {
          ...existing,
          keepAllWhenDone: nextArmed,
        },
      };
    });
    showToast(
      nextArmed
        ? 'Keep All When Done armed for finished pages.'
        : 'Keep All When Done disarmed.'
    );
  }, [activeDocTabId, deskewJobsByTab, showToast]);

  const handleCycleStraightenPage = useCallback(
    (delta: -1 | 1) => {
      if (!activeDocTabId) return;
      const inspection = straightenInspectionByTab[activeDocTabId];
      if (!inspection || inspection.items.length <= 1) return;
      const len = inspection.items.length;
      const nextIndex = (inspection.activeIndex + delta + len) % len;
      const nextItem = inspection.items[nextIndex];
      setStraightenInspectionByTab((prev) => {
        const cur = prev[activeDocTabId];
        if (!cur || cur.items.length <= 1) return prev;
        const clamped = (cur.activeIndex + delta + cur.items.length) % cur.items.length;
        return {
          ...prev,
          [activeDocTabId]: {
            ...cur,
            activeIndex: clamped,
          },
        };
      });
      if (nextItem) {
        jumpToPage(nextItem.pageNumber);
      }
    },
    [activeDocTabId, jumpToPage, straightenInspectionByTab]
  );

  const handleKeepStraighten = useCallback(() => {
    if (!activeDocTabId) return;
    const tabId = activeDocTabId;
    const inspection = straightenInspectionByTab[tabId];
    if (!inspection || inspection.items.length === 0) {
      setStraightenInspectionByTab((prev) => ({ ...prev, [tabId]: null }));
      return;
    }
    const safeIdx = Math.max(0, Math.min(inspection.items.length - 1, inspection.activeIndex));
    const keptItem = inspection.items[safeIdx];
    const pNum = keptItem.pageNumber;

    (deskewKeptPagesByTabRef.current[tabId] ??= new Set<number>()).add(pNum);
    const totalKept = deskewKeptPagesByTabRef.current[tabId].size;

    setDeskewBatchSummaryByTab((prev) => {
      const cur = prev[tabId];
      if (!cur) return prev;
      return { ...prev, [tabId]: { ...cur, keptCount: totalKept } };
    });

    const syncRemaining = inspection.items.filter((it) => it.pageNumber !== pNum);
    const remainingCount = syncRemaining.length;
    const syncNextIdx = Math.min(inspection.activeIndex, Math.max(0, syncRemaining.length - 1));
    const nextPageToJump = syncRemaining.length > 0 ? syncRemaining[syncNextIdx].pageNumber : null;

    setStraightenInspectionByTab((prev) => {
      const cur = prev[tabId];
      if (!cur) return prev;
      const remaining = cur.items.filter((it) => it.pageNumber !== pNum);
      const nextKept = Array.from(deskewKeptPagesByTabRef.current[tabId] || []);
      if (remaining.length === 0) {
        return { ...prev, [tabId]: null };
      }
      const nextIdx = Math.min(cur.activeIndex, remaining.length - 1);
      return {
        ...prev,
        [tabId]: {
          ...cur,
          items: remaining,
          activeIndex: nextIdx,
          keptPageNumbers: nextKept,
        },
      };
    });

    if (nextPageToJump !== null) {
      jumpToPage(nextPageToJump);
      showToast(`Kept Page ${pNum}. ${remainingCount} page(s) left to review.`);
    } else if (deskewJobsByTab[tabId]) {
      showToast(`Kept Page ${pNum}. Waiting for remaining pages...`);
    } else {
      showToast(
        inspection.items.length > 1
          ? `Kept Page ${pNum}. All straightened pages reviewed.`
          : 'Kept straightened scan.'
      );
    }
  }, [activeDocTabId, deskewJobsByTab, jumpToPage, showToast, straightenInspectionByTab]);

  const handleKeepAllStraighten = useCallback(() => {
    if (!activeDocTabId) return;
    const tabId = activeDocTabId;
    const inspection = straightenInspectionByTab[tabId];
    const keptSet = (deskewKeptPagesByTabRef.current[tabId] ??= new Set<number>());
    const count = inspection?.items.length ?? 0;
    inspection?.items.forEach((it) => keptSet.add(it.pageNumber));
    setDeskewBatchSummaryByTab((prev) => {
      const cur = prev[tabId];
      if (!cur) return prev;
      return { ...prev, [tabId]: { ...cur, keptCount: keptSet.size } };
    });
    setStraightenInspectionByTab((prev) => ({ ...prev, [tabId]: null }));
    showToast(count > 1 ? `Kept all ${count} straightened pages.` : 'Kept straightened scan.');
  }, [activeDocTabId, showToast, straightenInspectionByTab]);

  const handleRevertStraighten = useCallback(async () => {
    if (!activeDocTabId || isRevertingStraighten) return;
    const tabId = activeDocTabId;
    const inspection = straightenInspectionByTab[tabId];
    if (!inspection || inspection.items.length === 0) return;

    const safeIdx = Math.max(0, Math.min(inspection.items.length - 1, inspection.activeIndex));
    const item = inspection.items[safeIdx];
    const pNum = item.pageNumber;

    (deskewRevertedPagesByTabRef.current[tabId] ??= new Set<number>()).add(pNum);
    cancelOcrJobForTab(tabId);
    getOcrGeometryEngine().clearDocCache(tabId);
    setIsRevertingStraighten(true);

    const pushedUndoHolder: { blobKey: string | null } = { blobKey: null };
    try {
      await runWithDeskewPdfLock(tabId, async () => {
        const curLiveBytes = pdfBytesRef.current;
        const isBatchActive = Boolean(deskewJobsByTab[tabId]);
        const hasKeptPages = (deskewKeptPagesByTabRef.current[tabId]?.size ?? 0) > 0;
        const canFastSwapFullDoc =
          !isBatchActive && !hasKeptPages && inspection.items.length === 1;

        if (curLiveBytes) {
          const pushed = await pushStructuralUndoPoint({
            tabId,
            label: 'Revert Straighten',
            preBytes: curLiveBytes,
            cacheOp: { kind: 'deskew', pages: [pNum] },
            preAnnotations: annotationsRef.current,
            prePageQueues: pageQueuesRef.current,
            preActiveQueueId: activePageQueueIdRef.current,
            focusPage: pNum,
            prePageDimensions: pageDimensionsRef.current,
            preImportedPageGroups: importedPageGroupsRef.current,
            preOcrBlocks: ocrBlocksRef.current,
            preOcrPageMeta: ocrPageMetaRef.current,
            preDetectedLinesByPage: detectedLinesByPageRef.current,
          });
          pushedUndoHolder.blobKey = pushed?.blobKey ?? null;
        }

        let nextBytes = inspection.previousPdfBytes;
        if (!canFastSwapFullDoc && curLiveBytes) {
          nextBytes = await restorePdfPagesFromSnapshot(
            curLiveBytes,
            inspection.previousPdfBytes,
            [pNum]
          );
        }

        if (canFastSwapFullDoc) {
          setAnnotations(inspection.previousAllAnnotations);
          setPageDimensions(inspection.previousAllPageDimensions);
          setOcrBlocks(inspection.previousAllOcrBlocks);
          setOcrPageMeta(inspection.previousAllOcrPageMeta);
          setDetectedLinesByPage(inspection.previousAllDetectedLines);
        } else {
          setAnnotations((prev) => [
            ...prev.filter((a) => a.pageNumber !== pNum),
            ...item.previousPageAnnotations,
          ]);
          if (item.previousPageDimension) {
            setPageDimensions((prev) => ({
              ...prev,
              [pNum]: item.previousPageDimension!,
            }));
          }
          setOcrBlocks((prev) => [
            ...prev.filter((b) => b.pageNumber !== pNum),
            ...item.previousOcrBlocks,
          ]);
          setOcrPageMeta((prev) => {
            const next = { ...prev };
            if (item.previousOcrPageMeta) next[pNum] = item.previousOcrPageMeta;
            else delete next[pNum];
            return next;
          });
          setDetectedLinesByPage((prev) => ({
            ...prev,
            [pNum]: item.previousDetectedLines,
          }));
        }

        setSearchMatches([]);
        const nextDoc = await pageRenderCache.getOrLoadTabPdfDoc(tabId, nextBytes);
        await pageRenderCache.applyStructuralCacheTransform(
          tabId,
          { kind: 'deskew', pages: [pNum] },
          'forward'
        );
        const nextRev = pageRenderCache.getTabRevision(tabId);
        clearPageDataHubRevision(tabId, nextRev);
        invalidateDocSnapTargets(tabId);
        const freshDims = await readFreshPageDimensionsFromDoc(nextDoc, [pNum]);
        if (freshDims[pNum]) {
          setPageDimensions((prev) => ({
            ...prev,
            [pNum]: freshDims[pNum],
          }));
        }
        pdfDocForBytesRef.current = nextBytes;
        pdfBytesRef.current = nextBytes;
        setPdfDoc(nextDoc);
        setPdfDocRevision(nextRev);
        setPdfBytes(nextBytes);
        void savePersistedTabBinary(tabId, originalRawPdfBytes || nextBytes, nextBytes);
      });

      {
        const tabHist = pageTransformHistoryByTabRef.current[tabId];
        if (tabHist?.[pNum]) {
          tabHist[pNum] = {
            coarseDeg:
              (((tabHist[pNum].coarseDeg - item.coarseRotationAppliedDeg) % 360) + 360) % 360,
            manualDeg: tabHist[pNum].manualDeg,
            isDeskewed: false,
            isColorCleaned: item.colorCleaned ? false : tabHist[pNum].isColorCleaned,
          };
          setPageTransformRevision((n) => n + 1);
        }
      }

      const revertedTotal = deskewRevertedPagesByTabRef.current[tabId]?.size ?? 0;

      setDeskewDiagnosticsByTab((prev) => {
        const existing = prev[tabId]?.[pNum];
        if (!existing) return prev;
        return {
          ...prev,
          [tabId]: {
            ...(prev[tabId] || {}),
            [pNum]: {
              ...existing,
              appliedAngleDeg: 0,
              postLineAngleDeg: null,
              postTextAngleDeg: null,
              outcome: 'reverted',
              reverted: true,
              colorModeApplied: undefined,
              timestamp: Date.now(),
            },
          },
        };
      });

      setDeskewBatchSummaryByTab((prev) => {
        const cur = prev[tabId];
        if (!cur) return prev;
        return {
          ...prev,
          [tabId]: {
            ...cur,
            revertedCount: revertedTotal,
            straightenedCount: Math.max(0, cur.straightenedCount - 1),
          },
        };
      });

      const syncRemaining = inspection.items.filter((it) => it.pageNumber !== pNum);
      const syncNextIdx = Math.min(inspection.activeIndex, Math.max(0, syncRemaining.length - 1));
      const nextPageToJump = syncRemaining.length > 0 ? syncRemaining[syncNextIdx].pageNumber : null;

      setStraightenInspectionByTab((prev) => {
        const cur = prev[tabId];
        if (!cur) return prev;
        const remaining = cur.items.filter((it) => it.pageNumber !== pNum);
        const revertedArr = Array.from(deskewRevertedPagesByTabRef.current[tabId] || []);
        if (remaining.length === 0) {
          return { ...prev, [tabId]: null };
        }
        const nextIdx = Math.min(cur.activeIndex, remaining.length - 1);
        return {
          ...prev,
          [tabId]: {
            ...cur,
            items: remaining,
            activeIndex: nextIdx,
            revertedPageNumbers: revertedArr,
          },
        };
      });

      if (nextPageToJump !== null) {
        jumpToPage(nextPageToJump);
      }
      showToast(`Reverted straightening on Page ${pNum}.`);
    } catch (err) {
      rollbackStructuralUndoPoint(tabId, pushedUndoHolder.blobKey);
      console.error('Revert straightening failed:', err);
      showToast(`Could not revert straightening on Page ${pNum}.`);
    } finally {
      setIsRevertingStraighten(false);
    }
  }, [
    activeDocTabId,
    cancelOcrJobForTab,
    deskewJobsByTab,
    isRevertingStraighten,
    jumpToPage,
    originalRawPdfBytes,
    pushStructuralUndoPoint,
    rollbackStructuralUndoPoint,
    runWithDeskewPdfLock,
    setAnnotations,
    showToast,
    straightenInspectionByTab,
  ]);

  const handleRevertAllStraighten = useCallback(async () => {
    if (!activeDocTabId || isRevertingStraighten) return;
    const tabId = activeDocTabId;
    const inspection = straightenInspectionByTab[tabId];
    if (!inspection || inspection.items.length === 0) return;

    const revertedPages = inspection.items.map((it) => it.pageNumber);
    const revertedSet = (deskewRevertedPagesByTabRef.current[tabId] ??= new Set<number>());
    revertedPages.forEach((p) => revertedSet.add(p));

    cancelOcrJobForTab(tabId);
    getOcrGeometryEngine().clearDocCache(tabId);
    setIsRevertingStraighten(true);

    const sortedRevertedPages = Array.from(new Set(revertedPages)).sort((a, b) => a - b);
    const pushedUndoHolder: { blobKey: string | null } = { blobKey: null };
    try {
      await runWithDeskewPdfLock(tabId, async () => {
        const curLiveBytes = pdfBytesRef.current;
        const hasKeptPages = (deskewKeptPagesByTabRef.current[tabId]?.size ?? 0) > 0;
        if (curLiveBytes) {
          const pushed = await pushStructuralUndoPoint({
            tabId,
            label: 'Revert Deskew',
            preBytes: curLiveBytes,
            cacheOp: { kind: 'deskew', pages: sortedRevertedPages },
            preAnnotations: annotationsRef.current,
            prePageQueues: pageQueuesRef.current,
            preActiveQueueId: activePageQueueIdRef.current,
            focusPage: sortedRevertedPages[0] ?? currentPageRef.current,
            prePageDimensions: pageDimensionsRef.current,
            preImportedPageGroups: importedPageGroupsRef.current,
            preOcrBlocks: ocrBlocksRef.current,
            preOcrPageMeta: ocrPageMetaRef.current,
            preDetectedLinesByPage: detectedLinesByPageRef.current,
          });
          pushedUndoHolder.blobKey = pushed?.blobKey ?? null;
        }
        let nextBytes = inspection.previousPdfBytes;
        if (hasKeptPages && curLiveBytes) {
          nextBytes = await restorePdfPagesFromSnapshot(
            curLiveBytes,
            inspection.previousPdfBytes,
            revertedPages
          );
        }

        if (!hasKeptPages) {
          setAnnotations(inspection.previousAllAnnotations);
          setPageDimensions(inspection.previousAllPageDimensions);
          setOcrBlocks(inspection.previousAllOcrBlocks);
          setOcrPageMeta(inspection.previousAllOcrPageMeta);
          setDetectedLinesByPage(inspection.previousAllDetectedLines);
        } else {
          const revertPageSet = new Set(revertedPages);
          setAnnotations((prev) => [
            ...prev.filter((a) => !revertPageSet.has(a.pageNumber)),
            ...inspection.items.flatMap((it) => it.previousPageAnnotations),
          ]);
          setPageDimensions((prev) => {
            const next = { ...prev };
            inspection.items.forEach((it) => {
              if (it.previousPageDimension) next[it.pageNumber] = it.previousPageDimension;
            });
            return next;
          });
          setOcrBlocks((prev) => [
            ...prev.filter((b) => !revertPageSet.has(b.pageNumber)),
            ...inspection.items.flatMap((it) => it.previousOcrBlocks),
          ]);
          setOcrPageMeta((prev) => {
            const next = { ...prev };
            inspection.items.forEach((it) => {
              if (it.previousOcrPageMeta) next[it.pageNumber] = it.previousOcrPageMeta;
              else delete next[it.pageNumber];
            });
            return next;
          });
          setDetectedLinesByPage((prev) => {
            const next = { ...prev };
            inspection.items.forEach((it) => {
              next[it.pageNumber] = it.previousDetectedLines;
            });
            return next;
          });
        }

        setSearchMatches([]);
        const nextDoc = await pageRenderCache.getOrLoadTabPdfDoc(tabId, nextBytes);
        await pageRenderCache.applyStructuralCacheTransform(
          tabId,
          { kind: 'deskew', pages: sortedRevertedPages },
          'forward'
        );
        const nextRev = pageRenderCache.getTabRevision(tabId);
        clearBlueprintSheetMetaCache(tabId);
        clearPageDataHubRevision(tabId, nextRev);
        invalidateDocSnapTargets(tabId);
        const freshDims = await readFreshPageDimensionsFromDoc(nextDoc, sortedRevertedPages);
        if (Object.keys(freshDims).length > 0) {
          setPageDimensions((prev) => ({ ...prev, ...freshDims }));
        }
        pdfDocForBytesRef.current = nextBytes;
        pdfBytesRef.current = nextBytes;
        setPdfDoc(nextDoc);
        setPdfDocRevision(nextRev);
        setPdfBytes(nextBytes);
        void savePersistedTabBinary(tabId, originalRawPdfBytes || nextBytes, nextBytes);
      });

      setDeskewDiagnosticsByTab((prev) => {
        const existingTab = prev[tabId] || {};
        const nextTab = { ...existingTab };
        const now = Date.now();
        for (const pNum of revertedPages) {
          const existing = nextTab[pNum];
          if (!existing) continue;
          nextTab[pNum] = {
            ...existing,
            appliedAngleDeg: 0,
            postLineAngleDeg: null,
            postTextAngleDeg: null,
            outcome: 'reverted',
            reverted: true,
            colorModeApplied: undefined,
            timestamp: now,
          };
        }
        return {
          ...prev,
          [tabId]: nextTab,
        };
      });

      {
        const tabHist = pageTransformHistoryByTabRef.current[tabId];
        if (tabHist) {
          for (const it of inspection.items) {
            const entry = tabHist[it.pageNumber];
            if (entry) {
              tabHist[it.pageNumber] = {
                coarseDeg: (((entry.coarseDeg - it.coarseRotationAppliedDeg) % 360) + 360) % 360,
                manualDeg: entry.manualDeg,
                isDeskewed: false,
                isColorCleaned: it.colorCleaned ? false : entry.isColorCleaned,
              };
            }
          }
          setPageTransformRevision((n) => n + 1);
        }
      }

      setDeskewBatchSummaryByTab((prev) => {
        const cur = prev[tabId];
        if (!cur) return prev;
        return {
          ...prev,
          [tabId]: {
            ...cur,
            revertedCount: revertedSet.size,
            straightenedCount: 0,
          },
        };
      });

      setStraightenInspectionByTab((prev) => ({ ...prev, [tabId]: null }));
      showToast(`Reverted straightening on all ${revertedPages.length} page(s).`);
    } catch (err) {
      rollbackStructuralUndoPoint(tabId, pushedUndoHolder.blobKey);
      console.error('Revert all straightening failed:', err);
      showToast('Could not revert straightening.');
    } finally {
      setIsRevertingStraighten(false);
    }
  }, [
    activeDocTabId,
    cancelOcrJobForTab,
    isRevertingStraighten,
    originalRawPdfBytes,
    pushStructuralUndoPoint,
    rollbackStructuralUndoPoint,
    runWithDeskewPdfLock,
    setAnnotations,
    showToast,
    straightenInspectionByTab,
  ]);

  // Rotate via Modal AND transform overlays on all affected pages
  const handleApplyRotateModal = async (
    angle: number,
    scope: 'current' | 'all' | 'custom',
    customRange: string
  ) => {
    if (!pdfBytes) return;
    const targetPages =
      scope === 'current'
        ? [currentPage]
        : scope === 'all'
        ? Array.from({ length: numPages }, (_, i) => i + 1)
        : parsePageRange(customRange, numPages);

    if (targetPages.length === 0) {
      showToast('No valid pages matched that range.');
      return;
    }

    const ok = await rotatePagesInternal(targetPages, angle);
    if (ok) {
      setRotateModalOpen(false);
    }
  };

  // Manual Fix Scan runner (orientation -> deskew -> color cleanup -> standalone detect lines -> OCR) for selected pages
  const handleRunFixScan = async (params: {
    pages: number[];
    runOrientation: boolean;
    runDeskew: boolean;
    runColorClean: boolean;
    colorMode: ScanColorMode;
    runDetectLines: boolean;
    runOcr: boolean;
    ocrSpeedMode: OcrSpeedMode;
  }) => {
    if (!pdfBytes || !activeDocTabId) return;
    const targetTabId = activeDocTabId;
    const targetPages = Array.from(new Set(params.pages)).sort((a, b) => a - b);
    if (targetPages.length === 0) {
      showToast('No valid pages selected.');
      return;
    }
    const effectiveColorMode: ScanColorMode = params.runColorClean ? params.colorMode : 'none';
    if (
      !params.runOrientation &&
      !params.runDeskew &&
      effectiveColorMode === 'none' &&
      !params.runDetectLines &&
      !params.runOcr
    ) {
      showToast('Select at least one step to run.');
      return;
    }
    if (deskewJobAbortRefs.current[targetTabId] || deskewJobsByTab[targetTabId]) {
      showToast('Scan geometry fix is already running for this document.');
      return;
    }
    if (params.runOcr && ocrJobsByTab[targetTabId]) {
      showToast('OCR is already running in the background for this document.');
      return;
    }

    setFixScanModalOpen(false);
    let latestBytes = pdfBytesRef.current ?? pdfBytes;

    if (params.runOrientation || params.runDeskew || effectiveColorMode !== 'none') {
      const res = await estimateAndStraightenPages(targetPages, {
        detectCoarseFirst: params.runOrientation,
        skipFineDeskew: !params.runDeskew,
        colorMode: effectiveColorMode,
      });
      if (!res || res.cancelled) return;
      if (!docTabsRef.current.some((t) => t.id === targetTabId)) return;
      latestBytes = res.workingBytes;
    }

    if (params.runDetectLines && !params.runDeskew) {
      if (!docTabsRef.current.some((t) => t.id === targetTabId)) return;
      setIsBusy(true);
      let tempLoadingTask: ReturnType<typeof createPdfJsLoadingTask> | null = null;
      try {
        let docForLines = pdfDoc;
        if (params.runOrientation || !docForLines) {
          tempLoadingTask = createPdfJsLoadingTask(latestBytes);
          docForLines = await tempLoadingTask.promise;
        }
        let totalDetected = 0;
        let processedPages = 0;
        for (const pageNum of targetPages) {
          if (pageNum < 1 || pageNum > docForLines.numPages) continue;
          const page = await docForLines.getPage(pageNum);
          const lines = await getOcrGeometryEngine().detectLines({
            docKey: targetTabId,
            page,
            force: true,
          });
          handleDetectedRasterLines(pageNum, lines);
          totalDetected += lines.length;
          processedPages += 1;
        }
        showToast(
          `Detected ${totalDetected} line(s) across ${processedPages} page${
            processedPages === 1 ? '' : 's'
          }.`
        );
      } catch (err) {
        console.error('Line detection failed:', err);
        showToast('Could not detect raster lines on selected pages.');
      } finally {
        if (tempLoadingTask) {
          void tempLoadingTask.destroy().catch(() => {});
        }
        setIsBusy(false);
      }
    }

    if (params.runOcr) {
      if (!docTabsRef.current.some((t) => t.id === targetTabId)) return;
      void startBackgroundOcrJob(targetTabId, targetPages, params.ocrSpeedMode, latestBytes);
    }
  };

  // Selective Fix Scan revert (rotation / deskew / color clean / OCR / detected lines) for all or selected pages
  const handleRevertScanFix = async (params: {
    pages: number[];
    revertRotation: boolean;
    revertDeskew: boolean;
    revertColorClean: boolean;
    revertOcr: boolean;
    revertDetectedLines: boolean;
  }) => {
    if (!pdfBytes || !activeDocTabId) return;
    const targetTabId = activeDocTabId;
    const targetPages = Array.from(new Set(params.pages)).sort((a, b) => a - b);
    if (targetPages.length === 0) {
      showToast('No valid pages selected.');
      return;
    }
    if (
      !params.revertRotation &&
      !params.revertDeskew &&
      !params.revertColorClean &&
      !params.revertOcr &&
      !params.revertDetectedLines
    ) {
      showToast('Select at least one change to revert.');
      return;
    }
    if (deskewJobAbortRefs.current[targetTabId] || deskewJobsByTab[targetTabId]) {
      showToast('Wait for active scan deskew to finish before reverting.');
      return;
    }

    const activeTabObj = docTabsRef.current.find((t) => t.id === targetTabId);
    const origBytes = originalRawPdfBytes || activeTabObj?.originalRawPdfBytes;
    const revertRaster = params.revertDeskew || params.revertColorClean;
    const geometryRevertRequested = params.revertRotation || revertRaster;
    if (geometryRevertRequested && !origBytes) {
      showToast('Original PDF snapshot is unavailable for restoring original pages.');
      return;
    }

    cancelOcrJobForTab(targetTabId);
    setFixScanModalOpen(false);
    setIsBusy(true);

    const targetSet = new Set(targetPages);
    const preBytesForUndo = pdfBytesRef.current ?? pdfBytes;
    try {
      let geometryChanged = false;
      let nextBytes = preBytesForUndo;
      const rotationDeltaByPage: Record<number, number> = {};

      if (geometryRevertRequested && origBytes) {
        getOcrGeometryEngine().clearDocCache(targetTabId);
        await runWithDeskewPdfLock(targetTabId, async () => {
          const curBytes = pdfBytesRef.current ?? pdfBytes;
          if (!curBytes) return;
          const tabHist = (pageTransformHistoryByTabRef.current[targetTabId] ??= {});
          const tabDiag = deskewDiagnosticsByTab[targetTabId] || {};

          if (params.revertRotation && revertRaster) {
            nextBytes = await restorePdfPagesFromSnapshot(curBytes, origBytes, targetPages);
            geometryChanged = true;
            for (const p of targetPages) {
              const histEntry = tabHist[p];
              const diagEntry = tabDiag[p];
              const coarseDeg =
                histEntry?.coarseDeg ??
                (diagEntry && !diagEntry.reverted ? diagEntry.coarseRotationAppliedDeg : 0);
              const manualDeg = histEntry?.manualDeg ?? 0;
              const totalRot = (((coarseDeg + manualDeg) % 360) + 360) % 360;
              if (totalRot !== 0) {
                rotationDeltaByPage[p] = (360 - totalRot) % 360;
              }
              tabHist[p] = {
                coarseDeg: 0,
                manualDeg: 0,
                isDeskewed: false,
                isColorCleaned: false,
              };
            }
          } else if (revertRaster && !params.revertRotation) {
            nextBytes = await restorePdfPagesFromSnapshot(curBytes, origBytes, targetPages);
            geometryChanged = true;
            const pagesByRot: Record<number, number[]> = {};
            for (const p of targetPages) {
              const histEntry = tabHist[p];
              const diagEntry = tabDiag[p];
              const coarseDeg =
                histEntry?.coarseDeg ??
                (diagEntry && !diagEntry.reverted ? diagEntry.coarseRotationAppliedDeg : 0);
              const manualDeg = histEntry?.manualDeg ?? 0;
              const totalRot = (((coarseDeg + manualDeg) % 360) + 360) % 360;
              if (totalRot !== 0) {
                (pagesByRot[totalRot] ??= []).push(p);
              }
              tabHist[p] = {
                coarseDeg,
                manualDeg,
                isDeskewed: false,
                isColorCleaned: false,
              };
            }
            for (const [rotStr, rotPages] of Object.entries(pagesByRot)) {
              const rot = Number(rotStr);
              if (rot !== 0 && rotPages.length > 0) {
                nextBytes = await rotatePdfPages(nextBytes, rotPages, rot);
              }
            }
          } else if (params.revertRotation && !revertRaster) {
            const restoreRawPages: number[] = [];
            const rotateBackByAngle: Record<number, number[]> = {};
            for (const p of targetPages) {
              const histEntry = tabHist[p];
              const diagEntry = tabDiag[p];
              const coarseDeg =
                histEntry?.coarseDeg ??
                (diagEntry && !diagEntry.reverted ? diagEntry.coarseRotationAppliedDeg : 0);
              const manualDeg = histEntry?.manualDeg ?? 0;
              const isDeskewed =
                histEntry?.isDeskewed ??
                Boolean(diagEntry && diagEntry.outcome === 'straightened' && !diagEntry.reverted);
              const isColorCleaned =
                histEntry?.isColorCleaned ?? Boolean(diagEntry?.colorModeApplied);
              const totalRot = (((coarseDeg + manualDeg) % 360) + 360) % 360;
              if (totalRot === 0) continue;
              const revAngle = (360 - totalRot) % 360;
              rotationDeltaByPage[p] = revAngle;
              if (!isDeskewed && !isColorCleaned) {
                restoreRawPages.push(p);
              } else {
                (rotateBackByAngle[revAngle] ??= []).push(p);
              }
              tabHist[p] = { coarseDeg: 0, manualDeg: 0, isDeskewed, isColorCleaned };
            }
            if (restoreRawPages.length > 0) {
              nextBytes = await restorePdfPagesFromSnapshot(curBytes, origBytes, restoreRawPages);
              geometryChanged = true;
            }
            for (const [revStr, revPages] of Object.entries(rotateBackByAngle)) {
              const revAngle = Number(revStr);
              if (revAngle !== 0 && revPages.length > 0) {
                nextBytes = await rotatePdfPages(nextBytes, revPages, revAngle);
                geometryChanged = true;
              }
            }
          }
        });
      }

      if (geometryChanged) {
        if (preBytesForUndo) {
          await pushStructuralUndoPoint({
            tabId: targetTabId,
            label: 'Revert Scan Fix',
            preBytes: preBytesForUndo,
            cacheOp: { kind: 'deskew', pages: [...targetPages] },
            preAnnotations: annotationsRef.current,
            prePageQueues: pageQueuesRef.current,
            preActiveQueueId: activePageQueueIdRef.current,
            focusPage: targetPages[0] ?? currentPageRef.current,
            prePageDimensions: pageDimensionsRef.current,
            preImportedPageGroups: importedPageGroupsRef.current,
            preOcrBlocks: ocrBlocksRef.current,
            preOcrPageMeta: ocrPageMetaRef.current,
            preDetectedLinesByPage: detectedLinesByPageRef.current,
          });
        }
        let nextAnnots = annotationsRef.current;
        for (const [pStr, revAngle] of Object.entries(rotationDeltaByPage)) {
          const p = Number(pStr);
          if (revAngle !== 0) {
            nextAnnots = rotateAnnotationsForPages(nextAnnots, [p], revAngle, {
              recalculateMeasureText: measureSettings.recalculateOnRotate,
              defaultMeasureSettings: measureSettings,
              pageDimensions,
            });
          }
        }
        setAnnotations(nextAnnots);
        setPageDimensions((prev) => {
          const nextDims = { ...prev };
          for (const [pStr, revAngle] of Object.entries(rotationDeltaByPage)) {
            const p = Number(pStr);
            const existing = nextDims[p];
            if (!existing) continue;
            const swapsAxes = revAngle === 90 || revAngle === 270;
            nextDims[p] = {
              ...existing,
              width: swapsAxes ? existing.height : existing.width,
              height: swapsAxes ? existing.width : existing.height,
              rotation: (((existing.rotation + revAngle) % 360) + 360) % 360,
            };
          }
          return nextDims;
        });
        setDetectedLinesByPage((prev) => {
          const copy = { ...prev };
          targetPages.forEach((p) => delete copy[p]);
          return copy;
        });
        setSearchMatches([]);
        const nextDoc = await pageRenderCache.getOrLoadTabPdfDoc(targetTabId, nextBytes);
        await pageRenderCache.applyStructuralCacheTransform(
          targetTabId,
          { kind: 'deskew', pages: [...targetPages] },
          'forward'
        );
        const nextRev = pageRenderCache.getTabRevision(targetTabId);
        clearBlueprintSheetMetaCache(targetTabId);
        clearPageDataHubRevision(targetTabId, nextRev);
        invalidateDocSnapTargets(targetTabId);
        const freshDims = await readFreshPageDimensionsFromDoc(nextDoc, targetPages);
        if (Object.keys(freshDims).length > 0) {
          setPageDimensions((prev) => ({ ...prev, ...freshDims }));
        }
        pdfDocForBytesRef.current = nextBytes;
        pdfBytesRef.current = nextBytes;
        setPdfDoc(nextDoc);
        setPdfDocRevision(nextRev);
        setPdfBytes(nextBytes);
        void savePersistedTabBinary(targetTabId, origBytes || nextBytes, nextBytes);
        setStraightenInspectionByTab((prev) => {
          const cur = prev[targetTabId];
          if (!cur) return prev;
          const remaining = cur.items.filter((it) => !targetSet.has(it.pageNumber));
          if (remaining.length === 0) {
            return { ...prev, [targetTabId]: null };
          }
          return {
            ...prev,
            [targetTabId]: {
              ...cur,
              items: remaining,
              activeIndex: Math.min(cur.activeIndex, remaining.length - 1),
            },
          };
        });
        setDeskewDiagnosticsByTab((prev) => {
          const existingTab = prev[targetTabId];
          if (!existingTab) return prev;
          const nextTab = { ...existingTab };
          for (const p of targetPages) {
            const d = nextTab[p];
            if (!d) continue;
            nextTab[p] = {
              ...d,
              coarseRotationAppliedDeg: params.revertRotation ? 0 : d.coarseRotationAppliedDeg,
              appliedAngleDeg: revertRaster ? 0 : d.appliedAngleDeg,
              postLineAngleDeg: null,
              postTextAngleDeg: null,
              outcome: revertRaster ? 'reverted' : d.outcome,
              reverted: revertRaster ? true : d.reverted,
              colorModeApplied: revertRaster ? undefined : d.colorModeApplied,
              timestamp: Date.now(),
            };
          }
          return { ...prev, [targetTabId]: nextTab };
        });
        setPageTransformRevision((n) => n + 1);
      }

      const clearOcr = params.revertOcr || geometryChanged;
      const clearLines = params.revertDetectedLines || geometryChanged;

      if (clearLines && !geometryChanged) {
        setDetectedLinesByPage((prev) => {
          const copy = { ...prev };
          targetPages.forEach((p) => delete copy[p]);
          return copy;
        });
      }

      if (clearOcr) {
        setOcrBlocks((prev) => prev.filter((b) => !targetSet.has(b.pageNumber)));
        setOcrDiagnosticsByTab((prev) => {
          const curTab = prev[targetTabId];
          if (!curTab) return prev;
          const nextTab = { ...curTab };
          targetPages.forEach((p) => delete nextTab[p]);
          return { ...prev, [targetTabId]: nextTab };
        });
        setPrevOcrDiagnosticsByTab((prev) => {
          const curTab = prev[targetTabId];
          if (!curTab) return prev;
          const nextTab = { ...curTab };
          targetPages.forEach((p) => delete nextTab[p]);
          return { ...prev, [targetTabId]: nextTab };
        });
      }

      if (clearOcr || clearLines) {
        setOcrPageMeta((prev) => {
          const copy = { ...prev };
          targetPages.forEach((p) => {
            const cur = copy[p];
            if (!cur) return;
            const keepOcr = !clearOcr && Boolean(cur.ocrCompleted);
            const keepLines = !clearLines && Boolean(cur.lineDetectCompleted);
            if (!keepOcr && !keepLines) {
              delete copy[p];
            } else {
              copy[p] = {
                ...cur,
                pageNumber: p,
                ocrCompleted: keepOcr,
                ocrSpeedMode: keepOcr ? cur.ocrSpeedMode : undefined,
                ocrCompletedAt: keepOcr ? cur.ocrCompletedAt : undefined,
                lineDetectCompleted: keepLines,
                lineDetectAutoSkipped: keepLines ? cur.lineDetectAutoSkipped : undefined,
                lineDetectCompletedAt: keepLines ? cur.lineDetectCompletedAt : undefined,
              };
            }
          });
          return copy;
        });

        if (!geometryChanged) {
          setDocTabs((prevTabs) =>
            prevTabs.map((t) => {
              if (t.id !== targetTabId) return t;
              const nextMeta = { ...(t.ocrPageMeta || {}) };
              targetPages.forEach((p) => {
                const cur = nextMeta[p];
                if (!cur) return;
                const keepOcr = !clearOcr && Boolean(cur.ocrCompleted);
                const keepLines = !clearLines && Boolean(cur.lineDetectCompleted);
                if (!keepOcr && !keepLines) {
                  delete nextMeta[p];
                } else {
                  nextMeta[p] = {
                    ...cur,
                    pageNumber: p,
                    ocrCompleted: keepOcr,
                    ocrSpeedMode: keepOcr ? cur.ocrSpeedMode : undefined,
                    ocrCompletedAt: keepOcr ? cur.ocrCompletedAt : undefined,
                    lineDetectCompleted: keepLines,
                    lineDetectAutoSkipped: keepLines ? cur.lineDetectAutoSkipped : undefined,
                    lineDetectCompletedAt: keepLines ? cur.lineDetectCompletedAt : undefined,
                  };
                }
              });
              const nextDetectedLines = clearLines
                ? (() => {
                    const copy = { ...(t.detectedLinesByPage || {}) };
                    targetPages.forEach((p) => delete copy[p]);
                    return copy;
                  })()
                : t.detectedLinesByPage;
              const updatedTab: PdfDocumentTab = {
                ...t,
                ocrBlocks: clearOcr
                  ? (t.ocrBlocks || []).filter((b) => !targetSet.has(b.pageNumber))
                  : t.ocrBlocks,
                detectedLinesByPage: nextDetectedLines,
                ocrPageMeta: nextMeta,
                updatedAt: Date.now(),
              };
              void savePersistedTabState(extractTabStateForStorage(updatedTab));
              return updatedTab;
            })
          );
        }
      }

      const labels: string[] = [];
      if (params.revertRotation) labels.push('rotation');
      if (params.revertDeskew) labels.push('deskew');
      if (params.revertColorClean) labels.push('color clean');
      if (params.revertOcr) labels.push('OCR');
      if (params.revertDetectedLines) labels.push('detected lines');
      showToast(`Reverted ${labels.join(', ')} on ${targetPages.length} page(s).`);
    } catch (err) {
      console.error('Revert scan fix failed:', err);
      showToast('Could not revert selected scan changes.');
    } finally {
      setIsBusy(false);
    }
  };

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
    setStraightenInspectionByTab((prev) =>
      prev[tabId] ? { ...prev, [tabId]: null } : prev
    );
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
    setStraightenInspectionByTab((prev) =>
      prev[tabId] ? { ...prev, [tabId]: null } : prev
    );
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
    setStraightenInspectionByTab((prev) =>
      prev[tabId] ? { ...prev, [tabId]: null } : prev
    );
  };

  // Page operations (Insert Blank / Merge / Insert Placement / Delete / Extract)
  const handleInsertBlank = async (position: 'before' | 'after') => {
    if (!pdfBytes) return;
    if (activeDocTabId && deskewJobsByTab[activeDocTabId]) {
      showToast('Wait for active scan deskew to finish before inserting pages.');
      return;
    }
    cancelOcrJobForTab(activeDocTabId);
    if (activeDocTabId) getOcrGeometryEngine().clearDocCache(activeDocTabId);
    setIsBusy(true);
    let pushedUndo: StructuralUndoPayload | null = null;
    try {
      const freshBytes = await awaitTabSanitizationIfPending(activeDocTabId, 'inserting pages');
      if (!freshBytes) return;
      const prevTotal = Math.max(1, numPages);
      const dim = pageDimensions[currentPage] || { width: 612, height: 792 };
      const shiftFrom = position === 'before' ? currentPage : currentPage + 1;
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
        dim.width,
        dim.height
      );
      let nextOriginal = next;
      const curOrigBytes = originalRawPdfBytesRef.current;
      if (curOrigBytes) {
        try {
          nextOriginal = await insertBlankPdfPage(
            curOrigBytes,
            currentPage,
            position,
            dim.width,
            dim.height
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
      setPageDimensions((prev) => ({
        ...shiftRecordOnInsert(prev, shiftFrom, 1, (d, nextNum) => ({
          ...d,
          pageNumber: nextNum,
        })),
        [shiftFrom]: {
          pageNumber: shiftFrom,
          width: dim.width,
          height: dim.height,
          rotation: 0,
        },
      }));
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
        clearBlueprintSheetMetaCache(activeDocTabId);
        clearPageDataHubRevision(activeDocTabId, pageRenderCache.getTabRevision(activeDocTabId));
        invalidateDocSnapTargets(activeDocTabId);
      }
      setOriginalRawPdfBytes(nextOriginal);
      setPdfBytes(next);
      if (activeDocTabId) {
        void savePersistedTabBinary(activeDocTabId, nextOriginal, next);
      }
      setPageModalMode(null);
      showToast(`Inserted blank page ${position} Page ${currentPage}`);
    } catch (err) {
      rollbackStructuralUndoPoint(activeDocTabId, pushedUndo?.blobKey ?? null);
      console.error('Insert blank page failed:', err);
      showToast('Could not insert blank page.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleMergeExternalPdf = async (file: File, position: 'before' | 'after') => {
    if (!pdfBytes) return;
    if (activeDocTabId && deskewJobsByTab[activeDocTabId]) {
      showToast('Wait for active scan deskew to finish before inserting pages.');
      return;
    }
    cancelOcrJobForTab(activeDocTabId);
    if (activeDocTabId) getOcrGeometryEngine().clearDocCache(activeDocTabId);
    setIsBusy(true);
    let pushedUndo: StructuralUndoPayload | null = null;
    try {
      const freshBytes = await awaitTabSanitizationIfPending(activeDocTabId, 'merging PDF');
      if (!freshBytes) return;
      const prevTotal = Math.max(1, numPages);
      const rawExtBytes = new Uint8Array(await file.arrayBuffer());
      const loaded = await loadPdfOrHezProject(rawExtBytes, {
        onPasswordPrompt: requestPdfPassword(file.name),
      });
      const shiftFrom = position === 'before' ? currentPage : currentPage + 1;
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
      if (curOrigBytes) {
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
        const extDims = loaded.userModifications?.pageDimensions;
        if (extDims) {
          Object.values(extDims).forEach((d) => {
            const nextNum = d.pageNumber + shiftFrom - 1;
            shifted[nextNum] = { ...d, pageNumber: nextNum };
          });
        }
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
        clearBlueprintSheetMetaCache(activeDocTabId);
        clearPageDataHubRevision(activeDocTabId, pageRenderCache.getTabRevision(activeDocTabId));
        invalidateDocSnapTargets(activeDocTabId);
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
      setIsBusy(false);
    }
  };

  const handleInsertSourcesAtPlacement = async (
    sources: Array<{ name: string; bytes: Uint8Array }>,
    placement: 'start' | 'after-current' | 'after-page' | 'end',
    explicitAfterPage?: number
  ) => {
    if (!pdfBytes) return;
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
    let pushedUndo: StructuralUndoPayload | null = null;
    try {
      const freshBytes = await awaitTabSanitizationIfPending(activeDocTabId, 'inserting pages');
      if (!freshBytes) return;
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
        loadedEntries.push({ fileName: source.name, loaded });
      }

      if (loadedEntries.length === 0) {
        showToast('Insertion cancelled — password required for encrypted PDF.');
        return;
      }

      const expectedInserted = loadedEntries.reduce((sum, entry) => sum + entry.loaded.pageCount, 0);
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
      if (curOrigBytes) {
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
        const extDims = entry.loaded.userModifications?.pageDimensions;
        if (extDims) {
          Object.values(extDims).forEach((d) => {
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
      setPageDimensions((prev) => ({
        ...shiftRecordOnInsert(prev, insertAtPage, totalInserted, (d, nextNum) => ({
          ...d,
          pageNumber: nextNum,
        })),
        ...accumulatedDims,
      }));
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
        clearBlueprintSheetMetaCache(activeDocTabId);
        clearPageDataHubRevision(activeDocTabId, pageRenderCache.getTabRevision(activeDocTabId));
        invalidateDocSnapTargets(activeDocTabId);
      }
      setOriginalRawPdfBytes(nextOriginal);
      setPdfBytes(mergeResult.bytes);
      if (activeDocTabId) {
        void savePersistedTabBinary(activeDocTabId, nextOriginal, mergeResult.bytes);
      }
      setInsertionModalOpen(false);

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
    for (const f of candidates) {
      const name = f.name || f.path.split(/[\\/]/).pop() || 'Document.pdf';
      let bytes = f.bytes && f.bytes.byteLength > 0 ? f.bytes : undefined;
      if (!bytes && f.path?.trim() && desktop?.readFileFromPath) {
        try {
          const loaded = await desktop.readFileFromPath(f.path.trim());
          if (loaded?.bytes && loaded.bytes.byteLength > 0) {
            bytes = loaded.bytes;
          }
        } catch (err) {
          console.error('Failed to read desktop file for insertion:', f.path, err);
        }
      }
      if (bytes && bytes.byteLength > 0) {
        validSources.push({ name, bytes });
      }
    }
    if (validSources.length === 0) {
      return;
    }
    await handleInsertSourcesAtPlacement(validSources, placement, explicitAfterPage);
  };

  const handleDeletePages = async (rangeStr: string) => {
    if (!pdfBytes) return;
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
    setIsBusy(true);
    const sortedTargets = Array.from(new Set(targets)).sort((a, b) => a - b);
    let pushedUndo: StructuralUndoPayload | null = null;
    try {
      const freshBytes = await awaitTabSanitizationIfPending(activeDocTabId, 'deleting pages');
      if (!freshBytes) return;
      const prevTotal = Math.max(1, numPages);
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
      if (curOrigBytes) {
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

      if (activeDocTabId) {
        await pageRenderCache.applyStructuralCacheTransform(
          activeDocTabId,
          { kind: 'delete', deletedPages: sortedTargets },
          'forward'
        );
        clearBlueprintSheetMetaCache(activeDocTabId);
        clearPageDataHubRevision(activeDocTabId, pageRenderCache.getTabRevision(activeDocTabId));
        invalidateDocSnapTargets(activeDocTabId);
      }
      setOriginalRawPdfBytes(nextOriginal);
      setPdfBytes(next);
      if (activeDocTabId) {
        void savePersistedTabBinary(activeDocTabId, nextOriginal, next);
      }
      setPageModalMode(null);
      showToast(`Deleted ${sortedTargets.length} page(s).`);
    } catch (err) {
      rollbackStructuralUndoPoint(activeDocTabId, pushedUndo?.blobKey ?? null);
      showToast((err as Error).message || 'Delete failed.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleRunExportIndividualPdfs = useCallback(
    async (params: {
      entries: SplitExportEntry[];
      includeMarkups: boolean;
      signal: AbortSignal;
      onProgress: (progress: SplitExportProgress) => void;
    }): Promise<SplitExportResult> => {
      const freshBytes = await awaitTabSanitizationIfPending(
        activeDocTabId,
        'exporting individual PDFs'
      );
      if (!freshBytes) {
        return { cancelled: true, exportedCount: 0, mode: 'none' };
      }

      const activeTab = docTabsRef.current.find((t) => t.id === activeDocTabId);
      const desktop = getDesktopBridge();

      // Native desktop folder picker + batch file writer (progressive enhancement)
      if (desktop?.pickFolderDialog && desktop?.writeFilesToFolder) {
        const folderPath = await desktop.pickFolderDialog({
          defaultDir: dirnameFromPath(activeTab?.filePath),
          title: 'Select Export Folder',
        });
        if (!folderPath) {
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
          return outDoc.save();
        };

        const filesToWrite: Array<{ name: string; bytes: Uint8Array }> = [];
        for (let idx = 0; idx < params.entries.length; idx++) {
          if (params.signal.aborted) {
            return { cancelled: true, exportedCount: 0, mode: 'tauri' };
          }
          const entry = params.entries[idx];
          const entryPages =
            entry.pages && entry.pages.length > 0 ? entry.pages : [entry.pageNumber];

          params.onProgress({
            current: idx + 1,
            total: params.entries.length,
            fileName: entry.fileName,
            pageNumber: entryPages[0],
          });

          const canUseRaw = Boolean(
            rawDoc &&
              rawPageCountMatches &&
              entryPages.every((p) => p >= 1 && p <= rawDoc.getPageCount())
          );

          let outBytes: Uint8Array;
          if (!params.includeMarkups) {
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

          if (params.signal.aborted) {
            return { cancelled: true, exportedCount: 0, mode: 'tauri' };
          }
          filesToWrite.push({ name: entry.fileName, bytes: outBytes });
          await new Promise<void>((r) => window.setTimeout(r, 0));
        }

        if (params.signal.aborted) {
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

      const result = await exportIndividualPdfs({
        workingPdfBytes: freshBytes,
        originalRawPdfBytes,
        sourceFilePath: activeTab?.filePath ?? undefined,
        sourceFileName: fileName || 'Document.pdf',
        entries: params.entries,
        includeMarkups: params.includeMarkups,
        annotations,
        ocrBlocks,
        ocrPageMeta,
        detectedLinesByPage,
        pageDimensions,
        distanceScale,
        measureSettings,
        signal: params.signal,
        onProgress: params.onProgress,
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
      detectedLinesByPage,
      distanceScale,
      fileName,
      measureSettings,
      ocrBlocks,
      ocrPageMeta,
      originalRawPdfBytes,
      pageDimensions,
      showToast,
    ]
  );

  const handleExtractPages = async (
    rangeStr: string,
    destination: 'new-tab' | 'export' | 'overwrite'
  ) => {
    if (!pdfBytes) return;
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
      const freshBytes = await awaitTabSanitizationIfPending(activeDocTabId, 'extracting pages');
      if (!freshBytes) return;

      if (destination === 'overwrite') {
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
        const extractedBaseBytes = await extractPdfPages(freshBytes, targets);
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
          const reloadedDoc = await pageRenderCache.getOrLoadTabPdfDoc(
            activeDocTabId,
            extractedBaseBytes
          );
          await pageRenderCache.applyStructuralCacheTransform(
            activeDocTabId,
            { kind: 'delete', deletedPages: removedPages },
            'forward'
          );
          const nextRev = pageRenderCache.getTabRevision(activeDocTabId);
          clearBlueprintSheetMetaCache(activeDocTabId);
          clearPageDataHubRevision(activeDocTabId, nextRev);
          invalidateDocSnapTargets(activeDocTabId);
          getOcrGeometryEngine().clearDocCache(activeDocTabId);

          pdfDocForBytesRef.current = extractedBaseBytes;
          pdfBytesRef.current = extractedBaseBytes;
          originalRawPdfBytesRef.current = nextOriginal;
          setPdfDoc(reloadedDoc);
          setPdfDocRevision(nextRev);
          setNumPages(reloadedDoc.numPages);
          setCurrentPage(1);
          setVirtualWindow({
            start: 1,
            end: Math.min(reloadedDoc.numPages, 3),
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
      const extractedBaseBytes = await extractPdfPages(freshBytes, targets);

      if (destination === 'new-tab') {
        const snapshottedTabs = buildActiveTabSnapshot(docTabsRef.current);
        const prevActive = snapshottedTabs.find((t) => t.id === activeDocTabIdRef.current);
        if (prevActive && prevActive.pdfBytes) {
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
          nextTabs.filter((t) => Boolean(t.pdfBytes)).map((t) => t.id)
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
        const savedResult = await desktop.saveFileAsDialog({
          defaultName: outName,
          defaultDir: dirnameFromPath(activeTab?.filePath),
          bytes: outBytes,
        });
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
            pdfByteLength: pdfBytes.byteLength,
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
      setIsBusy(false);
    }
  };

  // Page group inspection & bulk actions (exposed in Document & Snapping Settings -> Page Groups)
  const handleTogglePinPageGroup = (groupId: string) => {
    setImportedPageGroups((prev) =>
      prev.map((g) => (g.id === groupId ? { ...g, isPinned: !g.isPinned } : g))
    );
  };

  const handleRotatePageGroup = async (groupId: string, deltaDeg: number) => {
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
    if (!pdfBytes) return;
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
    let pushedUndo: StructuralUndoPayload | null = null;
    try {
      const freshBytes = await awaitTabSanitizationIfPending(activeDocTabId, 'reordering pages');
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
      if (curOrigBytes) {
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
        clearBlueprintSheetMetaCache(activeDocTabId);
        clearPageDataHubRevision(activeDocTabId, pageRenderCache.getTabRevision(activeDocTabId));
        invalidateDocSnapTargets(activeDocTabId);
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
      setIsBusy(false);
    }
  };

  const handleReorderGroupBlock = async (
    fromStartIdx: number,
    count: number,
    insertBeforeGroupIdx: number
  ) => {
    if (!pdfBytes) return;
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
    if (!pdfBytes || groupIds.length < 2) return;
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
    if (!pdfBytes || annotations.length === 0) return;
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
        clearBlueprintSheetMetaCache(activeDocTabId);
        clearPageDataHubRevision(activeDocTabId, pageRenderCache.getTabRevision(activeDocTabId));
        invalidateDocSnapTargets(activeDocTabId);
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

  // Clear post-OCR heads-up highlight on user's first click (while keeping text selectable/searchable)
  useEffect(() => {
    if (!activeDocTabId || !postOcrHeadsUpByTab[activeDocTabId]) return;
    const dismissHeadsUp = () => {
      setPostOcrHeadsUpByTab((prev) => {
        if (!prev[activeDocTabId]) return prev;
        const next = { ...prev };
        delete next[activeDocTabId];
        return next;
      });
    };
    window.addEventListener('pointerdown', dismissHeadsUp, { capture: true, once: true });
    return () => {
      window.removeEventListener('pointerdown', dismissHeadsUp, { capture: true });
    };
  }, [activeDocTabId, postOcrHeadsUpByTab]);

  const searchScrollNonceRef = useRef<number>(0);

  // Smoothly scroll exact search match element into view without snapping to page top when already mounted
  const scrollToSearchMatch = useCallback(
    (match: SearchMatch) => {
      if (!isRestoringViewRef.current) {
        if (viewHistoryScrollDebounceRef.current !== null) {
          window.clearTimeout(viewHistoryScrollDebounceRef.current);
          viewHistoryScrollDebounceRef.current = null;
        }
        recordViewHistorySnapshot('flush-departure');
      }

      const nonce = ++searchScrollNonceRef.current;
      const win = virtualWindowRef.current;
      const isPageMounted = match.pageNumber >= win.start && match.pageNumber <= win.end;
      const selector = `[data-search-match-id="${CSS.escape(match.id)}"]`;

      const attemptScroll = (): boolean => {
        if (searchScrollNonceRef.current !== nonce) return true;
        const matchEl = document.querySelector<HTMLElement>(selector);
        if (matchEl) {
          matchEl.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
          return true;
        }
        return false;
      };

      if (isPageMounted) {
        if (match.pageNumber !== currentPageRef.current) {
          setCurrentPage(match.pageNumber);
        }
        if (!attemptScroll()) {
          requestAnimationFrame(() => {
            if (!attemptScroll()) {
              window.setTimeout(attemptScroll, 90);
            }
          });
        }
      } else {
        jumpToPage(match.pageNumber, { skipHistory: true });
        requestAnimationFrame(() => {
          if (!attemptScroll()) {
            window.setTimeout(() => {
              if (!attemptScroll()) {
                window.setTimeout(attemptScroll, 110);
              }
            }, 90);
          }
        });
      }

      if (!isRestoringViewRef.current) {
        scheduleDiscreteDestinationCapture(match.pageNumber, 'Search', 450);
      }
    },
    [jumpToPage, recordViewHistorySnapshot, scheduleDiscreteDestinationCapture]
  );

  // Page triage & raster line callbacks from PdfPageCanvas
  const handlePageTriage = useCallback((triage: PageTriageInfo) => {
    setPageTriageByPage((prev) => {
      const existing = prev[triage.pageNumber];
      if (
        existing &&
        existing.widthPt === triage.widthPt &&
        existing.heightPt === triage.heightPt &&
        existing.hasNativeText === triage.hasNativeText &&
        existing.hasImages === triage.hasImages
      ) {
        return prev;
      }
      return { ...prev, [triage.pageNumber]: triage };
    });
  }, []);

  const handleDetectedRasterLines = useCallback(
    (pageNumber: number, lines: VectorLineSnapTarget[]) => {
      setDetectedLinesByPage((prev) => ({ ...prev, [pageNumber]: lines }));
      setOcrPageMeta((prev) => ({
        ...prev,
        [pageNumber]: {
          ...prev[pageNumber],
          pageNumber,
          ocrCompleted: prev[pageNumber]?.ocrCompleted ?? false,
          lineDetectCompleted: true,
          lineDetectAutoSkipped: false,
          lineDetectCompletedAt: Date.now(),
        },
      }));
    },
    []
  );

  // Non-blocking background OCR runner scoped cleanly per document tab
  const startBackgroundOcrJob = useCallback(
    async (
      targetTabId: string,
      targetPages: number[],
      speedMode: OcrSpeedMode,
      explicitSourceBytes?: Uint8Array
    ) => {
      const targetTab =
        activeDocTabIdRef.current === targetTabId
          ? { pdfBytes: pdfBytesRef.current ?? pdfBytes }
          : docTabsRef.current.find((t) => t.id === targetTabId);
      const sourceBytes = explicitSourceBytes ?? targetTab?.pdfBytes;
      if (!sourceBytes || targetPages.length === 0) return;

      const sortedPages = Array.from(new Set(targetPages)).sort((a, b) => a - b);
      const jobId = `ocr-job-${targetTabId}-${Date.now()}`;
      const abortCtrl = new AbortController();
      ocrJobAbortRefs.current[targetTabId] = abortCtrl;

      setPostOcrHeadsUpByTab((prev) => {
        if (!prev[targetTabId]) return prev;
        const next = { ...prev };
        delete next[targetTabId];
        return next;
      });

      setOcrJobsByTab((prev) => ({
        ...prev,
        [targetTabId]: {
          jobId,
          tabId: targetTabId,
          pages: sortedPages,
          completedCount: 0,
          totalCount: sortedPages.length,
          activePageNumber: sortedPages[0] ?? null,
          status: 'running',
        },
      }));

      const engine = getOcrGeometryEngine();
      let bgLoadingTask: ReturnType<typeof createPdfJsLoadingTask> | null = null;
      let completedPagesCount = 0;

      try {
        bgLoadingTask = createPdfJsLoadingTask(sourceBytes);
        const bgDoc = await bgLoadingTask.promise;
        if (abortCtrl.signal.aborted) return;

        for (let i = 0; i < sortedPages.length; i++) {
          if (abortCtrl.signal.aborted) break;
          const pNum = sortedPages[i];
          if (pNum < 1 || pNum > bgDoc.numPages) continue;

          setOcrJobsByTab((prev) => {
            const cur = prev[targetTabId];
            if (!cur || cur.jobId !== jobId) return prev;
            return {
              ...prev,
              [targetTabId]: {
                ...cur,
                activePageNumber: pNum,
                completedCount: i,
              },
            };
          });

          const page = await bgDoc.getPage(pNum);
          if (abortCtrl.signal.aborted) break;

          const newBlocks = await engine.recognizePage({
            docKey: targetTabId,
            jobId,
            page,
            speedMode,
            spaceGapMultiplier: ocrSpaceGapMultiplierRef.current,
            force: true,
            signal: abortCtrl.signal,
          });
          const runDiag = engine.getLastRunDiagnostics?.(targetTabId, pNum) ?? null;
          try {
            page.cleanup();
          } catch {
            // ignore
          }
          if (abortCtrl.signal.aborted) break;

          if (runDiag) {
            setOcrDiagnosticsByTab((prev) => {
              const existingForPage = prev[targetTabId]?.[pNum];
              if (existingForPage) {
                setPrevOcrDiagnosticsByTab((pPrev) => ({
                  ...pPrev,
                  [targetTabId]: {
                    ...(pPrev[targetTabId] || {}),
                    [pNum]: existingForPage,
                  },
                }));
              }
              return {
                ...prev,
                [targetTabId]: {
                  ...(prev[targetTabId] || {}),
                  [pNum]: runDiag,
                },
              };
            });
            setLastOcrDiagnosticsByTab((prev) => ({
              ...prev,
              [targetTabId]: runDiag,
            }));
          }

          const pageMetaUpdate: OcrPageState = {
            ...(activeDocTabIdRef.current === targetTabId
              ? ocrPageMetaRef.current[pNum]
              : docTabsRef.current.find((t) => t.id === targetTabId)?.ocrPageMeta?.[pNum]),
            pageNumber: pNum,
            ocrCompleted: true,
            ocrSpeedMode: speedMode,
            ocrCompletedAt: Date.now(),
          };

          // Persist incrementally to active workspace if tab is active, AND to docTabs + IndexedDB
          if (activeDocTabIdRef.current === targetTabId) {
            setOcrBlocks((prev) => [...prev.filter((b) => b.pageNumber !== pNum), ...newBlocks]);
            setOcrPageMeta((prev) => ({ ...prev, [pNum]: pageMetaUpdate }));
          }

          setDocTabs((prevTabs) =>
            prevTabs.map((t) => {
              if (t.id !== targetTabId) return t;
              const nextBlocks = [
                ...(t.ocrBlocks || []).filter((b) => b.pageNumber !== pNum),
                ...newBlocks,
              ];
              const nextMeta = { ...(t.ocrPageMeta || {}), [pNum]: pageMetaUpdate };
              const updatedTab: PdfDocumentTab = {
                ...t,
                ocrBlocks: nextBlocks,
                ocrPageMeta: nextMeta,
                updatedAt: Date.now(),
              };
              void savePersistedTabState(extractTabStateForStorage(updatedTab));
              return updatedTab;
            })
          );

          completedPagesCount = i + 1;
          setOcrJobsByTab((prev) => {
            const cur = prev[targetTabId];
            if (!cur || cur.jobId !== jobId) return prev;
            return {
              ...prev,
              [targetTabId]: {
                ...cur,
                completedCount: completedPagesCount,
              },
            };
          });
        }

        if (!abortCtrl.signal.aborted) {
          setPostOcrHeadsUpByTab((prev) => ({ ...prev, [targetTabId]: true }));
          showToast(
            `OCR completed for ${completedPagesCount} page${completedPagesCount === 1 ? '' : 's'}. Recognized text is now selectable & searchable.`
          );
        } else {
          showToast(
            `OCR cancelled (${completedPagesCount}/${sortedPages.length} pages completed).`
          );
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          showToast('OCR cancelled.');
        } else {
          console.error('Background OCR failed:', err);
          showToast('OCR failed to run on this document.');
        }
      } finally {
        if (ocrJobAbortRefs.current[targetTabId] === abortCtrl) {
          delete ocrJobAbortRefs.current[targetTabId];
        }
        setOcrJobsByTab((prev) => {
          if (prev[targetTabId]?.jobId !== jobId) return prev;
          const next = { ...prev };
          delete next[targetTabId];
          return next;
        });
        if (bgLoadingTask) {
          try {
            void bgLoadingTask.destroy();
          } catch {
            // ignore
          }
        }
      }
    },
    [pdfBytes, showToast]
  );

  // Trigger OCR: <= 5 pages runs 'accurate' automatically; > 5 pages prompts for range & speed
  const handleRunQuickOcr = useCallback(() => {
    if (!pdfDoc || !activeDocTabId) return;
    if (ocrJobsByTab[activeDocTabId]) {
      showToast('OCR is already running in the background for this document.');
      return;
    }
    if (numPages <= 5) {
      const allPages = Array.from({ length: numPages }, (_, i) => i + 1);
      void startBackgroundOcrJob(activeDocTabId, allPages, 'accurate');
    } else {
      setOcrOptionsDefaultSpeedMode('accurate');
      setOcrOptionsModalOpen(true);
    }
  }, [pdfDoc, activeDocTabId, ocrJobsByTab, numPages, startBackgroundOcrJob, showToast]);

  // Run an explicit OCR speed tier across the document (<=5 pages runs all pages; >5 pages opens options modal unless targetPages specified)
  const handleRunOcrSpeedMode = useCallback(
    (mode: OcrSpeedMode, targetPages?: number[]) => {
      if (!pdfDoc || !activeDocTabId) return;
      if (ocrJobsByTab[activeDocTabId]) {
        showToast('OCR is already running in the background for this document.');
        return;
      }
      if (targetPages && targetPages.length > 0) {
        void startBackgroundOcrJob(activeDocTabId, targetPages, mode);
        return;
      }
      if (numPages <= 5) {
        const allPages = Array.from({ length: numPages }, (_, i) => i + 1);
        void startBackgroundOcrJob(activeDocTabId, allPages, mode);
      } else {
        setOcrOptionsDefaultSpeedMode(mode);
        setOcrOptionsModalOpen(true);
      }
    },
    [pdfDoc, activeDocTabId, ocrJobsByTab, numPages, startBackgroundOcrJob, showToast]
  );

  // Form Field Recognition: combines native text + OCR text blocks + detected raster lines
  const handleRunFormRecognition = async () => {
    if (!pdfDoc) return;
    setIsBusy(true);
    try {
      const page = await pdfDoc.getPage(currentPage);
      const vp = page.getViewport({ scale: 1 });
      const textContent = await page.getTextContent();

      const labelRegex =
        /(name|date|department|email|address|signature|notes|comments|phone|title|company|amount|total|account|id)\s*:?/i;
      const createdFields: PdfAnnotation[] = [];

      const pushFieldIfNew = (
        fieldX: number,
        fieldY: number,
        fieldW: number,
        fieldH: number,
        cleanName: string,
        suffix: string
      ) => {
        const clampedX = Math.max(0.03, Math.min(0.9, fieldX));
        const clampedY = Math.max(0.03, Math.min(0.95, fieldY));
        const clampedW = Math.max(0.08, Math.min(0.94 - clampedX, fieldW));
        const clampedH = Math.max(0.02, Math.min(0.15, fieldH));
        const duplicate = [...annotations, ...createdFields].some(
          (a) =>
            a.type === 'form-textfield' &&
            a.pageNumber === currentPage &&
            Math.abs(a.x - clampedX) < 0.03 &&
            Math.abs(a.y - clampedY) < 0.025
        );
        if (!duplicate) {
          createdFields.push({
            id: `form-rec-${Date.now()}-${suffix}`,
            type: 'form-textfield',
            pageNumber: currentPage,
            x: clampedX,
            y: clampedY,
            width: clampedW,
            height: clampedH,
            fieldName: cleanName || `Field_${createdFields.length + 1}`,
            text: '',
            style: { ...activeStyle },
            createdAt: Date.now(),
          });
        }
      };

      // 1. Native PDF text labels
      textContent.items.forEach((item, idx) => {
        if (!('str' in item)) return;
        const str = item.str.trim();
        if (!/(name|date|department|email|address|signature|notes|comments|phone|title|company)\s*:/i.test(str)) {
          return;
        }
        const tx = pdfjsLib.Util.transform(vp.transform, item.transform);
        const h = Math.max(10, Math.hypot(tx[2], tx[3]));
        const fieldX = Math.max(0.05, Math.min(0.7, tx[4] / vp.width));
        const fieldY = Math.max(0.05, Math.min(0.92, (tx[5] + 4) / vp.height));
        const fieldW = Math.min(0.88 - fieldX, Math.max(0.22, (item.width + 80) / vp.width));
        const fieldH = Math.max(0.026, (h * 1.9) / vp.height);
        pushFieldIfNew(fieldX, fieldY, fieldW, fieldH, str.replace(/[:_]/g, '').trim(), `nat-${idx}`);
      });

      // 2. Recognized OCR text labels on scanned pages + nearby raster lines
      const pageOcr = ocrBlocks.filter((b) => b.pageNumber === currentPage);
      const rasterLines = (detectedLinesByPageRef.current[currentPage] || []).filter(
        (l) => l.orientation === 'h'
      );

      pageOcr.forEach((b, idx) => {
        const str = b.text.trim();
        if (!str.endsWith(':') && !labelRegex.test(str)) return;
        const labelRightPt = (b.x + b.width) * vp.width;
        const labelMidYPt = (b.y + b.height * 0.5) * vp.height;
        const labelBotPt = (b.y + b.height) * vp.height;

        // Check for a horizontal raster underline right beside or immediately below the label
        const adjacentLine = rasterLines.find(
          (l) =>
            l.endPt - l.startPt >= 36 &&
            ((l.startPt >= labelRightPt - 10 && Math.abs(l.posPt - labelBotPt) <= 10) ||
              (l.startPt >= b.x * vp.width - 12 &&
                l.posPt > labelMidYPt &&
                l.posPt <= labelBotPt + 24))
        );

        if (adjacentLine) {
          const fxPt = Math.max(adjacentLine.startPt, labelRightPt + 4);
          const fwPt = Math.max(48, adjacentLine.endPt - fxPt);
          const fhPt = Math.max(16, b.height * vp.height * 1.4);
          pushFieldIfNew(
            fxPt / vp.width,
            (adjacentLine.posPt - fhPt) / vp.height,
            fwPt / vp.width,
            fhPt / vp.height,
            str.replace(/[:_]/g, '').trim(),
            `ocr-line-${idx}`
          );
        } else if (str.endsWith(':')) {
          const fx = Math.min(0.75, b.x + b.width + 0.015);
          const fh = Math.max(0.025, b.height * 1.35);
          pushFieldIfNew(
            fx,
            b.y,
            Math.max(0.18, 0.88 - fx),
            fh,
            str.replace(/[:_]/g, '').trim(),
            `ocr-${idx}`
          );
        }
      });

      // 3. Standalone horizontal raster lines on scanned forms (long fill-in blanks without matched label)
      rasterLines.forEach((l, idx) => {
        const lenPt = l.endPt - l.startPt;
        if (lenPt < 65) return;
        const fx = l.startPt / vp.width;
        const fh = 18 / vp.height;
        const fy = (l.posPt - 18) / vp.height;
        const fw = lenPt / vp.width;
        if (fy < 0.03 || fy > 0.94) return;
        pushFieldIfNew(fx, fy, fw, fh, `Field_${createdFields.length + 1}`, `rline-${idx}`);
      });

      if (createdFields.length > 0) {
        recordHistory();
        setAnnotations((prev) => [...prev, ...createdFields]);
        setActiveTool('annot-select');
        showToast(`Recognized and created ${createdFields.length} interactive form field(s).`);
      } else {
        showToast('No new form field labels or lines detected on this page. Use Text Field to draw manually.');
      }
    } catch (err) {
      console.error('Form field recognition failed:', err);
      showToast('Could not analyze form fields on this page.');
    } finally {
      setIsBusy(false);
    }
  };

  // Search & Highlight across all pages (Native PDF text + OCR text)
  useEffect(() => {
    if (!searchOpen || !pdfDoc || !searchQuery.trim()) {
      setSearchMatches([]);
      setActiveMatchIdx(0);
      setSearchHasUnocrdScannedPage(false);
      return;
    }

    let cancelled = false;
    const q = searchQuery.trim().toLowerCase();

    async function runSearch() {
      const hits: SearchMatch[] = [];
      let foundUnocrdScanned = false;

      const docTabKey = activeDocTabId || 'default';

      for (let p = 1; p <= pdfDoc!.numPages; p++) {
        if (cancelled) return;
        let pageData = getPageUniversalData(docTabKey, pdfDocRevision, p);
        if (!pageData) {
          const page = await pdfDoc!.getPage(p);
          if (cancelled) return;
          pageData = await buildPageUniversalData(page, p, docTabKey, pdfDocRevision);

          const win = virtualWindowRef.current;
          if (p < win.start || p > win.end) {
            try {
              page.cleanup();
            } catch {
              // ignore
            }
          }
          if (cancelled) return;
        }

        const nativeCharCount = pageData.nativeCharCount;
        const pageW = Math.max(1, pageData.width);
        const pageH = Math.max(1, pageData.height);
        const textItems = pageData.textItems;

        for (let i = 0; i < textItems.length; i++) {
          const it = textItems[i];
          if (it.strLower.includes(q)) {
            const h = Math.max(9, it.fontSizePt);
            const xNorm = Math.max(0, Math.min(1, it.x / pageW));
            const yNorm = Math.max(0, Math.min(1, (it.y - h) / pageH));
            const itemW = it.rawWidth > 0 ? it.rawWidth : it.width;
            hits.push({
              id: `match-nat-${p}-${i}`,
              pageNumber: p,
              text: it.str,
              source: 'native',
              x: xNorm,
              y: yNorm,
              width: Math.min(1 - xNorm, Math.max(0.02, itemW / pageW)),
              height: Math.min(1 - yNorm, (h * 1.2) / pageH),
            });
          }
        }

        // Search recognized OCR blocks on this page (with multi-hit sub-rects & same-line phrase support)
        const qNorm = q.replace(/\s+/g, ' ').trim();
        const pageOcr = ocrBlocks.filter((b) => b.pageNumber === p);
        const ocrHits: SearchMatch[] = [];

        if (qNorm.length > 0 && pageOcr.length > 0) {
          // 1. Per-block matches (captures every occurrence inside a multi-word block)
          pageOcr.forEach((b, idx) => {
            const normText = b.text.replace(/\s+/g, ' ').trim();
            if (!normText) return;
            const lowerText = normText.toLowerCase();
            const len = Math.max(1, normText.length);
            let pos = 0;
            let occ = 0;
            while (pos <= lowerText.length - qNorm.length) {
              const hitIdx = lowerText.indexOf(qNorm, pos);
              if (hitIdx === -1) break;
              const startFrac = hitIdx / len;
              const spanFrac = Math.max(0.015, qNorm.length / len);
              const hitX = Math.max(0, Math.min(0.995, b.x + startFrac * b.width));
              const hitW = Math.min(1 - hitX, Math.max(0.008, spanFrac * b.width));
              ocrHits.push({
                id: `match-ocr-${p}-${idx}-${occ}-${b.id}`,
                pageNumber: p,
                text: normText.slice(hitIdx, hitIdx + qNorm.length),
                source: 'ocr',
                x: hitX,
                y: b.y,
                width: hitW,
                height: b.height,
              });
              occ++;
              pos = hitIdx + Math.max(1, qNorm.length);
            }
          });

          // 2. Multi-block same-line phrase matches (in case query spans adjacent OCR blocks)
          if (qNorm.includes(' ') || pageOcr.length > 1) {
            type OcrLineBucket = { items: typeof pageOcr; avgCy: number; avgH: number };
            const sortedOcr = [...pageOcr].sort(
              (a, b) => a.y + a.height * 0.5 - (b.y + b.height * 0.5) || a.x - b.x
            );
            const lines: OcrLineBucket[] = [];
            for (const b of sortedOcr) {
              const cy = b.y + b.height * 0.5;
              const matchedLine =
                typeof b.lineIndex === 'number'
                  ? lines.find((l) => l.items[0]?.lineIndex === b.lineIndex)
                  : lines.find(
                      (l) => Math.abs(l.avgCy - cy) <= Math.max(l.avgH, b.height) * 0.55
                    );
              if (matchedLine) {
                matchedLine.items.push(b);
                const n = matchedLine.items.length;
                matchedLine.avgCy =
                  matchedLine.items.reduce((s, it) => s + it.y + it.height * 0.5, 0) / n;
                matchedLine.avgH =
                  matchedLine.items.reduce((s, it) => s + it.height, 0) / n;
              } else {
                lines.push({ items: [b], avgCy: cy, avgH: b.height });
              }
            }

            lines.forEach((line, lineIdx) => {
              if (line.items.length < 2) return;
              line.items.sort((a, b) => a.x - b.x);
              const chunks: Array<{
                b: (typeof pageOcr)[number];
                normText: string;
                start: number;
                end: number;
              }> = [];
              let joined = '';
              for (const b of line.items) {
                const normText = b.text.replace(/\s+/g, ' ').trim();
                if (!normText) continue;
                if (joined.length > 0) joined += ' ';
                const start = joined.length;
                joined += normText;
                chunks.push({ b, normText, start, end: joined.length });
              }
              const joinedLower = joined.toLowerCase();
              let pos = 0;
              let spanOcc = 0;
              while (pos <= joinedLower.length - qNorm.length) {
                const mStart = joinedLower.indexOf(qNorm, pos);
                if (mStart === -1) break;
                const mEnd = mStart + qNorm.length;
                const covered = chunks.filter((c) => c.end > mStart && c.start < mEnd);
                if (covered.length >= 2) {
                  const first = covered[0];
                  const last = covered[covered.length - 1];
                  const firstOffset = Math.max(0, mStart - first.start);
                  const lastOffset = Math.min(last.normText.length, mEnd - last.start);
                  const x0 =
                    first.b.x +
                    (firstOffset / Math.max(1, first.normText.length)) * first.b.width;
                  const x1 =
                    last.b.x +
                    (lastOffset / Math.max(1, last.normText.length)) * last.b.width;
                  const y0 = Math.min(...covered.map((c) => c.b.y));
                  const y1 = Math.max(...covered.map((c) => c.b.y + c.b.height));
                  ocrHits.push({
                    id: `match-ocr-span-${p}-${lineIdx}-${spanOcc}`,
                    pageNumber: p,
                    text: joined.slice(mStart, mEnd),
                    source: 'ocr',
                    x: Math.max(0, x0),
                    y: Math.max(0, y0),
                    width: Math.min(1 - Math.max(0, x0), Math.max(0.008, x1 - x0)),
                    height: Math.min(1 - Math.max(0, y0), Math.max(0.006, y1 - y0)),
                  });
                  spanOcc++;
                }
                pos = mStart + Math.max(1, qNorm.length);
              }
            });
          }

          ocrHits.sort((a, b) => a.y - b.y || a.x - b.x);
          hits.push(...ocrHits);
        }

        // Detect whether page is an un-OCR'd scanned page
        const triage = pageTriageByPageRef.current[p];
        const pageMeta = ocrPageMetaRef.current[p];
        const ocrDone = Boolean(pageMeta?.ocrCompleted) || pageOcr.length > 0;
        const hasImages = triage ? triage.hasImages : nativeCharCount < 8;
        if (nativeCharCount < 8 && hasImages && !ocrDone) {
          foundUnocrdScanned = true;
        }
      }

      if (!cancelled) {
        setSearchHasUnocrdScannedPage(foundUnocrdScanned);
        setSearchMatches(hits);
        if (hits.length > 0) {
          const curPage = currentPageRef.current;
          const firstFromCurrent = hits.findIndex((m) => m.pageNumber >= curPage);
          const startIdx = firstFromCurrent >= 0 ? firstFromCurrent : 0;
          setActiveMatchIdx(startIdx);
          scrollToSearchMatch(hits[startIdx]);
        } else {
          setActiveMatchIdx(0);
        }
      }
    }

    const timer = setTimeout(runSearch, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    searchOpen,
    searchQuery,
    pdfDoc,
    activeDocTabId,
    pdfDocRevision,
    ocrBlocks,
    ocrPageMeta,
    scrollToSearchMatch,
  ]);

  const handleConvertMatchesToHighlights = () => {
    if (searchMatches.length === 0) return;
    const added: PdfAnnotation[] = searchMatches.map((m, idx) => ({
      id: `hl-search-${Date.now()}-${idx}`,
      type: 'highlight',
      pageNumber: m.pageNumber,
      x: m.x,
      y: m.y,
      width: m.width,
      height: m.height,
      text: m.text,
      style: { ...activeStyle, fillColor: '#FFED00', opacity: 1 },
      createdAt: Date.now(),
    }));
    recordHistory();
    setAnnotations((prev) => [...prev, ...added]);
    showToast(`Added ${added.length} persistent highlight annotation(s).`);
  };

  // Annotations CRUD + Smart Contextual Ribbon Flow
  const selectedAnnotations = useMemo(
    () => annotations.filter((a) => selectedAnnotationIds.includes(a.id)),
    [annotations, selectedAnnotationIds]
  );

  const activeEmptyTypewriter = useMemo(() => {
    if (selectedAnnotations.length !== 1) return null;
    const a = selectedAnnotations[0];
    return a.type === 'typewriter' && !(a.text || '').trim() ? a : null;
  }, [selectedAnnotations]);

  const targetSavedTextBox = useMemo(() => {
    if (selectedAnnotations.length !== 1) return null;
    const a = selectedAnnotations[0];
    if (a.type !== 'typewriter') return null;
    if (!(a.text || '').trim()) return a;
    if (savedTextPopulatedAnnotIdRef.current === a.id) return a;
    return null;
  }, [selectedAnnotations]);

  const presetScopeTool: ToolId | null = useMemo(() => {
    if (selectedAnnotations.length > 0) {
      return toolKeyForAnnotation(selectedAnnotations[0]);
    }
    if (isCreationToolId(activeTool)) return activeTool;
    return lastCreationTool;
  }, [selectedAnnotations, activeTool, lastCreationTool]);

  const activePresets = useMemo(
    () => getPresetsForTool(presetScopeTool, toolPresets),
    [presetScopeTool, toolPresets]
  );

  const activePresetId = useMemo(() => {
    if (!presetScopeTool) return null;
    const savedId = toolActivePresets[presetScopeTool];
    if (savedId && activePresets.some((p) => p.id === savedId)) {
      return savedId;
    }
    if (presetScopeTool === 'typewriter') {
      return LOCKED_TYPEWRITER_PRESET.id;
    }
    return null;
  }, [presetScopeTool, toolActivePresets, activePresets]);

  const isSignatureFormatContext = useMemo(() => {
    if (selectedAnnotations.length > 0) {
      return selectedAnnotations.every((a) => a.type === 'signature');
    }
    return presetScopeTool === 'signature';
  }, [selectedAnnotations, presetScopeTool]);

  const handleSelectTool = useCallback(
    (tool: ToolId, isMultiClick = false, options?: { keepCurrentTab?: boolean }) => {
      setPendingCursorPaste(null);
      const keepTab = Boolean(options?.keepCurrentTab);

      // Clicking Typewriter while an empty untyped typewriter box is active deletes the empty box,
      // starts a fresh Typewriter flow, and stays on the current tab preserving formatting settings.
      if (tool === 'typewriter' && activeEmptyTypewriter) {
        const deadId = activeEmptyTypewriter.id;
        typewriterFromSavedTextRef.current = false;
        if (savedTextPopulatedAnnotIdRef.current) {
          savedTextPopulatedAnnotIdRef.current = null;
          setSavedTextSelectionResetNonce((n) => n + 1);
        }
        discardEmptyTypewriter(deadId);
        setSelectedAnnotationIds([]);
        setPendingTypewriterText(null);
        setSelectedSavedChunk(null);
        setLockedTool(null);
        setActiveTool('typewriter');
        setLastCreationTool('typewriter');
        const keepMenuOpen =
          (savedTextWidget.isDetached && savedTextPins.detached) ||
          (!savedTextWidget.isDetached && savedTextPins.docked);
        if (!keepMenuOpen) {
          setSavedTextWidget((prev) => (prev.open ? { ...prev, open: false } : prev));
        }
        return;
      }

      const resetFromSavedText =
        tool === 'typewriter' &&
        (pendingTypewriterText !== null || typewriterFromSavedTextRef.current);

      if (tool !== 'hand' && activeTool === tool && !resetFromSavedText) {
        if (isMultiClick || keepTab) {
          if (!keepTab) setActiveTab('home');
          return;
        }
        typewriterFromSavedTextRef.current = false;
        if (activeEmptyTypewriter) {
          const deadId = activeEmptyTypewriter.id;
          discardEmptyTypewriter(deadId);
        }
        if (savedTextPopulatedAnnotIdRef.current) {
          savedTextPopulatedAnnotIdRef.current = null;
          setSavedTextSelectionResetNonce((n) => n + 1);
        }
        setColumnSelectMode('none');
        setColumnSelection(null);
        setLockedTool(null);
        setActiveTool('hand');
        setPendingTypewriterText(null);
        setSelectedSavedChunk(null);
        setSelectedAnnotationIds([]);
        setActiveTab('home');
        const isFloatingPinned = savedTextWidget.isDetached && savedTextPins.detached;
        if (!isFloatingPinned) {
          setSavedTextWidget((prev) => (prev.open ? { ...prev, open: false } : prev));
        }
        return;
      }

      setColumnSelectMode('none');
      setColumnSelection(null);

      if (tool !== 'typewriter' || resetFromSavedText) {
        typewriterFromSavedTextRef.current = false;
        setPendingTypewriterText(null);
        setSelectedSavedChunk(null);
      }

      if (tool !== 'typewriter' && activeEmptyTypewriter) {
        const deadId = activeEmptyTypewriter.id;
        discardEmptyTypewriter(deadId);
      }
      if (tool !== 'typewriter' && savedTextPopulatedAnnotIdRef.current) {
        savedTextPopulatedAnnotIdRef.current = null;
        setSavedTextSelectionResetNonce((n) => n + 1);
      }

      // Persistence rule: Reset start/end caps to 'none' when switching to simple line tool
      if (tool === 'line') {
        setToolStyles((prev) => {
          const baseLine = prev.line || DEFAULT_STYLE;
          const next = {
            ...prev,
            line: {
              ...baseLine,
              lineStartCap: 'none' as const,
              lineEndCap: 'none' as const,
              lineStartCapAlign: undefined,
              lineEndCapAlign: undefined,
            },
          };
          persistToolStylesForMode(next);
          return next;
        });
      }
      setLockedTool(null);
      setActiveTool(tool);
      if (isCreationToolId(tool)) {
        setLastCreationTool(tool);
      }
      const keepActiveEmptySelected =
        tool === 'typewriter' && keepTab && Boolean(activeEmptyTypewriter);
      if (tool !== 'annot-select' && !keepActiveEmptySelected) {
        setSelectedAnnotationIds([]);
      }
      const keepMenuOpen =
        (savedTextWidget.isDetached && savedTextPins.detached) ||
        (!savedTextWidget.isDetached && savedTextPins.docked && tool === 'typewriter');
      if (!keepMenuOpen) {
        setSavedTextWidget((prev) => (prev.open ? { ...prev, open: false } : prev));
      }
      if (!keepTab) {
        setActiveTab('home');
      }
    },
    [
      activeTool,
      activeEmptyTypewriter,
      discardEmptyTypewriter,
      pendingTypewriterText,
      savedTextWidget.isDetached,
      savedTextPins.detached,
      savedTextPins.docked,
      setSelectedAnnotationIds,
    ]
  );

  const handleSelectColumnMode = useCallback(
    (mode: ColumnSelectMode) => {
      setPendingCursorPaste(null);
      if (activeEmptyTypewriter) {
        discardEmptyTypewriter(activeEmptyTypewriter.id);
      }
      setSelectedAnnotationIds([]);
      setLockedTool(null);
      setActiveTool('text-select');
      setColumnSelectMode(mode);
      if (mode === 'none') {
        setColumnSelection(null);
      } else if (mode === 'single') {
        setColumnSelection((prev) => (prev && prev.mode === 'multi' ? null : prev));
      }
    },
    [activeEmptyTypewriter, discardEmptyTypewriter, setSelectedAnnotationIds]
  );

  useEffect(() => {
    setColumnSelection(null);
  }, [activeDocTabId, pdfDocRevision]);

  const handleCloseSavedTextWidget = useCallback(() => {
    setSavedTextWidget((prev) => ({
      ...prev,
      open: false,
    }));
    typewriterFromSavedTextRef.current = false;
    if (activeEmptyTypewriter) {
      const deadId = activeEmptyTypewriter.id;
      discardEmptyTypewriter(deadId);
    }
    if (savedTextPopulatedAnnotIdRef.current) {
      savedTextPopulatedAnnotIdRef.current = null;
    }
    setPendingTypewriterText(null);
    setSelectedSavedChunk(null);
    setSavedTextSelectionResetNonce((n) => n + 1);
    setLockedTool(null);
    setActiveTool('hand');
    setSelectedAnnotationIds([]);
    setActiveTab('home');
  }, [activeEmptyTypewriter, discardEmptyTypewriter, setSelectedAnnotationIds]);

  const handleToggleSavedTextWidget = useCallback(
    (anchorRect: { left: number; top: number }) => {
      const willOpen = !savedTextWidget.open;
      if (!willOpen) {
        handleCloseSavedTextWidget();
        return;
      }
      setSavedTextWidget((prev) => ({
        ...prev,
        open: true,
        anchorX: anchorRect.left,
        anchorY: anchorRect.top,
      }));
      if (activeTool !== 'typewriter') {
        typewriterFromSavedTextRef.current = true;
      }
      if (activeEmptyTypewriter) {
        setLastCreationTool('typewriter');
      } else {
        setLockedTool((lt) => (lt === 'typewriter' ? 'typewriter' : null));
        setActiveTool('typewriter');
        setLastCreationTool('typewriter');
        setSelectedAnnotationIds([]);
      }
    },
    [savedTextWidget.open, activeTool, activeEmptyTypewriter, handleCloseSavedTextWidget]
  );

  const handleSelectSavedText = useCallback(
    (selection: SelectedSavedTextSelection) => {
      if (targetSavedTextBox) {
        const targetId = targetSavedTextBox.id;
        savedTextPopulatedAnnotIdRef.current = targetId;
        commitAnnotationsEdit((prev) =>
          prev.map((a) => {
            if (a.id !== targetId) return a;
            const nextA = { ...a, text: selection.text };
            return applyTypewriterTextLayout(a, nextA, pageDimensions[a.pageNumber]);
          })
        );
        setPendingTypewriterText(null);
        setSelectedSavedChunk(selection);
        setFocusTextareaRequest({ annotId: targetId, nonce: Date.now() + Math.random() });
        if (!selection.isMulti && !activeSavedTextPin) {
          setSavedTextWidget((prev) => ({ ...prev, open: false }));
        }
        return;
      }
      typewriterFromSavedTextRef.current = true;
      setSelectedSavedChunk(selection);
      setPendingTypewriterText(selection.text);
      setActiveTool('typewriter');
      setLastCreationTool('typewriter');
      setSelectedAnnotationIds([]);
      setActiveTab((prev) => (prev === 'format' ? 'format' : 'home'));
      showToast(`Typewriter armed with "${selection.text}" — click anywhere on the PDF.`);
    },
    [
      targetSavedTextBox,
      activeSavedTextPin,
      pageDimensions,
      commitAnnotationsEdit,
      setSelectedAnnotationIds,
      showToast,
    ]
  );

  const handleClearSavedText = useCallback(() => {
    if (targetSavedTextBox && savedTextPopulatedAnnotIdRef.current === targetSavedTextBox.id) {
      const targetId = targetSavedTextBox.id;
      commitAnnotationsEdit((prev) =>
        prev.map((a) => (a.id === targetId ? { ...a, text: '' } : a))
      );
      setFocusTextareaRequest({ annotId: targetId, nonce: Date.now() + Math.random() });
    }
    setPendingTypewriterText(null);
    setSelectedSavedChunk(null);
  }, [targetSavedTextBox, commitAnnotationsEdit]);

  const handleConsumePendingTypewriterText = useCallback(() => {
    setPendingTypewriterText(null);
    setSelectedSavedChunk(null);
    if (!activeSavedTextPin) {
      setSavedTextWidget((prev) => ({ ...prev, open: false }));
    }
  }, [activeSavedTextPin]);

  const handleToggleSavedTextPin = useCallback(() => {
    setSavedTextPins((prev) =>
      savedTextWidget.isDetached
        ? { ...prev, detached: !prev.detached }
        : { ...prev, docked: !prev.docked }
    );
  }, [savedTextWidget.isDetached]);

  const handleUpdateToolCapList = useCallback((tool: ToolId, config: LineCapListConfig) => {
    setToolLineCapLists((prev) => ({
      ...prev,
      [tool]: config,
    }));
  }, []);

  const handleLockTool = useCallback(
    (tool: ToolId | null, options?: { keepCurrentTab?: boolean }) => {
      setPendingCursorPaste(null);
      const keepTab = Boolean(options?.keepCurrentTab);
      typewriterFromSavedTextRef.current = false;
      if (tool !== 'typewriter') {
        setPendingTypewriterText(null);
        setSelectedSavedChunk(null);
        if (activeEmptyTypewriter) {
          const deadId = activeEmptyTypewriter.id;
          discardEmptyTypewriter(deadId);
        }
        if (savedTextPopulatedAnnotIdRef.current) {
          savedTextPopulatedAnnotIdRef.current = null;
          setSavedTextSelectionResetNonce((n) => n + 1);
        }
      }
      setLockedTool(tool);
      if (tool) {
        if (tool === 'line') {
          setToolStyles((prev) => {
            const baseLine = prev.line || DEFAULT_STYLE;
            const next = {
              ...prev,
              line: {
                ...baseLine,
                lineStartCap: 'none' as const,
                lineEndCap: 'none' as const,
                lineStartCapAlign: undefined,
                lineEndCapAlign: undefined,
              },
            };
            persistToolStylesForMode(next);
            return next;
          });
        }
        setActiveTool(tool);
        if (isCreationToolId(tool)) {
          setLastCreationTool(tool);
        }
        const keepActiveEmptySelected =
          tool === 'typewriter' && keepTab && Boolean(activeEmptyTypewriter);
        if (!keepActiveEmptySelected) {
          setSelectedAnnotationIds([]);
        }
        if (!keepTab) {
          setActiveTab('home');
        }
      }
      const keepMenuOpen =
        (savedTextWidget.isDetached && savedTextPins.detached) ||
        (!savedTextWidget.isDetached && savedTextPins.docked && tool === 'typewriter');
      if (!keepMenuOpen) {
        setSavedTextWidget((prev) => (prev.open ? { ...prev, open: false } : prev));
      }
    },
    [
      activeEmptyTypewriter,
      discardEmptyTypewriter,
      savedTextWidget.isDetached,
      savedTextPins.detached,
      savedTextPins.docked,
      setSelectedAnnotationIds,
    ]
  );

  const handleSelectAnnotations = useCallback(
    (ids: string[]) => {
      const prevCount = selectedAnnotationIds.length;
      if (
        savedTextPopulatedAnnotIdRef.current &&
        !ids.includes(savedTextPopulatedAnnotIdRef.current)
      ) {
        savedTextPopulatedAnnotIdRef.current = null;
        setSavedTextSelectionResetNonce((n) => n + 1);
      }
      setSelectedAnnotationIds(ids);
      if (ids.length === 1) {
        setActiveTab('format');
      } else if (ids.length > 1) {
        setActiveTab('align');
      } else if (prevCount > 0 && lockedTool === null) {
        setActiveTab('home');
      }
    },
    [lockedTool, selectedAnnotationIds.length]
  );

  const handleAddAnnotation = useCallback(
    (annot: PdfAnnotation) => {
      recordHistory();
      setAnnotations((prev) => [...prev, annot]);
      setActiveTab('format');
      if (isCreationToolId(activeTool)) {
        setLastCreationTool(activeTool);
        if (lockedTool !== activeTool) {
          setActiveTool('hand');
        }
      }
    },
    [activeTool, lockedTool, recordHistory, setAnnotations]
  );

  const handleUpdateAnnotation = useCallback(
    (id: string, patch: Partial<PdfAnnotation>, options?: { skipHistory?: boolean }) => {
      const updater = (prev: PdfAnnotation[]) =>
        prev.map((a) => (a.id === id ? { ...a, ...patch } : a));
      if (options?.skipHistory) {
        setAnnotations(updater);
      } else {
        commitAnnotationsEdit(updater);
      }
    },
    [commitAnnotationsEdit, setAnnotations]
  );

  const handleSelectSignature = useCallback(
    (sig: PredefinedStamp) => {
      setPendingCursorPaste(null);
      typewriterFromSavedTextRef.current = false;
      setPendingTypewriterText(null);
      setSelectedSavedChunk(null);
      setActiveSignature(sig);
      setLockedTool(null);
      setActiveTool('signature');
      setLastCreationTool('signature');
      setSelectedAnnotationIds([]);
      setActiveTab('home');
    },
    [setSelectedAnnotationIds]
  );

  const handleSelectStamp = useCallback((stamp: PredefinedStamp) => {
    setPendingCursorPaste(null);
    typewriterFromSavedTextRef.current = false;
    setPendingTypewriterText(null);
    setSelectedSavedChunk(null);
    setActiveStamp(stamp);
    setLockedTool(null);
    setActiveTool('stamp');
    setLastCreationTool('stamp');
    setSelectedAnnotationIds([]);
    setActiveTab('home');
  }, [setSelectedAnnotationIds]);

  const handleCommitStampSize = useCallback((stampId: string, widthPt: number, heightPt: number) => {
    setStamps((prev) =>
      prev.map((s) =>
        s.id === stampId && s.updateSizeOnPdfResize !== false
          ? {
              ...s,
              defaultWidthPt: widthPt,
              defaultHeightPt: heightPt,
            }
          : s
      )
    );
  }, []);

  const handleBatchUpdateAnnotations = useCallback(
    (
      updates: Array<{ id: string; patch: Partial<PdfAnnotation> }>,
      options?: { skipHistory?: boolean }
    ) => {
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
    [commitAnnotationsEdit, setAnnotations]
  );

  const handleDeleteAnnotations = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      const idSet = new Set(ids);
      if (savedTextPopulatedAnnotIdRef.current && idSet.has(savedTextPopulatedAnnotIdRef.current)) {
        savedTextPopulatedAnnotIdRef.current = null;
        setSavedTextSelectionResetNonce((n) => n + 1);
      }
      commitAnnotationsEdit((prev) => prev.filter((a) => !idSet.has(a.id)));
      setSelectedAnnotationIds((prev) => prev.filter((id) => !idSet.has(id)));
    },
    [commitAnnotationsEdit, setSelectedAnnotationIds]
  );

  const handleUpdateToolCapLinkSettings = useCallback(
    (tools: ToolId[], patch: Partial<LineCapLinkSettings>) => {
      if (tools.length === 0) return;
      setToolCapLinkSettings((prev) => {
        const next = { ...prev };
        tools.forEach((tool) => {
          const base = getCapLinkSettingsForTool(prev, tool);
          const merged: LineCapLinkSettings = { ...base, ...patch };
          if (patch.linkCapType !== undefined || patch.linkCapAlign !== undefined) {
            merged.linked = merged.linkCapType || merged.linkCapAlign;
          }
          next[tool] = merged;
        });
        return next;
      });
    },
    []
  );

  // Stable memoized callbacks passed to PdfPageCanvas so React.memo hits 100%
  const handleCanvasManualTextEdit = useCallback((id: string) => {
    if (savedTextPopulatedAnnotIdRef.current === id) {
      savedTextPopulatedAnnotIdRef.current = null;
      setSavedTextSelectionResetNonce((n) => n + 1);
    }
  }, []);

  const handleCanvasDeleteAnnotation = useCallback(
    (id: string) => {
      handleDeleteAnnotations([id]);
      if (lockedToolRef.current === null && selectedAnnotationIdsRef.current.length <= 1) {
        setActiveTab('home');
      }
    },
    [handleDeleteAnnotations]
  );

  const handleCanvasAnnotationContextMenu = useCallback(
    (e: React.MouseEvent, annot: PdfAnnotation) => {
      const label =
        annot.type === 'image-stamp' && annot.imageDataUrl
          ? 'Snapshot / Image'
          : formatToolOrTypeLabel(annot.type);
      setContextMenu({
        x: Math.min(e.clientX, window.innerWidth - 200),
        y: Math.min(e.clientY, window.innerHeight - 280),
        annotId: annot.id,
        annotType: annot.type,
        typeLabel: label,
      });
    },
    []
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
    [pushClipboardItem, showToast]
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

  const handleCanvasRenderError = useCallback(
    (_pageNum: number, msg: string) => {
      showToast(msg);
    },
    [showToast]
  );

  const handleUpdateCapAlignmentForCap = useCallback(
    (side: 'start' | 'end', capStyle: LineCapStyle, nextAlign: LineCapAlign) => {
      setSymbolAlignments((prev) => ({ ...prev, [capStyle]: nextAlign }));
      if (capStyle === 'none') return;

      if (selectedAnnotationIds.length > 0) {
        const idSet = new Set(selectedAnnotationIds);
        const affectedToolKeys = new Set<ToolId>();

        commitAnnotationsEdit((prev) =>
          prev.map((a) => {
            if (!idSet.has(a.id) || !isLineCapToolOrType(a.type)) return a;
            const startCap = getEffectiveAnnotStartCap(a);
            const endCap = getEffectiveAnnotEndCap(a);
            const toolKey = toolKeyForAnnotation(a);
            const linkCfg = getCapLinkSettingsForTool(toolCapLinkSettings, toolKey);
            const patch: Partial<AnnotationStyle> = {};

            if (side === 'start' && startCap === capStyle) {
              patch.lineStartCapAlign = nextAlign;
              if (linkCfg.linkCapAlign && endCap !== 'none') {
                patch.lineEndCapAlign = nextAlign;
              }
            } else if (side === 'end' && endCap === capStyle) {
              patch.lineEndCapAlign = nextAlign;
              if (linkCfg.linkCapAlign && startCap !== 'none') {
                patch.lineStartCapAlign = nextAlign;
              }
            }

            if (Object.keys(patch).length === 0) return a;
            return {
              ...a,
              style: { ...a.style, ...patch },
            };
          })
        );

        annotations.forEach((a) => {
          if (!idSet.has(a.id) || !isLineCapToolOrType(a.type)) return;
          const startCap = getEffectiveAnnotStartCap(a);
          const endCap = getEffectiveAnnotEndCap(a);
          if (
            (side === 'start' && startCap === capStyle) ||
            (side === 'end' && endCap === capStyle)
          ) {
            affectedToolKeys.add(toolKeyForAnnotation(a));
          }
        });

        if (affectedToolKeys.size > 0) {
          setToolStyles((prev) => {
            const next = { ...prev };
            affectedToolKeys.forEach((key) => {
              const base = next[key] || DEFAULT_STYLE;
              const linkCfg = getCapLinkSettingsForTool(toolCapLinkSettings, key);
              const tStartCap = base.lineStartCap ?? (key === 'distance' ? 'tick' : 'none');
              const tEndCap =
                base.lineEndCap ??
                (key === 'arrow' ? 'closed-arrow' : key === 'distance' ? 'tick' : 'none');
              const patch: Partial<AnnotationStyle> = {};
              if (side === 'start' && tStartCap === capStyle) {
                patch.lineStartCapAlign = nextAlign;
                if (linkCfg.linkCapAlign && tEndCap !== 'none') {
                  patch.lineEndCapAlign = nextAlign;
                }
              } else if (side === 'end' && tEndCap === capStyle) {
                patch.lineEndCapAlign = nextAlign;
                if (linkCfg.linkCapAlign && tStartCap !== 'none') {
                  patch.lineStartCapAlign = nextAlign;
                }
              }
              if (Object.keys(patch).length > 0) {
                next[key] = { ...base, ...patch };
              }
            });
            persistToolStylesForMode(next);
            return next;
          });
        }
      } else if (isLineCapToolOrType(activeTool)) {
        setToolStyles((prev) => {
          const base = prev[activeTool] || DEFAULT_STYLE;
          const linkCfg = getCapLinkSettingsForTool(toolCapLinkSettings, activeTool);
          const tStartCap = base.lineStartCap ?? (activeTool === 'distance' ? 'tick' : 'none');
          const tEndCap =
            base.lineEndCap ??
            (activeTool === 'arrow'
              ? 'closed-arrow'
              : activeTool === 'distance'
              ? 'tick'
              : 'none');
          const patch: Partial<AnnotationStyle> = {};
          if (side === 'start' && tStartCap === capStyle) {
            patch.lineStartCapAlign = nextAlign;
            if (linkCfg.linkCapAlign && tEndCap !== 'none') {
              patch.lineEndCapAlign = nextAlign;
            }
          } else if (side === 'end' && tEndCap === capStyle) {
            patch.lineEndCapAlign = nextAlign;
            if (linkCfg.linkCapAlign && tStartCap !== 'none') {
              patch.lineStartCapAlign = nextAlign;
            }
          }
          if (Object.keys(patch).length === 0) return prev;
          const next = { ...prev, [activeTool]: { ...base, ...patch } };
          persistToolStylesForMode(next);
          return next;
        });
      }
    },
    [selectedAnnotationIds, annotations, activeTool, toolCapLinkSettings, persistToolStylesForMode]
  );

  const handleUpdateStyle = useCallback(
    (
      patch: Partial<AnnotationStyle>,
      options?: { fromPreset?: boolean; skipHistory?: boolean }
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

            if (
              singleRichSel &&
              singleRichSel.annotId === a.id &&
              (a.type === 'typewriter' || a.type === 'textbox' || a.type === 'callout')
            ) {
              const { inlinePatch, boxPatch } = splitStylePatchByScope(validPatch);
              let nextAnnot: PdfAnnotation = a;
              if (Object.keys(boxPatch).length > 0) {
                nextAnnot = {
                  ...nextAnnot,
                  style: { ...nextAnnot.style, ...boxPatch },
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
                return applyTypewriterLayoutAfterStyleChange(
                  a,
                  nextAnnot,
                  pageDimensions[nextAnnot.pageNumber],
                  Object.keys(validPatch)
                );
              }
              return applyTextboxAutoGrow(
                nextAnnot,
                pageDimensions[nextAnnot.pageNumber],
                Boolean(toolSnapSettings.textbox?.circleSnapEnabled)
              );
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
            const nextAnnot: PdfAnnotation = {
              ...a,
              style: nextStyle,
              runs: hasStyledRuns ? nextRuns : undefined,
            };
            if (a.type === 'typewriter' && validPatch.textAlign !== undefined) {
              nextAnnot.textAlign = validPatch.textAlign;
            }
            if (a.type === 'typewriter') {
              return applyTypewriterLayoutAfterStyleChange(
                a,
                nextAnnot,
                pageDimensions[nextAnnot.pageNumber],
                Object.keys(validPatch)
              );
            }
            return applyTextboxAutoGrow(
              nextAnnot,
              pageDimensions[nextAnnot.pageNumber],
              Boolean(toolSnapSettings.textbox?.circleSnapEnabled)
            );
          })
        );

        if (!singleRichSel) {
          setToolStyles((prev) => {
            const next = { ...prev };
            const updatedKeys = new Set(selectedItems.map(toolKeyForAnnotation));
            updatedKeys.forEach((key) => {
              const linkCfg = getCapLinkSettingsForTool(toolCapLinkSettings, key);
              const effPatch = expandCapPatchWithLink(patch, linkCfg, options?.fromPreset);
              let validPatch = filterStylePatchForType(key, effPatch);
              const base = next[key] || DEFAULT_STYLE;
              if (key === 'typewriter') {
                validPatch = enrichTypewriterBorder(base, validPatch);
              }
              if (Object.keys(validPatch).length === 0) return;
              next[key] = { ...base, ...validPatch };
            });
            persistToolStylesForMode(next);
            return next;
          });
        }
      } else {
        const linkCfg = getCapLinkSettingsForTool(toolCapLinkSettings, activeTool);
        const effPatch = expandCapPatchWithLink(patch, linkCfg, options?.fromPreset);
        setToolStyles((prev) => {
          let validPatch = filterStylePatchForType(activeTool, effPatch);
          const base = prev[activeTool] || DEFAULT_STYLE;
          if (activeTool === 'typewriter') {
            validPatch = enrichTypewriterBorder(base, validPatch);
          }
          if (Object.keys(validPatch).length === 0) return prev;
          const next = { ...prev, [activeTool]: { ...base, ...validPatch } };
          persistToolStylesForMode(next);
          return next;
        });
      }

      // Preset Override Sync Rule:
      // If active preset has saveMoreOptions && allowMainTabSync ON, sync matching overridden keys back to the tool's preset bucket.
      // Locked Preset 1 is never mutated.
      if (
        !options?.fromPreset &&
        activePresetId &&
        presetScopeTool &&
        activePresetId !== LOCKED_TYPEWRITER_PRESET.id
      ) {
        const bucket = getPresetTargetBucketTool(presetScopeTool);
        setToolPresets((prevMap) => {
          const list = prevMap[bucket] || [];
          const idx = list.findIndex((p) => p.id === activePresetId);
          if (idx === -1) return prevMap;
          const preset = list[idx];
          if (preset.isLocked || !preset.saveMoreOptions || !preset.allowMainTabSync) {
            return prevMap;
          }

          let changed = false;
          const nextOverrideValues = { ...preset.overrideValues };
          let nextBorder = preset.borderColor;
          let nextFill = preset.fillColor;
          let nextBorderOp = preset.borderOpacity;
          let nextFillOp = preset.fillOpacity;
          let nextHighlightTextOp = preset.highlightTextOpacity;
          let nextTextColor = preset.textColor;
          let nextTextOp = preset.textOpacity;

          (Object.keys(patch) as StyleOverrideKey[]).forEach((key) => {
            if (patch[key] !== undefined && preset.overrideKeys.includes(key)) {
              (nextOverrideValues as Record<string, unknown>)[key] = patch[key];
              if (key === 'strokeColor') nextBorder = String(patch[key]);
              if (key === 'fillColor') nextFill = String(patch[key]);
              if (key === 'borderOpacity') nextBorderOp = Number(patch[key]);
              if (key === 'fillOpacity') nextFillOp = Number(patch[key]);
              if (key === 'highlightTextOpacity') nextHighlightTextOp = Number(patch[key]);
              if (key === 'textColor') nextTextColor = String(patch[key]);
              if (key === 'textOpacity') nextTextOp = Number(patch[key]);
              changed = true;
            }
          });

          if (!changed) return prevMap;
          const bucketIsText = isTextCapableToolOrType(bucket);
          const bucketIsHighlight = bucket === 'highlight' || bucket === 'area-highlight';
          let nextName = preset.name;
          if (
            !preset.isCustomName &&
            (nextBorder !== preset.borderColor ||
              nextFill !== preset.fillColor ||
              nextFillOp !== preset.fillOpacity ||
              (bucketIsText && nextTextColor !== preset.textColor))
          ) {
            nextName = generatePresetAutoName(
              nextBorder,
              nextFill,
              nextFillOp,
              bucketIsText ? nextTextColor : undefined
            );
          }
          const copy = [...list];
          copy[idx] = {
            ...preset,
            name: nextName,
            borderColor: nextBorder,
            fillColor: nextFill,
            borderOpacity: nextBorderOp,
            fillOpacity: nextFillOp,
            ...(bucketIsHighlight || nextHighlightTextOp !== undefined
              ? { highlightTextOpacity: nextHighlightTextOp }
              : {}),
            ...(bucketIsText || nextTextColor !== undefined ? { textColor: nextTextColor } : {}),
            ...(bucketIsText || nextTextOp !== undefined ? { textOpacity: nextTextOp } : {}),
            overrideValues: nextOverrideValues,
          };
          return { ...prevMap, [bucket]: copy };
        });
      }
    },
    [
      selectedAnnotationIds,
      activeTool,
      activePresetId,
      presetScopeTool,
      toolCapLinkSettings,
      toolSnapSettings,
      richTextSelection,
      pageDimensions,
      commitAnnotationsEdit,
      setAnnotations,
    ]
  );

  const handleSelectPreset = useCallback(
    (presetId: string) => {
      if (isSignatureFormatContext) return;
      const preset = activePresets.find((p) => p.id === presetId);
      if (!preset) return;

      const patch: Partial<AnnotationStyle> = {
        strokeColor: preset.borderColor,
        fillColor: preset.fillColor,
      };
      if (preset.borderOpacity !== undefined) {
        patch.borderOpacity = preset.borderOpacity;
      }
      if (preset.fillOpacity !== undefined) {
        patch.fillOpacity = preset.fillOpacity;
      }

      const isTargetHighlight =
        presetScopeTool === 'highlight' ||
        presetScopeTool === 'area-highlight' ||
        selectedAnnotations.some((a) => a.type === 'highlight' || a.type === 'area-highlight');
      if (isTargetHighlight) {
        patch.highlightTextOpacity =
          preset.highlightTextOpacity ?? preset.overrideValues?.highlightTextOpacity ?? 0;
      }

      const isTargetTextCapable =
        (presetScopeTool !== null && isTextCapableToolOrType(presetScopeTool)) ||
        selectedAnnotations.some((a) => isTextCapableToolOrType(a.type));
      if (isTargetTextCapable) {
        const resolvedTextColor = preset.textColor ?? preset.overrideValues?.textColor;
        if (resolvedTextColor !== undefined) {
          patch.textColor = resolvedTextColor;
        }
        patch.textOpacity = preset.textOpacity ?? preset.overrideValues?.textOpacity ?? 1;
      }

      if (preset.saveMoreOptions) {
        preset.overrideKeys.forEach((key) => {
          const val = preset.overrideValues[key];
          if (val !== undefined) {
            (patch as Record<string, unknown>)[key] = val;
          }
        });
      }

      if (presetScopeTool) {
        setToolActivePresets((prev) => ({
          ...prev,
          [presetScopeTool]: presetId,
        }));
      }

      handleUpdateStyle(patch, { fromPreset: true });
    },
    [
      isSignatureFormatContext,
      activePresets,
      presetScopeTool,
      selectedAnnotations,
      handleUpdateStyle,
    ]
  );

  const handleUpdatePreset = useCallback(
    (presetId: string, patch: Partial<FormatPreset>) => {
      if (presetId === LOCKED_TYPEWRITER_PRESET.id) return;
      const bucket = getPresetTargetBucketTool(presetScopeTool);
      setToolPresets((prevMap) => {
        const list = prevMap[bucket] || DEFAULT_TOOL_PRESETS[bucket] || [];
        return {
          ...prevMap,
          [bucket]: list.map((p) => (p.id === presetId && !p.isLocked ? { ...p, ...patch } : p)),
        };
      });
    },
    [presetScopeTool]
  );

  const handleAddPreset = useCallback(
    (newPreset: FormatPreset) => {
      const bucket = getPresetTargetBucketTool(presetScopeTool);
      setToolPresets((prevMap) => {
        const list = prevMap[bucket] || DEFAULT_TOOL_PRESETS[bucket] || [];
        return {
          ...prevMap,
          [bucket]: [...list, newPreset],
        };
      });
    },
    [presetScopeTool]
  );

  const handleDeletePreset = useCallback(
    (presetId: string) => {
      if (presetId === LOCKED_TYPEWRITER_PRESET.id) return;
      const bucket = getPresetTargetBucketTool(presetScopeTool);
      setToolPresets((prevMap) => {
        const list = prevMap[bucket] || DEFAULT_TOOL_PRESETS[bucket] || [];
        return {
          ...prevMap,
          [bucket]: list.filter((p) => p.id !== presetId || p.isDefault || p.isLocked),
        };
      });
      setToolActivePresets((prev) => {
        const next = { ...prev };
        (Object.keys(next) as ToolId[]).forEach((k) => {
          if (getPresetTargetBucketTool(k) === bucket && next[k] === presetId) {
            delete next[k];
          }
        });
        return next;
      });
    },
    [presetScopeTool]
  );

  useEffect(() => {
    if (
      richTextSelection &&
      (selectedAnnotationIds.length !== 1 || selectedAnnotationIds[0] !== richTextSelection.annotId)
    ) {
      setRichTextSelection(null);
    }
  }, [selectedAnnotationIds, richTextSelection]);

  const richTextRangeMeta = useMemo<{
    style: AnnotationStyle;
    mixedKeys: Array<keyof AnnotationStyle>;
  } | null>(() => {
    if (!richTextSelection || selectedAnnotationIds.length !== 1) return null;
    const annot = annotations.find((a) => a.id === richTextSelection.annotId);
    if (!annot || !isTextCapableToolOrType(annot.type)) return null;
    return extractRangeStyleWithMeta(
      getAnnotationRuns(annot),
      annot.style,
      richTextSelection.start,
      richTextSelection.end
    );
  }, [richTextSelection, selectedAnnotationIds, annotations]);

  const richTextRangeStyle = richTextRangeMeta?.style ?? null;
  const richTextMixedKeys = richTextRangeMeta?.mixedKeys ?? [];

  const handleRichTextShortcut = useCallback(
    (
      annotId: string,
      kind: 'bold' | 'italic' | 'underline',
      sel: { start: number; end: number }
    ) => {
      commitAnnotationsEdit((prev) =>
        prev.map((a) => {
          if (a.id !== annotId || !isTextCapableToolOrType(a.type)) return a;
          const runs = getAnnotationRuns(a);
          const lo = Math.min(sel.start, sel.end);
          const hi = Math.max(sel.start, sel.end);
          const cur = extractRangeStyle(runs, a.style, lo, hi);
          const patch: Partial<AnnotationStyle> =
            kind === 'bold'
              ? { fontWeight: cur.fontWeight === 'bold' ? 'normal' : 'bold' }
              : kind === 'italic'
              ? { fontStyle: cur.fontStyle === 'italic' ? 'normal' : 'italic' }
              : { underline: !cur.underline };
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
        })
      );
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
    },
    [selectedAnnotationIds, richTextSelection, pageDimensions, toolSnapSettings, commitAnnotationsEdit]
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
            isStructuralUndoPayload(last) ||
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

  const handleAlignSelected = useCallback(
    (op: AlignOperation) => {
      if (selectedAnnotationIds.length === 0) return;
      commitAnnotationsEdit((prev) =>
        alignAnnotations(prev, selectedAnnotationIds, op, treatAlignAsIndividuals)
      );
    },
    [selectedAnnotationIds, treatAlignAsIndividuals, commitAnnotationsEdit]
  );

  const handleUpdateToolSnap = useCallback(
    (tool: ToolId, patch: Partial<ToolSnapSettings>) => {
      setToolSnapSettings((prev) => {
        const next = sanitizeToolSnapPatch(tool, patch, prev[tool]);
        const nextMap = { ...prev, [tool]: next };
        saveToolSnapSettings(nextMap);
        return nextMap;
      });
    },
    []
  );

  const handleToggleGlobalSnap = useCallback(() => {
    setGlobalSnapEnabled((prev) => {
      const next = !prev;
      saveGlobalSnapEnabled(next);
      return next;
    });
  }, []);

  const handleUpdateSnapProximity = useCallback((next: SnapProximitySettings) => {
    setSnapProximity(next);
    saveSnapProximity(next);
  }, []);

  const handleUpdateSnapOffsetSettings = useCallback((next: SnapOffsetSettings) => {
    setSnapOffsetSettings(next);
    saveSnapOffsetSettings(next);
  }, []);

  const handleOpenAdjustSnapModal = useCallback(
    (initialTool: 'typewriter' | 'signature' = 'typewriter') => {
      setAdjustSnapModalState({ open: true, initialTool });
    },
    []
  );

  const handleNudgeStepChange = useCallback((pt: number) => {
    setNudgeStepPt(pt);
    saveNudgeStepPt(pt);
  }, []);

  const handleReorderSelected = useCallback(
    (direction: LayerDirection) => {
      if (selectedAnnotationIds.length === 0) return;
      commitAnnotationsEdit((prev) => reorderAnnotations(prev, selectedAnnotationIds, direction));
      setContextMenu(null);
    },
    [selectedAnnotationIds, commitAnnotationsEdit]
  );

  const handleDistanceScaleChange = (nextScale: DistanceScale) => {
    setDistanceScale(nextScale);
    persistDistanceScaleForMode(nextScale);
    if (selectedAnnotationIds.length > 0) {
      const idSet = new Set(selectedAnnotationIds);
      commitAnnotationsEdit((prev) =>
        prev.map((a) =>
          idSet.has(a.id) && a.type === 'distance'
            ? { ...a, distanceScale: { ...nextScale }, distanceUnit: nextScale.realUnit }
            : a
        )
      );
    }
  };

  const handleMeasureSettingsChange = useCallback(
    (patch: Partial<MeasureSettings>) => {
      const nextGlobal = applyMeasureSettingsPatch(measureSettings, patch);
      setMeasureSettings(nextGlobal);
      persistMeasureSettingsForMode(nextGlobal);

      setToolStyles((prev) => {
        const base = prev.distance || DEFAULT_STYLE;
        const nextStyles = {
          ...prev,
          distance: {
            ...base,
            fontSize: nextGlobal.fontSize,
          },
        };
        persistToolStylesForMode(nextStyles);
        return nextStyles;
      });

      if (selectedAnnotationIds.length > 0) {
        const idSet = new Set(selectedAnnotationIds);
        commitAnnotationsEdit((prev) =>
          prev.map((a) => {
            if (!idSet.has(a.id) || a.type !== 'distance') return a;
            const baseMs: MeasureSettings = {
              ...DEFAULT_MEASURE_SETTINGS,
              ...measureSettings,
              ...(a.measureSettings || {}),
              fontSize:
                a.measureSettings?.fontSize ?? a.style.fontSize ?? measureSettings.fontSize,
            };
            const nextMs = applyMeasureSettingsPatch(baseMs, patch);
            return {
              ...a,
              measureSettings: nextMs,
              style: {
                ...a.style,
                fontSize: nextMs.fontSize,
              },
              lockedTextAngleDeg:
                patch.textRotationMode !== undefined ? undefined : a.lockedTextAngleDeg,
            };
          })
        );
      }
    },
    [selectedAnnotationIds, measureSettings, commitAnnotationsEdit]
  );

  const handleUpdateQuickTagSettings = useCallback(
    (patch: Partial<QuickTagSettings>) => {
      setQuickTagSettings((prev) => ({ ...prev, ...patch }));
    },
    []
  );

  const handleResetQuickTagSettings = useCallback(() => {
    setQuickTagSettings({ ...DEFAULT_QUICK_TAG_SETTINGS });
  }, []);

  const handleCreateQuickTag = useCallback(
    (rawText: string): boolean => {
      if (!pdfBytes || numPages === 0) {
        showToast('Open a PDF before adding a tag.');
        return false;
      }
      if (!rawText.trim()) {
        showToast('Enter tag text before pressing Enter.');
        return false;
      }
      const san = sanitizeTextForWinAnsiDetailed(rawText, { preserveTabs: false });
      const trimmed = san.text.trim();
      if (!trimmed) {
        const notice = formatSanitizationToast(san);
        showToast(notice || 'Enter tag text before pressing Enter.');
        return false;
      }
      const dim = pageDimensions[currentPage] || { width: 612, height: 792 };
      const tagStyle: AnnotationStyle = {
        ...DEFAULT_STYLE,
        ...(INITIAL_TOOL_STYLES.typewriter || {}),
        strokeColor: 'transparent',
        strokeWidth: 0,
        borderOpacity: 0,
        fillColor: quickTagSettings.background === 'white' ? '#FFFFFF' : 'transparent',
        fillOpacity: quickTagSettings.background === 'white' ? 1 : 0,
        opacity: 1,
        fontSize: quickTagSettings.fontSize,
        textColor: quickTagSettings.textColor,
        textOpacity: 1,
        textAlign: 'center',
        verticalAlign: 'top',
        lineHeight: 1,
        spaceBefore: 0,
        spaceAfter: 0,
      };
      const id = `annot-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const draft: PdfAnnotation = {
        id,
        type: 'typewriter',
        pageNumber: currentPage,
        x: 0,
        y: 0,
        width: 0.2,
        height: 0.05,
        text: trimmed,
        textAlign: 'center',
        horizontalCenterLocked: true,
        rotation: 0,
        style: tagStyle,
        createdAt: Date.now(),
      };
      const rawWPt =
        measureTypewriterNaturalOuterWidthPt(draft) +
        Math.max(4, quickTagSettings.fontSize * 0.22);
      const boxWPt = Math.min(dim.width, Math.max(24, Math.ceil(rawWPt)));
      const rawHPt = getTypewriterScaledOuterHeightPt(draft, 1);
      const boxHPt = Math.min(dim.height, Math.max(8, rawHPt));
      const xPt = Math.max(0, (dim.width - boxWPt) / 2);
      const yPt = Math.max(
        0,
        Math.min(Math.max(0, dim.height - boxHPt), quickTagSettings.topMarginPt)
      );
      const finalAnnot: PdfAnnotation = {
        ...draft,
        x: xPt / Math.max(1, dim.width),
        y: yPt / Math.max(1, dim.height),
        width: boxWPt / Math.max(1, dim.width),
        height: boxHPt / Math.max(1, dim.height),
      };
      commitAnnotationsEdit((prev) => [...prev, finalAnnot]);
      setSelectedAnnotationIds([finalAnnot.id]);
      const notice = formatSanitizationToast(san);
      if (notice) {
        showToast(notice);
      }
      return true;
    },
    [
      commitAnnotationsEdit,
      currentPage,
      numPages,
      pageDimensions,
      pdfBytes,
      quickTagSettings,
      showToast,
    ]
  );

  const handleDuplicateSelected = () => {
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
      setActiveTab('home');
      showToast(
        notice
          ? `${notice} — click anywhere on the PDF to place.`
          : 'Plain text ready — click anywhere on the PDF to place.'
      );
    },
    [showToast]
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
    [currentPage, pageDimensions, showToast]
  );

  const performCopyOrCut = useCallback(
    (isCut: boolean): boolean => {
      const sel = window.getSelection();
      const normalizedText = extractNormalizedTextLayerSelection(sel);
      const winSel = normalizedText ?? sel?.toString() ?? '';
      if (!isCut && winSel.trim().length > 0 && selectedAnnotations.length === 0) {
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

      if (selectedAnnotations.length === 0) return false;

      const clones = selectedAnnotations.map(cloneAnnotationDeep);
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
        handleDeleteAnnotations(selectedAnnotationIds);
        if (lockedTool === null) setActiveTab('home');
        setContextMenu(null);
        showToast(`Cut ${cutCount} annotation${cutCount > 1 ? 's' : ''}.`);
      } else {
        showToast(`Copied ${clones.length} annotation${clones.length > 1 ? 's' : ''}.`);
      }
      return true;
    },
    [
      activeDocTabId,
      pdfDocRevision,
      textSelectCopyFormat,
      selectedAnnotations,
      selectedAnnotationIds,
      lockedTool,
      handleDeleteAnnotations,
      pushClipboardItem,
      showToast,
    ]
  );

  const executeInternalClipboardPaste = useCallback(
    (forceCursor: boolean, overridePayload?: ClipboardPayload | null): boolean => {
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
        const itemsToPaste =
          activeClip.annotations && activeClip.annotations.length > 0
            ? activeClip.annotations
            : activeClip.annotation
            ? [activeClip.annotation]
            : [];
        if (itemsToPaste.length === 0) return false;

        if (itemsToPaste.length === 1 || forceCursor) {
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

        // Multi-item regular Ctrl+V paste: determine visible target page at viewport center
        let targetPage = currentPage;
        const vpEl = viewportRef.current;
        if (vpEl) {
          const vpRect = vpEl.getBoundingClientRect();
          const vpCenterY = vpRect.top + vpRect.height / 2;
          let bestDist = Infinity;
          for (const [pStr, pgEl] of Object.entries(pageRefs.current)) {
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

        const isSamePage = itemsToPaste.every((it) => it.pageNumber === targetPage);
        const gb = getGroupBoundsNorm(itemsToPaste);
        const gCx = (gb.minX + gb.maxX) / 2;
        const gCy = (gb.minY + gb.maxY) / 2;
        const now = Date.now();

        if (isSamePage) {
          // Same Page: keep exact left spacing (dx = 0) and inter-item spacing;
          // vertically center pasted group on viewport center.
          let targetCy = gCy;
          const pgEl = pageRefs.current[targetPage];
          if (vpEl && pgEl) {
            const vpRect = vpEl.getBoundingClientRect();
            const pgRect = pgEl.getBoundingClientRect();
            if (pgRect.height > 1) {
              const vpCenterY = vpRect.top + vpRect.height / 2;
              targetCy = Math.max(0.02, Math.min(0.98, (vpCenterY - pgRect.top) / pgRect.height));
            }
          }
          const dy = Math.max(-gb.minY, Math.min(1 - gb.maxY, targetCy - gCy));
          const pasted = itemsToPaste.map((item, idx) =>
            shiftAndCloneAnnotation(
              item,
              targetPage,
              0,
              dy,
              `annot-paste-${now}-${idx}-${Math.random().toString(36).slice(2, 5)}`,
              now
            )
          );
          recordHistory();
          setAnnotations((prev) => [...prev, ...pasted]);
          handleSelectAnnotations(pasted.map((p) => p.id));
          showToast(`Pasted ${pasted.length} items onto Page ${targetPage}.`);
        } else {
          // Different Page: preserve exact relative coordinates from original page & auto-scroll viewport to center on group
          const pasted = itemsToPaste.map((item, idx) =>
            shiftAndCloneAnnotation(
              item,
              targetPage,
              0,
              0,
              `annot-paste-${now}-${idx}-${Math.random().toString(36).slice(2, 5)}`,
              now
            )
          );
          recordHistory();
          setAnnotations((prev) => [...prev, ...pasted]);
          handleSelectAnnotations(pasted.map((p) => p.id));
          showToast(`Pasted ${pasted.length} items at exact coordinates on Page ${targetPage}.`);

          requestAnimationFrame(() => {
            const vpNow = viewportRef.current;
            const pgNow = pageRefs.current[targetPage];
            if (!vpNow || !pgNow) return;
            const vpRect = vpNow.getBoundingClientRect();
            const pgRect = pgNow.getBoundingClientRect();
            const groupClientX = pgRect.left + gCx * pgRect.width;
            const groupClientY = pgRect.top + gCy * pgRect.height;
            const targetMaxPan = Math.max(0, (pgRect.width - vpNow.clientWidth) / 2);
            const basePanX =
              targetMaxPan > 0
                ? Math.max(-targetMaxPan, Math.min(targetMaxPan, globalPanXRef.current))
                : 0;
            const nextPanX = Math.max(
              -targetMaxPan,
              Math.min(
                targetMaxPan,
                basePanX + (groupClientX - (vpRect.left + vpRect.width / 2))
              )
            );
            globalPanXRef.current = nextPanX;
            setGlobalPanX(nextPanX);
            const scrollTop = vpNow.scrollTop + (groupClientY - (vpRect.top + vpRect.height / 2));
            vpNow.scrollTo({
              top: Math.max(0, scrollTop),
              behavior: 'smooth',
            });
          });
        }
        return true;
      }

      return false;
    },
    [
      clipboard,
      currentPage,
      pageDimensions,
      armExternalPlainTextTypewriter,
      handleSelectAnnotations,
      showToast,
    ]
  );

  const handlePlaceCursorPaste = useCallback(
    (targetPage: number, normX: number, normY: number) => {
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
      recordHistory,
      setAnnotations,
      showToast,
    ]
  );

  const handlePasteClipboard = () => {
    setClipboardModalOpen(false);
    executeInternalClipboardPaste(false);
  };

  const handleSelectClipboardHistoryItem = (item: ClipboardPayload) => {
    setClipboard(item);
    if (item.kind === 'image') {
      internalClipTrackRef.current = {
        kind: 'snapshot',
        sysText: '\u200B',
        wroteSysClipboard: false,
        windowBlurredSinceCopy: false,
      };
    } else if (item.kind === 'annotation') {
      const items = item.annotations?.length ? item.annotations : item.annotation ? [item.annotation] : [];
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

  // Close right-click context menu on outside click or scroll
  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    window.addEventListener('mousedown', close);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('resize', close);
    };
  }, [contextMenu]);

  // Live modifier key tracking (Ctrl inverts text/vector snap, Shift inverts angle snap, Alt enables Column Select in Text Select)
  useEffect(() => {
    const syncModifiers = (e: KeyboardEvent) => {
      setCtrlPressed(e.ctrlKey);
      setShiftPressed(e.shiftKey);
      setAltPressed(e.altKey);
    };
    const clearModifiers = () => {
      setCtrlPressed(false);
      setShiftPressed(false);
      setAltPressed(false);
    };
    window.addEventListener('keydown', syncModifiers);
    window.addEventListener('keyup', syncModifiers);
    window.addEventListener('blur', clearModifiers);
    return () => {
      window.removeEventListener('keydown', syncModifiers);
      window.removeEventListener('keyup', syncModifiers);
      window.removeEventListener('blur', clearModifiers);
    };
  }, []);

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

  // Native Paste Listener (handles external images, external plain text -> typewriter preview, internal Ctrl+V / Ctrl+Shift+V)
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
        adjustSnapModalState.open ||
        presetModalOpen ||
        capListModalTool !== null ||
        savedTextModalOpen
      ) {
        return;
      }

      lastPasteKeyRef.current.handled = true;
      const wasShift =
        Date.now() - lastPasteKeyRef.current.ts < 350 ? lastPasteKeyRef.current.shift : false;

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

      const isExternalPlainText =
        plainText.length > 0 &&
        ((!hasInternalAnnot && !hasInternalSnapshot) ||
          !track ||
          (track.wroteSysClipboard && plainText !== track.sysText) ||
          (!track.wroteSysClipboard && track.windowBlurredSinceCopy && plainText !== track.sysText));

      if (isExternalPlainText) {
        e.preventDefault();
        armExternalPlainTextTypewriter(plainText);
        return;
      }

      if (executeInternalClipboardPaste(wasShift)) {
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
    fixScanModalOpen,
    ocrOptionsModalOpen,
    snapSettingsOpen,
    closeConfirmModalOpen,
    adjustSnapModalState.open,
    presetModalOpen,
    capListModalTool,
    savedTextModalOpen,
    clipboard,
    armExternalImageBlob,
    armExternalPlainTextTypewriter,
    executeInternalClipboardPaste,
  ]);

  // Global Escape key capture interception: prevent browser/host from exiting or closing on Esc
  useEffect(() => {
    const onCaptureEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
      }
    };
    window.addEventListener('keydown', onCaptureEscape, { capture: true });
    return () => window.removeEventListener('keydown', onCaptureEscape, { capture: true });
  }, []);

  useEffect(() => {
    hoveredAnnotRef.current = null;
    isHoveringPdfTextRef.current = false;
    lastHandTargetRef.current = null;
    activeZInspectRef.current = null;
    lockedInspectReturnRef.current = null;
    setIsInspectPeekActive(false);
  }, [activeDocTabId]);

  useEffect(() => {
    if (activeTool !== 'hand') {
      isHoveringPdfTextRef.current = false;
      return;
    }
    const onPointerMove = (e: PointerEvent) => {
      const el = e.target as HTMLElement | null;
      isHoveringPdfTextRef.current = Boolean(
        el?.closest('.pdf-text-layer span[data-text-span]')
      );
    };
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      isHoveringPdfTextRef.current = false;
    };
  }, [activeTool]);

  const copyEntireDocumentText = useCallback(async () => {
    const doc = pdfDocRef.current;
    if (!doc || numPages <= 0) return;

    const docTabKey = activeDocTabId || 'default';
    const pageTexts: string[] = [];

    for (let p = 1; p <= numPages; p++) {
      let pageData = getPageUniversalData(docTabKey, pdfDocRevision, p);
      if (!pageData) {
        try {
          const page = await doc.getPage(p);
          pageData = await buildPageUniversalData(page, p, docTabKey, pdfDocRevision);
          const win = virtualWindowRef.current;
          if (p < win.start || p > win.end) {
            try {
              page.cleanup();
            } catch {
              // ignore cleanup errors
            }
          }
        } catch {
          pageData = undefined;
        }
      }

      const dim = pageDimensions[p];
      const pageW = Math.max(1, pageData?.width || dim?.width || 612);
      const pageH = Math.max(1, pageData?.height || dim?.height || 792);
      const pageOcr = ocrBlocks.filter((b) => b.pageNumber === p);
      const includeTextAnnots = textSelectIncludeTextAnnots
        ? annotations.filter(
            (a) => a.pageNumber === p && (a.type === 'typewriter' || a.type === 'textbox')
          )
        : undefined;
      const atoms = collectColumnTextAtoms(
        pageData?.textItems,
        pageOcr,
        pageW,
        pageH,
        includeTextAnnots
      );
      const rows = extractRowsFromAtoms(atoms, `doc-p${p}`);
      const pageText = rows
        .map((r) => r.rawText)
        .filter((line) => line.length > 0)
        .join('\n');
      if (pageText.trim().length > 0) {
        pageTexts.push(pageText);
      }
    }

    const combined = pageTexts.join('\n\n').trim();
    if (!combined) {
      showToast('No extractable text found in document.');
      return;
    }

    internalClipTrackRef.current = null;
    pushClipboardItem({
      kind: 'text',
      text: combined,
      label: `Document Text (${numPages} pages)`,
      timestamp: Date.now(),
    });
    await writeCleanClipboardPayload(combined);
    showToast(
      `Copied entire document text (${pageTexts.length} of ${numPages} page${
        numPages === 1 ? '' : 's'
      }) to clipboard.`
    );
  }, [
    activeDocTabId,
    annotations,
    numPages,
    ocrBlocks,
    pageDimensions,
    pdfDocRevision,
    pushClipboardItem,
    showToast,
    textSelectIncludeTextAnnots,
  ]);

  const selectAllTextOnCurrentPage = useCallback(() => {
    if (selectedAnnotationIds.length > 0) {
      handleSelectAnnotations([]);
    }
    const wasColumnSelect = columnSelectMode !== 'none' || columnSelection !== null;
    if (wasColumnSelect) {
      setColumnSelection(null);
      setColumnSelectMode('none');
    }

    const doSelect = () => {
      const vp = viewportRef.current;
      const textLayerEl = vp?.querySelector(
        `[data-page-number="${currentPage}"] .pdf-text-layer`
      ) as HTMLElement | null;
      const hasTextSpans = Boolean(textLayerEl?.querySelector('[data-text-span]'));

      if (textLayerEl && hasTextSpans) {
        const sel = window.getSelection();
        if (sel) {
          const range = document.createRange();
          range.selectNodeContents(textLayerEl);
          sel.removeAllRanges();
          sel.addRange(range);
        }
        showToast(
          `Selected all text on Page ${currentPage}`,
          numPages > 1
            ? {
                label: 'Copy entire document text',
                onClick: () => {
                  void copyEntireDocumentText();
                },
              }
            : undefined
        );
      } else {
        showToast(
          `No selectable text on Page ${currentPage}`,
          numPages > 1
            ? {
                label: 'Copy entire document text',
                onClick: () => {
                  void copyEntireDocumentText();
                },
              }
            : undefined
        );
      }
    };

    if (wasColumnSelect) {
      requestAnimationFrame(doSelect);
    } else {
      doSelect();
    }
  }, [
    columnSelectMode,
    columnSelection,
    copyEntireDocumentText,
    currentPage,
    handleSelectAnnotations,
    numPages,
    selectedAnnotationIds.length,
    showToast,
  ]);

  const selectAllAnnotationsScoped = useCallback(
    (filterType: AnnotationType | null) => {
      window.getSelection()?.removeAllRanges();

      const PLURAL_LABELS: Record<AnnotationType, [string, string]> = {
        rect: ['rectangle', 'rectangles'],
        oval: ['oval', 'ovals'],
        cloud: ['cloud', 'clouds'],
        line: ['line', 'lines'],
        arrow: ['arrow', 'arrows'],
        distance: ['measurement', 'measurements'],
        textbox: ['text box', 'text boxes'],
        callout: ['callout', 'callouts'],
        typewriter: ['typewriter note', 'typewriter notes'],
        highlight: ['highlight', 'highlights'],
        'area-highlight': ['area highlight', 'area highlights'],
        'image-stamp': ['stamp', 'stamps'],
        signature: ['signature', 'signatures'],
        checkmark: ['checkmark', 'checkmarks'],
        'form-textfield': ['text field', 'text fields'],
        ink: ['ink stroke', 'ink strokes'],
      };

      const labelForCount = (count: number): string => {
        if (!filterType) {
          return `${count} annotation${count === 1 ? '' : 's'}`;
        }
        const [singular, plural] = PLURAL_LABELS[filterType] || ['annotation', 'annotations'];
        return `${count} ${count === 1 ? singular : plural}`;
      };
      const pluralName = filterType
        ? PLURAL_LABELS[filterType]?.[1] || 'annotations'
        : 'annotations';

      const docMatches = filterType
        ? annotations.filter((a) => a.type === filterType)
        : annotations;
      const pageMatches = docMatches.filter((a) => a.pageNumber === currentPage);
      const hasMoreInDoc = docMatches.length > pageMatches.length;

      handleSelectAnnotations(pageMatches.map((a) => a.id));

      const expandAction = hasMoreInDoc
        ? {
            label: `Select all ${docMatches.length} in document`,
            onClick: () => {
              window.getSelection()?.removeAllRanges();
              handleSelectAnnotations(docMatches.map((a) => a.id));
              showToast(`Selected all ${labelForCount(docMatches.length)} in document`);
            },
          }
        : undefined;

      if (pageMatches.length > 0) {
        showToast(
          `Selected ${labelForCount(pageMatches.length)} on Page ${currentPage}`,
          expandAction
        );
      } else if (docMatches.length > 0) {
        showToast(`No ${pluralName} on Page ${currentPage}`, expandAction);
      } else {
        showToast(`No ${pluralName} in document`);
      }
    },
    [annotations, currentPage, handleSelectAnnotations, showToast]
  );

  // Keyboard shortcuts (Find, Cut/Copy/Paste, Delete, Escape, Arrow Key Nudging)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();

        if (closeConfirmModalOpen) {
          if (!closeConfirmSaving) {
            setPendingCloseAction(null);
          }
          return;
        }
        if (formFieldPropsAnnotId) {
          setFormFieldPropsAnnotId(null);
          return;
        }
        if (adjustSnapModalState.open) {
          setAdjustSnapModalState((prev) => ({ ...prev, open: false }));
          return;
        }
        if (savedTextModalOpen) {
          setSavedTextModalOpen(false);
          return;
        }
        if (snapSettingsOpen) {
          setSnapSettingsOpen(false);
          setActiveDebugHighlight(null);
          return;
        }
        if (presetModalOpen) {
          setPresetModalOpen(false);
          return;
        }
        if (capListModalTool) {
          setCapListModalTool(null);
          return;
        }
        if (signatureStampsModalScope !== null) {
          setSignatureStampsModalScope(null);
          return;
        }
        if (rotateModalOpen) {
          setRotateModalOpen(false);
          return;
        }
        if (pageModalMode) {
          setPageModalMode(null);
          return;
        }
        if (clipboardModalOpen) {
          setClipboardModalOpen(false);
          return;
        }
        if (fixScanModalOpen) {
          setFixScanModalOpen(false);
          return;
        }
        if (ocrOptionsModalOpen) {
          setOcrOptionsModalOpen(false);
          return;
        }
        if (printModalOpen) {
          if (isRenderingExactPrint) {
            printAbortControllerRef.current?.abort();
          } else {
            setPrintModalOpen(false);
          }
          return;
        }

        const activeEl = document.activeElement as HTMLElement | null;
        if (
          activeEl &&
          (activeEl.tagName === 'INPUT' ||
            activeEl.tagName === 'TEXTAREA' ||
            activeEl.tagName === 'SELECT' ||
            activeEl.isContentEditable)
        ) {
          activeEl.blur();
        }

        setContextMenu(null);
        setSearchOpen(false);
        if (columnSelection !== null || columnSelectMode !== 'none') {
          setColumnSelection(null);
          setColumnSelectMode('none');
          return;
        } else if (pendingCursorPaste) {
          setPendingCursorPaste(null);
        } else if (savedTextWidget.open && !savedTextModalOpen) {
          if (pendingTypewriterText || selectedSavedChunk) {
            handleClearSavedText();
            setSavedTextSelectionResetNonce((n) => n + 1);
            setActiveTool('typewriter');
            setLastCreationTool('typewriter');
          } else {
            handleCloseSavedTextWidget();
          }
        } else if (selectedAnnotationIds.length > 0) {
          handleSelectAnnotations([]);
        } else if (lockedTool !== null || activeTool !== 'hand') {
          setPendingTypewriterText(null);
          setLockedTool(null);
          setActiveTool('hand');
          setActiveTab('home');
        }
        return;
      }

      const targetEl = e.target as HTMLElement | null;
      const activeEl = document.activeElement as HTMLElement | null;
      const tag = targetEl?.tagName;
      const isTextEditableElement = (el: HTMLElement | null): boolean => {
        if (!el) return false;
        if (el.isContentEditable) return true;
        const t = el.tagName;
        if (t === 'TEXTAREA' || t === 'SELECT') return true;
        if (t === 'INPUT') {
          const inputType = (el as HTMLInputElement).type?.toLowerCase();
          return !['checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'file', 'color'].includes(
            inputType
          );
        }
        return false;
      };

      const isMod = (e.metaKey || e.ctrlKey) && !e.altKey;
      const lowerKey = e.key.toLowerCase();
      const hasBlockingModal =
        rotateModalOpen ||
        pageModalMode !== null ||
        signatureStampsModalScope !== null ||
        clipboardModalOpen ||
        fixScanModalOpen ||
        ocrOptionsModalOpen ||
        snapSettingsOpen ||
        closeConfirmModalOpen ||
        adjustSnapModalState.open ||
        presetModalOpen ||
        capListModalTool !== null ||
        savedTextModalOpen ||
        Boolean(formFieldPropsAnnotId) ||
        Boolean(passwordPromptState) ||
        Boolean(exportDiagnostic) ||
        Boolean(exportSanitizationNotice) ||
        printModalOpen ||
        insertionModalOpen;

      if (isMod && lowerKey === 'p' && !e.shiftKey) {
        if (printModalOpen) {
          e.preventDefault();
          return;
        }
        if (hasBlockingModal || !pdfDoc || !pdfBytes || !activeDocTabId || isBusy || Boolean(deskewJobsByTab[activeDocTabId])) {
          return;
        }
        e.preventDefault();
        void quickActionsRef.current.handlePrintPdf();
        return;
      }

      if (isMod && lowerKey === 'o' && !e.shiftKey) {
        if (getDesktopBridge()?.openFileDialog && !hasBlockingModal && !isBusy) {
          e.preventDefault();
          void quickActionsRef.current.handleTriggerOpenFile();
          return;
        }
      }

      if (isMod && lowerKey === 's') {
        if (hasBlockingModal || !pdfBytes || !activeDocTabId || isBusy || Boolean(deskewJobsByTab[activeDocTabId])) {
          return;
        }
        e.preventDefault();
        if (e.shiftKey) {
          void quickActionsRef.current.handleSaveAsPdf();
        } else {
          void quickActionsRef.current.handleSavePdf();
        }
        return;
      }

      if (isMod && lowerKey === 'f') {
        if (hasBlockingModal || !pdfDoc) {
          return;
        }
        e.preventDefault();
        setSearchOpen(true);
        setSearchFocusNonce((n) => n + 1);
        return;
      }

      if (isMod && (lowerKey === 'z' || (lowerKey === 'y' && !e.shiftKey))) {
        if (isTextEditableElement(targetEl) || isTextEditableElement(activeEl)) {
          return;
        }
        if (
          isBusy ||
          hasBlockingModal ||
          !pdfBytes ||
          Boolean(activeDocTabId && deskewJobsByTab[activeDocTabId])
        ) {
          return;
        }
        e.preventDefault();
        if (lowerKey === 'y' || e.shiftKey) {
          handleRedo();
        } else {
          handleUndo();
        }
        return;
      }

      if (
        e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.shiftKey &&
        (e.key === 'ArrowLeft' || e.key === 'ArrowRight')
      ) {
        const isEditableNavFocus = (el: HTMLElement | null): boolean => {
          if (!el) return false;
          if (el.isContentEditable) return true;
          if (el.closest('[contenteditable="true"]')) return true;
          const t = el.tagName;
          return t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT';
        };
        if (isEditableNavFocus(targetEl) || isEditableNavFocus(activeEl)) {
          return;
        }
        if (hasBlockingModal || !pdfDocRef.current) {
          return;
        }
        e.preventDefault();
        if (e.key === 'ArrowLeft') {
          handlePreviousView();
        } else {
          handleNextView();
        }
        return;
      }

      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        targetEl?.isContentEditable ||
        Boolean(targetEl?.closest('[contenteditable="true"]')) ||
        isTextEditableElement(activeEl) ||
        Boolean(activeEl?.closest('[contenteditable="true"]'))
      ) {
        return;
      }

      if (isMod && lowerKey === 'a' && !e.shiftKey) {
        if (hasBlockingModal || !pdfDoc) {
          return;
        }
        e.preventDefault();

        const CREATION_TOOL_TO_ANNOT_TYPE: Partial<Record<ToolId, AnnotationType>> = {
          rect: 'rect',
          oval: 'oval',
          cloud: 'cloud',
          line: 'line',
          arrow: 'arrow',
          distance: 'distance',
          textbox: 'textbox',
          callout: 'callout',
          typewriter: 'typewriter',
          highlight: 'highlight',
          'area-highlight': 'area-highlight',
          stamp: 'image-stamp',
          signature: 'signature',
          checkmark: 'checkmark',
          'form-textfield': 'form-textfield',
        };

        const mappedType = CREATION_TOOL_TO_ANNOT_TYPE[activeTool];
        if (mappedType) {
          selectAllAnnotationsScoped(mappedType);
          return;
        }
        if (activeTool === 'annot-select') {
          selectAllAnnotationsScoped(null);
          return;
        }
        if (activeTool === 'text-select') {
          selectAllTextOnCurrentPage();
          return;
        }
        if (activeTool === 'hand') {
          if (hoveredAnnotRef.current?.annotId) {
            selectAllAnnotationsScoped(null);
            return;
          }
          if (isHoveringPdfTextRef.current) {
            selectAllTextOnCurrentPage();
            return;
          }
          const pageHasAnnotations = annotations.some((a) => a.pageNumber === currentPage);
          const resolvedTarget: 'annotation' | 'text' =
            lastHandTargetRef.current ?? (pageHasAnnotations ? 'annotation' : 'text');
          if (resolvedTarget === 'text') {
            selectAllTextOnCurrentPage();
          } else {
            selectAllAnnotationsScoped(null);
          }
          return;
        }
        return;
      }

      if (isMod && lowerKey === 'c' && !e.shiftKey) {
        if (columnSelection && columnSelection.columns.length > 0) {
          e.preventDefault();
          const grid = buildAlignedColumnGrid(columnSelection);
          void copyColumnSelectionToClipboard(grid, 'plain').then((res) => {
            if (res.ok) {
              showToast(
                `Copied for Excel (${res.rowCount} ${res.rowCount === 1 ? 'row' : 'rows'}${
                  res.colCount > 1 ? ` × ${res.colCount} cols` : ''
                })`
              );
            } else {
              showToast('Unable to copy to clipboard.');
            }
          });
          return;
        }
        if (selectedAnnotations.length === 0) {
          const normalizedSel = extractNormalizedTextLayerSelection(window.getSelection());
          if (normalizedSel !== null && normalizedSel.trim().length > 0) {
            // Allow browser native 'copy' event to fire synchronously so clipboardData
            // receives both normalized text/plain and clean unstyled text/html.
            return;
          }
        }
        const handled = performCopyOrCut(false);
        if (handled) {
          e.preventDefault();
        }
      } else if (isMod && lowerKey === 'x' && !e.shiftKey) {
        const handled = performCopyOrCut(true);
        if (handled) {
          e.preventDefault();
        }
      } else if (isMod && lowerKey === 'v') {
        const shiftAtPress = e.shiftKey;
        lastPasteKeyRef.current = {
          shift: shiftAtPress,
          ts: Date.now(),
          handled: false,
        };
        // Allow native 'paste' event to fire first so e.clipboardData carries external text/images;
        // if browser suppresses native paste on non-editable document, fall back to internal clipboard.
        window.setTimeout(() => {
          if (!lastPasteKeyRef.current.handled) {
            lastPasteKeyRef.current.handled = true;
            executeInternalClipboardPaste(shiftAtPress);
          }
        }, 45);
      } else if (
        (e.key === 'Delete' || e.key === 'Backspace') &&
        selectedAnnotationIds.length > 0
      ) {
        e.preventDefault();
        handleDeleteAnnotations(selectedAnnotationIds);
        if (lockedTool === null) setActiveTab('home');
        setContextMenu(null);
      } else if (
        selectedAnnotationIds.length > 0 &&
        (e.key === 'ArrowUp' ||
          e.key === 'ArrowDown' ||
          e.key === 'ArrowLeft' ||
          e.key === 'ArrowRight')
      ) {
        e.preventDefault();
        const stepPt = e.shiftKey ? nudgeStepPt * 5 : nudgeStepPt;
        const dirX = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
        const dirY = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
        const idSet = new Set(selectedAnnotationIds);

        const updater = (prev: PdfAnnotation[]) =>
          prev.map((a) => {
            if (!idSet.has(a.id)) return a;
            const dim = pageDimensions[a.pageNumber] || { width: 612, height: 792 };
            const rawDx = a.horizontalCenterLocked ? 0 : dirX * (stepPt / dim.width);
            const rawDy = dirY * (stepPt / dim.height);

            const minX =
              a.type === 'line' || a.type === 'arrow' || a.type === 'distance'
                ? Math.min(a.x, a.x2 ?? a.x)
                : a.type === 'callout' && a.pointerX !== undefined
                ? Math.min(a.x, a.pointerX)
                : a.x;
            const maxX =
              a.type === 'line' || a.type === 'arrow' || a.type === 'distance'
                ? Math.max(a.x, a.x2 ?? a.x)
                : a.type === 'callout' && a.pointerX !== undefined
                ? Math.max(a.x + a.width, a.pointerX)
                : a.x + a.width;
            const minY =
              a.type === 'line' || a.type === 'arrow' || a.type === 'distance'
                ? Math.min(a.y, a.y2 ?? a.y)
                : a.type === 'callout' && a.pointerY !== undefined
                ? Math.min(a.y, a.pointerY)
                : a.y;
            const maxY =
              a.type === 'line' || a.type === 'arrow' || a.type === 'distance'
                ? Math.max(a.y, a.y2 ?? a.y)
                : a.type === 'callout' && a.pointerY !== undefined
                ? Math.max(a.y + a.height, a.pointerY)
                : a.y + a.height;

            const dx = Math.max(-minX, Math.min(1 - maxX, rawDx));
            const dy = Math.max(-minY, Math.min(1 - maxY, rawDy));

            return {
              ...a,
              x: a.x + dx,
              y: a.y + dy,
              rects: a.rects
                ? a.rects.map((r) => ({ ...r, x: r.x + dx, y: r.y + dy }))
                : undefined,
              x2: a.x2 !== undefined ? a.x2 + dx : undefined,
              y2: a.y2 !== undefined ? a.y2 + dy : undefined,
              pointerX: a.pointerX !== undefined ? a.pointerX + dx : undefined,
              pointerY: a.pointerY !== undefined ? a.pointerY + dy : undefined,
            };
          });

        if (e.repeat) {
          setAnnotations(updater);
        } else {
          commitAnnotationsEdit(updater);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    selectedAnnotationIds,
    pendingCursorPaste,
    lockedTool,
    activeTool,
    nudgeStepPt,
    pageDimensions,
    performCopyOrCut,
    executeInternalClipboardPaste,
    handleDeleteAnnotations,
    handleSelectAnnotations,
    savedTextWidget.open,
    savedTextModalOpen,
    pendingTypewriterText,
    selectedSavedChunk,
    handleClearSavedText,
    handleCloseSavedTextWidget,
    formFieldPropsAnnotId,
    adjustSnapModalState.open,
    snapSettingsOpen,
    closeConfirmModalOpen,
    closeConfirmSaving,
    presetModalOpen,
    capListModalTool,
    signatureStampsModalScope,
    rotateModalOpen,
    pageModalMode,
    clipboardModalOpen,
    fixScanModalOpen,
    ocrOptionsModalOpen,
    passwordPromptState,
    exportDiagnostic,
    exportSanitizationNotice,
    printModalOpen,
    isRenderingExactPrint,
    insertionModalOpen,
    isBusy,
    activeDocTabId,
    deskewJobsByTab,
    pdfBytes,
    pdfDoc,
    handleUndo,
    handleRedo,
    handlePreviousView,
    handleNextView,
    commitAnnotationsEdit,
    setAnnotations,
    columnSelection,
    columnSelectMode,
    showToast,
    annotations,
    currentPage,
    selectAllAnnotationsScoped,
    selectAllTextOnCurrentPage,
    numPages,
    pdfDocRevision,
  ]);

  // Spring-Loaded Z Inspect Zoom across all tools (Tap <250ms to lock/toggle; Hold >=250ms to peek & restore exact view)
  useEffect(() => {
    const hasBlockingModalNow =
      rotateModalOpen ||
      pageModalMode !== null ||
      signatureStampsModalScope !== null ||
      clipboardModalOpen ||
      fixScanModalOpen ||
      ocrOptionsModalOpen ||
      snapSettingsOpen ||
      closeConfirmModalOpen ||
      adjustSnapModalState.open ||
      presetModalOpen ||
      capListModalTool !== null ||
      savedTextModalOpen ||
      Boolean(formFieldPropsAnnotId) ||
      Boolean(passwordPromptState) ||
      Boolean(exportDiagnostic) ||
      Boolean(exportSanitizationNotice) ||
      printModalOpen ||
      insertionModalOpen;

    const releaseZInspect = (forceRestore: boolean) => {
      const saved = activeZInspectRef.current;
      if (!saved) return;
      const heldMs = performance.now() - saved.startedAt;
      activeZInspectRef.current = null;
      setIsInspectPeekActive(false);

      if (forceRestore || heldMs >= 250) {
        pendingZoomAnchorRef.current = null;
        if (scrollRafRef.current !== null) {
          cancelAnimationFrame(scrollRafRef.current);
          scrollRafRef.current = null;
        }
        pendingScrollRestoreRef.current = {
          tabId: activeDocTabIdRef.current || '',
          scrollLeft: saved.prevScrollLeft,
          scrollTop: saved.prevScrollTop,
          prevPage: saved.prevPage,
        };
        isWheelZoomRef.current = false;
        scaleRef.current = saved.prevScale;
        setFitMode(saved.prevFitMode);
        setZoomMode(saved.prevZoomMode);
        setScale(saved.prevScale);
        setRenderScale(saved.prevScale);
      }
      if (!forceRestore) {
        focusViewport();
      }
    };

    const onKeyDownZInspect = (e: KeyboardEvent) => {
      if (
        e.key.toLowerCase() !== 'z' ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.shiftKey
      ) {
        return;
      }
      if (e.repeat) return;
      if (numPages <= 0 || hasBlockingModalNow) return;

      const targetEl = e.target as HTMLElement | null;
      const activeEl = document.activeElement as HTMLElement | null;
      const isEditable = (el: HTMLElement | null): boolean => {
        if (!el) return false;
        if (el.isContentEditable || Boolean(el.closest('[contenteditable="true"]'))) return true;
        const t = el.tagName;
        return t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT';
      };
      if (isEditable(targetEl) || isEditable(activeEl)) return;

      e.preventDefault();

      if (Math.abs(scaleRef.current - inspectScale) <= 0.01) {
        activeZInspectRef.current = null;
        setIsInspectPeekActive(false);
        const saved = lockedInspectReturnRef.current;
        const returnFitMode: FitMode = saved ? saved.prevFitMode : 'fit-width';
        const returnZoomMode: ZoomMode = saved ? saved.prevZoomMode : 'fit-width';
        const minManual = getMinManualScale();
        const returnScale =
          saved && saved.prevScale > 0
            ? Number(Math.max(minManual, Math.min(32.0, saved.prevScale)).toFixed(3))
            : minManual;
        captureViewportCenterZoomAnchor(returnScale, true);
        isWheelZoomRef.current = false;
        scaleRef.current = returnScale;
        setFitMode(returnFitMode);
        setZoomMode(returnZoomMode);
        setScale(returnScale);
        setRenderScale(returnScale);
        focusViewport();
        return;
      }

      const vp = viewportRef.current;
      activeZInspectRef.current = {
        startedAt: performance.now(),
        prevScale: scaleRef.current,
        prevFitMode: fitMode,
        prevZoomMode: zoomMode,
        prevScrollLeft: globalPanXRef.current,
        prevScrollTop: vp ? vp.scrollTop : 0,
        prevPage: currentPageRef.current,
      };
      lockedInspectReturnRef.current = {
        prevScale: scaleRef.current,
        prevFitMode: fitMode,
        prevZoomMode: zoomMode,
      };
      setIsInspectPeekActive(true);
      if (mouseInViewportRef.current) {
        captureCursorOrCenterZoomAnchor(inspectScale, true);
      } else {
        captureViewportCenterZoomAnchor(inspectScale, true);
      }
      isWheelZoomRef.current = false;
      scaleRef.current = inspectScale;
      setFitMode('custom');
      setZoomMode('custom');
      setScale(inspectScale);
      setRenderScale(inspectScale);
      focusViewport();
    };

    const onKeyUpZInspect = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === 'z' && activeZInspectRef.current !== null) {
        releaseZInspect(false);
      }
    };

    const onWindowBlurZInspect = () => {
      if (activeZInspectRef.current !== null) {
        releaseZInspect(true);
      }
    };

    const onVisibilityChangeZInspect = () => {
      if (activeZInspectRef.current !== null) {
        releaseZInspect(true);
      }
    };

    window.addEventListener('keydown', onKeyDownZInspect);
    window.addEventListener('keyup', onKeyUpZInspect);
    window.addEventListener('blur', onWindowBlurZInspect);
    document.addEventListener('visibilitychange', onVisibilityChangeZInspect);
    return () => {
      window.removeEventListener('keydown', onKeyDownZInspect);
      window.removeEventListener('keyup', onKeyUpZInspect);
      window.removeEventListener('blur', onWindowBlurZInspect);
      document.removeEventListener('visibilitychange', onVisibilityChangeZInspect);
    };
  }, [
    inspectScale,
    fitMode,
    zoomMode,
    numPages,
    rotateModalOpen,
    pageModalMode,
    signatureStampsModalScope,
    clipboardModalOpen,
    fixScanModalOpen,
    ocrOptionsModalOpen,
    snapSettingsOpen,
    closeConfirmModalOpen,
    adjustSnapModalState.open,
    presetModalOpen,
    capListModalTool,
    savedTextModalOpen,
    formFieldPropsAnnotId,
    passwordPromptState,
    exportDiagnostic,
    exportSanitizationNotice,
    printModalOpen,
    insertionModalOpen,
    getMinManualScale,
    captureViewportCenterZoomAnchor,
    captureCursorOrCenterZoomAnchor,
    focusViewport,
  ]);

  // Mouse Back (button 3) & Forward (button 4) side-button shortcuts for Previous/Next View
  useEffect(() => {
    const hasBlockingModalNow =
      rotateModalOpen ||
      pageModalMode !== null ||
      signatureStampsModalScope !== null ||
      clipboardModalOpen ||
      fixScanModalOpen ||
      ocrOptionsModalOpen ||
      snapSettingsOpen ||
      adjustSnapModalState.open ||
      presetModalOpen ||
      capListModalTool !== null ||
      savedTextModalOpen ||
      Boolean(formFieldPropsAnnotId) ||
      Boolean(passwordPromptState) ||
      Boolean(exportDiagnostic) ||
      Boolean(exportSanitizationNotice) ||
      printModalOpen ||
      insertionModalOpen;

    const canHandleMouseNav = (button: number): boolean => {
      if (hasBlockingModalNow || !pdfDocRef.current) return false;
      const tabId = activeDocTabIdRef.current;
      if (!tabId) return false;
      const bucket = viewHistoryByTabRef.current[tabId];
      if (!bucket) return false;
      if (button === 3) return bucket.index > 0;
      if (button === 4) return bucket.index >= 0 && bucket.index < bucket.entries.length - 1;
      return false;
    };

    const handlePointerDown = (e: PointerEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      if (!canHandleMouseNav(e.button)) return;
      e.preventDefault();
      mouseNavHandledRef.current = { button: e.button, ts: Date.now() };
      if (e.button === 3) {
        handlePreviousView();
      } else {
        handleNextView();
      }
    };

    const handleMouseUp = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      const prev = mouseNavHandledRef.current;
      if (prev && prev.button === e.button && Date.now() - prev.ts < 1500) {
        e.preventDefault();
        mouseNavHandledRef.current = null;
        return;
      }
      if (!canHandleMouseNav(e.button)) return;
      e.preventDefault();
      if (e.button === 3) {
        handlePreviousView();
      } else {
        handleNextView();
      }
    };

    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [
    rotateModalOpen,
    pageModalMode,
    signatureStampsModalScope,
    clipboardModalOpen,
    fixScanModalOpen,
    ocrOptionsModalOpen,
    snapSettingsOpen,
    adjustSnapModalState.open,
    presetModalOpen,
    capListModalTool,
    savedTextModalOpen,
    formFieldPropsAnnotId,
    passwordPromptState,
    exportDiagnostic,
    exportSanitizationNotice,
    printModalOpen,
    insertionModalOpen,
    handlePreviousView,
    handleNextView,
  ]);

  // --- Page Queue Mode: derived state, gap-free auto-add, hotkeys, and batch operations ---
  const pageQueueModeActive = Boolean(
    activeDocTabId && pdfBytes && tabUiByTabId[activeDocTabId]?.pageQueueOpen
  );

  const activePageQueue = useMemo(() => {
    if (pageQueues.length === 0) return null;
    if (activePageQueueId) {
      const found = pageQueues.find((q) => q.id === activePageQueueId);
      if (found) return found;
    }
    return pageQueues[0];
  }, [pageQueues, activePageQueueId]);

  const activeQueuePageSet = useMemo(
    () => new Set(activePageQueue?.pages || []),
    [activePageQueue]
  );

  const otherQueueNamesByPage = useMemo(() => {
    const map = new Map<number, string[]>();
    if (!pageQueueModeActive || pageQueues.length <= 1) return map;
    for (const q of pageQueues) {
      if (activePageQueue && q.id === activePageQueue.id) continue;
      for (const p of q.pages) {
        const list = map.get(p);
        if (list) list.push(q.name);
        else map.set(p, [q.name]);
      }
    }
    return map;
  }, [pageQueueModeActive, pageQueues, activePageQueue]);

  const searchMatchingPages = useMemo(() => {
    if (!searchOpen || searchMatches.length === 0) return [];
    return normalizeQueuePages(
      searchMatches.map((m) => m.pageNumber),
      numPages > 0 ? numPages : undefined
    );
  }, [searchOpen, searchMatches, numPages]);

  const lastQueueShiftAnchorRef = useRef<number | null>(null);

  const computeAutoAddPages = useCallback(
    (
      session: { basePages: number[]; anchorPage: number; excludedPages: Set<number> },
      targetPage: number,
      maxPages: number
    ): number[] => {
      const safeMax = Math.max(1, Math.floor(maxPages));
      const anchor = Math.max(1, Math.min(safeMax, Math.floor(session.anchorPage)));
      const target = Math.max(1, Math.min(safeMax, Math.floor(targetPage)));
      const minP = Math.min(anchor, target);
      const maxP = Math.max(anchor, target);
      const combined: number[] = [...session.basePages];
      for (let p = minP; p <= maxP; p++) {
        combined.push(p);
      }
      const filtered =
        session.excludedPages.size > 0
          ? combined.filter((p) => !session.excludedPages.has(p))
          : combined;
      return normalizeQueuePages(filtered, safeMax);
    },
    []
  );

  const arePageListsEqual = (a: number[], b: number[]): boolean => {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  };

  const handleTogglePageQueueMode = useCallback(() => {
    if (!activeDocTabId || !pdfBytes || numPages === 0) return;
    const nextVal = !Boolean(tabUiByTabId[activeDocTabId]?.pageQueueOpen);
    if (!nextVal) {
      resetAutoAddSession();
    } else if (!activePageQueueId && pageQueues.length > 0) {
      setActivePageQueueId(pageQueues[0].id);
    }
    setTabUiFieldForTab(activeDocTabId, 'pageQueueOpen', nextVal);
  }, [
    activeDocTabId,
    pdfBytes,
    numPages,
    tabUiByTabId,
    activePageQueueId,
    pageQueues,
    resetAutoAddSession,
    setTabUiFieldForTab,
  ]);

  const handleClosePageQueueMode = useCallback(() => {
    if (!activeDocTabId) return;
    resetAutoAddSession();
    setTabUiFieldForTab(activeDocTabId, 'pageQueueOpen', false);
  }, [activeDocTabId, resetAutoAddSession, setTabUiFieldForTab]);

  const handleSelectPageQueue = useCallback(
    (queueId: string) => {
      setActivePageQueueId(queueId);
      resetAutoAddSession();
      setLastQueuedPage(null);
      lastQueueShiftAnchorRef.current = null;
    },
    [resetAutoAddSession]
  );

  const handleCreatePageQueue = useCallback(
    (rawName: string) => {
      const trimmed = rawName.trim();
      if (!trimmed) return;
      const now = Date.now();
      const nextQueue: PageQueue = {
        id: `pq-${now}-${Math.random().toString(36).slice(2, 7)}`,
        name: trimmed,
        pages: [],
        createdAt: now,
        updatedAt: now,
      };
      setPageQueues((prev) => [...prev, nextQueue]);
      setActivePageQueueId(nextQueue.id);
      resetAutoAddSession();
      setLastQueuedPage(null);
      lastQueueShiftAnchorRef.current = null;
    },
    [resetAutoAddSession]
  );

  const handleCreateQueueWithPages = useCallback(
    (rawName: string, pages: number[]): string | null => {
      const trimmed = rawName.trim();
      if (!trimmed) return null;
      const cleanPages = normalizeQueuePages(pages, numPages > 0 ? numPages : undefined);
      const now = Date.now();
      const nextQueue: PageQueue = {
        id: `pq-${now}-${Math.random().toString(36).slice(2, 7)}`,
        name: trimmed,
        pages: cleanPages,
        createdAt: now,
        updatedAt: now,
      };
      setPageQueues((prev) => [...prev, nextQueue]);
      setActivePageQueueId(nextQueue.id);
      resetAutoAddSession();
      setLastQueuedPage(cleanPages.length > 0 ? cleanPages[cleanPages.length - 1] : null);
      lastQueueShiftAnchorRef.current =
        cleanPages.length > 0 ? cleanPages[cleanPages.length - 1] : null;
      return nextQueue.id;
    },
    [numPages, resetAutoAddSession]
  );

  const handleSetQueuePages = useCallback(
    (queueId: string, pages: number[]) => {
      const cleanPages = normalizeQueuePages(pages, numPages > 0 ? numPages : undefined);
      const now = Date.now();
      if (activePageQueue?.id === queueId && autoAddOnScroll) {
        resetAutoAddSession();
      }
      setPageQueues((prev) =>
        prev.map((q) => {
          if (q.id !== queueId) return q;
          if (arePageListsEqual(q.pages, cleanPages)) return q;
          return { ...q, pages: cleanPages, updatedAt: now };
        })
      );
      if (activePageQueue?.id === queueId) {
        const lastP = cleanPages.length > 0 ? cleanPages[cleanPages.length - 1] : null;
        setLastQueuedPage(lastP);
        lastQueueShiftAnchorRef.current = lastP;
      }
    },
    [numPages, activePageQueue?.id, autoAddOnScroll, resetAutoAddSession]
  );

  const handleDeletePrintHistoryEntry = useCallback((entryId: string) => {
    setPrintHistory((prev) => {
      const next = prev.filter((item) => item.id !== entryId);
      printHistoryRef.current = next;
      return next;
    });
  }, []);

  const handleClearPrintHistory = useCallback(() => {
    printHistoryRef.current = [];
    setPrintHistory([]);
  }, []);

  const handleRenamePageQueue = useCallback((queueId: string, nextName: string) => {
    const trimmed = nextName.trim();
    if (!trimmed) return;
    const now = Date.now();
    setPageQueues((prev) =>
      prev.map((q) => (q.id === queueId ? { ...q, name: trimmed, updatedAt: now } : q))
    );
  }, []);

  const handleDeletePageQueue = useCallback(
    (queueId: string) => {
      const target = pageQueues.find((q) => q.id === queueId);
      if (!target) return;
      const remaining = pageQueues.filter((q) => q.id !== queueId);
      setPageQueues(remaining);
      if (activePageQueue?.id === queueId) {
        setActivePageQueueId(remaining[0]?.id ?? null);
        resetAutoAddSession();
        setLastQueuedPage(null);
        lastQueueShiftAnchorRef.current = null;
      }
      showToast(`Deleted queue "${target.name}".`);
    },
    [pageQueues, activePageQueue, showToast, resetAutoAddSession]
  );

  const handleAddQueuePages = useCallback(
    (pagesToAdd: number[]) => {
      if (!activePageQueue || pagesToAdd.length === 0) return;
      const maxP = numPages > 0 ? numPages : undefined;
      const cleanAdd = normalizeQueuePages(pagesToAdd, maxP);
      if (cleanAdd.length === 0) return;
      const targetId = activePageQueue.id;
      const now = Date.now();

      const session = autoAddOnScroll ? autoAddSessionRef.current : null;
      if (session && numPages > 0) {
        for (const p of cleanAdd) {
          session.excludedPages.delete(p);
        }
        session.basePages = normalizeQueuePages([...session.basePages, ...cleanAdd], numPages);
        const nextPages = computeAutoAddPages(session, currentPageRef.current, numPages);
        setPageQueues((prev) =>
          prev.map((q) => {
            if (q.id !== targetId) return q;
            if (arePageListsEqual(q.pages, nextPages)) return q;
            return { ...q, pages: nextPages, updatedAt: now };
          })
        );
        const addSet = new Set(cleanAdd);
        setLastAutoAddSkippedPage((prev) => (prev !== null && addSet.has(prev) ? null : prev));
      } else {
        setPageQueues((prev) =>
          prev.map((q) => {
            if (q.id !== targetId) return q;
            const merged = normalizeQueuePages([...q.pages, ...cleanAdd], maxP);
            if (arePageListsEqual(q.pages, merged)) return q;
            return { ...q, pages: merged, updatedAt: now };
          })
        );
      }

      const lastAdded = cleanAdd[cleanAdd.length - 1];
      setLastQueuedPage(lastAdded);
      lastQueueShiftAnchorRef.current = lastAdded;
    },
    [activePageQueue, numPages, autoAddOnScroll, computeAutoAddPages]
  );

  const handleToggleQueuePage = useCallback(
    (pageNum: number, shiftKey = false) => {
      if (!activePageQueue || numPages <= 0) return;
      const clamped = Math.max(1, Math.min(numPages, Math.floor(pageNum)));
      const targetId = activePageQueue.id;
      const now = Date.now();
      const session = autoAddOnScroll ? autoAddSessionRef.current : null;

      if (shiftKey && lastQueueShiftAnchorRef.current !== null) {
        const anchor = Math.max(1, Math.min(numPages, lastQueueShiftAnchorRef.current));
        const minP = Math.min(anchor, clamped);
        const maxP = Math.max(anchor, clamped);
        const rangePages: number[] = [];
        for (let p = minP; p <= maxP; p++) rangePages.push(p);
        const rangeSet = new Set(rangePages);
        const clickedAlreadyIn = activePageQueue.pages.includes(clamped);

        if (session) {
          const cur = Math.max(1, Math.min(numPages, currentPageRef.current));
          const activeMin = Math.min(session.anchorPage, cur);
          const activeMax = Math.max(session.anchorPage, cur);
          if (clickedAlreadyIn) {
            for (const p of rangePages) {
              session.excludedPages.add(p);
            }
            setLastAutoAddSkippedPage(clamped);
          } else {
            const extraBase: number[] = [];
            for (const p of rangePages) {
              session.excludedPages.delete(p);
              if (p < activeMin || p > activeMax) {
                extraBase.push(p);
              }
            }
            if (extraBase.length > 0) {
              session.basePages = normalizeQueuePages([...session.basePages, ...extraBase], numPages);
            }
            setLastAutoAddSkippedPage((prev) =>
              prev !== null && rangeSet.has(prev) ? null : prev
            );
          }
          const nextPages = computeAutoAddPages(session, cur, numPages);
          setPageQueues((prev) =>
            prev.map((q) => {
              if (q.id !== targetId) return q;
              if (arePageListsEqual(q.pages, nextPages)) return q;
              return { ...q, pages: nextPages, updatedAt: now };
            })
          );
        } else {
          setPageQueues((prev) =>
            prev.map((q) => {
              if (q.id !== targetId) return q;
              const nextPages = clickedAlreadyIn
                ? q.pages.filter((p) => !rangeSet.has(p))
                : normalizeQueuePages([...q.pages, ...rangePages], numPages);
              return { ...q, pages: nextPages, updatedAt: now };
            })
          );
        }
        lastQueueShiftAnchorRef.current = clamped;
        if (!clickedAlreadyIn) {
          setLastQueuedPage(clamped);
        }
        return;
      }

      const alreadyIn = activePageQueue.pages.includes(clamped);
      if (session) {
        const cur = Math.max(1, Math.min(numPages, currentPageRef.current));
        const activeMin = Math.min(session.anchorPage, cur);
        const activeMax = Math.max(session.anchorPage, cur);
        if (alreadyIn) {
          session.excludedPages.add(clamped);
          setLastAutoAddSkippedPage(clamped);
        } else {
          session.excludedPages.delete(clamped);
          if (clamped < activeMin || clamped > activeMax) {
            session.basePages = normalizeQueuePages([...session.basePages, clamped], numPages);
          }
          setLastAutoAddSkippedPage((prev) => (prev === clamped ? null : prev));
        }
        const nextPages = computeAutoAddPages(session, cur, numPages);
        setPageQueues((prev) =>
          prev.map((q) => {
            if (q.id !== targetId) return q;
            if (arePageListsEqual(q.pages, nextPages)) return q;
            return { ...q, pages: nextPages, updatedAt: now };
          })
        );
      } else {
        setPageQueues((prev) =>
          prev.map((q) => {
            if (q.id !== targetId) return q;
            const nextPages = alreadyIn
              ? q.pages.filter((p) => p !== clamped)
              : normalizeQueuePages([...q.pages, clamped], numPages);
            return { ...q, pages: nextPages, updatedAt: now };
          })
        );
      }
      lastQueueShiftAnchorRef.current = clamped;
      if (!alreadyIn) {
        setLastQueuedPage(clamped);
      }
    },
    [activePageQueue, numPages, autoAddOnScroll, computeAutoAddPages]
  );

  const handleTogglePageInQueue = useCallback(
    (pageNum: number, queueId?: string) => {
      if (numPages <= 0) return;
      const clamped = Math.max(1, Math.min(numPages, Math.floor(pageNum)));
      const now = Date.now();

      if (pageQueues.length === 0) {
        const nextQueue: PageQueue = {
          id: `pq-${now}-${Math.random().toString(36).slice(2, 7)}`,
          name: 'Print Queue',
          pages: [clamped],
          createdAt: now,
          updatedAt: now,
        };
        setPageQueues([nextQueue]);
        setActivePageQueueId(nextQueue.id);
        setLastQueuedPage(clamped);
        lastQueueShiftAnchorRef.current = clamped;
        showToast(`Added Page ${clamped} to "${nextQueue.name}".`);
        return;
      }

      const targetQueue = queueId
        ? pageQueues.find((q) => q.id === queueId)
        : activePageQueue ?? pageQueues[0];
      if (!targetQueue) return;

      if (activePageQueue && targetQueue.id === activePageQueue.id && autoAddOnScroll) {
        handleToggleQueuePage(clamped, false);
        return;
      }

      const alreadyIn = targetQueue.pages.includes(clamped);
      setPageQueues((prev) =>
        prev.map((q) => {
          if (q.id !== targetQueue.id) return q;
          const nextPages = alreadyIn
            ? q.pages.filter((p) => p !== clamped)
            : normalizeQueuePages([...q.pages, clamped], numPages);
          return { ...q, pages: nextPages, updatedAt: now };
        })
      );
      if (activePageQueue?.id === targetQueue.id) {
        lastQueueShiftAnchorRef.current = clamped;
        if (!alreadyIn) setLastQueuedPage(clamped);
      }
      showToast(
        alreadyIn
          ? `Removed Page ${clamped} from "${targetQueue.name}".`
          : `Added Page ${clamped} to "${targetQueue.name}".`
      );
    },
    [numPages, pageQueues, activePageQueue, autoAddOnScroll, handleToggleQueuePage, showToast]
  );

  const handleToggleQueuePagesGroup = useCallback(
    (groupPages: number[]) => {
      if (!activePageQueue || groupPages.length === 0 || numPages <= 0) return;
      const cleanGroup = normalizeQueuePages(groupPages, numPages);
      if (cleanGroup.length === 0) return;
      const targetId = activePageQueue.id;
      const groupSet = new Set(cleanGroup);
      const allQueued = cleanGroup.every((p) => activePageQueue.pages.includes(p));
      const now = Date.now();
      const session = autoAddOnScroll ? autoAddSessionRef.current : null;

      if (session) {
        const cur = Math.max(1, Math.min(numPages, currentPageRef.current));
        const activeMin = Math.min(session.anchorPage, cur);
        const activeMax = Math.max(session.anchorPage, cur);
        if (allQueued) {
          for (const p of cleanGroup) {
            session.excludedPages.add(p);
          }
          setLastAutoAddSkippedPage(cleanGroup[0]);
        } else {
          const extraBase: number[] = [];
          for (const p of cleanGroup) {
            session.excludedPages.delete(p);
            if (p < activeMin || p > activeMax) {
              extraBase.push(p);
            }
          }
          if (extraBase.length > 0) {
            session.basePages = normalizeQueuePages([...session.basePages, ...extraBase], numPages);
          }
          setLastAutoAddSkippedPage((prev) =>
            prev !== null && groupSet.has(prev) ? null : prev
          );
        }
        const nextPages = computeAutoAddPages(session, cur, numPages);
        setPageQueues((prev) =>
          prev.map((q) => {
            if (q.id !== targetId) return q;
            if (arePageListsEqual(q.pages, nextPages)) return q;
            return { ...q, pages: nextPages, updatedAt: now };
          })
        );
      } else {
        setPageQueues((prev) =>
          prev.map((q) => {
            if (q.id !== targetId) return q;
            const nextPages = allQueued
              ? q.pages.filter((p) => !groupSet.has(p))
              : normalizeQueuePages([...q.pages, ...cleanGroup], numPages);
            return { ...q, pages: nextPages, updatedAt: now };
          })
        );
      }

      if (!allQueued) {
        const lastP = cleanGroup[cleanGroup.length - 1];
        setLastQueuedPage(lastP);
        lastQueueShiftAnchorRef.current = lastP;
      }
    },
    [activePageQueue, numPages, autoAddOnScroll, computeAutoAddPages]
  );

  const handleClearActiveQueue = useCallback(() => {
    if (!activePageQueue || (activePageQueue.pages.length === 0 && !autoAddOnScroll)) return;
    const targetId = activePageQueue.id;
    const now = Date.now();
    resetAutoAddSession();
    setPageQueues((prev) =>
      prev.map((q) => (q.id === targetId ? { ...q, pages: [], updatedAt: now } : q))
    );
    setLastQueuedPage(null);
    lastQueueShiftAnchorRef.current = null;
  }, [activePageQueue, autoAddOnScroll, resetAutoAddSession]);

  const handleToggleAutoAddOnScroll = useCallback(() => {
    if (!activePageQueue || numPages <= 0) return;
    if (autoAddOnScroll) {
      resetAutoAddSession();
      return;
    }
    const cur = Math.max(1, Math.min(numPages, currentPageRef.current));
    const session = {
      basePages: [...activePageQueue.pages],
      anchorPage: cur,
      excludedPages: new Set<number>(),
    };
    autoAddSessionRef.current = session;
    setAutoAddAnchorPage(cur);
    setLastAutoAddSkippedPage(null);
    setAutoAddOnScroll(true);

    const nextPages = computeAutoAddPages(session, cur, numPages);
    const targetId = activePageQueue.id;
    const now = Date.now();
    setPageQueues((list) =>
      list.map((q) => {
        if (q.id !== targetId) return q;
        if (arePageListsEqual(q.pages, nextPages)) return q;
        return { ...q, pages: nextPages, updatedAt: now };
      })
    );
    setLastQueuedPage(cur);
    lastQueueShiftAnchorRef.current = cur;
  }, [activePageQueue, numPages, autoAddOnScroll, resetAutoAddSession, computeAutoAddPages]);

  const handleUpdatePageQueueHotkeys = useCallback((nextKeys: string[]) => {
    savePageQueueHotkeys(nextKeys);
    setPageQueueHotkeys(loadPageQueueHotkeys());
  }, []);

  // Rubber-band Auto-Add on Scroll: recomputes inclusive [anchorPage .. currentPage] union basePages minus excludedPages
  useEffect(() => {
    if (!pageQueueModeActive || !autoAddOnScroll || !activePageQueue || numPages <= 0) return;
    const session = autoAddSessionRef.current;
    if (!session) return;
    const nextPages = computeAutoAddPages(session, currentPage, numPages);
    const targetId = activePageQueue.id;
    const now = Date.now();
    setPageQueues((prev) =>
      prev.map((q) => {
        if (q.id !== targetId) return q;
        if (arePageListsEqual(q.pages, nextPages)) return q;
        return { ...q, pages: nextPages, updatedAt: now };
      })
    );
    if (nextPages.includes(currentPage)) {
      setLastQueuedPage(currentPage);
      lastQueueShiftAnchorRef.current = currentPage;
    }
  }, [
    currentPage,
    pageQueueModeActive,
    autoAddOnScroll,
    activePageQueue?.id,
    numPages,
    computeAutoAddPages,
  ]);

  // Customizable Page Queue toggle hotkeys (Enter, Q, P by default)
  useEffect(() => {
    if (!pageQueueModeActive || !activePageQueue || pageQueueHotkeys.length === 0) return;
    const onQueueHotkey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      const hasBlockingModal =
        rotateModalOpen ||
        pageModalMode !== null ||
        signatureStampsModalScope !== null ||
        clipboardModalOpen ||
        fixScanModalOpen ||
        ocrOptionsModalOpen ||
        snapSettingsOpen ||
        adjustSnapModalState.open ||
        presetModalOpen ||
        capListModalTool !== null ||
        savedTextModalOpen ||
        Boolean(formFieldPropsAnnotId) ||
        Boolean(passwordPromptState) ||
        Boolean(exportDiagnostic) ||
        Boolean(exportSanitizationNotice) ||
        printModalOpen ||
        insertionModalOpen;
      if (hasBlockingModal) return;

      const targetEl = e.target as HTMLElement | null;
      const activeEl = document.activeElement as HTMLElement | null;
      const isEditable = (el: HTMLElement | null): boolean => {
        if (!el) return false;
        if (el.isContentEditable) return true;
        const tag = el.tagName;
        return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
      };
      if (isEditable(targetEl) || isEditable(activeEl)) return;

      if (
        e.key === 'Enter' &&
        (activeEl?.tagName === 'BUTTON' ||
          activeEl?.tagName === 'A' ||
          Boolean(targetEl?.closest('button, a')))
      ) {
        return;
      }

      const pressed = normalizePageQueueHotkey(e.key);
      if (!pressed) return;
      const matched = pageQueueHotkeys.some((k) => k.toLowerCase() === pressed.toLowerCase());
      if (!matched) return;

      e.preventDefault();
      handleToggleQueuePage(currentPageRef.current, false);
    };

    window.addEventListener('keydown', onQueueHotkey);
    return () => window.removeEventListener('keydown', onQueueHotkey);
  }, [
    pageQueueModeActive,
    activePageQueue,
    pageQueueHotkeys,
    handleToggleQueuePage,
    rotateModalOpen,
    pageModalMode,
    signatureStampsModalScope,
    clipboardModalOpen,
    fixScanModalOpen,
    ocrOptionsModalOpen,
    snapSettingsOpen,
    adjustSnapModalState.open,
    presetModalOpen,
    capListModalTool,
    savedTextModalOpen,
    formFieldPropsAnnotId,
    passwordPromptState,
    exportDiagnostic,
    exportSanitizationNotice,
    printModalOpen,
    insertionModalOpen,
  ]);

  // Open Print Studio immediately with the active/selected Page Queue preselected (never auto-executes printing)
  const handlePrintQueuedPages = (pages: number[], queueName: string) => {
    if (
      !pdfDoc ||
      !pdfBytes ||
      !activeDocTabId ||
      isBusy ||
      isRenderingExactPrint ||
      Boolean(deskewJobsByTab[activeDocTabId])
    ) {
      return;
    }
    const sortedPages = normalizeQueuePages(pages, numPages > 0 ? numPages : undefined);
    if (sortedPages.length === 0) return;

    const baseSettings = resolveInitialPrintSettingsForTab(activeDocTabId);
    const matchedQueueId =
      activePageQueueId ||
      pageQueues.find((q) => q.name === queueName)?.id ||
      baseSettings.selectedQueueId;
    const queuePrintSettings: PrintSettings = {
      ...baseSettings,
      scope: 'queue',
      selectedQueueId: matchedQueueId,
    };
    printSettingsByTabRef.current[activeDocTabId] = queuePrintSettings;
    setActivePrintSettings(queuePrintSettings);
    setPrintModalOpen(true);
  };

  const handleExtractQueuedPages = async (
    pages: number[],
    destination: 'new-tab' | 'export'
  ) => {
    const rangeStr = formatPageRange(pages);
    if (!rangeStr) return;
    await handleExtractPages(rangeStr, destination);
  };

  const handleRotateQueuedPages = async (pages: number[], deltaDeg: number) => {
    const sortedPages = normalizeQueuePages(pages, numPages > 0 ? numPages : undefined);
    if (sortedPages.length === 0) return;
    await rotatePagesInternal(
      sortedPages,
      deltaDeg,
      `Rotated ${sortedPages.length} queued page(s) by ${deltaDeg > 0 ? `+${deltaDeg}` : deltaDeg}°`
    );
  };

  const handleDeleteQueuedPages = async (pages: number[], queueName: string) => {
    const sortedPages = normalizeQueuePages(pages, numPages > 0 ? numPages : undefined);
    if (sortedPages.length === 0) return;
    if (sortedPages.length >= numPages) {
      showToast('Cannot delete all pages from the document.');
      return;
    }
    const rangeStr = formatPageRange(sortedPages);
    const confirmed = window.confirm(
      `Delete ${sortedPages.length} queued page${sortedPages.length === 1 ? '' : 's'} (${rangeStr}) from "${queueName}" in ${fileName || 'this document'}?`
    );
    if (!confirmed) return;
    await handleDeletePages(rangeStr);
  };

  useEffect(() => {
    const onDocumentCopy = (e: ClipboardEvent) => {
      if (e.defaultPrevented) return;
      const activeEl = document.activeElement as HTMLElement | null;
      if (
        activeEl &&
        (activeEl.tagName === 'INPUT' ||
          activeEl.tagName === 'TEXTAREA' ||
          activeEl.tagName === 'SELECT' ||
          activeEl.isContentEditable)
      ) {
        return;
      }
      const sel = window.getSelection();
      const normalized = extractNormalizedTextLayerSelection(sel);
      if (normalized === null || normalized.trim().length === 0) return;

      e.preventDefault();
      if (e.clipboardData) {
        e.clipboardData.setData('text/plain', normalized);
        if (textSelectCopyFormat === 'rich') {
          const tabKey = activeDocTabId || 'default';
          const styledHtml = buildStyledSelectionHtml(
            sel,
            (pNum) => getPageUniversalData(tabKey, pdfDocRevision, pNum)?.textItems
          );
          e.clipboardData.setData(
            'text/html',
            styledHtml || buildCleanClipboardHtml(normalized)
          );
        }
      }
      internalClipTrackRef.current = null;
      pushClipboardItem({
        kind: 'text',
        text: normalized,
        label: 'Selected Text',
        timestamp: Date.now(),
      });
      showToast('Copied selected text to clipboard.');
    };
    document.addEventListener('copy', onDocumentCopy);
    return () => document.removeEventListener('copy', onDocumentCopy);
  }, [activeDocTabId, pdfDocRevision, pushClipboardItem, showToast, textSelectCopyFormat]);

  const clearAllDragHoverState = useCallback(() => {
    lastDragClientYRef.current = null;
    setIsDropZoneActive(false);
    setHoveredInsertZone(null);
    setIsTopRibbonDropHovered(false);
    setActiveDropSeam(null);
  }, []);

  const measureActiveViewportSeam = useCallback(
    (cursorClientY: number | null): { afterPage: number; seamFraction: number } | null => {
      if (!effectiveInsertionMode || numPages <= 1) return null;
      const vpEl = viewportRef.current;
      if (!vpEl) return null;
      const vpRect = vpEl.getBoundingClientRect();
      if (vpRect.height <= 0) return null;

      const referenceY =
        cursorClientY !== null && Number.isFinite(cursorClientY)
          ? cursorClientY
          : vpRect.top + vpRect.height * 0.5;

      let bestSeam: { afterPage: number; seamFraction: number } | null = null;
      let bestDistance = Infinity;

      for (let k = 1; k < numPages; k++) {
        const pageA = pageRefs.current[k];
        const pageB = pageRefs.current[k + 1];
        if (!pageA || !pageB) continue;
        const rectA = pageA.getBoundingClientRect();
        const rectB = pageB.getBoundingClientRect();
        const seamClientY = (rectA.bottom + rectB.top) / 2;

        if (seamClientY < vpRect.top || seamClientY > vpRect.bottom) {
          continue;
        }

        const dist = Math.abs(seamClientY - referenceY);
        if (dist < bestDistance) {
          bestDistance = dist;
          const seamFraction = Math.max(
            0,
            Math.min(1, (seamClientY - vpRect.top) / vpRect.height)
          );
          bestSeam = { afterPage: k, seamFraction };
        }
      }

      return bestSeam;
    },
    [effectiveInsertionMode, numPages]
  );

  const syncActiveDropSeam = useCallback(
    (cursorClientY: number | null) => {
      const next = measureActiveViewportSeam(cursorClientY);
      setActiveDropSeam((prev) => {
        if (next === null && prev === null) return prev;
        if (
          next !== null &&
          prev !== null &&
          next.afterPage === prev.afterPage &&
          Math.abs(next.seamFraction - prev.seamFraction) <= 0.002
        ) {
          return prev;
        }
        return next;
      });
    },
    [measureActiveViewportSeam]
  );

  useEffect(() => {
    if (!isDropZoneActive) {
      lastDragClientYRef.current = null;
      setHoveredInsertZone(null);
      setIsTopRibbonDropHovered(false);
      setActiveDropSeam(null);
      return;
    }
    syncActiveDropSeam(lastDragClientYRef.current);
    const clearDropHighlight = () => {
      clearAllDragHoverState();
    };
    window.addEventListener('dragend', clearDropHighlight);
    window.addEventListener('drop', clearDropHighlight);
    return () => {
      window.removeEventListener('dragend', clearDropHighlight);
      window.removeEventListener('drop', clearDropHighlight);
    };
  }, [isDropZoneActive, syncActiveDropSeam, clearAllDragHoverState]);

  type DynamicInsertionZone = {
    id: 'start' | 'middle' | 'end';
    placement: 'start' | 'after-page' | 'end';
    afterPageNumber?: number;
    heightPct: number;
    title: string;
    subtitle: string;
  };

  const computeDynamicInsertionZones = useCallback(
    (
      seam: { afterPage: number; seamFraction: number } | null,
      curPage: number,
      totalPages: number
    ): DynamicInsertionZone[] => {
      if (totalPages <= 1) {
        return [
          {
            id: 'start',
            placement: 'start',
            heightPct: 50,
            title: 'Insert at Start',
            subtitle: 'Before Page 1',
          },
          {
            id: 'end',
            placement: 'end',
            heightPct: 50,
            title: 'Insert at End',
            subtitle: 'After Page 1',
          },
        ];
      }

      if (seam !== null) {
        const midHeightPct = 34;
        const seamCenterPct = seam.seamFraction * 100;
        const midTopPct = Math.max(
          10,
          Math.min(90 - midHeightPct, seamCenterPct - midHeightPct / 2)
        );
        const topHeightPct = midTopPct;
        const bottomHeightPct = 100 - midTopPct - midHeightPct;
        const seamPage = seam.afterPage;

        return [
          {
            id: 'start',
            placement: 'start',
            heightPct: topHeightPct,
            title: 'Insert at Start',
            subtitle: 'Before Page 1',
          },
          {
            id: 'middle',
            placement: 'after-page',
            afterPageNumber: seamPage,
            heightPct: midHeightPct,
            title: `Insert between Page ${seamPage} & ${seamPage + 1}`,
            subtitle: `After Page ${seamPage}`,
          },
          {
            id: 'end',
            placement: 'end',
            heightPct: bottomHeightPct,
            title: 'Insert at End',
            subtitle: `After Page ${totalPages}`,
          },
        ];
      }

      if (curPage <= 1) {
        return [
          {
            id: 'start',
            placement: 'start',
            heightPct: 67,
            title: 'Insert at Start',
            subtitle: 'Before Page 1',
          },
          {
            id: 'end',
            placement: 'end',
            heightPct: 33,
            title: 'Insert at End',
            subtitle: `After Page ${totalPages}`,
          },
        ];
      }

      if (curPage >= totalPages) {
        return [
          {
            id: 'start',
            placement: 'start',
            heightPct: 33,
            title: 'Insert at Start',
            subtitle: 'Before Page 1',
          },
          {
            id: 'end',
            placement: 'end',
            heightPct: 67,
            title: 'Insert at End',
            subtitle: `After Page ${totalPages}`,
          },
        ];
      }

      return [
        {
          id: 'start',
          placement: 'start',
          heightPct: 33,
          title: 'Insert at Start',
          subtitle: 'Before Page 1',
        },
        {
          id: 'middle',
          placement: 'after-page',
          afterPageNumber: curPage,
          heightPct: 34,
          title: `Insert between Page ${curPage} & ${curPage + 1}`,
          subtitle: `After Page ${curPage}`,
        },
        {
          id: 'end',
          placement: 'end',
          heightPct: 33,
          title: 'Insert at End',
          subtitle: `After Page ${totalPages}`,
        },
      ];
    },
    []
  );

  const dynamicInsertionZones = useMemo<DynamicInsertionZone[]>(
    () => computeDynamicInsertionZones(activeDropSeam, currentPage, numPages),
    [computeDynamicInsertionZones, activeDropSeam, currentPage, numPages]
  );

  const isPointInTopRibbon = (x: number, y: number): boolean => {
    const topRect = topRibbonDropZoneRef.current?.getBoundingClientRect();
    if (!topRect || topRect.height <= 0) return false;
    return x >= topRect.left - 8 && x <= topRect.right + 8 && y <= topRect.bottom;
  };

  const resolveDropTargetAtPoint = (
    x: number,
    y: number
  ):
    | { target: 'top-ribbon' }
    | { target: 'insert-zone'; zone: DynamicInsertionZone }
    | { target: 'viewport-fallback' } => {
    if (isPointInTopRibbon(x, y)) {
      return { target: 'top-ribbon' };
    }

    const seamAtPoint = measureActiveViewportSeam(y);
    const zonesAtPoint = computeDynamicInsertionZones(seamAtPoint, currentPage, numPages);

    const zoneEls = document.querySelectorAll<HTMLElement>('[data-insert-drop-zone]');
    for (const el of Array.from(zoneEls)) {
      const rect = el.getBoundingClientRect();
      if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
        const zId = el.getAttribute('data-insert-drop-zone') as 'start' | 'middle' | 'end' | null;
        const matched =
          dynamicInsertionZones.find((z) => z.id === zId) ??
          zonesAtPoint.find((z) => z.id === zId);
        if (matched) {
          return { target: 'insert-zone', zone: matched };
        }
      }
    }

    const vpRect = viewportRef.current?.getBoundingClientRect();
    if (
      vpRect &&
      vpRect.height > 0 &&
      x >= vpRect.left &&
      x <= vpRect.right &&
      y >= vpRect.top &&
      y <= vpRect.bottom
    ) {
      const fracPct = ((y - vpRect.top) / vpRect.height) * 100;
      let accum = 0;
      for (const zone of zonesAtPoint) {
        accum += zone.heightPct;
        if (fracPct <= accum || zone === zonesAtPoint[zonesAtPoint.length - 1]) {
          return { target: 'insert-zone', zone };
        }
      }
    }

    return { target: 'viewport-fallback' };
  };

  const updateDragHoverFromPoint = (x: number, y: number) => {
    if (isPointInTopRibbon(x, y)) {
      setIsTopRibbonDropHovered(true);
      setHoveredInsertZone(null);
      lastDragClientYRef.current = null;
      return;
    }
    setIsTopRibbonDropHovered(false);
    lastDragClientYRef.current = y;
    syncActiveDropSeam(y);
    const hit = resolveDropTargetAtPoint(x, y);
    if (hit.target === 'insert-zone') {
      setHoveredInsertZone(hit.zone.id);
    } else {
      setHoveredInsertZone(null);
    }
  };

  const updateDragHoverFromPointRef = useRef<(x: number, y: number) => void>(() => {});
  updateDragHoverFromPointRef.current = updateDragHoverFromPoint;
  const effectiveInsertionModeRef = useRef<boolean>(false);
  effectiveInsertionModeRef.current = effectiveInsertionMode;
  const emailModalOpenRef = useRef<boolean>(false);
  emailModalOpenRef.current = emailModalOpen;

  useEffect(() => {
    if (emailModalOpen) {
      nativeDragRejectedRef.current = false;
      clearAllDragHoverState();
    }
  }, [emailModalOpen, clearAllDragHoverState]);

  // Capture window-level HTML5 file drags even when a portaled modal (e.g. Print Studio) is under the pointer
  useEffect(() => {
    const onWindowDragOver = (e: DragEvent) => {
      if (emailModalOpenRef.current) {
        clearAllDragHoverState();
        return;
      }
      if (!e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
      setIsDropZoneActive(true);
      if (
        effectiveInsertionModeRef.current &&
        docTabsRef.current.length > 0 &&
        Boolean(pdfBytesRef.current)
      ) {
        updateDragHoverFromPointRef.current(e.clientX, e.clientY);
      } else {
        setIsTopRibbonDropHovered(false);
      }
    };
    const onWindowDragLeave = (e: DragEvent) => {
      if (!e.relatedTarget) {
        clearAllDragHoverState();
      }
    };
    window.addEventListener('dragenter', onWindowDragOver);
    window.addEventListener('dragover', onWindowDragOver);
    window.addEventListener('dragleave', onWindowDragLeave);
    return () => {
      window.removeEventListener('dragenter', onWindowDragOver);
      window.removeEventListener('dragover', onWindowDragOver);
      window.removeEventListener('dragleave', onWindowDragLeave);
    };
  }, [clearAllDragHoverState]);

  handleNativeFileDragRef.current = (evt) => {
    if (emailModalOpen) {
      nativeDragRejectedRef.current = false;
      clearAllDragHoverState();
      return;
    }
    if (evt.type === 'leave') {
      nativeDragRejectedRef.current = false;
      clearAllDragHoverState();
      return;
    }
    if (evt.type === 'enter') {
      if (evt.hasPdf === false) {
        nativeDragRejectedRef.current = true;
        clearAllDragHoverState();
        return;
      }
      nativeDragRejectedRef.current = false;
    } else if (evt.type === 'over') {
      if (evt.hasPdf === false || nativeDragRejectedRef.current) {
        return;
      }
    }

    setIsDropZoneActive(true);
    if (
      effectiveInsertionMode &&
      docTabs.length > 0 &&
      Boolean(pdfBytes) &&
      typeof evt.x === 'number' &&
      Number.isFinite(evt.x) &&
      typeof evt.y === 'number' &&
      Number.isFinite(evt.y)
    ) {
      updateDragHoverFromPoint(evt.x, evt.y);
    } else {
      setIsTopRibbonDropHovered(false);
      setHoveredInsertZone(null);
    }
  };

  handleDesktopOpenFileRequestRef.current = (files, options) => {
    if (isRestoringWorkspaceRef.current) {
      pendingStartupOpenFilesRef.current.push({ files, options });
      return;
    }
    const prevHoveredZoneId = hoveredInsertZoneRef.current;
    const prevTopRibbonHovered = isTopRibbonDropHoveredRef.current;
    const isDragDrop = options?.sourceKind === 'drag-drop';
    const dropPos = options?.dropPosition;
    const hasPdfOpen = docTabs.length > 0 && Boolean(pdfBytes);

    if (isDragDrop && effectiveInsertionMode && hasPdfOpen) {
      if (
        dropPos &&
        typeof dropPos.x === 'number' &&
        Number.isFinite(dropPos.x) &&
        typeof dropPos.y === 'number' &&
        Number.isFinite(dropPos.y)
      ) {
        const hit = resolveDropTargetAtPoint(dropPos.x, dropPos.y);
        clearAllDragHoverState();
        nativeDragRejectedRef.current = false;
        if (hit.target === 'top-ribbon') {
          void handleOpenDesktopFiles(
            files,
            'drag-drop',
            Boolean(options?.targetCurrentWindow)
          );
          return;
        }
        if (hit.target === 'insert-zone') {
          void handleInsertDesktopFilesAtPlacement(
            files,
            hit.zone.placement,
            hit.zone.afterPageNumber
          );
          return;
        }
        const matchedPrev = dynamicInsertionZones.find((z) => z.id === prevHoveredZoneId);
        if (matchedPrev) {
          void handleInsertDesktopFilesAtPlacement(
            files,
            matchedPrev.placement,
            matchedPrev.afterPageNumber
          );
        } else {
          void handleInsertDesktopFilesAtPlacement(files, 'end');
        }
        return;
      }

      clearAllDragHoverState();
      nativeDragRejectedRef.current = false;
      if (prevTopRibbonHovered) {
        void handleOpenDesktopFiles(
          files,
          'drag-drop',
          Boolean(options?.targetCurrentWindow)
        );
        return;
      }
      const matchedPrev = dynamicInsertionZones.find((z) => z.id === prevHoveredZoneId);
      if (matchedPrev) {
        void handleInsertDesktopFilesAtPlacement(
          files,
          matchedPrev.placement,
          matchedPrev.afterPageNumber
        );
      } else {
        void handleInsertDesktopFilesAtPlacement(files, 'end');
      }
      return;
    }

    clearAllDragHoverState();
    nativeDragRejectedRef.current = false;
    void handleOpenDesktopFiles(
      files,
      options?.sourceKind ?? 'os',
      Boolean(options?.targetCurrentWindow)
    );
  };

  const hasAnyOpenPdf = useMemo(
    () => docTabs.some((t) => Boolean(t.pdfBytes)),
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
    const totalGapsPx = Math.max(0, count - 1) * TAB_GAP_PX;
    const availableWidth =
      tabStripWidth > 0
        ? Math.max(
            0,
            tabStripWidth - NEW_WINDOW_BTN_RESERVE_PX - NEW_TAB_BTN_RESERVE_PX - totalGapsPx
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
      const isDirty = Boolean(dirtyTabIds[tab.id]);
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
        (isActive && isBlueprintTab ? 28 : 0) +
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
    dirtyTabIds,
    openElsewherePaths,
    generalSettings.tabWidthByFilename,
    showNewTabButton,
    tabStripWidth,
  ]);

  return (
    <OverlayStackProvider>
      <div
        className="h-screen w-screen flex flex-col bg-slate-100 text-slate-900 overflow-hidden"
      onDragOver={(e) => {
        if (emailModalOpen) {
          e.preventDefault();
          clearAllDragHoverState();
          return;
        }
        e.preventDefault();
        if (e.dataTransfer.types.includes('Files')) {
          setIsDropZoneActive(true);
          if (effectiveInsertionMode && docTabs.length > 0 && pdfBytes) {
            updateDragHoverFromPoint(e.clientX, e.clientY);
          } else {
            setIsTopRibbonDropHovered(false);
          }
        }
      }}
      onDragLeave={(e) => {
        if (
          e.currentTarget === e.target ||
          !e.relatedTarget ||
          !e.currentTarget.contains(e.relatedTarget as Node)
        ) {
          clearAllDragHoverState();
        }
      }}
      onDrop={(e) => {
        if (emailModalOpen) {
          e.preventDefault();
          clearAllDragHoverState();
          return;
        }
        e.preventDefault();
        const dropX = e.clientX;
        const dropY = e.clientY;
        const hitResult =
          effectiveInsertionMode && docTabs.length > 0 && pdfBytes
            ? resolveDropTargetAtPoint(dropX, dropY)
            : null;
        const fallbackZoneId = hoveredInsertZone;
        const fallbackTopRibbon = isTopRibbonDropHovered;
        clearAllDragHoverState();
        const files = e.dataTransfer.files;
        if (files && files.length > 0) {
          if (effectiveInsertionMode && docTabs.length > 0 && pdfBytes) {
            if (hitResult?.target === 'top-ribbon' || (!hitResult && fallbackTopRibbon)) {
              void handleOpenFiles(files, 'drag-drop');
            } else if (hitResult?.target === 'insert-zone') {
              void handleInsertFilesAtPlacement(
                files,
                hitResult.zone.placement,
                hitResult.zone.afterPageNumber
              );
            } else {
              const matchedZone = dynamicInsertionZones.find((z) => z.id === fallbackZoneId);
              if (matchedZone) {
                void handleInsertFilesAtPlacement(
                  files,
                  matchedZone.placement,
                  matchedZone.afterPageNumber
                );
              } else {
                void handleInsertFilesAtPlacement(files, 'end');
              }
            }
          } else {
            void handleOpenFiles(files, 'drag-drop');
          }
        }
      }}
    >
      {/* TOP HEADER + RIBBON WRAPPER (also serves as Top-Ribbon Drop Zone in Insertion Mode) */}
      <div ref={topRibbonDropZoneRef} className="relative shrink-0">
      {/* 1. TOP BAR WITH QUICK ACCESS TOOLBAR & MULTI-PDF TAB STRIP */}
      <header
        data-hezpdf-titlebar="true"
        style={{ zIndex: TOOLBAR_TIER_Z.HEADER }}
        className="relative h-[36px] px-2 bg-slate-900 text-white flex items-stretch justify-between gap-1.5 shrink-0 border-b border-slate-800"
      >
        {/* Far-Left Compact Quick Access Toolbar (Save through Print) */}
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            disabled={
              isBusy ||
              Boolean(activeDocTabId && deskewJobsByTab[activeDocTabId]) ||
              !pdfBytes ||
              !activeDocTabId
            }
            onClick={() => void handleSavePdf()}
            title="Save (Ctrl+S)"
            aria-label="Save"
            className="flex items-center justify-center w-[26px] h-[26px] p-0.5 rounded text-slate-200 hover:bg-slate-800 hover:text-white transition-colors disabled:opacity-40 disabled:hover:bg-transparent shrink-0"
          >
            <Save className="w-[18px] h-[18px]" />
          </button>
          <button
            type="button"
            disabled={
              isBusy ||
              Boolean(activeDocTabId && deskewJobsByTab[activeDocTabId]) ||
              !pdfBytes ||
              !activeDocTabId
            }
            onClick={() => void handleSaveAsPdf()}
            title="Save As (Ctrl+Shift+S)"
            aria-label="Save As"
            className="flex items-center justify-center w-[26px] h-[26px] p-0.5 rounded text-slate-200 hover:bg-slate-800 hover:text-white transition-colors disabled:opacity-40 disabled:hover:bg-transparent shrink-0"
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
            disabled={isBusy || Boolean(activeDocTabId && deskewJobsByTab[activeDocTabId])}
            onUndoSteps={handleUndoSteps}
            onRedoSteps={handleRedoSteps}
          />
          <button
            type="button"
            disabled={
              isBusy ||
              isRenderingExactPrint ||
              Boolean(activeDocTabId && deskewJobsByTab[activeDocTabId]) ||
              !pdfDoc ||
              !pdfBytes ||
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
            className="relative z-10 flex items-stretch gap-1 min-w-0 flex-1 overflow-x-auto h-full"
          >
            <button
              type="button"
              onClick={() => void handleOpenNewBlankWindow()}
              title="New Blank Window"
              aria-label="New Blank Window"
              className="group h-full pt-1 flex items-end w-[26px] shrink-0 cursor-pointer"
            >
              <span className="flex items-center justify-center w-full h-[28px] mb-[2px] p-0.5 bg-slate-900/90 text-slate-300 group-hover:text-white group-hover:bg-slate-800 rounded transition-colors">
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
              const isDirty = Boolean(dirtyTabIds[tab.id]);
              const isOpenElsewhere = Boolean(
                tab.filePath && openElsewherePaths.has(tab.filePath.trim().toLowerCase())
              );
              const openElsewhereTooltip =
                'This PDF is also open in another HezPDF window. Saving here may overwrite changes made there.';
              const tabWidthPx = computedTabWidthsById[tab.id] ?? 240;
              const isMicroTab = tabWidthPx < 44;
              const isCompactTab = tabWidthPx >= 44 && tabWidthPx < 64;
              const showFullElsewhereBadge = isOpenElsewhere && tabWidthPx >= 175;
              const isDraggingThis = tabDragVisual?.tabId === tab.id;
              const isDetachingThis = isDraggingThis && Boolean(tabDragVisual?.isDetaching);
              const dragOffsetX = isDraggingThis ? tabDragVisual.offsetX : 0;
              const tooltipBase = tab.filePath ? `${tab.fileName}\n${tab.filePath}` : tab.fileName;
              const tabTooltip = isOpenElsewhere
                ? openElsewhereTooltip
                : isActive
                ? `${tooltipBase}\nClick to switch view mode (${
                    isBlueprintTab ? 'Blueprint Mode' : 'Default Mode'
                  })`
                : tooltipBase;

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
                  style={{
                    width: `${tabWidthPx}px`,
                    transform: isDraggingThis ? `translateX(${dragOffsetX}px)` : undefined,
                  }}
                  onPointerDown={(e) => handleTabPointerDown(e, tab.id)}
                  onMouseDown={(e) => {
                    if (e.button === 1) {
                      e.preventDefault();
                    }
                  }}
                  onAuxClick={(e) => {
                    if (e.button === 1) {
                      e.preventDefault();
                      e.stopPropagation();
                      setTabModeMenu(null);
                      setTabContextMenu(null);
                      handleCloseDocTab(tab.id);
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setTabModeMenu(null);
                    const menuWidth = 200;
                    const menuHeight = tab.filePath ? 196 : 156;
                    const left = Math.max(
                      8,
                      Math.min(e.clientX, window.innerWidth - menuWidth - 8)
                    );
                    const top = Math.max(
                      8,
                      Math.min(e.clientY, window.innerHeight - menuHeight - 8)
                    );
                    setTabContextMenu({
                      tabId: tab.id,
                      filePath: tab.filePath ?? null,
                      left,
                      top,
                    });
                  }}
                  onClick={(e) => {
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
                  title={tabTooltip}
                  className={`relative group h-full pt-1 flex items-end select-none shrink-0 ${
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
                          : isOpenElsewhere
                          ? 'bg-slate-50 text-slate-900 font-semibold border-x border-slate-300/40 border-t-2 border-t-red-500'
                          : 'bg-slate-50 text-slate-900 font-semibold border-t border-x border-slate-300/40'
                        : isOpenElsewhere
                        ? 'bg-slate-800 text-slate-300 group-hover:bg-slate-700 group-hover:text-white border-x border-slate-700/80 border-t-2 border-t-red-500'
                        : 'bg-slate-800 text-slate-300 group-hover:bg-slate-700 group-hover:text-white border-t border-x border-slate-700/80'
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
                      {isActive && isBlueprintTab && !isCompactTab && (
                        <span
                          title="Blueprint Mode active"
                          className="px-1 py-0 rounded bg-sky-200/90 text-sky-800 text-[9px] font-bold tracking-wide leading-[14px] shrink-0"
                        >
                          BP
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
                tabModeMenu ? (() => {
                  const desktopReveal = getDesktopBridge()?.revealInExplorer;
                  const menuTab = docTabs.find((t) => t.id === tabModeMenu.tabId);
                  const revealPath = menuTab?.filePath;
                  return (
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
                      {desktopReveal && revealPath && (
                        <>
                          <div className="my-1 border-t border-slate-100" />
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setTabModeMenu(null);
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

            <OverlayPortal id="tab-desktop-context-menu" open={Boolean(tabContextMenu)}>
              {({ zIndex }) =>
                tabContextMenu ? (() => {
                  const desktopReveal = getDesktopBridge()?.revealInExplorer;
                  const revealPath = tabContextMenu.filePath;
                  const canCloseAll = !(docTabs.length <= 1 && !docTabs[0]?.pdfBytes);
                  const canCloseOthers = docTabs.length > 1;
                  const anchorIdx = docTabs.findIndex((t) => t.id === tabContextMenu.tabId);
                  const hasTabsToRight = anchorIdx !== -1 && anchorIdx < docTabs.length - 1;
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
                      className="w-48 bg-white border border-slate-200 rounded-lg shadow-xl py-1 text-left select-none"
                    >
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
                          if (!canCloseOthers) return;
                          const targetTabId = tabContextMenu.tabId;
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
                          if (!hasTabsToRight) return;
                          const targetTabId = tabContextMenu.tabId;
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
                className="group h-full pt-1 flex items-end w-[26px] shrink-0 cursor-pointer"
              >
                <span className="flex items-center justify-center w-full h-[28px] mb-[2px] p-0.5 bg-slate-900 text-slate-300 group-hover:text-white group-hover:bg-slate-800 rounded transition-colors">
                  <Plus className="w-4 h-4" />
                </span>
              </button>
            )}
          </div>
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
                !pdfBytes ||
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

      {/* 2. CUSTOM FOXIT RIBBON TOOLBAR (always rendered below top bar) */}
      <RibbonToolbar
        activeTab={activeTab}
        onTabChange={setActiveTab}
        activeTool={activeTool}
        lockedTool={lockedTool}
        onSelectTool={handleSelectTool}
        onLockTool={handleLockTool}
        columnSelectMode={columnSelectMode}
        onSelectColumnMode={handleSelectColumnMode}
        textSelectIncludeTextAnnots={textSelectIncludeTextAnnots}
        onToggleTextSelectIncludeTextAnnots={handleToggleTextSelectIncludeTextAnnots}
        textSelectCopyFormat={textSelectCopyFormat}
        onChangeTextSelectCopyFormat={handleChangeTextSelectCopyFormat}
        zoomMode={zoomMode}
        onZoomAction={applyZoomMode}
        onSetZoomScale={(nextScale) => {
          const minManual = getMinManualScale();
          const clamped = Number(Math.max(minManual, Math.min(32.0, nextScale)).toFixed(3));
          captureViewportCenterZoomAnchor(clamped);
          isWheelZoomRef.current = false;
          scaleRef.current = clamped;
          setFitMode('custom');
          setZoomMode('custom');
          setScale(clamped);
          setRenderScale(clamped);
        }}
        onRotateCurrent={handleRotateCurrent}
        onOpenRotateModal={() => {
          if (!pdfBytes) return;
          setRotateModalOpen(true);
        }}
        canRevertAutoRotate={Boolean(
          pageTransformRevision >= 0 &&
            activeDocTabId &&
            Object.values(pageTransformHistoryByTabRef.current[activeDocTabId] || {}).some(
              (entry) => (((entry.coarseDeg || 0) % 360) + 360) % 360 !== 0
            )
        )}
        onRevertAutoRotate={() => {
          void handleRevertAutoRotate();
        }}
        onOpenInsertModal={() => {
          if (!pdfBytes) return;
          setPageModalMode('insert');
        }}
        onOpenDeleteModal={() => {
          if (!pdfBytes) return;
          setPageModalMode('delete');
        }}
        onOpenExtractModal={() => {
          if (!pdfBytes) return;
          setPageModalMode('extract');
        }}
        onOpenFixScanModal={() => {
          if (!pdfBytes) return;
          setFixScanModalOpen(true);
        }}
        ocrRunning={Boolean(activeDocTabId && ocrJobsByTab[activeDocTabId])}
        deskewRunning={Boolean(activeDocTabId && deskewJobsByTab[activeDocTabId])}
        onToggleSearchBar={() => {
          if (!pdfDoc) return;
          setSearchOpen((v) => {
            const next = !v;
            if (next) setSearchFocusNonce((n) => n + 1);
            return next;
          });
        }}
        searchBarOpen={searchOpen}
        onRunFormRecognition={handleRunFormRecognition}
        onOpenSignaturesModal={() => {
          typewriterFromSavedTextRef.current = false;
          if (activeEmptyTypewriter) {
            const deadId = activeEmptyTypewriter.id;
            discardEmptyTypewriter(deadId);
            setSelectedAnnotationIds([]);
          }
          if (savedTextPopulatedAnnotIdRef.current) {
            savedTextPopulatedAnnotIdRef.current = null;
            setSavedTextSelectionResetNonce((n) => n + 1);
          }
          if (!(savedTextWidget.isDetached && savedTextPins.detached)) {
            setSavedTextWidget((prev) => (prev.open ? { ...prev, open: false } : prev));
          }
          setSignatureStampsModalScope('signature');
        }}
        onOpenStampsModal={() => {
          typewriterFromSavedTextRef.current = false;
          if (activeEmptyTypewriter) {
            const deadId = activeEmptyTypewriter.id;
            discardEmptyTypewriter(deadId);
            setSelectedAnnotationIds([]);
          }
          if (savedTextPopulatedAnnotIdRef.current) {
            savedTextPopulatedAnnotIdRef.current = null;
            setSavedTextSelectionResetNonce((n) => n + 1);
          }
          if (!(savedTextWidget.isDetached && savedTextPins.detached)) {
            setSavedTextWidget((prev) => (prev.open ? { ...prev, open: false } : prev));
          }
          setSignatureStampsModalScope('stamp');
        }}
        onOpenClipboardPopover={() => setClipboardModalOpen(true)}
        clipboard={clipboard}
        annotationCount={annotations.length}
        selectedAnnotations={selectedAnnotations}
        activeStyle={activeStyle}
        onUpdateStyle={(patch) => handleUpdateStyle(patch)}
        toolCapLinkSettings={toolCapLinkSettings}
        onUpdateToolCapLinkSettings={handleUpdateToolCapLinkSettings}
        symbolAlignments={symbolAlignments}
        onUpdateCapAlignmentForCap={handleUpdateCapAlignmentForCap}
        onUpdateFieldName={(name) => {
          if (selectedAnnotationIds.length === 1) {
            handleUpdateAnnotation(selectedAnnotationIds[0], { fieldName: name });
          }
        }}
        onChangeTextCase={handleChangeTextCase}
        onToggleTextList={handleToggleTextList}
        presets={activePresets}
        activePresetId={activePresetId}
        onSelectPreset={handleSelectPreset}
        onOpenPresetModal={() => {
          if (isSignatureFormatContext) return;
          setPresetModalOpen(true);
        }}
        onAlignSelected={handleAlignSelected}
        treatAlignAsIndividuals={treatAlignAsIndividuals}
        onToggleTreatAsIndividuals={() => setTreatAlignAsIndividuals((v) => !v)}
        distanceScale={distanceScale}
        onDistanceScaleChange={handleDistanceScaleChange}
        measureSettings={measureSettings}
        onMeasureSettingsChange={handleMeasureSettingsChange}
        onDuplicateSelected={handleDuplicateSelected}
        onDeleteSelected={() => {
          handleDeleteAnnotations(selectedAnnotationIds);
          if (lockedTool === null) setActiveTab('home');
        }}
        onReorderSelected={handleReorderSelected}
        currentPage={currentPage}
        numPages={numPages}
        onJumpToPage={(pageNum) => jumpToPage(pageNum, { historyLabel: 'Page Jump' })}
        viewHistory={viewHistory}
        viewHistoryIndex={viewHistoryIndex}
        onPreviousView={handlePreviousView}
        onNextView={handleNextView}
        onJumpToViewHistoryIndex={restoreViewHistoryIndex}
        scale={scale}
        minScale={minScale}
        inspectZoomSettings={inspectZoomSettings}
        onUpdateInspectZoomSettings={handleUpdateInspectZoomSettings}
        inspectScale={inspectScale}
        onInspectZoom={handleInspectZoom}
        onZoomStep={(delta) => {
          const s = scaleRef.current;
          const step =
            delta > 0
              ? s >= 16
                ? 4
                : s >= 8
                ? 2
                : s >= 4
                ? 1
                : s >= 2
                ? 0.5
                : s >= 1
                ? 0.25
                : s >= 0.5
                ? 0.1
                : 0.05
              : -(s > 16
                  ? 4
                  : s > 8
                  ? 2
                  : s > 4
                  ? 1
                  : s > 2
                  ? 0.5
                  : s > 1
                  ? 0.25
                  : s > 0.5
                  ? 0.1
                  : 0.05);
          const minManual = getMinManualScale();
          const next = Number(Math.max(minManual, Math.min(32.0, s + step)).toFixed(3));
          captureViewportCenterZoomAnchor(next);
          isWheelZoomRef.current = false;
          scaleRef.current = next;
          setFitMode('custom');
          setZoomMode('custom');
          setScale(next);
          setRenderScale(next);
        }}
        nudgeStepPt={nudgeStepPt}
        onNudgeStepChange={handleNudgeStepChange}
        globalSnapEnabled={globalSnapEnabled}
        onToggleGlobalSnap={handleToggleGlobalSnap}
        toolSnapSettings={toolSnapSettings}
        onUpdateToolSnap={handleUpdateToolSnap}
        ctrlPressed={ctrlPressed}
        shiftPressed={shiftPressed}
        lastCreationTool={lastCreationTool}
        onOpenSnapSettings={() => {
          let defaultTab: 'general' | 'performance' = 'general';
          try {
            if (localStorage.getItem('hezpdf_settings_default_tab') === 'performance') {
              defaultTab = 'performance';
            }
          } catch {
            // ignore
          }
          setSnapModalTab(defaultTab);
          setSnapSettingsOpen(true);
        }}
        isBusy={isBusy || Boolean(activeDocTabId && deskewJobsByTab[activeDocTabId])}
        toolLineCapLists={toolLineCapLists}
        onOpenCapListModal={(tool) => setCapListModalTool(tool)}
        savedTextCount={savedTextEntries.length}
        savedTextWidgetOpen={savedTextWidget.open}
        onToggleSavedTextWidget={handleToggleSavedTextWidget}
        stamps={stamps}
        activeSignature={activeSignature}
        onSelectSignature={handleSelectSignature}
        activeStamp={activeStamp}
        onSelectStamp={handleSelectStamp}
        openSignatureDropdownNonce={openSignatureDropdownNonce}
        openStampDropdownNonce={openStampDropdownNonce}
        isBlueprintMode={viewMode === 'blueprint'}
        onOpenAdjustSnapModal={handleOpenAdjustSnapModal}
        insertionMode={showManualInsertionGlow}
        onOpenInsertionModeModal={() => setInsertionModalOpen(true)}
        richTextRangeStyle={richTextRangeStyle}
        richTextMixedKeys={richTextMixedKeys}
        onRestoreRichTextFocus={handleRestoreRichTextFocus}
        pagesPanelOpen={pagesPanelOpen}
        onTogglePagesPanel={handleTogglePagesPanel}
        pageQueueModeActive={pageQueueModeActive}
        pageQueueCount={pageQueues.length}
        onTogglePageQueueMode={handleTogglePageQueueMode}
        quickTagSettings={quickTagSettings}
        onUpdateQuickTagSettings={handleUpdateQuickTagSettings}
        onResetQuickTagSettings={handleResetQuickTagSettings}
        onCreateQuickTag={handleCreateQuickTag}
        showTagInput={generalSettings.showTagInput}
        onFutureButtonClick={() => showToast('Your future is bright')}
        onOpenEmailModal={() => void handleOpenEmailModal()}
      />

      {generalSettings.permanentInsertionMode &&
        isDropZoneActive &&
        docTabs.length > 0 &&
        Boolean(pdfBytes) &&
        typeof document !== 'undefined' &&
        createPortal(
          (() => {
            const topRect = topRibbonDropZoneRef.current?.getBoundingClientRect();
            const topStyle: React.CSSProperties = topRect
              ? {
                  position: 'fixed',
                  top: topRect.top,
                  left: topRect.left,
                  width: topRect.width,
                  height: topRect.height,
                  zIndex: OVERLAY_TIER_Z.TOAST + 110,
                }
              : {
                  position: 'fixed',
                  top: 0,
                  left: 0,
                  right: 0,
                  height: 112,
                  zIndex: OVERLAY_TIER_Z.TOAST + 110,
                };
            return (
              <div
                data-top-ribbon-drop-zone="true"
                style={topStyle}
                onDragEnter={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setIsDropZoneActive(true);
                  setIsTopRibbonDropHovered(true);
                  setHoveredInsertZone(null);
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  if (e.dataTransfer) {
                    e.dataTransfer.dropEffect = 'copy';
                  }
                  setIsDropZoneActive(true);
                  if (!isTopRibbonDropHovered) {
                    setIsTopRibbonDropHovered(true);
                  }
                  if (hoveredInsertZone !== null) {
                    setHoveredInsertZone(null);
                  }
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  clearAllDragHoverState();
                  const files = e.dataTransfer.files;
                  if (files && files.length > 0) {
                    void handleOpenFiles(files, 'drag-drop');
                  }
                }}
                className={`p-2 flex items-center justify-center transition-all select-none ${
                  isTopRibbonDropHovered
                    ? 'bg-blue-600/90 backdrop-blur-[2px]'
                    : 'bg-slate-900/78 backdrop-blur-[2px]'
                }`}
              >
                <div
                  className={`pointer-events-none w-full h-full rounded-lg border-2 border-dashed flex items-center justify-center gap-2.5 px-4 transition-all ${
                    isTopRibbonDropHovered
                      ? 'border-white bg-blue-500/40 shadow-lg ring-2 ring-white/60 text-white'
                      : 'border-blue-300/85 bg-slate-800/70 text-slate-100'
                  }`}
                >
                  <div
                    className={`flex items-center gap-2 px-4 py-1.5 rounded-md border shadow-sm font-semibold text-sm tracking-tight ${
                      isTopRibbonDropHovered
                        ? 'bg-white text-blue-700 border-white'
                        : 'bg-slate-900/90 text-white border-blue-400/60'
                    }`}
                  >
                    <FileUp className="w-4 h-4 shrink-0" />
                    <span>
                      {generalSettings.openPdfsInNewWindow &&
                      generalSettings.openDraggedImportedInNewWindow
                        ? 'Drop here to open in New Window'
                        : 'Drop here to open in New Tab'}
                    </span>
                  </div>
                </div>
              </div>
            );
          })(),
          document.body
        )}

      {/* Full-window drag-and-drop overlay strictly above Print Studio and all active modals when not in insertion mode */}
      {isDropZoneActive &&
        !(effectiveInsertionMode && docTabs.length > 0 && Boolean(pdfBytes)) &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            style={{ zIndex: OVERLAY_TIER_Z.TOAST + 100 }}
            onDragOver={(e) => {
              e.preventDefault();
              e.stopPropagation();
              if (e.dataTransfer) {
                e.dataTransfer.dropEffect = 'copy';
              }
            }}
            onDragLeave={(e) => {
              if (!e.relatedTarget) {
                clearAllDragHoverState();
              }
            }}
            onDrop={(e) => {
              e.preventDefault();
              e.stopPropagation();
              clearAllDragHoverState();
              const files = e.dataTransfer.files;
              if (files && files.length > 0) {
                void handleOpenFiles(files, 'drag-drop');
              }
            }}
            className="fixed inset-0 p-4 bg-slate-900/45 backdrop-blur-[2px] flex items-center justify-center select-none"
          >
            <div className="pointer-events-none w-full h-full rounded-xl border-2 border-dashed border-blue-400 bg-blue-600/15 shadow-2xl flex items-center justify-center">
              <div className="flex items-center gap-2.5 px-5 py-3 rounded-lg bg-white/95 border border-blue-200 shadow-lg text-slate-900 font-semibold text-sm tracking-tight">
                <FileUp className="w-5 h-5 text-blue-600 shrink-0" />
                <span>
                  {docTabs.length > 0 && Boolean(pdfBytes)
                    ? generalSettings.openPdfsInNewWindow &&
                      generalSettings.openDraggedImportedInNewWindow
                      ? 'Drop PDF to open in New Window'
                      : 'Drop PDF to open in New Tab'
                    : 'Drop PDF to open'}
                </span>
              </div>
            </div>
          </div>,
          document.body
        )}
      </div>

      {/* 3. MAIN WORKSPACE */}
      <div className="flex-1 flex min-h-0 relative">
        <main
          style={{ zIndex: BASE_TIER_Z.WORKSPACE_ROOT }}
          className="flex-1 relative flex flex-col min-w-0 bg-[#E4E8EE]"
        >
          {showManualInsertionGlow && docTabs.length > 0 && pdfBytes && (
            <div
              className="pointer-events-none absolute inset-0 transition-all"
              style={{
                zIndex: BASE_TIER_Z.INSERTION_BORDER,
                boxShadow: isDropZoneActive
                  ? 'inset 0 0 28px rgba(37, 99, 235, 0.72), inset 0 0 0 3px rgba(37, 99, 235, 0.95)'
                  : 'inset 0 0 18px rgba(37, 99, 235, 0.5), inset 0 0 0 2px rgba(59, 130, 246, 0.85)',
              }}
            />
          )}
          {searchOpen && docTabs.length > 0 && pdfDoc && (
            <SearchHighlightBar
              query={searchQuery}
              onQueryChange={setSearchQuery}
              matchCount={searchMatches.length}
              activeMatchIndex={activeMatchIdx}
              matches={searchMatches}
              activeIndex={activeMatchIdx}
              focusNonce={searchFocusNonce}
              showScannedOcrPrompt={searchHasUnocrdScannedPage}
              ocrRunningForSearch={Boolean(activeDocTabId && ocrJobsByTab[activeDocTabId])}
              onRunOcrForSearch={handleRunQuickOcr}
              onRunOcrModeForSearch={(mode) => handleRunOcrSpeedMode(mode)}
              onPrev={() => {
                if (searchMatches.length === 0) return;
                const nextIdx =
                  (activeMatchIdx - 1 + searchMatches.length) % searchMatches.length;
                setActiveMatchIdx(nextIdx);
                scrollToSearchMatch(searchMatches[nextIdx]);
              }}
              onNext={() => {
                if (searchMatches.length === 0) return;
                const nextIdx = (activeMatchIdx + 1) % searchMatches.length;
                setActiveMatchIdx(nextIdx);
                scrollToSearchMatch(searchMatches[nextIdx]);
              }}
              onJumpToMatchIndex={(index) => {
                if (index < 0 || index >= searchMatches.length) return;
                setActiveMatchIdx(index);
                scrollToSearchMatch(searchMatches[index]);
              }}
              onTogglePagesPanel={handleTogglePagesPanel}
              isPagesPanelOpen={pagesPanelOpen}
              isBlueprintMode={viewMode === 'blueprint'}
              activeTabId={activeDocTabId}
              docRevision={pdfDocRevision}
              onConvertMatchesToHighlights={handleConvertMatchesToHighlights}
              onClose={() => setSearchOpen(false)}
            />
          )}

          {activeDocTabId && docTabs.find((t) => t.id === activeDocTabId)?.isLoading ? (
            <div className="flex-1 flex items-center justify-center p-6">
              <div className="flex flex-col items-center gap-3 text-center max-w-md px-7 py-6 rounded-xl bg-white/95 border border-slate-200 shadow-sm">
                <Loader2 className="w-7 h-7 text-blue-600 animate-spin" />
                <div className="text-sm font-medium text-slate-800 break-all">
                  Opening {docTabs.find((t) => t.id === activeDocTabId)?.fileName || 'PDF'}...
                </div>
              </div>
            </div>
          ) : docTabs.length === 0 || (!pdfBytes && numPages <= 0) ? (
            <div className="flex-1 flex items-center justify-center p-6">
              {isRestoringWorkspace ? (
                <div className="text-sm font-medium text-slate-600">
                  Restoring local workspace...
                </div>
              ) : (
                <div
                  className={`w-full max-w-xl rounded-xl border-2 border-dashed p-10 flex flex-col items-center text-center transition-colors shadow-sm ${
                    isDropZoneActive
                      ? 'border-blue-600 bg-blue-50/90'
                      : 'border-slate-300 bg-white hover:border-slate-400'
                  }`}
                >
                  <div className="w-12 h-12 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center mb-4 text-blue-600">
                    <FileUp className="w-6 h-6" />
                  </div>
                  <h1 className="text-xl font-semibold text-slate-900 tracking-tight mb-2">
                    Drag and Drop PDFs here
                  </h1>
                  <p className="text-sm text-slate-600 max-w-md mb-6">
                    Open standard PDF documents or previously exported HezPDF files with full editable layers preserved.
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleTriggerOpenFile()}
                    disabled={isBusy}
                    className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold bg-blue-600 hover:bg-blue-700 text-white rounded-md shadow-sm transition-colors disabled:opacity-50 whitespace-nowrap"
                  >
                    <FileUp className="w-4 h-4" />
                    <span>Import</span>
                  </button>
                  <div className="mt-6 pt-5 border-t border-slate-200 w-full flex items-center justify-center gap-2 text-xs text-slate-500">
                    <Lock className="w-3.5 h-3.5 shrink-0 text-slate-400" />
                    <span>
                      PDFs are not sent to the cloud, everything is local on the browser&apos;s cache.
                    </span>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="relative flex-1 min-h-0 flex flex-col">
              <div
                ref={viewportRef}
                data-pdf-viewport="true"
                tabIndex={-1}
                onScroll={() => {
                  handleViewportScroll();
                  if (contextMenu) setContextMenu(null);
                }}
                onPointerEnter={handleViewportPointerEnter}
                onPointerDown={handleViewportPointerDown}
                onPointerMove={handleViewportPointerMove}
                onPointerUp={handleViewportPointerUp}
                onPointerLeave={handleViewportPointerLeave}
                className={`flex-1 overflow-x-hidden overflow-y-auto outline-none ${
                  activeTool === 'hand' ? 'cursor-grab active:cursor-grabbing' : ''
                }`}
              >
              {pdfDoc ||
              (numPages > 0 &&
                activeDocTabId &&
                pageRenderCache.isPdfiumDocRegistered(activeDocTabId, pdfDocRevision)) ? (
                <div
                  style={{ transformOrigin: 'top left' }}
                  className={`w-full flex flex-col items-center justify-start gap-6 ${
                    fitMode === 'fit-width' ? 'p-2' : 'p-12'
                  }`}
                >
                  {(() => {
                    const activeTabKey = activeDocTabId || 'default';
                    const vpClientW = viewportSize.width || viewportRef.current?.clientWidth || 0;
                    return Array.from({ length: numPages }, (_, i) => i + 1).map((pageNum) => {
                      const isInVirtualWindow =
                        pageNum >= virtualWindow.start && pageNum <= virtualWindow.end;
                      const dim = pageDimensions[pageNum] || pageDimensions[1] || {
                        width: 612,
                        height: 792,
                      };
                      const pageWidthPx = Math.max(1, dim.width * scale);
                      const maxPanPx =
                        vpClientW > 0 ? Math.max(0, (pageWidthPx - vpClientW) / 2) : 0;
                      const rawPagePan =
                        localPanByPage[pageNum] !== undefined
                          ? localPanByPage[pageNum]
                          : globalPanX;
                      const pagePanX =
                        maxPanPx > 0.5
                          ? Math.max(-maxPanPx, Math.min(maxPanPx, rawPagePan))
                          : 0;
                      const isInActiveQueue =
                        pageQueueModeActive && activeQueuePageSet.has(pageNum);
                      const otherQueueNames = pageQueueModeActive
                        ? otherQueueNamesByPage.get(pageNum)
                        : undefined;
                      const basePageWrapperStyle: React.CSSProperties = pageQueueModeActive
                        ? isInActiveQueue
                          ? {
                              transformOrigin: 'top left',
                              contain: 'layout style',
                              outline: '3px solid #10B981',
                              boxShadow: '0 0 0 6px rgba(16, 185, 129, 0.28)',
                            }
                          : {
                              transformOrigin: 'top left',
                              contain: 'layout style',
                              outline: '3px solid #F43F5E',
                              boxShadow: '0 0 0 6px rgba(244, 63, 94, 0.22)',
                            }
                        : { transformOrigin: 'top left', contain: 'layout style' };
                      const pageWrapperStyle: React.CSSProperties =
                        pagePanX !== 0
                          ? {
                              ...basePageWrapperStyle,
                              transform: `translate3d(${-pagePanX}px, 0, 0)`,
                            }
                          : basePageWrapperStyle;
                      return (
                        <div
                          key={`${activeDocTabId}-${pageNum}`}
                          data-page-number={pageNum}
                          ref={(el) => {
                            pageRefs.current[pageNum] = el;
                          }}
                          style={pageWrapperStyle}
                          className="relative shrink-0"
                        >
                          {pageQueueModeActive && (
                            <div className="pointer-events-none select-none absolute top-2.5 right-2.5 z-30 flex flex-col items-end gap-1">
                              <span
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold shadow-sm border ${
                                  isInActiveQueue && activePageQueue
                                    ? 'bg-emerald-600/95 text-white border-emerald-400/80'
                                    : 'bg-rose-600/92 text-white border-rose-400/80'
                                }`}
                              >
                                {isInActiveQueue && activePageQueue
                                  ? `✓ ${activePageQueue.name}`
                                  : activePageQueue
                                  ? `Not in ${activePageQueue.name}`
                                  : 'Not in Queue'}
                              </span>
                              {otherQueueNames && otherQueueNames.length > 0 && (
                                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium bg-slate-800/85 text-slate-100 border border-slate-600/75 shadow-sm">
                                  Also in: {otherQueueNames.join(', ')}
                                </span>
                              )}
                            </div>
                          )}
                          {isInVirtualWindow ? (
                            <PdfPageErrorBoundary
                              resetKey={`${activeTabKey}:${pdfDocRevision}:${pageNum}`}
                              pageNumber={pageNum}
                              widthPx={pageWidthPx}
                              heightPx={Math.max(1, dim.height * scale)}
                            >
                              <PdfPageCanvas
                                pdfDoc={pdfDoc}
                                pageNumber={pageNum}
                                initialWidthPt={pageDimensions[pageNum]?.width}
                                initialHeightPt={pageDimensions[pageNum]?.height}
                                scale={scale}
                                renderScale={pageNum === currentPage ? renderScale : neighborRenderScale}
                                inspectScale={inspectScale}
                                isInspectPeekActive={isInspectPeekActive}
                                isPrimaryPage={pageNum === currentPage}
                                isBlueprintMode={viewMode === 'blueprint'}
                                onPrimaryRenderComplete={handlePrimaryPageRenderComplete}
                                activeTool={activeTool}
                                activeStyle={activeStyle}
                                distanceScale={distanceScale}
                                measureSettings={measureSettings}
                                activeStamp={activeTool === 'signature' ? activeSignature : activeStamp}
                                pendingTypewriterText={pendingTypewriterText}
                                onConsumePendingTypewriterText={handleConsumePendingTypewriterText}
                                focusTextareaRequest={focusTextareaRequest}
                                restoreRichTextFocusNonce={restoreRichTextFocusNonce}
                                onManualTextEdit={handleCanvasManualTextEdit}
                                onCommitStampSize={handleCommitStampSize}
                                pendingCursorPaste={pendingCursorPaste}
                                onPlaceCursorPaste={handlePlaceCursorPaste}
                                annotations={annotationsByPage[pageNum] ?? emptyAnnotationsRef.current}
                                selectedAnnotationIds={selectedAnnotationIds}
                                searchMatches={searchMatchesByPage[pageNum] ?? emptySearchMatchesRef.current}
                                activeSearchMatchId={searchMatches[activeMatchIdx]?.id ?? null}
                                ocrBlocks={ocrBlocksByPage[pageNum] ?? emptyOcrBlocksRef.current}
                                showOcrOverlay={false}
                                docKey={activeTabKey}
                                docRevision={pdfDocRevision}
                                showPostOcrHeadsUp={Boolean(
                                  activeDocTabId && postOcrHeadsUpByTab[activeDocTabId]
                                )}
                                detectedRasterLines={detectedLinesByPage[pageNum]}
                                skipAutoLineDetect={Boolean(
                                  activeDocTabId &&
                                    (deskewJobsByTab[activeDocTabId] ||
                                      autoScanRunningByTab[activeDocTabId])
                                )}
                                showRasterLineDebugOverlay={showRasterLineDebugOverlay}
                                onPageTriage={handlePageTriage}
                                onDetectedRasterLines={handleDetectedRasterLines}
                                globalSnapEnabled={globalSnapEnabled}
                                toolSnapSettings={toolSnapSettings}
                                snapProximity={snapProximity}
                                snapOffsetSettings={snapOffsetSettings}
                                showUnsnappedCrosshairs={showUnsnappedCrosshairs}
                                ctrlPressed={ctrlPressed}
                                shiftPressed={shiftPressed}
                                inspectorPickActive={snapSettingsOpen && snapModalTab === 'inspector'}
                                activeDebugHighlight={
                                  snapSettingsOpen && snapModalTab === 'inspector'
                                    ? activeDebugHighlight
                                    : null
                                }
                                onDebugCanvasPick={handleDebugCanvasPick}
                                onSelectAnnotations={handleSelectAnnotations}
                                onAddAnnotation={handleAddAnnotation}
                                onUpdateAnnotation={handleUpdateAnnotation}
                                onBatchUpdateAnnotations={handleBatchUpdateAnnotations}
                                onBeginAnnotationEdit={recordHistory}
                                onDeleteAnnotation={handleCanvasDeleteAnnotation}
                                onPageDimensions={handlePageDimensions}
                                onAnnotationContextMenu={handleCanvasAnnotationContextMenu}
                                onSnapshotCaptured={handleCanvasSnapshotCaptured}
                                onTextCopied={handleCanvasTextCopied}
                                onRichTextSelectionChange={setRichTextSelection}
                                onRichTextShortcut={handleRichTextShortcut}
                                onSanitizationNotice={showToast}
                                onRenderError={handleCanvasRenderError}
                                columnSelectMode={columnSelectMode}
                                altPressed={altPressed}
                                columnSelection={
                                  columnSelection?.pageNumber === pageNum
                                    ? columnSelection
                                    : null
                                }
                                onChangeColumnSelection={setColumnSelection}
                                onSelectColumnMode={handleSelectColumnMode}
                                onColumnSelectionToast={showToast}
                                textSelectIncludeTextAnnots={textSelectIncludeTextAnnots}
                                textSelectCopyFormat={textSelectCopyFormat}
                                onHoveredAnnotChange={handleHoveredAnnotChange}
                                onHandInteractionTarget={handleHandInteractionTarget}
                              />
                            </PdfPageErrorBoundary>
                          ) : (
                            <VirtualizedPagePlaceholder
                              tabId={activeTabKey}
                              revision={pdfDocRevision}
                              pageNumber={pageNum}
                              widthPx={Math.max(1, dim.width * scale)}
                              heightPx={Math.max(1, dim.height * scale)}
                            />
                          )}
                        </div>
                      );
                    });
                  })()}
                </div>
              ) : (
                <div className="w-full h-full flex items-center justify-center text-sm text-slate-500">
                  Preparing PDF canvas...
                </div>
              )}
              </div>

              {(() => {
                const vpClientW = viewportSize.width || viewportRef.current?.clientWidth || 0;
                const activeDim = pageDimensions[currentPage] || pageDimensions[1] || {
                  width: 612,
                  height: 792,
                };
                const activePageWidthPx = Math.max(1, activeDim.width * scale);
                const activeMaxPanPx =
                  vpClientW > 0 ? Math.max(0, (activePageWidthPx - vpClientW) / 2) : 0;
                if (activeMaxPanPx <= 1 || vpClientW <= 0) return null;
                const trackWidthPx = Math.max(80, vpClientW - 24);
                const thumbWidthPx = Math.max(
                  36,
                  Math.min(
                    trackWidthPx,
                    Math.round(trackWidthPx * (vpClientW / activePageWidthPx))
                  )
                );
                const maxThumbTravelPx = Math.max(1, trackWidthPx - thumbWidthPx);
                const rawActivePan =
                  localPanByPage[currentPage] !== undefined
                    ? localPanByPage[currentPage]
                    : globalPanX;
                const clampedActivePanX = Math.max(
                  -activeMaxPanPx,
                  Math.min(activeMaxPanPx, rawActivePan)
                );
                const panFraction =
                  (clampedActivePanX + activeMaxPanPx) / (2 * activeMaxPanPx);
                const thumbLeftPx = panFraction * maxThumbTravelPx;
                const applyScrollbarPan = (nextPanX: number) => {
                  const isLocalActivePan =
                    Math.abs(globalPanXRef.current) > activeMaxPanPx + 0.5 ||
                    localPanByPageRef.current[currentPage] !== undefined;
                  if (isLocalActivePan) {
                    localPanByPageRef.current = {
                      ...localPanByPageRef.current,
                      [currentPage]: nextPanX,
                    };
                    setLocalPanByPage(localPanByPageRef.current);
                  } else {
                    globalPanXRef.current = nextPanX;
                    setGlobalPanX(nextPanX);
                    if (activeDocTabIdRef.current && viewportRef.current) {
                      tabScrollMapRef.current[activeDocTabIdRef.current] = {
                        left: nextPanX,
                        top: viewportRef.current.scrollTop,
                      };
                    }
                  }
                };
                return (
                  <div
                    className="absolute left-2 right-4 bottom-1.5 h-2.5 z-20 rounded-full bg-slate-900/15 hover:bg-slate-900/25 transition-colors cursor-pointer select-none"
                    onPointerDown={(e) => {
                      if (e.button !== 0) return;
                      e.stopPropagation();
                      const trackRect = e.currentTarget.getBoundingClientRect();
                      const clickX = e.clientX - trackRect.left - thumbWidthPx / 2;
                      const travel = Math.max(1, trackRect.width - thumbWidthPx);
                      const nextFraction = Math.max(0, Math.min(1, clickX / travel));
                      const nextPanX =
                        -activeMaxPanPx + nextFraction * (2 * activeMaxPanPx);
                      applyScrollbarPan(nextPanX);
                    }}
                  >
                    <div
                      style={{
                        width: `${thumbWidthPx}px`,
                        transform: `translate3d(${thumbLeftPx}px, 0, 0)`,
                      }}
                      className="h-full rounded-full bg-slate-600/75 hover:bg-slate-700/90 active:bg-slate-800 transition-colors cursor-grab active:cursor-grabbing"
                      onPointerDown={(e) => {
                        if (e.button !== 0) return;
                        e.stopPropagation();
                        e.preventDefault();
                        const trackEl = e.currentTarget.parentElement;
                        const startClientX = e.clientX;
                        const startPanX = clampedActivePanX;
                        const onMove = (ev: PointerEvent) => {
                          const trackW = trackEl?.clientWidth || trackWidthPx;
                          const travel = Math.max(1, trackW - thumbWidthPx);
                          const deltaX = ev.clientX - startClientX;
                          const deltaPan = (deltaX / travel) * (2 * activeMaxPanPx);
                          const nextPanX = Math.max(
                            -activeMaxPanPx,
                            Math.min(activeMaxPanPx, startPanX + deltaPan)
                          );
                          applyScrollbarPan(nextPanX);
                        };
                        const onUp = () => {
                          window.removeEventListener('pointermove', onMove);
                          window.removeEventListener('pointerup', onUp);
                        };
                        window.addEventListener('pointermove', onMove);
                        window.addEventListener('pointerup', onUp);
                      }}
                    />
                  </div>
                );
              })()}

              {effectiveInsertionMode &&
                isDropZoneActive &&
                typeof document !== 'undefined' &&
                createPortal(
                  (() => {
                    const vpRect = viewportRef.current?.getBoundingClientRect();
                    const topRect = topRibbonDropZoneRef.current?.getBoundingClientRect();
                    const overlayStyle: React.CSSProperties =
                      vpRect && vpRect.width > 0 && vpRect.height > 0
                        ? {
                            position: 'fixed',
                            top: vpRect.top,
                            left: vpRect.left,
                            width: vpRect.width,
                            height: vpRect.height,
                            zIndex: OVERLAY_TIER_Z.TOAST + 100,
                          }
                        : {
                            position: 'fixed',
                            top: topRect ? topRect.bottom : 112,
                            left: 0,
                            right: 0,
                            bottom: 0,
                            zIndex: OVERLAY_TIER_Z.TOAST + 100,
                          };
                    return (
                      <div
                        style={overlayStyle}
                        className="flex flex-col bg-slate-900/20 backdrop-blur-[1px]"
                      >
                        {activeDropSeam !== null && (
                          <div
                            aria-hidden="true"
                            style={{ top: `${activeDropSeam.seamFraction * 100}%` }}
                            className="pointer-events-none absolute inset-x-3 border-t border-dashed border-blue-500/70"
                          />
                        )}
                        {dynamicInsertionZones.map((zone, zoneIdx) => {
                          const isHovered = hoveredInsertZone === zone.id;
                          const isCompactZone = zone.heightPct < 18;
                          const padClass =
                            zoneIdx === 0
                              ? 'px-3 pt-2.5 pb-1'
                              : zoneIdx === dynamicInsertionZones.length - 1
                              ? 'px-3 pt-1 pb-2.5'
                              : 'px-3 py-1';
                          return (
                            <div
                              key={zone.id}
                              data-insert-drop-zone={zone.id}
                              style={{ height: `${zone.heightPct}%` }}
                              onDragEnter={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                lastDragClientYRef.current = e.clientY;
                                syncActiveDropSeam(e.clientY);
                                setIsDropZoneActive(true);
                                setIsTopRibbonDropHovered(false);
                                setHoveredInsertZone(zone.id);
                              }}
                              onDragOver={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                if (e.dataTransfer) {
                                  e.dataTransfer.dropEffect = 'copy';
                                }
                                lastDragClientYRef.current = e.clientY;
                                syncActiveDropSeam(e.clientY);
                                setIsDropZoneActive(true);
                                if (isTopRibbonDropHovered) {
                                  setIsTopRibbonDropHovered(false);
                                }
                                if (hoveredInsertZone !== zone.id) {
                                  setHoveredInsertZone(zone.id);
                                }
                              }}
                              onDrop={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                clearAllDragHoverState();
                                const files = e.dataTransfer.files;
                                if (files && files.length > 0) {
                                  void handleInsertFilesAtPlacement(
                                    files,
                                    zone.placement,
                                    zone.afterPageNumber
                                  );
                                }
                              }}
                              className={`w-full min-h-0 flex ${padClass}`}
                            >
                              <div
                                className={`w-full h-full rounded-lg border-2 border-dashed flex flex-col items-center justify-center text-center px-6 transition-all select-none ${
                                  isHovered
                                    ? 'border-blue-600 bg-blue-600/25 shadow-lg ring-2 ring-blue-500/60'
                                    : 'border-blue-400/90 bg-white/80 hover:bg-blue-50/85'
                                }`}
                              >
                                <div
                                  className={`pointer-events-none flex items-center gap-2.5 rounded-md shadow-sm border ${
                                    isCompactZone ? 'px-3 py-1' : 'px-4 py-2'
                                  } ${
                                    isHovered
                                      ? 'bg-blue-600 text-white border-blue-700'
                                      : 'bg-white/95 text-slate-900 border-slate-200'
                                  }`}
                                >
                                  {zone.placement === 'start' ? (
                                    <ArrowUpToLine className="w-4 h-4 shrink-0" />
                                  ) : zone.placement === 'after-page' ? (
                                    <FileUp className="w-4 h-4 shrink-0" />
                                  ) : (
                                    <ArrowDownToLine className="w-4 h-4 shrink-0" />
                                  )}
                                  <span
                                    className={`font-semibold tracking-tight tabular-nums ${
                                      isCompactZone ? 'text-xs' : 'text-sm'
                                    }`}
                                  >
                                    {zone.title}
                                  </span>
                                  <span
                                    className={`text-xs tabular-nums ${
                                      isHovered ? 'text-blue-100' : 'text-slate-500'
                                    }`}
                                  >
                                    · {zone.subtitle}
                                  </span>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })(),
                  document.body
                )}
            </div>
          )}

          {/* Unified Bottom-Right Non-Blocking Progress Stack (OCR, Deskew, Background Activity Pill) */}
          <div
            style={{ zIndex: BASE_TIER_Z.SEARCH_BAR }}
            className={`pointer-events-none fixed right-5 flex flex-col items-end gap-2 ${
              activeDocTabId && straightenInspectionByTab[activeDocTabId]
                ? 'bottom-44 lg:bottom-4'
                : 'bottom-4'
            }`}
          >
            {activeDocTabId && ocrJobsByTab[activeDocTabId] && (
              <OcrProgressCard
                stacked={true}
                job={ocrJobsByTab[activeDocTabId]}
                dragResetKey={`${activeDocTabId}:${floatingWindowResetNonce}`}
                onCancel={() => cancelOcrJobForTab(activeDocTabId)}
              />
            )}

            {activeDocTabId && deskewJobsByTab[activeDocTabId] && (
              <DeskewProgressCard
                stacked={true}
                job={deskewJobsByTab[activeDocTabId]}
                hasInspectionBar={Boolean(straightenInspectionByTab[activeDocTabId])}
                dragResetKey={`${activeDocTabId}:${floatingWindowResetNonce}`}
                onCancel={() => cancelDeskewJobForTab(activeDocTabId)}
              />
            )}

            <BackgroundActivityPillHost
              activeTabId={activeDocTabId}
              hasDocument={Boolean(pdfDoc || numPages > 0)}
              sanitizeProgress={
                activeDocTabId ? bgSanitizeProgressByTab[activeDocTabId] ?? null : null
              }
              structuralUndoStatus={structuralUndoStatus}
              isCachePaused={userCachePaused}
              onToggleCachePaused={handleToggleCachePaused}
              getMemoryBreakdown={getLiveMemoryBreakdown}
              onResetGpuCrashCap={handleResetGpuCrashCap}
              manualOpen={activityMonitorManualOpen}
              onDismissManual={handleDismissActivityMonitor}
              hardwareInfo={desktopHardwareInfo}
              renderEngineStatus={renderEngineStatus}
              ramBudgetMode={effectiveRamBudgetMode}
              onPopoverOpenChange={setActivityPillPopoverOpen}
            />
          </div>

          {/* Non-blocking Scan Straightening Inspection Bar (Cycle / Keep / Revert / Keep All When Done / Keep All / Revert All / Run OCR) */}
          {activeDocTabId && straightenInspectionByTab[activeDocTabId] && (() => {
            const insp = straightenInspectionByTab[activeDocTabId]!;
            const activeJob = deskewJobsByTab[activeDocTabId];
            return (
              <StraightenInspectionBar
                inspection={insp}
                isBusy={isRevertingStraighten}
                isBatchRunning={Boolean(activeJob)}
                keepAllWhenDone={Boolean(activeJob?.keepAllWhenDone)}
                ocrRunning={Boolean(ocrJobsByTab[activeDocTabId])}
                dragResetKey={`${activeDocTabId}:${floatingWindowResetNonce}`}
                onKeep={handleKeepStraighten}
                onRevert={() => void handleRevertStraighten()}
                onKeepAll={handleKeepAllStraighten}
                onRevertAll={() => void handleRevertAllStraighten()}
                onToggleKeepAllWhenDone={handleToggleKeepAllWhenDone}
                onCyclePage={handleCycleStraightenPage}
                onRunOcr={(mode) => {
                  void handleRunOcrSpeedMode(mode);
                }}
              />
            );
          })()}

          {/* Toast notification */}
          {toast && (
            <OverlayPortal id="app-toast">
              {() => (
                <div
                  style={{ zIndex: OVERLAY_TIER_Z.TOAST }}
                  className={`${
                    toastAction ? 'pointer-events-auto flex items-center gap-2.5' : 'pointer-events-none'
                  } fixed left-1/2 -translate-x-1/2 px-4 py-2 bg-slate-900 text-white text-xs font-medium rounded-md shadow-lg ${
                    activeDocTabId && straightenInspectionByTab[activeDocTabId]
                      ? 'bottom-44 lg:bottom-4'
                      : 'bottom-4'
                  }`}
                >
                  <span>{toast}</span>
                  {toastAction && (
                    <button
                      type="button"
                      onClick={() => {
                        const action = toastAction;
                        setToast(null);
                        setToastAction(null);
                        action.onClick();
                      }}
                      className="px-2 py-0.5 rounded bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-semibold transition-colors whitespace-nowrap"
                    >
                      {toastAction.label}
                    </button>
                  )}
                </div>
              )}
            </OverlayPortal>
          )}
        </main>
      </div>

      {/* RIGHT-CLICK ANNOTATION CONTEXT MENU */}
      {contextMenu && (
        <OverlayPortal id="annotation-context-menu">
          {({ zIndex, bringToFront }) => (
            <div
              onPointerDownCapture={bringToFront}
              onMouseDown={(e) => e.stopPropagation()}
              style={{ left: contextMenu.x, top: contextMenu.y, zIndex }}
              className="fixed w-48 bg-white border border-slate-200 rounded-md shadow-xl py-1 text-xs text-slate-800 select-none"
            >
          <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400 border-b border-slate-100">
            {selectedAnnotationIds.length > 1
              ? `${selectedAnnotationIds.length} annotations`
              : contextMenu.typeLabel}
          </div>
          {selectedAnnotationIds.length <= 1 && contextMenu.annotType === 'form-textfield' && (
            <>
              <button
                type="button"
                onClick={() => {
                  performCopyOrCut(false);
                  setContextMenu(null);
                }}
                className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-blue-50 hover:text-blue-700 text-left font-medium"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>Copy</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setFormFieldPropsAnnotId(contextMenu.annotId);
                  setContextMenu(null);
                }}
                className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-blue-50 hover:text-blue-700 text-left font-medium"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>Properties...</span>
              </button>
              <div className="my-1 border-t border-slate-100" />
            </>
          )}
          <button
            type="button"
            onClick={() => handleReorderSelected('front')}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-blue-50 hover:text-blue-700 text-left"
          >
            <ArrowUpToLine className="w-3.5 h-3.5" />
            <span>Bring to Front</span>
          </button>
          <button
            type="button"
            onClick={() => handleReorderSelected('forward')}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-blue-50 hover:text-blue-700 text-left"
          >
            <ArrowUp className="w-3.5 h-3.5" />
            <span>Move Up</span>
          </button>
          <button
            type="button"
            onClick={() => handleReorderSelected('backward')}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-blue-50 hover:text-blue-700 text-left"
          >
            <ArrowDown className="w-3.5 h-3.5" />
            <span>Move Down</span>
          </button>
          <button
            type="button"
            onClick={() => handleReorderSelected('back')}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-blue-50 hover:text-blue-700 text-left"
          >
            <ArrowDownToLine className="w-3.5 h-3.5" />
            <span>Send to Bottom</span>
          </button>
          <div className="my-1 border-t border-slate-100" />
          <button
            type="button"
            onClick={() => {
              handleDuplicateSelected();
              setContextMenu(null);
            }}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-slate-100 text-left"
          >
            <Copy className="w-3.5 h-3.5" />
            <span>Duplicate</span>
          </button>
          <button
            type="button"
            onClick={() => {
              handleDeleteAnnotations(selectedAnnotationIds);
              setContextMenu(null);
            }}
            className="w-full px-3 py-1.5 flex items-center gap-2 text-red-600 hover:bg-red-50 text-left"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Delete</span>
          </button>
            </div>
          )}
        </OverlayPortal>
      )}

      {/* MODALS */}
      {rotateModalOpen && (
        <RotatePagesModal
          currentPage={currentPage}
          numPages={numPages}
          onClose={() => setRotateModalOpen(false)}
          onApply={handleApplyRotateModal}
        />
      )}

      {docTabs.map((tab) => {
        if (!tabUiByTabId[tab.id]?.emailModalOpen) return null;
        const isActive = tab.id === activeDocTabId;
        const tabPdfBytes = isActive ? pdfBytes : tab.pdfBytes;
        const cachedTabDoc = tabPdfBytes
          ? pageRenderCache.getCachedTabPdfDoc(tab.id, tabPdfBytes)
          : null;
        const tabNumPages = isActive
          ? numPages
          : cachedTabDoc?.numPages ?? Math.max(0, Object.keys(tab.pageDimensions || {}).length);
        if (!tabPdfBytes || tabNumPages <= 0) return null;

        const tabFilePath = tab.filePath ?? null;
        const hasBrowserHandle = Boolean(savedFileHandleByTabRef.current[tab.id]);
        const canSaveInPlaceNow = Boolean(
          (getDesktopBridge()?.saveFileInPlace && tabFilePath) || hasBrowserHandle
        );
        const tabRevision = isActive ? pdfDocRevision : pageRenderCache.getTabRevision(tab.id);
        const tabIsBlueprint = isActive ? viewMode === 'blueprint' : tab.viewMode === 'blueprint';

        const openTabOptions: EmailOpenTabOption[] = docTabs
          .filter((t) => {
            if (t.id === tab.id) return false;
            const b = t.id === activeDocTabId ? pdfBytes : t.pdfBytes;
            return Boolean(b);
          })
          .map((t) => {
            const tIsActive = t.id === activeDocTabId;
            const tBytes = (tIsActive ? pdfBytes : t.pdfBytes)!;
            const tCachedDoc = pageRenderCache.getCachedTabPdfDoc(t.id, tBytes);
            const tNumPages = tIsActive
              ? Math.max(1, numPages)
              : Math.max(1, tCachedDoc?.numPages ?? Object.keys(t.pageDimensions || {}).length);
            const tRevision = tIsActive ? pdfDocRevision : pageRenderCache.getTabRevision(t.id);
            return {
              id: t.id,
              fileName: (tIsActive ? fileName : t.fileName) || 'Document.pdf',
              filePath: t.filePath ?? null,
              pdfBytes: tBytes,
              annotations: tIsActive ? annotations : t.annotations,
              defaultMeasureSettings: tIsActive ? measureSettings : t.measureSettings,
              currentPage: tIsActive ? currentPage : t.currentPage || 1,
              numPages: tNumPages,
              pageQueues: tIsActive ? pageQueues : t.pageQueues || [],
              activePageQueueId: tIsActive ? activePageQueueId : t.activePageQueueId ?? null,
              isDirty: Boolean(dirtyTabIds[t.id]),
              hasIngestedAnnotations: Boolean(ingestedTabIds[t.id]),
              isBlueprintMode: tIsActive ? viewMode === 'blueprint' : t.viewMode === 'blueprint',
              sheetMetaByPage: getCachedBlueprintSheetMeta(t.id, tRevision),
              pdfDocRevision: tRevision,
              ocrBlocks: tIsActive ? ocrBlocks : t.ocrBlocks || [],
            };
          });

        return (
          <EmailCompressModal
            key={tab.id}
            isVisible={isActive}
            activeTabId={tab.id}
            fileName={(isActive ? fileName : tab.fileName) || 'Document.pdf'}
            filePath={tabFilePath}
            sourcePdfBytes={tabPdfBytes}
            annotations={isActive ? annotations : tab.annotations}
            defaultMeasureSettings={isActive ? measureSettings : tab.measureSettings}
            currentPage={isActive ? currentPage : tab.currentPage || 1}
            numPages={tabNumPages}
            pageQueues={isActive ? pageQueues : tab.pageQueues || []}
            activePageQueueId={isActive ? activePageQueueId : tab.activePageQueueId ?? null}
            isDirty={Boolean(dirtyTabIds[tab.id])}
            isUntitled={!tabFilePath && !hasBrowserHandle}
            hasIngestedAnnotations={Boolean(ingestedTabIds[tab.id])}
            canSaveInPlace={canSaveInPlaceNow}
            openTabs={openTabOptions}
            isBlueprintMode={tabIsBlueprint}
            sheetMetaByPage={getCachedBlueprintSheetMeta(tab.id, tabRevision)}
            pdfDocRevision={tabRevision}
            ocrBlocks={isActive ? ocrBlocks : tab.ocrBlocks || []}
            onBuildScopeBytes={handleBuildEmailScopeBytes}
            onSaveAllPages={handleSaveEmailAllPages}
            onSaveExtractedPages={handleSaveEmailExtractedPages}
            onSaveCompressedCopy={handleSaveCompressedCopy}
            pageCacheBudgetMb={effectiveRamBudgetMb}
            onClose={() => setEmailModalOpenForTab(tab.id, false)}
            onToast={showToast}
          />
        );
      })}

      {pageModalMode && (
        <PageActionModal
          mode={pageModalMode}
          currentPage={currentPage}
          numPages={numPages}
          canOverwriteOriginal={Boolean(
            (activeDocTabId &&
              docTabs.find((t) => t.id === activeDocTabId)?.filePath) ||
              (activeDocTabId && savedFileHandleByTabRef.current[activeDocTabId])
          )}
          sourceFileName={fileName}
          onClose={() => setPageModalMode(null)}
          onInsertBlank={handleInsertBlank}
          onMergePdf={handleMergeExternalPdf}
          onStartInsertionMode={
            generalSettings.permanentInsertionMode
              ? undefined
              : () => {
                  setInsertionMode(true);
                  setPageModalMode(null);
                  showToast(
                    'Insertion Mode active — drag & drop PDF files onto viewport zones to choose placement.'
                  );
                }
          }
          onDeletePages={handleDeletePages}
          onExtractPages={handleExtractPages}
          onExtractPerPage={(rangeStr) => {
            setPageModalMode(null);
            setExportIndividualModalState({ open: true, initialCustomRange: rangeStr });
          }}
        />
      )}

      {exportIndividualModalState.open && pdfBytes && numPages > 0 && (
        <ExportIndividualPdfsModal
          open={exportIndividualModalState.open}
          numPages={numPages}
          isBlueprintMode={viewMode === 'blueprint'}
          sourceFileName={fileName || 'Document.pdf'}
          ocrBlocks={ocrBlocks}
          sheetMetaByPage={exportIndividualSheetMetaMap}
          sheetMetaTabId={activeDocTabId || 'default'}
          sheetMetaRevision={pdfDocRevision}
          pageQueues={pageQueues}
          activePageQueueId={activePageQueueId}
          initialCustomRange={exportIndividualModalState.initialCustomRange}
          onJumpToPage={jumpToPage}
          onClose={() => setExportIndividualModalState({ open: false })}
          onExport={handleRunExportIndividualPdfs}
        />
      )}

      {insertionModalOpen && insertionMode && (
        <InsertionModeModal
          currentPage={currentPage}
          numPages={numPages}
          importedGroupCount={importedPageGroups.length}
          onImportFiles={(placement) => {
            setPendingInsertPlacement(placement);
            insertFileInputRef.current?.click();
          }}
          onOpenPageGroups={() => {
            setInsertionModalOpen(false);
            setSnapModalTab('groups');
            setSnapSettingsOpen(true);
          }}
          onTurnOff={() => {
            setInsertionMode(false);
            setInsertionModalOpen(false);
            showToast('Insertion Mode turned off.');
          }}
          onClose={() => setInsertionModalOpen(false)}
        />
      )}

      {exportDiagnostic && (
        <ExportDiagnosticModal
          report={exportDiagnostic}
          onClose={() => setExportDiagnostic(null)}
        />
      )}

      {exportSanitizationNotice && (
        <ExportSanitizationModal
          summary={exportSanitizationNotice}
          onClose={() => setExportSanitizationNotice(null)}
        />
      )}

      <PrintStudioModal
        open={printModalOpen && Boolean(pdfDoc) && numPages > 0}
        pdfDoc={pdfDoc}
        tabId={activeDocTabId || 'default'}
        docRevision={pdfDocRevision}
        currentPage={currentPage}
        numPages={numPages}
        isBlueprintMode={viewMode === 'blueprint'}
        virtualWindow={virtualWindow}
        pageDimensions={pageDimensions}
        annotations={annotations}
        measureSettings={measureSettings}
        distanceScale={distanceScale}
        pageQueues={pageQueues}
        activePageQueueId={activePageQueueId}
        printHistory={printHistory}
        onDeletePrintHistoryEntry={handleDeletePrintHistoryEntry}
        onClearPrintHistory={handleClearPrintHistory}
        onSetQueuePages={handleSetQueuePages}
        onCreateQueueWithPages={handleCreateQueueWithPages}
        settings={activePrintSettings}
        onChangeSettings={handleChangePrintSettings}
        isPreparing={isRenderingExactPrint}
        progress={printProgress}
        onCancelPrepare={handleCancelHtmlPrint}
        getMainViewportSnapshot={getMainViewportSnapshot}
        onPrint={(params) => void handleExecuteHtmlPrint(params)}
        onClose={() => {
          if (!isRenderingExactPrint) {
            setPrintModalOpen(false);
          }
        }}
      />

      {signatureStampsModalScope && (
        <SignatureStampsModal
          scope={signatureStampsModalScope}
          stamps={stamps}
          activeStampId={
            signatureStampsModalScope === 'signature'
              ? activeSignature?.id ?? null
              : activeStamp?.id ?? null
          }
          onChangeStamps={setStamps}
          onSelectAndArmStamp={(item) => {
            const isSig = item.kind === 'signature-image';
            if (isSig) {
              setActiveSignature(item);
              setActiveTool('signature');
              setLastCreationTool('signature');
            } else {
              setActiveStamp(item);
              setActiveTool('stamp');
              setLastCreationTool('stamp');
            }
            setLockedTool(null);
            setSelectedAnnotationIds([]);
            setActiveTab('home');
            setSignatureStampsModalScope(null);
            showToast(`Click anywhere on a page to place "${item.label}".`);
          }}
          onClose={() => setSignatureStampsModalScope(null)}
        />
      )}

      {clipboardModalOpen && (
        <ClipboardModal
          clipboard={clipboard}
          history={clipboardHistory}
          onClose={() => setClipboardModalOpen(false)}
          onPasteToPage={handlePasteClipboard}
          onClear={() => {
            setClipboard(null);
            if (clipboardHistory.length === 0) {
              setClipboardModalOpen(false);
            }
          }}
          onSelectHistoryItem={handleSelectClipboardHistoryItem}
          onPasteHistoryItem={handlePasteClipboardHistoryItem}
          onRemoveHistoryItem={handleRemoveClipboardHistoryItem}
          onClearHistory={handleClearClipboardHistory}
        />
      )}

      {ocrOptionsModalOpen && activeDocTabId && (
        <OcrOptionsModal
          currentPage={currentPage}
          numPages={numPages}
          defaultSpeedMode={ocrOptionsDefaultSpeedMode}
          onClose={() => setOcrOptionsModalOpen(false)}
          onStart={(pages, speedMode) => {
            setOcrOptionsModalOpen(false);
            void startBackgroundOcrJob(activeDocTabId, pages, speedMode);
          }}
        />
      )}

      {fixScanModalOpen && activeDocTabId && pdfBytes && (() => {
        const tabHist = pageTransformHistoryByTabRef.current[activeDocTabId] || {};
        const rotatedPages = Object.entries(tabHist)
          .filter(([, entry]) => (((entry.coarseDeg + entry.manualDeg) % 360) + 360) % 360 !== 0)
          .map(([pStr]) => Number(pStr));
        const colorCleanedPages = Object.entries(tabHist)
          .filter(([, entry]) => Boolean(entry.isColorCleaned))
          .map(([pStr]) => Number(pStr));
        return (
          <FixScanModal
            currentPage={currentPage}
            numPages={numPages}
            ocrPageMeta={ocrPageMeta}
            deskewDiagnostics={deskewDiagnosticsByTab[activeDocTabId] || {}}
            rotatedPages={rotatedPages}
            colorCleanedPages={colorCleanedPages}
            hasOriginalBytes={Boolean(originalRawPdfBytes)}
            isBusy={isBusy || Boolean(deskewJobsByTab[activeDocTabId])}
            onClose={() => setFixScanModalOpen(false)}
            onRunFixScan={handleRunFixScan}
            onRevertScanFix={handleRevertScanFix}
          />
        );
      })()}

      {snapSettingsOpen && (
        <SnapSettingsModal
          proximity={snapProximity}
          onChange={handleUpdateSnapProximity}
          onResetDefaults={() => handleUpdateSnapProximity({ ...DEFAULT_SNAP_PROXIMITY })}
          currentScale={scale}
          distanceScale={distanceScale}
          showUnsnappedCrosshairs={showUnsnappedCrosshairs}
          onToggleUnsnappedCrosshairs={handleToggleUnsnappedCrosshairs}
          onClose={() => {
            setSnapSettingsOpen(false);
            setActiveDebugHighlight(null);
          }}
          pdfDoc={pdfDoc}
          currentPage={currentPage}
          numPages={numPages}
          activeTab={snapModalTab}
          onTabChange={(tab) => {
            setSnapModalTab(tab);
            if (tab !== 'inspector') {
              setActiveDebugHighlight(null);
            }
          }}
          generalSettings={generalSettings}
          onChangeGeneralSettings={handleUpdateGeneralSettings}
          onResetGeneralSettings={() =>
            handleUpdateGeneralSettings({
              ...DEFAULT_GENERAL_APP_SETTINGS,
              ramBudgetMode: hasDesktopHardwareTelemetry ? 'auto' : 'manual',
              pageCacheBudgetMb: DEFAULT_RAM_TARGET_MB,
            })
          }
          sampleFileName={fileName || 'Document.pdf'}
          getMemoryBreakdown={getLiveMemoryBreakdown}
          onResetGpuCrashCap={handleResetGpuCrashCap}
          activityMonitorManualOpen={activityMonitorManualOpen}
          onToggleActivityMonitor={handleToggleActivityMonitor}
          hardwareInfo={desktopHardwareInfo}
          renderEngineStatus={renderEngineStatus}
          hasDesktopHardwareTelemetry={hasDesktopHardwareTelemetry}
          computedAutoRamTargetMb={computedAutoRamTargetMb}
          getPerformanceDiagnostics={getLivePerformanceDiagnostics}
          onResetTileDiagnostics={handleResetTileDiagnostics}
          importedPageGroups={importedPageGroups}
          onJumpToPage={(pageNum) => jumpToPage(pageNum)}
          onTogglePinPageGroup={handleTogglePinPageGroup}
          onRotatePageGroup={(groupId, deltaDeg) => {
            void handleRotatePageGroup(groupId, deltaDeg);
          }}
          onExtractPageGroup={(groupId) => {
            void handleExtractPageGroup(groupId);
          }}
          onDeletePageGroup={(groupId) => {
            void handleDeletePageGroup(groupId);
          }}
          activeDebugHighlight={activeDebugHighlight}
          onSelectDebugHighlight={handleSelectDebugHighlight}
          detectedLinesByPage={detectedLinesByPage}
          showRasterLineDebugOverlay={showRasterLineDebugOverlay}
          onToggleRasterLineDebugOverlay={() => setShowRasterLineDebugOverlay((v) => !v)}
          ocrBlocks={ocrBlocks}
          ocrPageMeta={ocrPageMeta}
          ocrPageDiagnostics={
            activeDocTabId ? ocrDiagnosticsByTab[activeDocTabId]?.[currentPage] ?? null : null
          }
          prevOcrPageDiagnostics={
            activeDocTabId ? prevOcrDiagnosticsByTab[activeDocTabId]?.[currentPage] ?? null : null
          }
          lastOcrDiagnostics={
            activeDocTabId ? lastOcrDiagnosticsByTab[activeDocTabId] ?? null : null
          }
          deskewPageDiagnostics={
            activeDocTabId ? deskewDiagnosticsByTab[activeDocTabId]?.[currentPage] ?? null : null
          }
          deskewDiagnosticsByPage={
            activeDocTabId ? deskewDiagnosticsByTab[activeDocTabId] ?? {} : {}
          }
          deskewBatchSummary={
            activeDocTabId ? deskewBatchSummaryByTab[activeDocTabId] ?? null : null
          }
          activeOcrJob={activeDocTabId ? ocrJobsByTab[activeDocTabId] ?? null : null}
          ocrSpaceGapMultiplier={ocrSpaceGapMultiplier}
          onChangeOcrSpaceGapMultiplier={(nextVal) => {
            const clamped = Math.max(0.5, Math.min(1.8, Number(nextVal.toFixed(2))));
            setOcrSpaceGapMultiplier(clamped);
            ocrSpaceGapMultiplierRef.current = clamped;
            if (!activeDocTabId || ocrJobsByTab[activeDocTabId]) return;
            const tabIdAtCall = activeDocTabId;
            const pageAtCall = currentPage;
            const engine = getOcrGeometryEngine();
            if (!engine.redecodePageWithTuning) return;
            void engine.redecodePageWithTuning(tabIdAtCall, pageAtCall, clamped).then((res) => {
              if (!res) return;
              if (ocrSpaceGapMultiplierRef.current !== clamped) return;
              if (res.diagnostics) {
                const diag = res.diagnostics;
                setOcrDiagnosticsByTab((prev) => ({
                  ...prev,
                  [tabIdAtCall]: {
                    ...(prev[tabIdAtCall] || {}),
                    [pageAtCall]: diag,
                  },
                }));
                setLastOcrDiagnosticsByTab((prev) => ({
                  ...prev,
                  [tabIdAtCall]: diag,
                }));
              }
              if (activeDocTabIdRef.current === tabIdAtCall) {
                setOcrBlocks((prev) => [
                  ...prev.filter((b) => b.pageNumber !== pageAtCall),
                  ...res.blocks,
                ]);
              }
              setDocTabs((prevTabs) =>
                prevTabs.map((t) => {
                  if (t.id !== tabIdAtCall) return t;
                  const nextBlocks = [
                    ...(t.ocrBlocks || []).filter((b) => b.pageNumber !== pageAtCall),
                    ...res.blocks,
                  ];
                  const updatedTab: PdfDocumentTab = {
                    ...t,
                    ocrBlocks: nextBlocks,
                    updatedAt: Date.now(),
                  };
                  void savePersistedTabState(extractTabStateForStorage(updatedTab));
                  return updatedTab;
                })
              );
            });
          }}
          onRunPageOcr={(mode) => {
            if (!pdfDoc || !activeDocTabId) return;
            if (ocrJobsByTab[activeDocTabId]) {
              showToast('OCR is already running in the background for this document.');
              return;
            }
            void startBackgroundOcrJob(activeDocTabId, [currentPage], mode);
          }}
        />
      )}
      {presetModalOpen && !isSignatureFormatContext && (
        <FormatPresetModal
          presets={activePresets}
          activePresetId={activePresetId}
          activeTool={presetScopeTool}
          allowBorder={presetScopeTool !== 'area-highlight' && presetScopeTool !== 'highlight'}
          allowFill={
            presetScopeTool !== 'line' &&
            presetScopeTool !== 'arrow' &&
            presetScopeTool !== 'distance' &&
            presetScopeTool !== 'checkmark' &&
            presetScopeTool !== 'stamp'
          }
          allowTextColor={Boolean(presetScopeTool && isTextCapableToolOrType(presetScopeTool))}
          currentStyle={selectedAnnotations[0]?.style || activeStyle}
          onSelectPreset={handleSelectPreset}
          onUpdatePreset={handleUpdatePreset}
          onAddPreset={handleAddPreset}
          onDeletePreset={handleDeletePreset}
          onApplyColorsToCurrent={(patch) => handleUpdateStyle(patch, { fromPreset: true })}
          onClose={() => setPresetModalOpen(false)}
        />
      )}

      {capListModalTool && (
        <LineCapListModal
          initialTool={capListModalTool}
          toolLineCapLists={toolLineCapLists}
          onUpdateToolCapList={handleUpdateToolCapList}
          onClose={() => setCapListModalTool(null)}
        />
      )}

      {savedTextModalOpen && (
        <SavedTextListModal
          entries={savedTextEntries}
          onChangeEntries={setSavedTextEntries}
          onOpenAdjustSnap={() => handleOpenAdjustSnapModal('typewriter')}
          onClose={() => setSavedTextModalOpen(false)}
        />
      )}

      {adjustSnapModalState.open && (
        <AdjustSnapModal
          offsets={snapOffsetSettings}
          initialTool={adjustSnapModalState.initialTool}
          previewFontFamily={toolStyles.typewriter?.fontFamily || activeStyle.fontFamily}
          previewFontWeight={toolStyles.typewriter?.fontWeight || activeStyle.fontWeight}
          previewFontStyle={toolStyles.typewriter?.fontStyle || activeStyle.fontStyle}
          previewLineHeight={toolStyles.typewriter?.lineHeight ?? activeStyle.lineHeight}
          onChange={handleUpdateSnapOffsetSettings}
          onResetDefaults={() =>
            handleUpdateSnapOffsetSettings({
              typewriter: { ...DEFAULT_SNAP_OFFSET_SETTINGS.typewriter },
              signature: { ...DEFAULT_SNAP_OFFSET_SETTINGS.signature },
            })
          }
          onClose={() => setAdjustSnapModalState((prev) => ({ ...prev, open: false }))}
        />
      )}

      {savedTextWidget.open && (
        <SavedTextFloatingWidget
          entries={savedTextEntries}
          position={
            savedTextWidget.isDetached
              ? { left: savedTextWidget.x, top: savedTextWidget.y }
              : { left: savedTextWidget.anchorX, top: savedTextWidget.anchorY }
          }
          isDetached={savedTextWidget.isDetached}
          isPinned={activeSavedTextPin}
          activeSelection={selectedSavedChunk}
          pendingText={pendingTypewriterText}
          resetSelectionNonce={savedTextSelectionResetNonce}
          onSelectSavedText={handleSelectSavedText}
          onClearSavedText={handleClearSavedText}
          onDragMove={(x, y) =>
            setSavedTextWidget((prev) => ({
              ...prev,
              isDetached: true,
              x,
              y,
            }))
          }
          onDockBack={() =>
            setSavedTextWidget((prev) => ({
              ...prev,
              isDetached: false,
            }))
          }
          onTogglePin={handleToggleSavedTextPin}
          onOpenEditModal={() => setSavedTextModalOpen(true)}
          onOpenSignatureDropdown={() => {
            const hasMountedSignatureDropdown =
              activeTab === 'home' || (activeTab === 'format' && activeTool === 'signature');
            if (!hasMountedSignatureDropdown) {
              setActiveTab('home');
            }
            if (!activeSavedTextPin) {
              setSavedTextWidget((prev) => ({ ...prev, open: false }));
            }
            setOpenSignatureDropdownNonce((n) => n + 1);
          }}
          onOpenStampDropdown={() => {
            const hasMountedStampDropdown =
              activeTab === 'home' || (activeTab === 'format' && activeTool === 'stamp');
            if (!hasMountedStampDropdown) {
              setActiveTab('home');
            }
            if (!activeSavedTextPin) {
              setSavedTextWidget((prev) => ({ ...prev, open: false }));
            }
            setOpenStampDropdownNonce((n) => n + 1);
          }}
          onClose={handleCloseSavedTextWidget}
        />
      )}

      {pagesPanelOpen && pdfBytes && docTabs.length > 0 && (
        <PagesFloatingPanel
          open={pagesPanelOpen}
          pdfDoc={pdfDoc}
          isPdfDocReady={Boolean(pdfDoc && pdfBytes && pdfDocForBytesRef.current === pdfBytes)}
          pdfDocRevision={pdfDocRevision}
          pageTransformRevision={pageTransformRevision}
          activeDocTabId={activeDocTabId}
          groups={importedPageGroups}
          currentPage={currentPage}
          pageDimensions={pageDimensions}
          annotations={annotations}
          measureSettings={measureSettings}
          distanceScale={distanceScale}
          isBusy={isBusy || Boolean(activeDocTabId && deskewJobsByTab[activeDocTabId])}
          position={
            pagesPanelState.isDetached
              ? { x: pagesPanelState.x, y: pagesPanelState.y }
              : pagesPanelAnchor
          }
          width={pagesPanelState.width}
          height={pagesPanelState.height}
          isDetached={pagesPanelState.isDetached}
          isPinned={pagesPanelState.isPinned}
          isCollapsed={pagesPanelState.isCollapsed}
          thumbnailCache={pageGroupThumbnailCacheRef.current}
          onDragMove={(x, y) =>
            setPagesPanelState((prev) => ({ ...prev, isDetached: true, x, y }))
          }
          onResize={(next) =>
            setPagesPanelState((prev) => ({
              ...prev,
              width: next.width,
              height: next.height,
              ...(typeof next.x === 'number' ? { x: next.x } : {}),
            }))
          }
          onDockBack={handleDockPagesPanel}
          onTogglePin={() =>
            setPagesPanelState((prev) => ({ ...prev, isPinned: !prev.isPinned }))
          }
          onToggleCollapse={() =>
            setPagesPanelState((prev) => ({ ...prev, isCollapsed: !prev.isCollapsed }))
          }
          onClose={() => setPagesPanelOpen(false)}
          onJumpToPage={(pageNum) => {
            const activeBtn = document.activeElement as HTMLElement | null;
            const disciplineBar = activeBtn?.closest('[data-blueprint-discipline-bar="true"]');
            const prefix = disciplineBar ? activeBtn?.textContent?.trim() : '';
            const historyLabel = disciplineBar
              ? prefix
                ? `Discipline ${prefix}`
                : 'Discipline'
              : 'Pages Panel';
            jumpToPage(pageNum, { historyLabel });
          }}
          onReorderGroups={(fromIdx, toIdx) => void handleReorderPageGroups(fromIdx, toIdx)}
          onReorderGroupBlock={(fromStartIdx, count, insertBeforeGroupIdx) =>
            void handleReorderGroupBlock(fromStartIdx, count, insertBeforeGroupIdx)
          }
          onAutoSplitSingleGroup={handleAutoSplitSingleGroup}
          onSplitGroup={handleSplitPageGroup}
          onSplitAllGroups={handleSplitAllPageGroups}
          onLinkGroupIds={(groupIds) => void handleLinkPageGroups(groupIds)}
          onUnstackStack={handleUnstackStack}
          onUnlinkGroupFromStack={handleUnlinkGroupFromStack}
          isBlueprintMode={viewMode === 'blueprint'}
          numPages={numPages}
          virtualWindow={virtualWindow}
          searchMatches={searchMatches}
          isSearchOpen={searchOpen}
          pageQueueModeActive={pageQueueModeActive}
          activePageQueue={activePageQueue}
          allPageQueues={pageQueues}
          pageQueues={pageQueues}
          activePageQueueId={activePageQueueId}
          onToggleQueuePage={handleToggleQueuePage}
          onTogglePageInQueue={handleTogglePageInQueue}
          onToggleQueuePagesGroup={handleToggleQueuePagesGroup}
          printHistory={printHistory}
          onRotatePage={(pageNum, deltaDeg) => void rotatePagesInternal([pageNum], deltaDeg)}
          onExtractPage={(pageNum) => void handleExtractPages(String(pageNum), 'new-tab')}
          onDeletePage={(pageNum) => void handleDeletePages(String(pageNum))}
          onOpenExportIndividualPdfs={() => setExportIndividualModalState({ open: true })}
        />
      )}

      {pageQueueModeActive && pdfBytes && docTabs.length > 0 && (
        <PageQueueWidget
          open={pageQueueModeActive}
          queues={pageQueues}
          activeQueue={activePageQueue}
          currentPage={currentPage}
          numPages={numPages}
          isBusy={isBusy || Boolean(activeDocTabId && deskewJobsByTab[activeDocTabId])}
          autoAddOnScroll={autoAddOnScroll}
          autoAddAnchorPage={autoAddAnchorPage}
          lastAutoAddSkippedPage={lastAutoAddSkippedPage}
          lastQueuedPage={lastQueuedPage}
          hotkeys={pageQueueHotkeys}
          isSearchOpen={searchOpen}
          searchMatchingPages={searchMatchingPages}
          onClose={handleClosePageQueueMode}
          onSelectQueue={handleSelectPageQueue}
          onCreateQueue={handleCreatePageQueue}
          onRenameQueue={handleRenamePageQueue}
          onDeleteQueue={handleDeletePageQueue}
          onToggleCurrentPage={() => handleToggleQueuePage(currentPage, false)}
          onAddPages={handleAddQueuePages}
          onSetQueuePages={handleSetQueuePages}
          onClearActiveQueue={handleClearActiveQueue}
          onToggleAutoAddOnScroll={handleToggleAutoAddOnScroll}
          onDismissAutoAddSkipHint={() => setLastAutoAddSkippedPage(null)}
          onUpdateHotkeys={handleUpdatePageQueueHotkeys}
          onPrintQueuedPages={(pages, queueName) => handlePrintQueuedPages(pages, queueName)}
          onExtractQueuedPages={(pages, dest) => void handleExtractQueuedPages(pages, dest)}
          onRotateQueuedPages={(pages, delta) => void handleRotateQueuedPages(pages, delta)}
          onDeleteQueuedPages={(pages, queueName) => void handleDeleteQueuedPages(pages, queueName)}
          onToast={showToast}
        />
      )}

      {formFieldPropsAnnotId &&
        (() => {
          const targetAnnot = annotations.find((a) => a.id === formFieldPropsAnnotId);
          if (!targetAnnot) return null;
          return (
            <FormFieldPropertiesModal
              annotation={targetAnnot}
              pageDimensionsPt={pageDimensions[targetAnnot.pageNumber] || { width: 612, height: 792 }}
              onSave={(patch) => handleUpdateAnnotation(targetAnnot.id, patch)}
              onClose={() => setFormFieldPropsAnnotId(null)}
            />
          );
        })()}

      {passwordPromptState && (
        <PdfPasswordModal
          fileName={passwordPromptState.fileName}
          isRetry={passwordPromptState.isRetry}
          onSubmit={(pwd) => {
            setPasswordPromptState(null);
            const resolver = passwordPromptResolverRef.current;
            passwordPromptResolverRef.current = null;
            resolver?.(pwd);
          }}
          onCancel={() => {
            setPasswordPromptState(null);
            const resolver = passwordPromptResolverRef.current;
            passwordPromptResolverRef.current = null;
            resolver?.(null);
          }}
        />
      )}
      <OverlayPortal id="unsaved-close-confirm-modal" open={closeConfirmModalOpen}>
        {({ zIndex }) => {
          const pendingDirtySet = new Set(pendingCloseAction?.dirtyTabIds ?? []);
          const unsavedTabs = docTabs.filter(
            (t) => pendingDirtySet.has(t.id) && Boolean(t.pdfBytes)
          );
          const isTabClosePrompt = pendingCloseAction?.kind === 'tabs';
          return (
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="unsaved-close-modal-title"
              style={{ zIndex }}
              className="fixed top-[44px] inset-x-0 bottom-0 bg-slate-900/50 backdrop-blur-[1px] flex items-center justify-center p-4"
              onMouseDown={(e) => {
                if (e.target === e.currentTarget && !closeConfirmSaving) {
                  handleConfirmCloseCancel();
                }
              }}
            >
              <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl shadow-2xl overflow-hidden">
                <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 bg-slate-50/80">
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

                <div className="px-4 py-3.5 space-y-3">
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

                <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-slate-200 bg-slate-50/60">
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
              </div>
            </div>
          );
        }}
      </OverlayPortal>

      {/* Drop-to-Detach Mini HezPDF Window Preview Pill */}
      <OverlayPortal id="tab-detach-preview-pill" open={Boolean(tabDetachPreview)}>
        {() => {
          if (!tabDetachPreview) return null;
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
      </div>
    </OverlayStackProvider>
  );
}
