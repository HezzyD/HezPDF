import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { degrees, PDFDocument } from 'pdf-lib';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpToLine,
  Copy,
  Download,
  FileText,
  FileUp,
  Lock,
  Plus,
  Printer,
  Save,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import {
  AlignOperation,
  AnnotationStyle,
  AnnotationType,
  BackgroundSanitizeProgress,
  ClipboardPayload,
  DebugHighlightSelection,
  DeskewBatchSummary,
  DeskewJobState,
  DeskewRunDiagnostics,
  DistanceScale,
  ExportDiagnosticReport,
  ExportSanitizationSummary,
  FitMode,
  FormatPreset,
  GeneralAppSettings,
  ImportedPageGroup,
  LayerDirection,
  LineCapAlign,
  LineCapLinkSettings,
  LineCapListConfig,
  LineCapStyle,
  MeasureSettings,
  OcrJobState,
  OcrPageState,
  OcrResultBlock,
  OcrRunDiagnostics,
  OcrSpeedMode,
  PageDimension,
  PageTriageInfo,
  PdfAnnotation,
  PdfDocumentTab,
  PendingCursorPaste,
  PredefinedStamp,
  QuickTagSettings,
  RibbonTab,
  RichTextSelectionRange,
  SavedTextEntry,
  SearchMatch,
  SnapOffsetSettings,
  SnapProximitySettings,
  StraightenInspectionItem,
  StraightenInspectionState,
  StyleOverrideKey,
  TextCaseMode,
  TextListType,
  ToolActivePresetMap,
  ToolCapLinkSettingsMap,
  ToolId,
  ToolLineCapListMap,
  ToolPresetsMap,
  ToolSnapSettings,
  ToolSnapSettingsMap,
  ToolStyleMap,
  VectorLineSnapTarget,
  ZoomMode,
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
  DEFAULT_GENERAL_APP_SETTINGS,
  DEFAULT_QUICK_TAG_SETTINGS,
  PagesPanelState,
  SavedTextPinSettings,
  loadDistanceScale,
  loadGeneralAppSettings,
  loadGlobalSnapEnabled,
  loadMeasureSettings,
  loadNudgeStepPt,
  loadPagesPanelState,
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
  resolveOutputPdfFilename,
  saveDistanceScale,
  saveGeneralAppSettings,
  saveGlobalSnapEnabled,
  saveMeasureSettings,
  saveNudgeStepPt,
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
import { exportPdfWithHezProject, loadPdfOrHezProject } from './utils/hezProject';
import { ingestPdfAnnotations } from './utils/pdfIngestion';
import { createPdfJsLoadingTask } from './utils/pdfJsConfig';
import { PdfPasswordCancelledError, sanitizeAndNormalizePdf } from './utils/pdfSanitizer';
import { cancelDocSnapTasks, invalidateDocSnapTargets } from './utils/snapTargetQueue';
import { pageRenderCache } from './utils/pageRenderCache';
import {
  deletePersistedTab,
  extractTabStateForStorage,
  loadPersistedWorkspace,
  savePersistedSessionMeta,
  savePersistedTabBinary,
  savePersistedTabState,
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
  createPageGroupFromRange,
  normalizeImportedPageGroups,
  remapPageGroupsOnExtract,
  remapPageGroupsOnReorder,
  remapRecordOnPageMap,
  shiftPageGroupsOnDelete,
  shiftPageGroupsOnInsert,
  shiftRecordOnDelete,
  shiftRecordOnInsert,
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
import { FormatPresetModal } from './components/FormatPresetModal';
import { SignatureStampsModal } from './components/SignatureStampsModal';
import { loadImageElement } from './utils/signatureCleanup';
import { drawAnnotationsOnThumbnailCanvas } from './utils/thumbnailAnnotations';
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
  PrintSanitizationModal,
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

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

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

    useEffect(() => {
      let cancelled = false;
      let activeUrl: string | null = null;

      const applyBlob = (blob: Blob | null): boolean => {
        if (cancelled || !blob) return false;
        const url = URL.createObjectURL(blob);
        activeUrl = url;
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
        if (cancelled || activeUrl || prog.tabId !== tabId) return;
        const readyBlob = pageRenderCache.getCachedPreviewBlobSync(tabId, revision, pageNumber);
        if (readyBlob) {
          applyBlob(readyBlob);
        }
      });

      return () => {
        cancelled = true;
        unsubscribe();
        if (activeUrl) {
          URL.revokeObjectURL(activeUrl);
          activeUrl = null;
        }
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
            draggable={false}
            className="w-full h-full block object-contain pointer-events-none select-none"
          />
        ) : (
          <span className="text-xs font-medium text-slate-400">Page {pageNumber}</span>
        )}
      </div>
    );
  }
);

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
  {
    id: 'stamp-reviewed',
    label: 'Reviewed Stamp',
    kind: 'text-stamp',
    text: 'REVIEWED',
    color: '#2563EB',
    borderColor: '#2563EB',
    fillColor: '#FFFFFF',
    textColor: '#2563EB',
    borderOpacity: 1,
    fillOpacity: 1,
    textOpacity: 1,
    borderWidth: 2,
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
    id: 'stamp-initials',
    label: 'Initials Stamp',
    kind: 'text-stamp',
    text: 'A.M.',
    color: '#7C3AED',
    borderColor: '#7C3AED',
    fillColor: '#FFFFFF',
    textColor: '#7C3AED',
    borderOpacity: 1,
    fillOpacity: 1,
    textOpacity: 1,
    borderWidth: 2,
  },
  {
    id: 'stamp-conf',
    label: 'Confidential Stamp',
    kind: 'text-stamp',
    text: 'CONFIDENTIAL',
    color: '#DC2626',
    borderColor: '#DC2626',
    fillColor: '#FFFFFF',
    textColor: '#DC2626',
    borderOpacity: 1,
    fillOpacity: 1,
    textOpacity: 1,
    borderWidth: 2,
  },
];

export default function App() {
  // Multi-tab document workspace state
  const [docTabs, setDocTabs] = useState<PdfDocumentTab[]>([]);
  const [activeDocTabId, setActiveDocTabId] = useState<string | null>(null);
  const [isRestoringWorkspace, setIsRestoringWorkspace] = useState<boolean>(true);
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
  const [currentPage, setCurrentPage] = useState<number>(1);
  const currentPageRef = useRef<number>(currentPage);
  currentPageRef.current = currentPage;
  const [virtualWindow, setVirtualWindow] = useState<{ start: number; end: number }>({
    start: 1,
    end: 3,
  });
  const [pageDimensions, setPageDimensions] = useState<Record<number, PageDimension>>({});
  const pageDimensionsRef = useRef<Record<number, PageDimension>>(pageDimensions);
  pageDimensionsRef.current = pageDimensions;
  const [importedPageGroups, setImportedPageGroups] = useState<ImportedPageGroup[]>([]);
  const [isBusy, setIsBusy] = useState<boolean>(false);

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
  const [distanceScale, setDistanceScale] = useState<DistanceScale>(() =>
    loadDistanceScale(DEFAULT_DISTANCE_SCALE)
  );
  const [measureSettings, setMeasureSettings] = useState<MeasureSettings>(() =>
    loadMeasureSettings(DEFAULT_MEASURE_SETTINGS)
  );
  const [fitMode, setFitMode] = useState<FitMode>('fit-width');
  const [zoomMode, setZoomMode] = useState<ZoomMode>('fit-width');
  const [scale, setScale] = useState<number>(1.15);
  const [renderScale, setRenderScale] = useState<number>(1.15);
  const [neighborRenderScale, setNeighborRenderScale] = useState<number>(1.15);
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
  const [ctrlPressed, setCtrlPressed] = useState<boolean>(false);
  const [shiftPressed, setShiftPressed] = useState<boolean>(false);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    annotId: string;
    annotType: AnnotationType;
    typeLabel: string;
  } | null>(null);
  const [formFieldPropsAnnotId, setFormFieldPropsAnnotId] = useState<string | null>(null);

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
  const [pagesPanelOpen, setPagesPanelOpen] = useState<boolean>(false);
  const [pagesPanelState, setPagesPanelState] = useState<PagesPanelState>(() =>
    loadPagesPanelState()
  );
  const [quickTagSettings, setQuickTagSettings] = useState<QuickTagSettings>(() =>
    loadQuickTagSettings()
  );
  const [generalSettings, setGeneralSettings] = useState<GeneralAppSettings>(() =>
    loadGeneralAppSettings()
  );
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
    setGeneralSettings(next);
    saveGeneralAppSettings(next);
  }, []);

  useEffect(() => {
    pageRenderCache.setBudgetMb(generalSettings.pageCacheBudgetMb);
  }, [generalSettings.pageCacheBudgetMb]);

  // Keep docked Pages panel aligned with the Pages ribbon trigger across window resizes
  useEffect(() => {
    if (!pagesPanelOpen || pagesPanelState.isDetached) return;
    const syncToTrigger = () => {
      const btn = document.querySelector<HTMLElement>('[data-pages-panel-trigger="true"]');
      if (btn) {
        const rect = btn.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          const panelWidth = 312;
          const left = Math.max(8, Math.min(rect.left, window.innerWidth - panelWidth - 8));
          const top = Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 64));
          setPagesPanelAnchor({ x: left, y: top });
          return;
        }
      }
      setPagesPanelAnchor((prev) => ({
        x: Math.max(8, Math.min(Math.max(8, window.innerWidth - 320), prev.x)),
        y: Math.max(8, Math.min(Math.max(8, window.innerHeight - 64), prev.y)),
      }));
    };
    window.addEventListener('resize', syncToTrigger);
    return () => window.removeEventListener('resize', syncToTrigger);
  }, [pagesPanelOpen, pagesPanelState.isDetached]);

  const handleTogglePagesPanel = useCallback(
    (anchorRect: { left: number; top: number }) => {
      if (!pdfBytes || numPages === 0) return;
      setPagesPanelAnchor({ x: anchorRect.left, y: anchorRect.top });
      setPagesPanelOpen((prev) => !prev);
    },
    [pdfBytes, numPages]
  );

  const handleDockPagesPanel = useCallback(() => {
    const btn = document.querySelector<HTMLElement>('[data-pages-panel-trigger="true"]');
    if (btn) {
      const rect = btn.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const panelWidth = 312;
        const left = Math.max(8, Math.min(rect.left, window.innerWidth - panelWidth - 8));
        const top = Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 64));
        setPagesPanelAnchor({ x: left, y: top });
      }
    }
    setPagesPanelState((prev) => ({ ...prev, isDetached: false }));
  }, []);

  // Modals (no side panels)
  const [rotateModalOpen, setRotateModalOpen] = useState<boolean>(false);
  const [pageModalMode, setPageModalMode] = useState<'insert' | 'delete' | 'extract' | null>(null);
  const [signatureStampsModalScope, setSignatureStampsModalScope] = useState<
    'signature' | 'stamp' | null
  >(null);
  const [openSignatureDropdownNonce, setOpenSignatureDropdownNonce] = useState<number>(0);
  const [openStampDropdownNonce, setOpenStampDropdownNonce] = useState<number>(0);
  const [clipboardModalOpen, setClipboardModalOpen] = useState<boolean>(false);
  const [snapSettingsOpen, setSnapSettingsOpen] = useState<boolean>(false);
  const [snapModalTab, setSnapModalTab] = useState<
    'proximity' | 'groups' | 'inspector' | 'ocr' | 'general'
  >('proximity');
  const [adjustSnapModalState, setAdjustSnapModalState] = useState<{
    open: boolean;
    initialTool: 'typewriter' | 'signature';
  }>({ open: false, initialTool: 'typewriter' });
  const [activeDebugHighlight, setActiveDebugHighlight] =
    useState<DebugHighlightSelection | null>(null);
  const [insertionMode, setInsertionMode] = useState<boolean>(false);
  const [insertionModalOpen, setInsertionModalOpen] = useState<boolean>(false);
  const [hoveredInsertZone, setHoveredInsertZone] = useState<
    'start' | 'middle' | 'end' | null
  >(null);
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
  const [printSanitizationPrompt, setPrintSanitizationPrompt] = useState<{
    summary: ExportSanitizationSummary;
    fastPdfBytes: Uint8Array;
  } | null>(null);
  const [isRenderingExactPrint, setIsRenderingExactPrint] = useState<boolean>(false);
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
  const [undoStack, setUndoStackState] = useState<PdfAnnotation[][]>([]);
  const [redoStack, setRedoStackState] = useState<PdfAnnotation[][]>([]);
  const [selectedAnnotationIds, setSelectedAnnotationIdsState] = useState<string[]>([]);
  const [richTextSelection, setRichTextSelection] = useState<RichTextSelectionRange | null>(null);

  const annotationsRef = useRef<PdfAnnotation[]>(annotations);
  const undoStackRef = useRef<PdfAnnotation[][]>(undoStack);
  const redoStackRef = useRef<PdfAnnotation[][]>(redoStack);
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
    (updater: PdfAnnotation[][] | ((prev: PdfAnnotation[][]) => PdfAnnotation[][])) => {
      const next = typeof updater === 'function' ? updater(undoStackRef.current) : updater;
      undoStackRef.current = next;
      setUndoStackState(next);
    },
    []
  );

  const setRedoStack = useCallback(
    (updater: PdfAnnotation[][] | ((prev: PdfAnnotation[][]) => PdfAnnotation[][])) => {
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
    if (last && JSON.stringify(last) === JSON.stringify(current)) {
      return;
    }
    const snapshot = current.map(cloneAnnotationDeep);
    const nextUndo = [...prevUndo.slice(-49), snapshot];
    undoStackRef.current = nextUndo;
    redoStackRef.current = [];
    setUndoStackState(nextUndo);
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
    if (last && JSON.stringify(last) === JSON.stringify(next)) {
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

  // Search & Highlight
  const [searchOpen, setSearchOpen] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [searchMatches, setSearchMatches] = useState<SearchMatch[]>([]);
  const [activeMatchIdx, setActiveMatchIdx] = useState<number>(0);
  const [searchFocusNonce, setSearchFocusNonce] = useState<number>(0);
  const [searchHasUnocrdScannedPage, setSearchHasUnocrdScannedPage] = useState<boolean>(false);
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
  const [isRevertingStraighten, setIsRevertingStraighten] = useState<boolean>(false);
  const deskewJobAbortRefs = useRef<Record<string, AbortController>>({});
  const deskewKeepAllWhenDoneByTabRef = useRef<Record<string, boolean>>({});
  const deskewRevertedPagesByTabRef = useRef<Record<string, Set<number>>>({});
  const deskewKeptPagesByTabRef = useRef<Record<string, Set<number>>>({});
  const deskewPdfLockRef = useRef<Record<string, Promise<void>>>({});
  const pdfBytesRef = useRef<Uint8Array | null>(pdfBytes);
  pdfBytesRef.current = pdfBytes;

  // Background OCR, Triage & Raster Line Detection
  const [fixScanModalOpen, setFixScanModalOpen] = useState<boolean>(false);
  const [ocrOptionsModalOpen, setOcrOptionsModalOpen] = useState<boolean>(false);
  const [ocrOptionsDefaultSpeedMode, setOcrOptionsDefaultSpeedMode] =
    useState<OcrSpeedMode>('accurate');
  const autoScanTriggeredTabsRef = useRef<Set<string>>(new Set());
  const [autoScanRunningByTab, setAutoScanRunningByTab] = useState<Record<string, boolean>>({});
  const [floatingWindowResetNonce, setFloatingWindowResetNonce] = useState<number>(0);
  const pageTransformHistoryByTabRef = useRef<
    Record<string, Record<number, { coarseDeg: number; manualDeg: number; isDeskewed: boolean }>>
  >({});
  const [pageTransformRevision, setPageTransformRevision] = useState<number>(0);
  const [ocrBlocks, setOcrBlocks] = useState<OcrResultBlock[]>([]);
  const [ocrPageMeta, setOcrPageMeta] = useState<Record<number, OcrPageState>>({});
  const [detectedLinesByPage, setDetectedLinesByPage] = useState<
    Record<number, VectorLineSnapTarget[]>
  >({});
  const [pageTriageByPage, setPageTriageByPage] = useState<Record<number, PageTriageInfo>>({});
  const [ocrJobsByTab, setOcrJobsByTab] = useState<Record<string, OcrJobState>>({});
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
  const panStateRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  } | null>(null);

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

  const handleUndoSteps = useCallback(
    (steps = 1) => {
      const prevUndo = undoStackRef.current;
      if (prevUndo.length === 0 || steps <= 0) return;
      const count = Math.min(steps, prevUndo.length);
      const targetState = prevUndo[prevUndo.length - count];
      const nextUndo = prevUndo.slice(0, prevUndo.length - count);
      const currentSnapshot = annotationsRef.current.map(cloneAnnotationDeep);
      const skippedSnapshots = prevUndo
        .slice(prevUndo.length - count + 1)
        .map((snap) => snap.map(cloneAnnotationDeep));
      const nextRedo = [...skippedSnapshots, currentSnapshot, ...redoStackRef.current].slice(0, 50);

      undoStackRef.current = nextUndo;
      redoStackRef.current = nextRedo;
      setUndoStackState(nextUndo);
      setRedoStackState(nextRedo);

      applyRestoredAnnotationsState(targetState);
    },
    [applyRestoredAnnotationsState]
  );

  const handleRedoSteps = useCallback(
    (steps = 1) => {
      const prevRedo = redoStackRef.current;
      if (prevRedo.length === 0 || steps <= 0) return;
      const count = Math.min(steps, prevRedo.length);
      const targetState = prevRedo[count - 1];
      const nextRedo = prevRedo.slice(count);
      const currentSnapshot = annotationsRef.current.map(cloneAnnotationDeep);
      const skippedSnapshots = prevRedo
        .slice(0, count - 1)
        .map((snap) => snap.map(cloneAnnotationDeep));
      const nextUndo = [...undoStackRef.current, currentSnapshot, ...skippedSnapshots].slice(-50);

      undoStackRef.current = nextUndo;
      redoStackRef.current = nextRedo;
      setUndoStackState(nextUndo);
      setRedoStackState(nextRedo);

      applyRestoredAnnotationsState(targetState);
    },
    [applyRestoredAnnotationsState]
  );

  const handleUndo = useCallback(() => handleUndoSteps(1), [handleUndoSteps]);
  const handleRedo = useCallback(() => handleRedoSteps(1), [handleRedoSteps]);

  const tabScrollMapRef = useRef<Record<string, { left: number; top: number }>>({});
  const pendingScrollRestoreRef = useRef<{
    tabId: string;
    scrollLeft: number;
    scrollTop: number;
  } | null>(null);
  const isHydratingTabRef = useRef<boolean>(false);
  const docTabsRef = useRef<PdfDocumentTab[]>(docTabs);
  docTabsRef.current = docTabs;
  const activeDocTabIdRef = useRef<string | null>(activeDocTabId);
  activeDocTabIdRef.current = activeDocTabId;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3200);
    return () => clearTimeout(t);
  }, [toast]);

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
        target.closest('[data-pages-panel-trigger="true"]')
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
  useEffect(() => {
    saveToolStyles(toolStyles);
  }, [toolStyles]);

  useEffect(() => {
    saveDistanceScale(distanceScale);
  }, [distanceScale]);

  useEffect(() => {
    saveMeasureSettings(measureSettings);
  }, [measureSettings]);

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

  const hydrateTabToWorkspace = useCallback((tab: PdfDocumentTab) => {
    isHydratingTabRef.current = true;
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
    } else {
      setPdfDoc(null);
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
    setCurrentPage(tab.currentPage || 1);
    const nextTabScale = tab.scale || 1.15;
    scaleRef.current = nextTabScale;
    setScale(nextTabScale);
    setRenderScale(nextTabScale);
    setFitMode(tab.fitMode || 'fit-width');
    setZoomMode(tab.zoomMode || 'fit-width');
    setDistanceScale(tab.distanceScale || loadDistanceScale(DEFAULT_DISTANCE_SCALE));
    setMeasureSettings(tab.measureSettings || loadMeasureSettings(DEFAULT_MEASURE_SETTINGS));
    setSelectedAnnotationIds([]);
    setRichTextSelection(null);
    setSearchMatches([]);
    setSearchHasUnocrdScannedPage(false);
    setActiveDebugHighlight(null);
    setContextMenu(null);
    setPendingCursorPaste(null);
    setPendingTypewriterText(null);
    setSelectedSavedChunk(null);
    if (!tab.pdfBytes && lockedToolRef.current === null) {
      setActiveTab((prev) => (prev === 'format' || prev === 'align' ? 'home' : prev));
    }
    queueMicrotask(() => {
      isHydratingTabRef.current = false;
    });
  }, [setAnnotations, setUndoStack, setRedoStack, setSelectedAnnotationIds]);

  const buildActiveTabSnapshot = useCallback(
    (tabsList: PdfDocumentTab[]): PdfDocumentTab[] => {
      const currentTabId = activeDocTabIdRef.current;
      if (!currentTabId) return tabsList;
      const vp = viewportRef.current;
      const liveScroll =
        vp && !pendingScrollRestoreRef.current
          ? { left: vp.scrollLeft, top: vp.scrollTop }
          : tabScrollMapRef.current[currentTabId] || { left: 0, top: 0 };
      tabScrollMapRef.current[currentTabId] = liveScroll;

      return tabsList.map((tab) =>
        tab.id === currentTabId
          ? {
              ...tab,
              fileName: fileName || tab.fileName,
              originalRawPdfBytes: originalRawPdfBytes || tab.originalRawPdfBytes,
              pdfBytes: pdfBytes || tab.pdfBytes,
              annotations,
              undoStack,
              redoStack,
              ocrBlocks,
              ocrPageMeta,
              detectedLinesByPage,
              pageDimensions,
              importedPageGroups,
              currentPage,
              scale,
              fitMode,
              zoomMode,
              scrollLeft: liveScroll.left,
              scrollTop: liveScroll.top,
              distanceScale,
              measureSettings,
              updatedAt: Date.now(),
            }
          : tab
      );
    },
    [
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
      currentPage,
      scale,
      fitMode,
      zoomMode,
      distanceScale,
      measureSettings,
    ]
  );

  // Restore persisted IndexedDB workspace tabs on startup (no pre-loaded sample PDF)
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const snapshot = await loadPersistedWorkspace();
        if (cancelled) return;
        if (snapshot.tabs.length > 0) {
          snapshot.tabs.forEach((t) => {
            tabScrollMapRef.current[t.id] = {
              left: t.scrollLeft || 0,
              top: t.scrollTop || 0,
            };
          });
          setDocTabs(snapshot.tabs);
          const initialActive =
            snapshot.tabs.find((t) => t.id === snapshot.activeTabId) || snapshot.tabs[0];
          if (initialActive) {
            hydrateTabToWorkspace(initialActive);
          }
        }
      } finally {
        if (!cancelled) {
          setIsRestoringWorkspace(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [hydrateTabToWorkspace]);

  // Synchronize active document state edits back into docTabs and debounce-persist to IndexedDB
  useEffect(() => {
    if (isRestoringWorkspace || isHydratingTabRef.current || !activeDocTabId || !pdfBytes) {
      return;
    }
    const scrollEntry = tabScrollMapRef.current[activeDocTabId] || { left: 0, top: 0 };
    const updatedTab: PdfDocumentTab = {
      id: activeDocTabId,
      fileName,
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
      currentPage,
      scale,
      fitMode,
      zoomMode,
      scrollLeft: scrollEntry.left,
      scrollTop: scrollEntry.top,
      distanceScale,
      measureSettings,
      hasEmbeddedHez: docTabsRef.current.find((t) => t.id === activeDocTabId)?.hasEmbeddedHez,
      createdAt:
        docTabsRef.current.find((t) => t.id === activeDocTabId)?.createdAt || Date.now(),
      updatedAt: Date.now(),
    };

    setDocTabs((prev) =>
      prev.map((t) => (t.id === activeDocTabId ? updatedTab : t))
    );

    const timer = window.setTimeout(() => {
      savePersistedTabState(extractTabStateForStorage(updatedTab));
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
    currentPage,
    scale,
    fitMode,
    zoomMode,
    distanceScale,
    measureSettings,
  ]);

  // Flush active tab scroll/state before browser unload or refresh
  useEffect(() => {
    const flushActiveTab = () => {
      const currentTabId = activeDocTabIdRef.current;
      if (!currentTabId) return;
      const existing = docTabsRef.current.find((t) => t.id === currentTabId);
      if (!existing) return;
      if (existing.pdfBytes) {
        const vp = viewportRef.current;
        const liveScroll =
          vp && !pendingScrollRestoreRef.current
            ? { left: vp.scrollLeft, top: vp.scrollTop }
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
      setNumPages(0);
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
        const doc = await pageRenderCache.getOrLoadTabPdfDoc(tabIdAtStart, targetBytes);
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

  // Fast page dimensions initialization: probe Page 1 immediately, then lazily batch remaining
  // pages in chunks of 20 so multi-size/large blueprints have accurate scrollbar heights immediately.
  useEffect(() => {
    if (!pdfDoc || !activeDocTabId) return;
    let cancelled = false;
    const total = pdfDoc.numPages;
    if (total <= 0) return;

    async function probePageDimensions() {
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
          const cur = prev[1];
          if (
            cur &&
            cur.width === dim1.width &&
            cur.height === dim1.height &&
            cur.rotation === dim1.rotation
          ) {
            return prev;
          }
          return { ...prev, 1: dim1 };
        });

        const CHUNK_SIZE = 20;
        for (let start = 2; start <= total; start += CHUNK_SIZE) {
          if (cancelled) return;
          await new Promise<void>((resolve) => window.setTimeout(resolve, 16));
          if (cancelled) return;

          const end = Math.min(total, start + CHUNK_SIZE - 1);
          const chunkUpdates: Record<number, PageDimension> = {};
          for (let p = start; p <= end; p++) {
            if (cancelled) return;
            try {
              const page = await pdfDoc!.getPage(p);
              if (cancelled) return;
              const vp = page.getViewport({ scale: 1 });
              chunkUpdates[p] = {
                pageNumber: p,
                width: vp.width,
                height: vp.height,
                rotation: page.rotate || 0,
              };
            } catch {
              // ignore transient page probe error
            }
          }

          if (!cancelled && Object.keys(chunkUpdates).length > 0) {
            setPageDimensions((prev) => {
              let changed = false;
              const next = { ...prev };
              for (const [kStr, dim] of Object.entries(chunkUpdates)) {
                const p = Number(kStr);
                const cur = prev[p];
                if (
                  !cur ||
                  cur.width !== dim.width ||
                  cur.height !== dim.height ||
                  cur.rotation !== dim.rotation
                ) {
                  next[p] = dim;
                  changed = true;
                }
              }
              return changed ? next : prev;
            });
          }
        }
      } catch {
        // ignore probe cancellation
      }
    }

    void probePageDimensions();
    return () => {
      cancelled = true;
    };
  }, [pdfDoc, activeDocTabId]);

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
      if (pageNumber !== currentPageRef.current) return;
      if (Math.abs(completedScale - scaleRef.current) > 0.005) return;
      if (neighborFallbackTimerRef.current !== null) {
        window.clearTimeout(neighborFallbackTimerRef.current);
        neighborFallbackTimerRef.current = null;
      }
      scheduleNeighborScalePromotion(completedScale, completedScale > 1.5 ? 420 : 120);
    },
    [scheduleNeighborScalePromotion]
  );

  // Debounce rasterization scale by 85ms so sharpening starts immediately once the wheel stops
  useEffect(() => {
    if (neighborPromoteTimerRef.current !== null) {
      window.clearTimeout(neighborPromoteTimerRef.current);
      neighborPromoteTimerRef.current = null;
    }
    if (neighborFallbackTimerRef.current !== null) {
      window.clearTimeout(neighborFallbackTimerRef.current);
      neighborFallbackTimerRef.current = null;
    }
    const timer = window.setTimeout(() => {
      setRenderScale(scale);
    }, 85);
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
    };
  }, []);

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
      protectedPages,
    });
  }, [
    activeDocTabId,
    pdfDoc,
    pdfDocRevision,
    numPages,
    currentPage,
    renderScale,
    virtualWindow.start,
    virtualWindow.end,
    deskewJobsByTab,
    ocrJobsByTab,
    autoScanRunningByTab,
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
        if (
          existing &&
          existing.width === width &&
          existing.height === height &&
          existing.rotation === rotation
        ) {
          return prev;
        }
        return { ...prev, [pageNumber]: { pageNumber, width, height, rotation } };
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

    const vpRect = vp.getBoundingClientRect();
    const centerXInVp = vp.clientWidth / 2;
    const centerYInVp = vp.clientHeight / 2;
    const centerClientX = vpRect.left + centerXInVp;
    const centerClientY = vpRect.top + centerYInVp;

    const safeOldScale = Math.max(0.01, oldScale);
    const pointX = (centerXInVp + vp.scrollLeft) / safeOldScale;
    const pointY = (centerYInVp + vp.scrollTop) / safeOldScale;
    const fallbackScrollLeft = Math.max(0, pointX * nextScale - centerXInVp);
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

    pageRenderCache.notifyUserActivity();
  }, []);

  // Compute scale for dynamic fit modes ('fit-width' | 'fit-page')
  const recalculateFitScale = useCallback(
    (mode: FitMode, forceAnchor = false) => {
      if (mode === 'custom') return;
      const vpEl = viewportRef.current;
      if (!vpEl) return;
      const dim = pageDimensions[currentPage] || pageDimensions[1] || { width: 612, height: 792 };
      // Fit Width uses p-2 (8px per side + 4px buffer = 20px) so the PDF hugs window edges cleanly
      const padOffset = mode === 'fit-width' ? 20 : 96;
      const availW = Math.max(240, vpEl.clientWidth - padOffset);
      const availH = Math.max(240, vpEl.clientHeight - padOffset);

      let next: number | null = null;
      if (mode === 'fit-width') {
        next = Number(Math.max(0.25, Math.min(32.0, availW / dim.width)).toFixed(2));
      } else if (mode === 'fit-page') {
        const s = Math.min(availW / dim.width, availH / dim.height);
        next = Number(Math.max(0.25, Math.min(32.0, s)).toFixed(2));
      }

      if (next !== null) {
        const changed = Math.abs(scaleRef.current - next) >= 0.005;
        if (changed || forceAnchor) {
          captureViewportCenterZoomAnchor(next, forceAnchor);
        }
        if (changed) {
          scaleRef.current = next;
          setScale(next);
        }
      }
    },
    [currentPage, pageDimensions, captureViewportCenterZoomAnchor]
  );

  // Compute zoom scale for fit modes
  const applyZoomMode = useCallback(
    (mode: ZoomMode) => {
      setZoomMode(mode);
      if (mode === 'actual') {
        captureViewportCenterZoomAnchor(1.0);
        scaleRef.current = 1.0;
        setFitMode('custom');
        setScale(1.0);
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
        const next = Number(Math.max(0.25, Math.min(32.0, (availW * 0.94) / dim.width)).toFixed(2));
        captureViewportCenterZoomAnchor(next);
        scaleRef.current = next;
        setScale(next);
        return;
      }
      setFitMode('custom');
    },
    [currentPage, pageDimensions, fitMode, recalculateFitScale, captureViewportCenterZoomAnchor]
  );

  // ResizeObserver for responsive Fit Width / Fit Page recalculation
  useEffect(() => {
    const vpEl = viewportRef.current;
    if (!vpEl || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (fitMode === 'fit-width' || fitMode === 'fit-page') {
        recalculateFitScale(fitMode);
      }
    });
    ro.observe(vpEl);
    return () => ro.disconnect();
  }, [fitMode, recalculateFitScale]);

  // Auto-recalculate Fit Width / Fit Page on PDF upload, page navigation, or page rotation/dimension updates
  useEffect(() => {
    if (fitMode === 'fit-width' || fitMode === 'fit-page') {
      recalculateFitScale(fitMode);
    }
  }, [fitMode, pdfDoc, currentPage, pageDimensions, recalculateFitScale]);

  // Mouse-centered Ctrl+Wheel zoom (non-passive so browser page zoom is cleanly intercepted)
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;

    const handleWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();

      const oldScale = scaleRef.current;
      const rawFactor = Math.exp(-e.deltaY * 0.0022);
      const factor = Math.max(0.75, Math.min(1.35, rawFactor));
      const nextScale = Number(Math.max(0.5, Math.min(32.0, oldScale * factor)).toFixed(3));
      if (Math.abs(nextScale - oldScale) < 0.0005) return;

      const rect = vp.getBoundingClientRect();
      const mouseX = e.clientX - rect.left;
      const mouseY = e.clientY - rect.top;
      const pointX = (mouseX + vp.scrollLeft) / oldScale;
      const pointY = (mouseY + vp.scrollTop) / oldScale;
      const newScrollLeft = pointX * nextScale - mouseX;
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
      scaleRef.current = nextScale;
      setFitMode('custom');
      setZoomMode('custom');
      setScale(nextScale);
    };

    vp.addEventListener('wheel', handleWheel, { passive: false });
    return () => vp.removeEventListener('wheel', handleWheel);
  }, [pdfDoc]);

  // Synchronize scroll offset right after zoom layout commits OR restore cached tab scroll position
  useLayoutEffect(() => {
    const anchor = pendingZoomAnchorRef.current;
    const vp = viewportRef.current;
    if (anchor && vp) {
      pendingZoomAnchorRef.current = null;
      const pageEl = anchor.pageNum > 0 ? pageRefs.current[anchor.pageNum] : null;
      if (pageEl) {
        const vpRect = vp.getBoundingClientRect();
        const pRect = pageEl.getBoundingClientRect();
        const currClientX = pRect.left + anchor.relX * pRect.width;
        const currClientY = pRect.top + anchor.relY * pRect.height;
        const targetClientX = vpRect.left + anchor.mouseXInVp;
        const targetClientY = vpRect.top + anchor.mouseYInVp;
        vp.scrollLeft = vp.scrollLeft + (currClientX - targetClientX);
        vp.scrollTop = vp.scrollTop + (currClientY - targetClientY);
      } else {
        vp.scrollLeft = anchor.fallbackScrollLeft;
        vp.scrollTop = anchor.fallbackScrollTop;
      }
      return;
    }

    const pendingRestore = pendingScrollRestoreRef.current;
    if (
      pendingRestore &&
      pendingRestore.tabId === activeDocTabId &&
      vp &&
      pdfDoc &&
      numPages > 0
    ) {
      vp.scrollLeft = pendingRestore.scrollLeft;
      vp.scrollTop = pendingRestore.scrollTop;
      const rafId = requestAnimationFrame(() => {
        if (
          pendingScrollRestoreRef.current &&
          pendingScrollRestoreRef.current.tabId === activeDocTabId &&
          viewportRef.current
        ) {
          viewportRef.current.scrollLeft = pendingRestore.scrollLeft;
          viewportRef.current.scrollTop = pendingRestore.scrollTop;
          pendingScrollRestoreRef.current = null;
        }
      });
      return () => cancelAnimationFrame(rafId);
    }
  }, [scale, fitMode, pdfDoc, numPages, pageDimensions, activeDocTabId]);

  // Compute visible page window with ±2 buffer for viewport virtualization
  const recomputeVirtualWindow = useCallback(() => {
    const vp = viewportRef.current;
    if (!vp || !pdfDoc || numPages <= 0) return;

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

    const anchorFirst = firstVisible ?? currentPageRef.current;
    const anchorLast = lastVisible ?? anchorFirst;
    const nextStart = Math.max(1, anchorFirst - 2);
    const nextEnd = Math.min(numPages, anchorLast + 2);

    setVirtualWindow((prev) =>
      prev.start === nextStart && prev.end === nextEnd ? prev : { start: nextStart, end: nextEnd }
    );
  }, [numPages, pdfDoc]);

  useEffect(() => {
    if (!pdfDoc || numPages <= 0) return;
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
  }, [pdfDoc, numPages, scale, pageDimensions, activeDocTabId, recomputeVirtualWindow]);

  // Jump to page instantly (avoid smooth-scrolling across dozens of intermediate virtualized pages)
  const jumpToPage = useCallback(
    (pageNum: number) => {
      const clamped = Math.max(1, Math.min(numPages || 1, pageNum));
      setCurrentPage(clamped);
      if (numPages > 0) {
        const nextStart = Math.max(1, clamped - 2);
        const nextEnd = Math.min(numPages, clamped + 2);
        setVirtualWindow((prev) =>
          prev.start === nextStart && prev.end === nextEnd
            ? prev
            : { start: nextStart, end: nextEnd }
        );
      }
      const el = pageRefs.current[clamped];
      if (el) {
        el.scrollIntoView({ behavior: 'auto', block: 'start' });
      }
    },
    [numPages]
  );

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
    if (!vp || numPages === 0 || !pdfDoc || !activeDocTabId || pendingScrollRestoreRef.current) {
      return;
    }
    pageRenderCache.notifyUserActivity(1200);
    if (scaleRef.current > 1.5 && neighborPromoteTimerRef.current !== null) {
      scheduleNeighborScalePromotion(scaleRef.current, 420);
    }
    tabScrollMapRef.current[activeDocTabId] = {
      left: vp.scrollLeft,
      top: vp.scrollTop,
    };

    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const vpNow = viewportRef.current;
      if (!vpNow || numPages === 0 || !pdfDocRef.current || pendingScrollRestoreRef.current) {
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

      if (!foundContainingPage) {
        const bordersGap =
          (gapPrevPage !== null && curPage === gapPrevPage) ||
          (gapNextPage !== null && curPage === gapNextPage);
        nextPage = bordersGap ? curPage : nearestPage;
      }

      if (nextPage !== curPage) {
        setCurrentPage(nextPage);
      }

      const anchorFirst = firstVisible ?? nextPage;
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
    panStateRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      scrollLeft: vp.scrollLeft,
      scrollTop: vp.scrollTop,
    };
  };

  const handleViewportPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const pan = panStateRef.current;
    const vp = viewportRef.current;
    if (!pan?.active || !vp) return;
    vp.scrollLeft = pan.scrollLeft - (e.clientX - pan.startX);
    vp.scrollTop = pan.scrollTop - (e.clientY - pan.startY);
  };

  const handleViewportPointerUp = () => {
    panStateRef.current = null;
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

  // Close a document tab and activate neighbor or return to clean landing drop zone
  const handleCloseDocTab = useCallback(
    (tabId: string) => {
      const currentList = buildActiveTabSnapshot(docTabsRef.current);
      const idx = currentList.findIndex((t) => t.id === tabId);
      if (idx === -1) return;

      cancelOcrJobForTab(tabId);
      cancelDeskewJobForTab(tabId);
      cancelDocSnapTasks(tabId);
      invalidateDocSnapTargets(tabId);
      pageRenderCache.destroyTabPdfDoc(tabId);
      pageRenderCache.invalidateTab(tabId);
      getOcrGeometryEngine().clearDocCache(tabId);
      delete bgSanitizePromisesRef.current[tabId];
      setBgSanitizeProgressByTab((prev) => {
        if (!(tabId in prev)) return prev;
        const next = { ...prev };
        delete next[tabId];
        return next;
      });
      setOcrJobsByTab((prev) => {
        if (!(tabId in prev)) return prev;
        const next = { ...prev };
        delete next[tabId];
        return next;
      });
      setDeskewJobsByTab((prev) => {
        if (!(tabId in prev)) return prev;
        const next = { ...prev };
        delete next[tabId];
        return next;
      });
      setPostOcrHeadsUpByTab((prev) => {
        if (!(tabId in prev)) return prev;
        const next = { ...prev };
        delete next[tabId];
        return next;
      });
      setStraightenInspectionByTab((prev) => {
        if (!(tabId in prev)) return prev;
        const next = { ...prev };
        delete next[tabId];
        return next;
      });
      setDeskewDiagnosticsByTab((prev) => {
        if (!(tabId in prev)) return prev;
        const next = { ...prev };
        delete next[tabId];
        return next;
      });
      setDeskewBatchSummaryByTab((prev) => {
        if (!(tabId in prev)) return prev;
        const next = { ...prev };
        delete next[tabId];
        return next;
      });

      const remaining = currentList.filter((t) => t.id !== tabId);
      delete tabScrollMapRef.current[tabId];
      delete pageTransformHistoryByTabRef.current[tabId];
      delete savedFileHandleByTabRef.current[tabId];
      autoScanTriggeredTabsRef.current.delete(tabId);
      setAutoScanRunningByTab((prev) => {
        if (!(tabId in prev)) return prev;
        const next = { ...prev };
        delete next[tabId];
        return next;
      });
      void deletePersistedTab(tabId);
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
          pendingScrollRestoreRef.current = null;
          setActiveDocTabId(null);
          setOriginalRawPdfBytes(null);
          setPdfBytes(null);
          setPdfDoc(null);
          setNumPages(0);
          setFileName('');
          setPageDimensions({});
          setImportedPageGroups([]);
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
          setActiveDebugHighlight(null);
          setCurrentPage(1);
          if (lockedToolRef.current === null) {
            setActiveTab((prev) => (prev === 'format' || prev === 'align' ? 'home' : prev));
          }
          void savePersistedSessionMeta(null, []);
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
      cancelOcrJobForTab,
      hydrateTabToWorkspace,
      setAnnotations,
      setUndoStack,
      setRedoStack,
      setSelectedAnnotationIds,
    ]
  );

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

          const updatedTabs = docTabsRef.current.map((t) => {
            if (t.id !== tabId) return t;
            const nextOrig =
              !isHezProject || t.originalRawPdfBytes === sourceBytes
                ? sanitizedBytes
                : t.originalRawPdfBytes;
            return {
              ...t,
              pdfBytes: workingBytes,
              originalRawPdfBytes: nextOrig,
              annotations: hasIngestedAnnots ? mergeIngestedAnnotations(t.annotations) : t.annotations,
              updatedAt: Date.now(),
            };
          });
          docTabsRef.current = updatedTabs;
          setDocTabs(updatedTabs);

          const updatedTab = updatedTabs.find((t) => t.id === tabId);
          void savePersistedTabBinary(
            tabId,
            updatedTab?.originalRawPdfBytes || sanitizedBytes,
            workingBytes
          );

          if (!isSilentTier1) {
            pageRenderCache.invalidateTab(tabId);
            invalidateDocSnapTargets(tabId);
          } else {
            pageRenderCache.updateTabBytesRefSilently(tabId, workingBytes);
          }

          if (activeDocTabIdRef.current === tabId) {
            pdfBytesRef.current = workingBytes;
            if (!isHezProject || originalRawPdfBytesRef.current === sourceBytes) {
              originalRawPdfBytesRef.current = sanitizedBytes;
              setOriginalRawPdfBytes(sanitizedBytes);
            }
            if (hasIngestedAnnots) {
              setAnnotations((prev) => mergeIngestedAnnotations(prev));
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

  // Open one or multiple PDF / .hez-embedded PDF files into workspace tabs
  const handleOpenFiles = async (fileList: File[] | FileList) => {
    const validFiles = Array.from(fileList).filter(
      (f) => f.name.toLowerCase().endsWith('.pdf') || f.type === 'application/pdf'
    );
    if (validFiles.length === 0) {
      showToast('Please select valid PDF file(s).');
      return;
    }

    let tabsToAutoCheck: PdfDocumentTab[] = [];
    const tabsForBgSanitize: Array<{
      tabId: string;
      bytes: Uint8Array;
      fileName: string;
      isHezProject: boolean;
    }> = [];
    setIsBusy(true);
    try {
      const snapshottedTabs = buildActiveTabSnapshot(docTabsRef.current);
      const prevActive = snapshottedTabs.find((t) => t.id === activeDocTabIdRef.current);
      if (prevActive && prevActive.pdfBytes) {
        void savePersistedTabState(extractTabStateForStorage(prevActive));
      }

      const defaultDistScale = loadDistanceScale(DEFAULT_DISTANCE_SCALE);
      const defaultMeasureCfg = loadMeasureSettings(DEFAULT_MEASURE_SETTINGS);
      const newlyCreatedTabs: PdfDocumentTab[] = [];
      let restoredHezCount = 0;
      let totalLoadedAnnots = 0;
      let tier2RepairedCount = 0;
      let tier3FlattenedCount = 0;
      let cancelledCount = 0;

      for (const file of validFiles) {
        const buf = await file.arrayBuffer();
        const incomingBytes = new Uint8Array(buf);
        let loaded;
        try {
          loaded = await loadPdfOrHezProject(incomingBytes, {
            onPasswordPrompt: requestPdfPassword(file.name),
            deferSanitization: true,
          });
        } catch (fileErr) {
          if (fileErr instanceof PdfPasswordCancelledError) {
            cancelledCount += 1;
            continue;
          }
          throw fileErr;
        }
        const now = Date.now();
        const tabId = `doc-${now}-${Math.random().toString(36).slice(2, 8)}`;
        const uMod = loaded.userModifications;
        const initialGroups =
          loaded.importedPageGroups && loaded.importedPageGroups.length > 0
            ? normalizeImportedPageGroups(
                loaded.importedPageGroups,
                loaded.pageCount,
                file.name,
                now
              )
            : [
                createPageGroupFromRange({
                  fileName: file.name,
                  startPage: 1,
                  pageCount: loaded.pageCount,
                  insertedAt: now,
                  isPinned: false,
                  isBaseDocument: true,
                }),
              ];

        const tab: PdfDocumentTab = {
          id: tabId,
          fileName: file.name,
          originalRawPdfBytes: loaded.originalRawPdfBytes,
          pdfBytes: loaded.workingPdfBytes,
          annotations: loaded.annotations,
          ocrBlocks: loaded.ocrBlocks,
          ocrPageMeta: loaded.ocrPageMeta || {},
          detectedLinesByPage: loaded.detectedLinesByPage || {},
          pageDimensions: uMod?.pageDimensions || {},
          importedPageGroups: initialGroups,
          currentPage: uMod?.currentPage || 1,
          scale: uMod?.scale || 1.15,
          fitMode: uMod?.fitMode || 'fit-width',
          zoomMode: uMod?.zoomMode || 'fit-width',
          scrollLeft: uMod?.scrollLeft || 0,
          scrollTop: uMod?.scrollTop || 0,
          distanceScale: uMod?.distanceScale || { ...defaultDistScale },
          measureSettings: uMod?.measureSettings || { ...defaultMeasureCfg },
          hasEmbeddedHez: loaded.isHezProject,
          createdAt: now,
          updatedAt: now,
        };

        tabScrollMapRef.current[tabId] = {
          left: tab.scrollLeft,
          top: tab.scrollTop,
        };

        void savePersistedTabBinary(tabId, loaded.originalRawPdfBytes, loaded.workingPdfBytes).then(
          () => savePersistedTabState(extractTabStateForStorage(tab))
        );

        if (loaded.needsBackgroundSanitization) {
          tabsForBgSanitize.push({
            tabId,
            bytes: loaded.workingPdfBytes,
            fileName: file.name,
            isHezProject: loaded.isHezProject,
          });
        }

        if (loaded.isHezProject) restoredHezCount += 1;
        if (loaded.sanitization?.tierUsed === 2) tier2RepairedCount += 1;
        if (loaded.sanitization?.tierUsed === 3) tier3FlattenedCount += 1;
        totalLoadedAnnots += loaded.annotations.length;
        newlyCreatedTabs.push(tab);
      }

      if (newlyCreatedTabs.length === 0) {
        if (cancelledCount > 0) {
          showToast('Opening cancelled — password required for encrypted PDF.');
        }
        return;
      }

      const activeIdx = snapshottedTabs.findIndex((t) => t.id === activeDocTabIdRef.current);
      const activeIsEmpty = activeIdx !== -1 && !snapshottedTabs[activeIdx].pdfBytes;
      if (activeIsEmpty) {
        delete tabScrollMapRef.current[snapshottedTabs[activeIdx].id];
      }
      const nextTabs = activeIsEmpty
        ? [
            ...snapshottedTabs.slice(0, activeIdx),
            ...newlyCreatedTabs,
            ...snapshottedTabs.slice(activeIdx + 1),
          ]
        : [...snapshottedTabs, ...newlyCreatedTabs];
      const nextActive = newlyCreatedTabs[newlyCreatedTabs.length - 1];
      docTabsRef.current = nextTabs;
      activeDocTabIdRef.current = nextActive.id;
      pdfBytesRef.current = nextActive.pdfBytes ?? null;
      originalRawPdfBytesRef.current = nextActive.originalRawPdfBytes ?? null;
      setDocTabs(nextTabs);
      void savePersistedSessionMeta(
        nextActive.id,
        nextTabs.filter((t) => Boolean(t.pdfBytes)).map((t) => t.id)
      );
      hydrateTabToWorkspace(nextActive);
      setFloatingWindowResetNonce((n) => n + 1);

      // Launch non-blocking background sanitization (active tab first)
      const orderedBgSanitize = [
        ...tabsForBgSanitize.filter((item) => item.tabId === nextActive.id),
        ...tabsForBgSanitize.filter((item) => item.tabId !== nextActive.id),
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
        const f = validFiles[0];
        if (restoredHezCount > 0) {
          showToast(
            `Opened ${f.name} (.hez project restored with ${totalLoadedAnnots} editable item${
              totalLoadedAnnots === 1 ? '' : 's'
            }${repairNote})`
          );
        } else if (totalLoadedAnnots > 0) {
          showToast(
            `Opened ${f.name} (${totalLoadedAnnots} interactive annotation${
              totalLoadedAnnots === 1 ? '' : 's'
            } loaded${repairNote})`
          );
        } else {
          showToast(`Opened ${f.name}${repairNote}`);
        }
      } else {
        showToast(
          `Opened ${newlyCreatedTabs.length} PDF file(s)${
            restoredHezCount > 0 ? ` (${restoredHezCount} .hez project restored)` : ''
          }${repairNote}`
        );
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
        ...candidateTabs.filter((t) => t.id === nextActive.id),
        ...candidateTabs.filter((t) => t.id !== nextActive.id),
      ];
    } catch (err) {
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
        ? { left: vp.scrollLeft, top: vp.scrollTop }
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
    stepLogs.push(
      `[${new Date().toISOString()}] Preparing output "${outName}" from "${fileName}" (${numPages} pages, ${annotations.length} annotations)`
    );
    const exportGroups = normalizeImportedPageGroups(
      importedPageGroups,
      Math.max(1, numPages),
      fileName || 'document.pdf'
    );
    const outBytes = await exportPdfWithHezProject({
      originalRawPdfBytes: originalRawPdfBytesRef.current || workingBytes,
      workingPdfBytes: workingBytes,
      fileName,
      annotations,
      ocrBlocks,
      ocrPageMeta,
      detectedLinesByPage,
      importedPageGroups: exportGroups,
      userModifications: {
        currentPage,
        scale,
        fitMode,
        zoomMode,
        scrollLeft: activeScroll.left,
        scrollTop: activeScroll.top,
        pageDimensions,
        distanceScale,
        measureSettings,
        importedPageGroups: exportGroups,
        modifiedAt: Date.now(),
      },
      stepLogs,
      exportSanitizationOut: sanitizationSummary,
    });
    return { outBytes, sanitizationSummary };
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

  // Save As PDF (uses File System Access API when available, falling back cleanly to download)
  const handleSaveAsPdf = async () => {
    if (!pdfBytes || !activeDocTabId || isBusy || Boolean(deskewJobsByTab[activeDocTabId])) return;
    const suggestedName = resolveOutputPdfFilename(
      generalSettings.saveAsFilenameTemplate,
      fileName,
      '{name}'
    );
    const tabId = activeDocTabId;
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
          return;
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
      if (!freshBytes) return;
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
      notifyExportSanitizationAndToast('Saved', outName, sanitizationSummary);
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
    } finally {
      setIsBusy(false);
    }
  };

  // Save PDF (overwrites cached handle silently if previously saved, otherwise opens Save As)
  const handleSavePdf = async () => {
    if (!pdfBytes || !activeDocTabId || isBusy || Boolean(deskewJobsByTab[activeDocTabId])) return;
    const tabId = activeDocTabId;
    const existingHandle = savedFileHandleByTabRef.current[tabId];
    if (!existingHandle) {
      await handleSaveAsPdf();
      return;
    }

    setIsBusy(true);
    const stepLogs: string[] = [];
    try {
      const freshBytes = await awaitTabSanitizationIfPending(tabId, 'saving');
      if (!freshBytes) return;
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
      notifyExportSanitizationAndToast('Saved', outName, sanitizationSummary);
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
    } finally {
      setIsBusy(false);
    }
  };

  // Print helper for flattened PDF bytes via hidden iframe Blob URL (with new-tab anchor fallback)
  const printPdfBlobBytes = (bytes: Uint8Array) => {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy.buffer], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);

    const openInNewTabFallback = () => {
      const link = document.createElement('a');
      link.href = url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => URL.revokeObjectURL(url), 120000);
    };

    // PORTABILITY-AUDIT [Linux, macOS]: Hidden-iframe contentWindow.print() for Blob PDF printing; falls back to opening Blob URL in a new tab if blocked.
    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    iframe.setAttribute('aria-hidden', 'true');

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      window.removeEventListener('afterprint', cleanup);
      if (iframe.parentNode) {
        iframe.parentNode.removeChild(iframe);
      }
      URL.revokeObjectURL(url);
    };
    const fallbackCleanupTimer = window.setTimeout(cleanup, 120000);

    iframe.onload = () => {
      window.setTimeout(() => {
        try {
          const win = iframe.contentWindow;
          if (!win || typeof win.print !== 'function') {
            window.clearTimeout(fallbackCleanupTimer);
            if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
            openInNewTabFallback();
            return;
          }
          win.addEventListener(
            'afterprint',
            () => {
              window.clearTimeout(fallbackCleanupTimer);
              cleanup();
            },
            { once: true }
          );
          win.focus();
          win.print();
        } catch {
          window.clearTimeout(fallbackCleanupTimer);
          if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
          openInNewTabFallback();
        }
      }, 150);
    };

    iframe.onerror = () => {
      window.clearTimeout(fallbackCleanupTimer);
      if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
      openInNewTabFallback();
    };

    iframe.src = url;
    document.body.appendChild(iframe);
  };

  // Dual-mode Print pipeline: fast vector PDF print when clean, or plain-English choice modal if special characters were sanitized
  const handlePrintPdf = async () => {
    if (!pdfBytes || !activeDocTabId || isBusy || Boolean(deskewJobsByTab[activeDocTabId])) return;
    setIsBusy(true);
    try {
      const freshBytes = await awaitTabSanitizationIfPending(activeDocTabId, 'printing');
      if (!freshBytes) return;
      const printSanitizationSummary: ExportSanitizationSummary = {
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
      const flattenedBytes = await flattenAnnotationsToPdf(
        freshBytes,
        annotations,
        measureSettings,
        undefined,
        printSanitizationSummary
      );
      const hasSanitizedChars =
        printSanitizationSummary.allStrippedOutliers.length > 0 ||
        printSanitizationSummary.allDiacriticFallbacks.length > 0 ||
        printSanitizationSummary.totalStrippedControls > 0;

      if (!hasSanitizedChars) {
        printPdfBlobBytes(flattenedBytes);
      } else {
        setPrintSanitizationPrompt({
          summary: printSanitizationSummary,
          fastPdfBytes: flattenedBytes,
        });
      }
    } catch (err) {
      console.error(err);
      showToast('Failed to prepare document for printing.');
    } finally {
      setIsBusy(false);
    }
  };

  const handlePrintFastFromPrompt = () => {
    if (!printSanitizationPrompt) return;
    const { fastPdfBytes } = printSanitizationPrompt;
    setPrintSanitizationPrompt(null);
    printPdfBlobBytes(fastPdfBytes);
  };

  const handlePrintExactFromPrompt = async () => {
    if (!pdfDoc || isRenderingExactPrint) return;
    setIsRenderingExactPrint(true);
    try {
      const pageCount = pdfDoc.numPages || numPages;
      const pageDataUrls: string[] = [];
      const maxSidePx = 2600;

      for (let pageNum = 1; pageNum <= pageCount; pageNum += 1) {
        const page = await pdfDoc.getPage(pageNum);
        const baseVp = page.getViewport({ scale: 1 });
        const maxBaseSide = Math.max(1, Math.max(baseVp.width, baseVp.height));
        const renderScale = Math.min(2.5, maxSidePx / maxBaseSide);
        const vp = page.getViewport({ scale: renderScale });

        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(vp.width));
        canvas.height = Math.max(1, Math.round(vp.height));
        const ctx = canvas.getContext('2d');
        if (!ctx) continue;

        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        await page.render({ canvas, canvasContext: ctx, viewport: vp }).promise;

        const pageAnnots = annotations.filter((a) => a.pageNumber === pageNum);
        if (pageAnnots.length > 0) {
          await drawAnnotationsOnThumbnailCanvas({
            ctx,
            pageAnnotations: pageAnnots,
            canvasWidth: canvas.width,
            canvasHeight: canvas.height,
            baseWidthPt: baseVp.width,
            baseHeightPt: baseVp.height,
            measureSettings,
            distanceScale,
          });
        }

        pageDataUrls.push(canvas.toDataURL('image/png'));
      }

      // PORTABILITY-AUDIT [Linux, macOS]: Hidden-iframe contentWindow.print() for rasterized exact-appearance page printing.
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
        showToast('Could not open exact print frame.');
        return;
      }

      printDoc.open();
      printDoc.write('<!DOCTYPE html><html><head><title>Print Document</title></head><body></body></html>');
      printDoc.close();

      const styleEl = printDoc.createElement('style');
      styleEl.textContent = `
        @page { margin: 0; }
        html, body {
          margin: 0;
          padding: 0;
          background: #ffffff;
        }
        .hez-print-page {
          width: 100vw;
          height: 100vh;
          display: flex;
          align-items: center;
          justify-content: center;
          page-break-after: always;
          break-after: page;
          overflow: hidden;
        }
        .hez-print-page:last-child {
          page-break-after: auto;
          break-after: auto;
        }
        .hez-print-page img {
          display: block;
          max-width: 100%;
          max-height: 100%;
          width: auto;
          height: auto;
          object-fit: contain;
        }
      `;
      printDoc.head.appendChild(styleEl);

      const loadPromises: Promise<void>[] = [];
      for (const dataUrl of pageDataUrls) {
        const wrapper = printDoc.createElement('div');
        wrapper.className = 'hez-print-page';
        const img = printDoc.createElement('img');
        img.src = dataUrl;
        wrapper.appendChild(img);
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
      }

      await Promise.all(loadPromises);
      setPrintSanitizationPrompt(null);

      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        if (iframe.parentNode) {
          iframe.parentNode.removeChild(iframe);
        }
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
      printWin.focus();
      printWin.print();
    } catch (err) {
      console.error(err);
      showToast('Failed to prepare exact print pages.');
    } finally {
      setIsRenderingExactPrint(false);
    }
  };

  const quickActionsRef = useRef({
    handleSavePdf,
    handleSaveAsPdf,
    handlePrintPdf,
  });
  quickActionsRef.current = {
    handleSavePdf,
    handleSaveAsPdf,
    handlePrintPdf,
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
    try {
      const freshBytes = await awaitTabSanitizationIfPending(activeDocTabId, 'rotating pages');
      if (!freshBytes) return false;
      const next = await rotatePdfPages(freshBytes, targetPages, delta);
      setAnnotations((prev) =>
        rotateAnnotationsForPages(prev, targetPages, delta, {
          recalculateMeasureText: measureSettings.recalculateOnRotate,
          defaultMeasureSettings: measureSettings,
          pageDimensions,
        })
      );
      setUndoStack([]);
      setRedoStack([]);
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
      setPageDimensions((prev) => {
        const nextDims = { ...prev };
        const normDelta = (((Math.round(delta / 90) * 90) % 360) + 360) % 360;
        const swapsAxes = normDelta === 90 || normDelta === 270;
        targetPages.forEach((p) => {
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
      if (activeDocTabId) {
        pageRenderCache.invalidatePages(activeDocTabId, targetPages);
        invalidateDocSnapTargets(activeDocTabId);
      }
      setPdfBytes(next);
      if (activeDocTabId) {
        const tabHist = (pageTransformHistoryByTabRef.current[activeDocTabId] ??= {});
        const normManual = (((Math.round(delta / 90) * 90) % 360) + 360) % 360;
        targetPages.forEach((p) => {
          const prevHist = tabHist[p] || { coarseDeg: 0, manualDeg: 0, isDeskewed: false };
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
    cancelled: boolean;
  } | null> => {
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

    let workingBytes = batchPreBytes;
    let workingAnnotations = batchPreAnnots;
    let workingDimensions = { ...batchPreDimensions };
    let workingOcrBlocks = [...batchPreOcrBlocks];
    let workingOcrMeta = { ...batchPreOcrMeta };
    let workingDetectedLines = { ...batchPreDetectedLines };
    let coarseRotatedCount = 0;
    let liveStraightenedCount = 0;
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

            if (coarseDelta !== 0 || (nextLines && nextLines.length > 0) || (fallbackDraftBlocks && fallbackDraftBlocks.length > 0)) {
              await runWithDeskewPdfLock(tabId, async () => {
                if (abortCtrl.signal.aborted) return;
                if (coarseDelta !== 0) {
                  const doc = await ensureWorkingPdfDoc();
                  await syncMidBatchRevertsIntoWorkingDoc(doc, pNum);
                  const commitBytes = await doc.save({ useObjectStreams: false });
                  workingBytes = commitBytes;
                  pendingBinaryPersistBytes = commitBytes;
                  pageRenderCache.invalidatePages(tabId, [pNum]);
                  invalidateDocSnapTargets(tabId);
                  if (activeDocTabIdRef.current === tabId) {
                    pdfBytesRef.current = commitBytes;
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
                    if (workingDimensions[pNum]) {
                      setPageDimensions((prev) => ({
                        ...prev,
                        [pNum]: workingDimensions[pNum],
                      }));
                    }
                    setSearchMatches([]);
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
                      coarseDelta !== 0 && workingDimensions[pNum]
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
                      pdfBytes: coarseDelta !== 0 ? workingBytes : t.pdfBytes,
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
            const renderMs = lineRenderMs + textSkewRenderMs;
            const textSkewMs = fallbackDetectMs + verifyPreTextMs;
            const accountedMs =
              pageLoadMs + coarseOrientMs + lineDetectMs + fallbackDetectMs + verifyMs;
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
              straightenMs: 0,
              straightenRenderMs: 0,
              straightenCanvasMs: 0,
              straightenPdfMs: 0,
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

            if (coarseDelta !== 0) {
              const tabHist = (pageTransformHistoryByTabRef.current[tabId] ??= {});
              const prevHist = tabHist[pNum] || {
                coarseDeg: 0,
                manualDeg: 0,
                isDeskewed: false,
              };
              tabHist[pNum] = {
                ...prevHist,
                coarseDeg: (((prevHist.coarseDeg + coarseDelta) % 360) + 360) % 360,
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
            });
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
                previousPageAnnotations: prePageAnnotations,
                previousPageDimension: prePageDimension,
                previousDetectedLines: prePageDetectedLines,
                previousOcrBlocks: prePageOcrBlocks,
                previousOcrPageMeta: prePageOcrMeta,
              };

              // Atomically commit this finished page so live Keep/Revert works immediately while later pages continue
              await runWithDeskewPdfLock(tabId, async () => {
                if (abortCtrl.signal.aborted) return;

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
                pageRenderCache.invalidatePages(tabId, [pNum]);
                invalidateDocSnapTargets(tabId);

                if (activeDocTabIdRef.current === tabId) {
                  pdfBytesRef.current = commitBytes;
                  const nextPageAnnots = workingAnnotations.filter((a) => a.pageNumber === pNum);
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
                  setUndoStack([]);
                  setRedoStack([]);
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
                      undoStack: [],
                      redoStack: [],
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
                };
                tabHist[pNum] = {
                  ...prevHist,
                  coarseDeg:
                    coarseDelta !== 0
                      ? (((prevHist.coarseDeg + coarseDelta) % 360) + 360) % 360
                      : prevHist.coarseDeg,
                  isDeskewed: true,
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
      } else if (coarseRotatedCount > 0) {
        showToast(
          options.skipFineDeskew
            ? `Auto-rotated ${coarseRotatedCount} page(s).`
            : `Auto-rotated ${coarseRotatedCount} page(s); fine skew was below ${SKEW_DEADBAND_DEG}°.`
        );
      } else if (options.skipFineDeskew) {
        showToast('Page orientation already appears upright.');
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

    try {
      await runWithDeskewPdfLock(tabId, async () => {
        const curLiveBytes = pdfBytesRef.current;
        const isBatchActive = Boolean(deskewJobsByTab[tabId]);
        const hasKeptPages = (deskewKeptPagesByTabRef.current[tabId]?.size ?? 0) > 0;
        const canFastSwapFullDoc =
          !isBatchActive && !hasKeptPages && inspection.items.length === 1;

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

        setUndoStack([]);
        setRedoStack([]);
        setSearchMatches([]);
        pageRenderCache.invalidatePages(tabId, [pNum]);
        invalidateDocSnapTargets(tabId);
        pdfBytesRef.current = nextBytes;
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
    runWithDeskewPdfLock,
    setAnnotations,
    setRedoStack,
    setUndoStack,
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

    try {
      await runWithDeskewPdfLock(tabId, async () => {
        const curLiveBytes = pdfBytesRef.current;
        const hasKeptPages = (deskewKeptPagesByTabRef.current[tabId]?.size ?? 0) > 0;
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

        setUndoStack([]);
        setRedoStack([]);
        setSearchMatches([]);
        pageRenderCache.invalidateTab(tabId);
        invalidateDocSnapTargets(tabId);
        pdfBytesRef.current = nextBytes;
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
    runWithDeskewPdfLock,
    setAnnotations,
    setRedoStack,
    setUndoStack,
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

  // Manual Fix Scan runner (orientation -> deskew -> standalone detect lines -> OCR) for selected pages
  const handleRunFixScan = async (params: {
    pages: number[];
    runOrientation: boolean;
    runDeskew: boolean;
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
    if (
      !params.runOrientation &&
      !params.runDeskew &&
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

    if (params.runOrientation || params.runDeskew) {
      const res = await estimateAndStraightenPages(targetPages, {
        detectCoarseFirst: params.runOrientation,
        skipFineDeskew: !params.runDeskew,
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

  // Selective Fix Scan revert (rotation / deskew / OCR / detected lines) for all or selected pages
  const handleRevertScanFix = async (params: {
    pages: number[];
    revertRotation: boolean;
    revertDeskew: boolean;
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
    const geometryRevertRequested = params.revertRotation || params.revertDeskew;
    if (geometryRevertRequested && !origBytes) {
      showToast('Original PDF snapshot is unavailable for geometry revert.');
      return;
    }

    cancelOcrJobForTab(targetTabId);
    setFixScanModalOpen(false);
    setIsBusy(true);

    const targetSet = new Set(targetPages);
    try {
      let geometryChanged = false;
      let nextBytes = pdfBytesRef.current ?? pdfBytes;
      const rotationDeltaByPage: Record<number, number> = {};

      if (geometryRevertRequested && origBytes) {
        getOcrGeometryEngine().clearDocCache(targetTabId);
        await runWithDeskewPdfLock(targetTabId, async () => {
          const curBytes = pdfBytesRef.current ?? pdfBytes;
          if (!curBytes) return;
          const tabHist = (pageTransformHistoryByTabRef.current[targetTabId] ??= {});
          const tabDiag = deskewDiagnosticsByTab[targetTabId] || {};

          if (params.revertRotation && params.revertDeskew) {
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
              tabHist[p] = { coarseDeg: 0, manualDeg: 0, isDeskewed: false };
            }
          } else if (params.revertDeskew && !params.revertRotation) {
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
              tabHist[p] = { coarseDeg, manualDeg, isDeskewed: false };
            }
            for (const [rotStr, rotPages] of Object.entries(pagesByRot)) {
              const rot = Number(rotStr);
              if (rot !== 0 && rotPages.length > 0) {
                nextBytes = await rotatePdfPages(nextBytes, rotPages, rot);
              }
            }
          } else if (params.revertRotation && !params.revertDeskew) {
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
              const totalRot = (((coarseDeg + manualDeg) % 360) + 360) % 360;
              if (totalRot === 0) continue;
              const revAngle = (360 - totalRot) % 360;
              rotationDeltaByPage[p] = revAngle;
              if (!isDeskewed) {
                restoreRawPages.push(p);
              } else {
                (rotateBackByAngle[revAngle] ??= []).push(p);
              }
              tabHist[p] = { coarseDeg: 0, manualDeg: 0, isDeskewed };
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
        setUndoStack([]);
        setRedoStack([]);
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
        pageRenderCache.invalidatePages(targetTabId, targetPages);
        invalidateDocSnapTargets(targetTabId);
        pdfBytesRef.current = nextBytes;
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
              appliedAngleDeg: params.revertDeskew ? 0 : d.appliedAngleDeg,
              postLineAngleDeg: null,
              postTextAngleDeg: null,
              outcome: params.revertDeskew ? 'reverted' : d.outcome,
              reverted: params.revertDeskew ? true : d.reverted,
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
    try {
      const freshBytes = await awaitTabSanitizationIfPending(activeDocTabId, 'inserting pages');
      if (!freshBytes) return;
      const prevTotal = Math.max(1, numPages);
      const dim = pageDimensions[currentPage] || { width: 612, height: 792 };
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

      const shiftFrom = position === 'before' ? currentPage : currentPage + 1;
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
      setUndoStack([]);
      setRedoStack([]);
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
      shiftAuxiliaryMetadataOnInsert(activeDocTabId, shiftFrom, 1);

      if (activeDocTabId) {
        pageRenderCache.invalidateTab(activeDocTabId);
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
    try {
      const freshBytes = await awaitTabSanitizationIfPending(activeDocTabId, 'merging PDF');
      if (!freshBytes) return;
      const prevTotal = Math.max(1, numPages);
      const rawExtBytes = new Uint8Array(await file.arrayBuffer());
      const loaded = await loadPdfOrHezProject(rawExtBytes, {
        onPasswordPrompt: requestPdfPassword(file.name),
      });
      const { bytes, insertedCount } = await mergeExternalPdf(
        freshBytes,
        loaded.workingPdfBytes,
        currentPage,
        position
      );
      const shiftFrom = position === 'before' ? currentPage : currentPage + 1;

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
      setUndoStack([]);
      setRedoStack([]);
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
      setImportedPageGroups((prev) =>
        shiftPageGroupsOnInsert(
          prev,
          shiftFrom,
          [{ fileName: file.name, pageCount: insertedCount, insertedAt: Date.now() }],
          fileName || 'Document.pdf',
          prevTotal
        )
      );
      shiftAuxiliaryMetadataOnInsert(activeDocTabId, shiftFrom, insertedCount);

      if (activeDocTabId) {
        pageRenderCache.invalidateTab(activeDocTabId);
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
      if (err instanceof PdfPasswordCancelledError) {
        showToast(`Merge cancelled — password required for ${file.name}.`);
      } else {
        showToast('Could not merge selected PDF file.');
      }
    } finally {
      setIsBusy(false);
    }
  };

  const handleInsertFilesAtPlacement = async (
    fileList: File[] | FileList,
    placement: 'start' | 'after-current' | 'after-page' | 'end',
    explicitAfterPage?: number
  ) => {
    if (!pdfBytes) return;
    if (activeDocTabId && deskewJobsByTab[activeDocTabId]) {
      showToast('Wait for active scan deskew to finish before inserting pages.');
      return;
    }
    const validFiles = Array.from(fileList).filter(
      (f) => f.name.toLowerCase().endsWith('.pdf') || f.type === 'application/pdf'
    );
    if (validFiles.length === 0) {
      showToast('Please drop or select valid PDF file(s) to insert.');
      return;
    }

    cancelOcrJobForTab(activeDocTabId);
    if (activeDocTabId) getOcrGeometryEngine().clearDocCache(activeDocTabId);
    setIsBusy(true);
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

      for (const file of validFiles) {
        const rawExtBytes = new Uint8Array(await file.arrayBuffer());
        let loaded;
        try {
          loaded = await loadPdfOrHezProject(rawExtBytes, {
            onPasswordPrompt: requestPdfPassword(file.name),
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
        loadedEntries.push({ fileName: file.name, loaded });
      }

      if (loadedEntries.length === 0) {
        showToast('Insertion cancelled — password required for encrypted PDF.');
        return;
      }

      const mergeResult = await mergeExternalPdfsAtPosition(
        freshBytes,
        loadedEntries.map((entry) => entry.loaded.workingPdfBytes),
        insertAtPage
      );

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
      setImportedPageGroups((prev) =>
        shiftPageGroupsOnInsert(
          prev,
          insertAtPage,
          newGroupBatches,
          fileName || 'Document.pdf',
          prevTotal
        )
      );
      shiftAuxiliaryMetadataOnInsert(activeDocTabId, insertAtPage, totalInserted);

      setUndoStack([]);
      setRedoStack([]);
      if (activeDocTabId) {
        pageRenderCache.invalidateTab(activeDocTabId);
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
      console.error('Insertion mode merge failed:', err);
      showToast('Could not insert selected PDF file(s).');
    } finally {
      setIsBusy(false);
    }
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
    try {
      const freshBytes = await awaitTabSanitizationIfPending(activeDocTabId, 'deleting pages');
      if (!freshBytes) return;
      const prevTotal = Math.max(1, numPages);
      const next = await deletePdfPages(freshBytes, targets);
      let nextOriginal = next;
      const curOrigBytes = originalRawPdfBytesRef.current;
      if (curOrigBytes) {
        try {
          nextOriginal = await deletePdfPages(curOrigBytes, targets);
        } catch {
          nextOriginal = curOrigBytes;
        }
      }

      const targetSet = new Set(targets);
      setAnnotations((prev) =>
        prev
          .filter((a) => !targetSet.has(a.pageNumber))
          .map((a) => {
            const deletedBefore = targets.filter((t) => t < a.pageNumber).length;
            return deletedBefore > 0 ? { ...a, pageNumber: a.pageNumber - deletedBefore } : a;
          })
      );
      setOcrBlocks((prev) =>
        prev
          .filter((b) => !targetSet.has(b.pageNumber))
          .map((b) => {
            const deletedBefore = targets.filter((t) => t < b.pageNumber).length;
            return deletedBefore > 0 ? { ...b, pageNumber: b.pageNumber - deletedBefore } : b;
          })
      );
      setOcrPageMeta((prev) =>
        shiftRecordOnDelete(prev, targets, (m, nextNum) => ({ ...m, pageNumber: nextNum }))
      );
      setDetectedLinesByPage((prev) => shiftRecordOnDelete(prev, targets));
      setUndoStack([]);
      setRedoStack([]);
      setSelectedAnnotationIds([]);
      setPageDimensions((prev) =>
        shiftRecordOnDelete(prev, targets, (d, nextNum) => ({ ...d, pageNumber: nextNum }))
      );
      setImportedPageGroups((prev) =>
        shiftPageGroupsOnDelete(prev, targets, fileName || 'Document.pdf', prevTotal)
      );
      shiftAuxiliaryMetadataOnDelete(activeDocTabId, targets);

      if (activeDocTabId) {
        pageRenderCache.invalidateTab(activeDocTabId);
        invalidateDocSnapTargets(activeDocTabId);
      }
      setOriginalRawPdfBytes(nextOriginal);
      setPdfBytes(next);
      if (activeDocTabId) {
        void savePersistedTabBinary(activeDocTabId, nextOriginal, next);
      }
      setPageModalMode(null);
      showToast(`Deleted ${targets.length} page(s).`);
    } catch (err) {
      showToast((err as Error).message || 'Delete failed.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleExtractPages = async (
    rangeStr: string,
    destination: 'new-tab' | 'export'
  ) => {
    if (!pdfBytes) return;
    const rawTargets = parsePageRange(rangeStr, numPages);
    const targets = Array.from(new Set(rawTargets)).sort((a, b) => a - b);
    if (targets.length === 0) {
      showToast('Enter a valid page number or range to extract.');
      return;
    }
    setIsBusy(true);
    const stepLogs: string[] = [];
    const base = fileName.replace(/(_edited)?\.pdf$/i, '') || 'document';
    const outName = `${base}_pages_${targets.join('-')}.pdf`;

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

    try {
      const freshBytes = await awaitTabSanitizationIfPending(activeDocTabId, 'extracting pages');
      if (!freshBytes) return;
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
          modifiedAt: Date.now(),
        },
        stepLogs,
        exportSanitizationOut: extractSanitizationSummary,
      });
      triggerDownload(outBytes, outName);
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
          `Exported ${targets.length} page(s) as ${outName} — all text preserved (${extractWarnCount} box/page overflow notice${
            extractWarnCount === 1 ? '' : 's'
          }).`
        );
      } else {
        showToast(
          `Exported ${targets.length} page(s) as ${outName} with all markups preserved.`
        );
      }
    } catch (err) {
      console.error('Extract pages failed:', err);
      if (destination === 'export') {
        setExportDiagnostic(
          buildExportDiagnosticReport('extract-export', err, stepLogs, {
            fileName: outName,
            pageCount: targets.length,
            pdfByteLength: pdfBytes.byteLength,
            annotations: remappedAnnotations,
          })
        );
      }
      showToast('Failed to extract selected pages.');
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

  const handleReorderPageGroups = async (fromIdx: number, toIdx: number) => {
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
    if (
      fromIdx < 0 ||
      fromIdx >= currentGroups.length ||
      toIdx < 0 ||
      toIdx >= currentGroups.length ||
      fromIdx === toIdx
    ) {
      return;
    }

    const reorderedGroups = [...currentGroups];
    const [movedGroup] = reorderedGroups.splice(fromIdx, 1);
    reorderedGroups.splice(toIdx, 0, movedGroup);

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
    if (isIdentity) return;

    cancelOcrJobForTab(activeDocTabId);
    if (activeDocTabId) getOcrGeometryEngine().clearDocCache(activeDocTabId);
    setIsBusy(true);
    try {
      const freshBytes = await awaitTabSanitizationIfPending(activeDocTabId, 'reordering pages');
      if (!freshBytes) return;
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
        currentGroups,
        newOrderOldPages,
        fileName || 'Document.pdf',
        prevTotal
      );
      setImportedPageGroups(nextGroups);
      remapAuxiliaryMetadataOnReorder(activeDocTabId, pageMap);
      setUndoStack([]);
      setRedoStack([]);
      setSelectedAnnotationIds([]);

      const nextCurrentPage = pageMap.get(currentPage) ?? 1;
      setCurrentPage(nextCurrentPage);
      if (activeDocTabId) {
        pageRenderCache.invalidateTab(activeDocTabId);
        invalidateDocSnapTargets(activeDocTabId);
      }
      setOriginalRawPdfBytes(nextOriginal);
      setPdfBytes(nextBytes);
      if (activeDocTabId) {
        void savePersistedTabBinary(activeDocTabId, nextOriginal, nextBytes);
      }

      const updatedMoved = nextGroups.find((g) => g.id === movedGroup.id);
      const movedStart = updatedMoved?.startPage ?? 1;
      showToast(
        `Moved "${movedGroup.fileName}" (${movedGroup.pageCount} page${
          movedGroup.pageCount === 1 ? '' : 's'
        }) to Page ${movedStart}.`
      );
    } catch (err) {
      console.error('Reorder page groups failed:', err);
      showToast('Could not reorder page groups.');
    } finally {
      setIsBusy(false);
    }
  };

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

  // Smoothly jump to page and scroll exact search match element into view
  const scrollToSearchMatch = useCallback(
    (match: SearchMatch) => {
      jumpToPage(match.pageNumber);
      const attemptScroll = () => {
        const matchEl = document.querySelector<HTMLElement>(
          `[data-search-match-id="${CSS.escape(match.id)}"]`
        );
        if (matchEl) {
          matchEl.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
        }
      };
      requestAnimationFrame(() => {
        attemptScroll();
        window.setTimeout(attemptScroll, 90);
      });
    },
    [jumpToPage]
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

      for (let p = 1; p <= pdfDoc!.numPages; p++) {
        const page = await pdfDoc!.getPage(p);
        if (cancelled) return;
        const vp = page.getViewport({ scale: 1 });
        const content = await page.getTextContent();
        let nativeCharCount = 0;

        content.items.forEach((item, idx) => {
          if (!('str' in item) || !item.str) return;
          nativeCharCount += item.str.replace(/\s+/g, '').length;
          if (item.str.toLowerCase().includes(q)) {
            const tx = pdfjsLib.Util.transform(vp.transform, item.transform);
            const h = Math.max(9, Math.hypot(tx[2], tx[3]));
            const xNorm = Math.max(0, Math.min(1, tx[4] / vp.width));
            const yNorm = Math.max(0, Math.min(1, (tx[5] - h) / vp.height));
            hits.push({
              id: `match-nat-${p}-${idx}`,
              pageNumber: p,
              text: item.str,
              source: 'native',
              x: xNorm,
              y: yNorm,
              width: Math.min(1 - xNorm, Math.max(0.02, item.width / vp.width)),
              height: Math.min(1 - yNorm, (h * 1.2) / vp.height),
            });
          }
        });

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
        setActiveMatchIdx(0);
        if (hits.length > 0) {
          scrollToSearchMatch(hits[0]);
        }
      }
    }

    const timer = setTimeout(runSearch, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchOpen, searchQuery, pdfDoc, ocrBlocks, ocrPageMeta, scrollToSearchMatch]);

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
          saveToolStyles(next);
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
            saveToolStyles(next);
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
      setClipboard({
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
    [showToast]
  );

  const handleCanvasTextCopied = useCallback(
    (txt: string) => {
      internalClipTrackRef.current = null;
      setClipboard({
        kind: 'text',
        text: txt,
        label: 'Selected Text',
        timestamp: Date.now(),
      });
      showToast('Copied selected text to clipboard.');
    },
    [showToast]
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
            saveToolStyles(next);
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
          saveToolStyles(next);
          return next;
        });
      }
    },
    [selectedAnnotationIds, annotations, activeTool, toolCapLinkSettings]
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
            saveToolStyles(next);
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
          saveToolStyles(next);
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
          if (!last || JSON.stringify(last) !== JSON.stringify(before)) {
            setUndoStack([...prevUndo.slice(-49), before.map(cloneAnnotationDeep)]);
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
    saveDistanceScale(nextScale);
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
      saveMeasureSettings(nextGlobal);

      setToolStyles((prev) => {
        const base = prev.distance || DEFAULT_STYLE;
        const nextStyles = {
          ...prev,
          distance: {
            ...base,
            fontSize: nextGlobal.fontSize,
          },
        };
        saveToolStyles(nextStyles);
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
    setClipboard({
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
        setClipboard({
          kind: 'text',
          text: winSel,
          label: 'Selected Text',
          timestamp: Date.now(),
        });
        internalClipTrackRef.current = null;
        void writeCleanClipboardPayload(winSel);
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

      setClipboard({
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
    [selectedAnnotations, selectedAnnotationIds, lockedTool, handleDeleteAnnotations, showToast]
  );

  const executeInternalClipboardPaste = useCallback(
    (forceCursor: boolean): boolean => {
      if (!clipboard) return false;

      if (clipboard.kind === 'text' && clipboard.text) {
        armExternalPlainTextTypewriter(clipboard.text);
        return true;
      }

      if (clipboard.kind === 'image' && clipboard.imageDataUrl) {
        const dim = pageDimensions[currentPage] || { width: 612, height: 792 };
        setPendingTypewriterText(null);
        setSelectedAnnotationIds([]);
        setPendingCursorPaste({
          kind: 'external-image',
          imageDataUrl: clipboard.imageDataUrl,
          widthPt: clipboard.pdfWidth || Math.round(dim.width * 0.25),
          heightPt: clipboard.pdfHeight || Math.round(dim.height * 0.16),
        });
        showToast('Snapshot ready — click anywhere on a page to place.');
        return true;
      }

      if (clipboard.kind === 'annotation') {
        const itemsToPaste =
          clipboard.annotations && clipboard.annotations.length > 0
            ? clipboard.annotations
            : clipboard.annotation
            ? [clipboard.annotation]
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
            const scrollLeft = vpNow.scrollLeft + (groupClientX - (vpRect.left + vpRect.width / 2));
            const scrollTop = vpNow.scrollTop + (groupClientY - (vpRect.top + vpRect.height / 2));
            vpNow.scrollTo({
              left: Math.max(0, scrollLeft),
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

  // Live modifier key tracking (Ctrl inverts text/vector snap, Shift inverts angle snap)
  useEffect(() => {
    const syncModifiers = (e: KeyboardEvent) => {
      setCtrlPressed(e.ctrlKey);
      setShiftPressed(e.shiftKey);
    };
    const clearModifiers = () => {
      setCtrlPressed(false);
      setShiftPressed(false);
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

  // Keyboard shortcuts (Find, Cut/Copy/Paste, Delete, Escape, Arrow Key Nudging)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();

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
        if (printSanitizationPrompt) {
          if (!isRenderingExactPrint) {
            setPrintSanitizationPrompt(null);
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
        if (pendingCursorPaste) {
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
        adjustSnapModalState.open ||
        presetModalOpen ||
        capListModalTool !== null ||
        savedTextModalOpen ||
        Boolean(formFieldPropsAnnotId) ||
        Boolean(passwordPromptState) ||
        Boolean(exportDiagnostic) ||
        Boolean(exportSanitizationNotice) ||
        Boolean(printSanitizationPrompt) ||
        insertionModalOpen;

      if (isMod && lowerKey === 'p' && !e.shiftKey) {
        if (hasBlockingModal || !pdfBytes || !activeDocTabId || isBusy || Boolean(deskewJobsByTab[activeDocTabId])) {
          return;
        }
        e.preventDefault();
        void quickActionsRef.current.handlePrintPdf();
        return;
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
        if (isBusy || hasBlockingModal || !pdfBytes) {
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

      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || targetEl?.isContentEditable) {
        return;
      }

      if (isMod && lowerKey === 'c' && !e.shiftKey) {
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
    printSanitizationPrompt,
    isRenderingExactPrint,
    insertionModalOpen,
    isBusy,
    activeDocTabId,
    deskewJobsByTab,
    pdfBytes,
    pdfDoc,
    handleUndo,
    handleRedo,
    commitAnnotationsEdit,
    setAnnotations,
  ]);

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
      const normalized = extractNormalizedTextLayerSelection(window.getSelection());
      if (normalized === null || normalized.trim().length === 0) return;

      e.preventDefault();
      if (e.clipboardData) {
        e.clipboardData.setData('text/plain', normalized);
        e.clipboardData.setData('text/html', buildCleanClipboardHtml(normalized));
      }
      internalClipTrackRef.current = null;
      setClipboard({
        kind: 'text',
        text: normalized,
        label: 'Selected Text',
        timestamp: Date.now(),
      });
      showToast('Copied selected text to clipboard.');
    };
    document.addEventListener('copy', onDocumentCopy);
    return () => document.removeEventListener('copy', onDocumentCopy);
  }, [showToast]);

  const measureActiveViewportSeam = useCallback(
    (cursorClientY: number | null): { afterPage: number; seamFraction: number } | null => {
      if (!insertionMode || numPages <= 1) return null;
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
    [insertionMode, numPages]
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
      setActiveDropSeam(null);
      return;
    }
    syncActiveDropSeam(lastDragClientYRef.current);
    const clearDropHighlight = () => {
      lastDragClientYRef.current = null;
      setIsDropZoneActive(false);
      setHoveredInsertZone(null);
      setActiveDropSeam(null);
    };
    window.addEventListener('dragend', clearDropHighlight);
    window.addEventListener('drop', clearDropHighlight);
    return () => {
      window.removeEventListener('dragend', clearDropHighlight);
      window.removeEventListener('drop', clearDropHighlight);
    };
  }, [isDropZoneActive, syncActiveDropSeam]);

  const dynamicInsertionZones = useMemo<
    Array<{
      id: 'start' | 'middle' | 'end';
      placement: 'start' | 'after-page' | 'end';
      afterPageNumber?: number;
      heightPct: number;
      title: string;
      subtitle: string;
    }>
  >(() => {
    if (numPages <= 1) {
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

    if (activeDropSeam !== null) {
      const midHeightPct = 34;
      const seamCenterPct = activeDropSeam.seamFraction * 100;
      const midTopPct = Math.max(10, Math.min(90 - midHeightPct, seamCenterPct - midHeightPct / 2));
      const topHeightPct = midTopPct;
      const bottomHeightPct = 100 - midTopPct - midHeightPct;
      const seamPage = activeDropSeam.afterPage;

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
          subtitle: `After Page ${numPages}`,
        },
      ];
    }

    if (currentPage <= 1) {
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
          subtitle: `After Page ${numPages}`,
        },
      ];
    }

    if (currentPage >= numPages) {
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
          subtitle: `After Page ${numPages}`,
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
        afterPageNumber: currentPage,
        heightPct: 34,
        title: `Insert between Page ${currentPage} & ${currentPage + 1}`,
        subtitle: `After Page ${currentPage}`,
      },
      {
        id: 'end',
        placement: 'end',
        heightPct: 33,
        title: 'Insert at End',
        subtitle: `After Page ${numPages}`,
      },
    ];
  }, [activeDropSeam, currentPage, numPages]);

  return (
    <OverlayStackProvider>
      <div
        className="h-screen w-screen flex flex-col bg-slate-100 text-slate-900 overflow-hidden"
      onDragOver={(e) => {
        e.preventDefault();
        if (e.dataTransfer.types.includes('Files')) {
          lastDragClientYRef.current = e.clientY;
          if (insertionMode && docTabs.length > 0 && pdfBytes) {
            syncActiveDropSeam(e.clientY);
          }
          setIsDropZoneActive(true);
        }
      }}
      onDragLeave={(e) => {
        if (
          e.currentTarget === e.target ||
          !e.relatedTarget ||
          !e.currentTarget.contains(e.relatedTarget as Node)
        ) {
          lastDragClientYRef.current = null;
          setIsDropZoneActive(false);
          setHoveredInsertZone(null);
          setActiveDropSeam(null);
        }
      }}
      onDrop={(e) => {
        e.preventDefault();
        lastDragClientYRef.current = null;
        setIsDropZoneActive(false);
        const fallbackZoneId = hoveredInsertZone;
        setHoveredInsertZone(null);
        setActiveDropSeam(null);
        const files = e.dataTransfer.files;
        if (files && files.length > 0) {
          if (insertionMode && docTabs.length > 0 && pdfBytes) {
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
          } else {
            handleOpenFiles(files);
          }
        }
      }}
    >
      {/* 1. TOP BAR WITH QUICK ACCESS TOOLBAR & MULTI-PDF TAB STRIP */}
      <header
        style={{ zIndex: TOOLBAR_TIER_Z.HEADER }}
        className="relative h-11 px-3 bg-slate-900 text-white flex items-center justify-between gap-2.5 shrink-0 border-b border-slate-800"
      >
        {/* Far-Left MS Word-Style Quick Access Toolbar */}
        <div className="flex items-center gap-1 shrink-0">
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
            className="flex items-center justify-center w-7 h-7 rounded text-slate-200 hover:bg-slate-800 hover:text-white transition-colors disabled:opacity-40 disabled:hover:bg-transparent shrink-0"
          >
            <Save className="w-3.5 h-3.5" />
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
            className="flex items-center justify-center w-7 h-7 rounded text-slate-200 hover:bg-slate-800 hover:text-white transition-colors disabled:opacity-40 disabled:hover:bg-transparent shrink-0"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="w-3.5 h-3.5"
              aria-hidden="true"
            >
              <path d="M19 10V7.5L16.5 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5.5" />
              <path d="M7 5v5h7V5" />
              <path d="M7 15h4" />
              <path d="M14.5 21.5l1.2-3.6 5.1-5.1a1.4 1.4 0 0 1 2 2l-5.1 5.1-3.2 1.6z" />
            </svg>
          </button>
          <UndoRedoControls
            undoStack={undoStack}
            redoStack={redoStack}
            currentAnnotations={annotations}
            disabled={isBusy}
            onUndoSteps={handleUndoSteps}
            onRedoSteps={handleRedoSteps}
          />
          <button
            type="button"
            disabled={
              isBusy ||
              Boolean(activeDocTabId && deskewJobsByTab[activeDocTabId]) ||
              !pdfBytes ||
              !activeDocTabId
            }
            onClick={() => void handlePrintPdf()}
            title="Print (Ctrl+P)"
            aria-label="Print"
            className="flex items-center justify-center w-7 h-7 rounded text-slate-200 hover:bg-slate-800 hover:text-white transition-colors disabled:opacity-40 disabled:hover:bg-transparent shrink-0"
          >
            <Printer className="w-3.5 h-3.5" />
          </button>
          <div className="h-5 w-px bg-slate-700/80 mx-1 shrink-0" aria-hidden="true" />
        </div>

        {/* Middle + Right Tab Strip with Coverable Far-Right HezPDF Branding */}
        <div className="relative flex items-end min-w-0 flex-1 h-full overflow-hidden">
          <div
            aria-hidden="true"
            className="absolute right-1.5 inset-y-0 flex items-center pointer-events-none select-none z-0"
          >
            <span className="text-sm font-bold tracking-tight text-slate-300/90 whitespace-nowrap">
              HezPDF
            </span>
          </div>

          {docTabs.length > 0 && (
            <div
              role="tablist"
              aria-label="Open PDF Documents"
              className="relative z-10 flex items-end gap-1 min-w-0 flex-1 overflow-x-auto h-full pt-1.5"
            >
              {docTabs.map((tab) => {
                const isActive = tab.id === activeDocTabId;
                return (
                  <div
                    key={tab.id}
                    role="tab"
                    aria-selected={isActive}
                    onClick={() => handleSwitchDocTab(tab.id)}
                    title={tab.fileName}
                    className={`group flex items-center gap-1.5 h-[32px] pl-2.5 pr-1.5 text-xs rounded-t-md cursor-pointer select-none transition-colors shrink-0 max-w-[210px] ${
                      isActive
                        ? 'bg-slate-50 text-slate-900 font-semibold border-t border-x border-slate-300/40'
                        : 'bg-slate-800 text-slate-300 hover:bg-slate-700 hover:text-white border-t border-x border-slate-700/80'
                    }`}
                  >
                    <FileText
                      className={`w-3.5 h-3.5 shrink-0 ${
                        isActive ? 'text-blue-600' : 'text-slate-400 group-hover:text-slate-300'
                      }`}
                    />
                    <span className="truncate">{tab.fileName}</span>
                    <button
                      type="button"
                      aria-label={`Close ${tab.fileName}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleCloseDocTab(tab.id);
                      }}
                      className={`p-0.5 rounded transition-colors shrink-0 ${
                        isActive
                          ? 'text-slate-400 hover:text-slate-800 hover:bg-slate-200/80'
                          : 'text-slate-400 hover:text-white hover:bg-slate-600'
                      }`}
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                );
              })}
              <button
                type="button"
                onClick={handleCreateEmptyTab}
                title="New Tab"
                aria-label="New Tab"
                className="flex items-center justify-center w-7 h-[30px] mb-0.5 bg-slate-900 text-slate-300 hover:text-white hover:bg-slate-800 rounded transition-colors shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <input
            ref={openFileInputRef}
            type="file"
            multiple
            accept="application/pdf,.pdf"
            className="hidden"
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                handleOpenFiles(e.target.files);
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
              className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white rounded transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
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
        zoomMode={zoomMode}
        onZoomAction={applyZoomMode}
        onSetZoomScale={(nextScale) => {
          const clamped = Number(Math.max(0.5, Math.min(32.0, nextScale)).toFixed(2));
          captureViewportCenterZoomAnchor(clamped);
          scaleRef.current = clamped;
          setFitMode('custom');
          setZoomMode('custom');
          setScale(clamped);
        }}
        onRotateCurrent={handleRotateCurrent}
        onOpenRotateModal={() => {
          if (!pdfBytes) return;
          setRotateModalOpen(true);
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
        onJumpToPage={jumpToPage}
        scale={scale}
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
                : 0.25
              : -(s > 16 ? 4 : s > 8 ? 2 : s > 4 ? 1 : s > 2 ? 0.5 : 0.25);
          const next = Number(Math.max(0.5, Math.min(32.0, s + step)).toFixed(2));
          captureViewportCenterZoomAnchor(next);
          scaleRef.current = next;
          setFitMode('custom');
          setZoomMode('custom');
          setScale(next);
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
        onOpenSnapSettings={() => setSnapSettingsOpen(true)}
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
        onOpenAdjustSnapModal={handleOpenAdjustSnapModal}
        insertionMode={insertionMode}
        onOpenInsertionModeModal={() => setInsertionModalOpen(true)}
        richTextRangeStyle={richTextRangeStyle}
        richTextMixedKeys={richTextMixedKeys}
        onRestoreRichTextFocus={handleRestoreRichTextFocus}
        pagesPanelOpen={pagesPanelOpen}
        onTogglePagesPanel={handleTogglePagesPanel}
        quickTagSettings={quickTagSettings}
        onUpdateQuickTagSettings={handleUpdateQuickTagSettings}
        onResetQuickTagSettings={handleResetQuickTagSettings}
        onCreateQuickTag={handleCreateQuickTag}
        showTagInput={generalSettings.showTagInput}
        onFutureButtonClick={() => showToast('Your future is bright')}
      />

      {/* 3. MAIN WORKSPACE */}
      <div className="flex-1 flex min-h-0 relative">
        <main
          style={{ zIndex: BASE_TIER_Z.WORKSPACE_ROOT }}
          className="flex-1 relative flex flex-col min-w-0 bg-[#E4E8EE]"
        >
          {insertionMode && docTabs.length > 0 && pdfBytes && (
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
              onConvertMatchesToHighlights={handleConvertMatchesToHighlights}
              onClose={() => setSearchOpen(false)}
            />
          )}

          {docTabs.length === 0 || !pdfBytes ? (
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
                    onClick={() => openFileInputRef.current?.click()}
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
                onScroll={() => {
                  handleViewportScroll();
                  if (contextMenu) setContextMenu(null);
                }}
                onPointerDown={handleViewportPointerDown}
                onPointerMove={handleViewportPointerMove}
                onPointerUp={handleViewportPointerUp}
                onPointerLeave={handleViewportPointerUp}
                className={`flex-1 overflow-auto ${
                  activeTool === 'hand' ? 'cursor-grab active:cursor-grabbing' : ''
                }`}
              >
              {pdfDoc ? (
                <div
                  style={{ transformOrigin: 'top left' }}
                  className={`min-w-full w-max flex flex-col items-start justify-start gap-6 ${
                    fitMode === 'fit-width' ? 'p-2' : 'p-12'
                  }`}
                >
                  {(() => {
                    const defaultDim = pageDimensions[1] || {
                      pageNumber: 1,
                      width: 612,
                      height: 792,
                      rotation: 0,
                    };
                    const activeTabKey = activeDocTabId || 'default';
                    return Array.from({ length: numPages }, (_, i) => i + 1).map((pageNum) => {
                      const isInVirtualWindow =
                        pageNum >= virtualWindow.start && pageNum <= virtualWindow.end;
                      const dim = pageDimensions[pageNum] || defaultDim;
                      return (
                        <div
                          key={`${activeDocTabId}-${pageNum}`}
                          ref={(el) => {
                            pageRefs.current[pageNum] = el;
                          }}
                          style={{ transformOrigin: 'top left' }}
                          className="shrink-0 mx-auto"
                        >
                          {isInVirtualWindow ? (
                            <PdfPageCanvas
                              pdfDoc={pdfDoc}
                              pageNumber={pageNum}
                              initialWidthPt={pageDimensions[pageNum]?.width ?? defaultDim.width}
                              initialHeightPt={pageDimensions[pageNum]?.height ?? defaultDim.height}
                              scale={scale}
                              renderScale={pageNum === currentPage ? renderScale : neighborRenderScale}
                              isPrimaryPage={pageNum === currentPage}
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
                            />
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

              {insertionMode && isDropZoneActive && (
                <div
                  style={{ zIndex: BASE_TIER_Z.INSERTION_BORDER + 2 }}
                  className="absolute inset-0 flex flex-col bg-slate-900/20 backdrop-blur-[1px]"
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
                          if (hoveredInsertZone !== zone.id) {
                            setHoveredInsertZone(zone.id);
                          }
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          lastDragClientYRef.current = null;
                          setIsDropZoneActive(false);
                          setHoveredInsertZone(null);
                          setActiveDropSeam(null);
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
              )}
            </div>
          )}

          {/* Non-blocking Background OCR Progress Card */}
          {activeDocTabId && ocrJobsByTab[activeDocTabId] && (
            <OcrProgressCard
              job={ocrJobsByTab[activeDocTabId]}
              dragResetKey={`${activeDocTabId}:${floatingWindowResetNonce}`}
              onCancel={() => cancelOcrJobForTab(activeDocTabId)}
            />
          )}

          {/* Non-blocking Deskew Progress Card */}
          {activeDocTabId && deskewJobsByTab[activeDocTabId] && (
            <DeskewProgressCard
              job={deskewJobsByTab[activeDocTabId]}
              hasInspectionBar={Boolean(straightenInspectionByTab[activeDocTabId])}
              dragResetKey={`${activeDocTabId}:${floatingWindowResetNonce}`}
              onCancel={() => cancelDeskewJobForTab(activeDocTabId)}
            />
          )}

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
                  className={`pointer-events-none fixed left-1/2 -translate-x-1/2 px-4 py-2 bg-slate-900 text-white text-xs font-medium rounded-md shadow-lg ${
                    activeDocTabId && straightenInspectionByTab[activeDocTabId]
                      ? 'bottom-44 lg:bottom-4'
                      : 'bottom-4'
                  }`}
                >
                  {toast}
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

      {pageModalMode && (
        <PageActionModal
          mode={pageModalMode}
          currentPage={currentPage}
          numPages={numPages}
          onClose={() => setPageModalMode(null)}
          onInsertBlank={handleInsertBlank}
          onMergePdf={handleMergeExternalPdf}
          onStartInsertionMode={() => {
            setInsertionMode(true);
            setPageModalMode(null);
            showToast(
              'Insertion Mode active — drag & drop PDF files onto viewport zones to choose placement.'
            );
          }}
          onDeletePages={handleDeletePages}
          onExtractPages={handleExtractPages}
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

      {printSanitizationPrompt && (
        <PrintSanitizationModal
          summary={printSanitizationPrompt.summary}
          isRenderingExact={isRenderingExactPrint}
          onPrintFast={handlePrintFastFromPrompt}
          onPrintExact={() => void handlePrintExactFromPrompt()}
          onCancel={() => {
            if (!isRenderingExactPrint) {
              setPrintSanitizationPrompt(null);
            }
          }}
        />
      )}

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
          onClose={() => setClipboardModalOpen(false)}
          onPasteToPage={handlePasteClipboard}
          onClear={() => {
            setClipboard(null);
            setClipboardModalOpen(false);
          }}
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
        return (
          <FixScanModal
            currentPage={currentPage}
            numPages={numPages}
            ocrPageMeta={ocrPageMeta}
            deskewDiagnostics={deskewDiagnosticsByTab[activeDocTabId] || {}}
            rotatedPages={rotatedPages}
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
            handleUpdateGeneralSettings({ ...DEFAULT_GENERAL_APP_SETTINGS })
          }
          sampleFileName={fileName || 'Document.pdf'}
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
          isDetached={pagesPanelState.isDetached}
          isPinned={pagesPanelState.isPinned}
          isCollapsed={pagesPanelState.isCollapsed}
          thumbnailCache={pageGroupThumbnailCacheRef.current}
          onDragMove={(x, y) =>
            setPagesPanelState((prev) => ({ ...prev, isDetached: true, x, y }))
          }
          onDockBack={handleDockPagesPanel}
          onTogglePin={() =>
            setPagesPanelState((prev) => ({ ...prev, isPinned: !prev.isPinned }))
          }
          onToggleCollapse={() =>
            setPagesPanelState((prev) => ({ ...prev, isCollapsed: !prev.isCollapsed }))
          }
          onClose={() => setPagesPanelOpen(false)}
          onJumpToPage={(pageNum) => jumpToPage(pageNum)}
          onReorderGroups={(fromIdx, toIdx) => void handleReorderPageGroups(fromIdx, toIdx)}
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
      </div>
    </OverlayStackProvider>
  );
}
