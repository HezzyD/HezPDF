import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import {
  AlertTriangle,
  ArrowDown,
  ArrowDownToLine,
  ArrowLeft,
  ArrowUp,
  ArrowUpRight,
  ArrowUpToLine,
  Check,
  ClipboardPaste,
  Copy,
  ExternalLink,
  FilePlus2,
  FileUp,
  HelpCircle,
  Info,
  Layers,
  Loader2,
  LocateFixed,
  Lock,
  ShieldAlert,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import {
  AnnotationStyle,
  AnnotationType,
  BackgroundSanitizeProgress,
  ColumnSelectionState,
  ColumnSelectMode,
  DebugHighlightSelection,
  DeskewJobState,
  DetachedTabStatePayload,
  DistanceScale,
  DocumentPrintMarginSettings,
  DocumentViewMode,
  ExportDiagnosticReport,
  ExportSanitizationSummary,
  FixFormFieldSnapshot,
  FixFormSummary,
  FixFormTabState,
  FormModeEditTrigger,
  FormModeOtherMarkupsMode,
  FormatPreset,
  GeneralAppSettings,
  ImportedPageGroup,
  LineCapAlign,
  LineCapLinkSettings,
  LineCapListConfig,
  LineCapStyle,
  MeasureSettings,
  MemoryBreakdownSnapshot,
  OcrPageState,
  OcrResultBlock,
  OcrSpeedMode,
  PageDimension,
  PageQueue,
  PageTabOrderMode,
  PdfAnnotation,
  PdfDocumentTab,
  ClosedTabHistoryEntry,
  PendingCursorPaste,
  PredefinedStamp,
  QuickTagSettings,
  RevDateModalState,
  RibbonTab,
  PrintHistoryEntry,
  SavedTextEntry,
  ScanColorMode,
  SearchMatch,
  SnapOffsetSettings,
  SnapProximitySettings,
  TextSelectCopyFormat,
  ToolActivePresetMap,
  ToolCapLinkSettingsMap,
  ToolId,
  FlatEditFilters,
  FlatEditScope,
  PersistedFlatJoinedParagraph,
  ToolLineCapListMap,
  ToolPresetsMap,
  ToolSnapSettings,
  ToolSnapSettingsMap,
  FormFieldConfig,
  FormFieldToolId,
  ToolFormFieldDefaultsMap,
  ToolStyleMap,
  PerformanceDiagnosticsSnapshot,
  UndoHistoryEntry,
  VectorLineSnapTarget,
  ViewHistoryEntry,
  parseDetachedTabStateJson,
  sanitizeUndoStackForHandoff,
  serializeDetachedTabState,
  stripInsertRestoreMetaFromTabStateJson,
} from './types/pdf';
import { getOcrGeometryEngine } from './utils/ocrEngine';
import {
  getOrderedFocusableFormFields,
  matchManualTabOrderByPosition,
  parseTabOrderPageRange,
  snapshotGeometricTabOrder,
  sortFormFieldsByMode,
} from './utils/formTabOrder';
import {
  fixExistingFormFieldsOnPage,
  type FormRecognitionRequest,
} from './utils/formRecognition';
import { FixFormModal } from './components/FixFormModal';
import { CustomizeRibbonModal } from './components/CustomizeRibbonModal';
import {
  MainRibbonEntry,
  MainRibbonLayoutPrefs,
  MainRibbonMode,
  cloneMainRibbonEntries,
  collapseMainRibbonDividers,
  resolveMainRibbonEntries,
} from './utils/ribbonConfig';
import { recomputeFormCalculations } from './utils/formFieldFormatters';
import { BUILTIN_SIMPLE_CHECKMARK_STAMP } from './utils/stampSymbols';
import {
  isSelectAllBlockedByFocusOrMenu,
  resolveSelectAllScope,
  SelectAllScopeResult,
  SelectAllStage,
} from './utils/selectAllScope';
import { SelectAllScopePill } from './components/SelectAllScopePill';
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
  getCapLinkSettingsForTool,
  getEffectiveAnnotEndCap,
  getEffectiveAnnotStartCap,
} from './utils/lineCaps';
import {
  DEFAULT_SNAP_OFFSET_SETTINGS,
  DEFAULT_SNAP_PROXIMITY,
  extractPageDebugData,
} from './utils/snapEngine';
import {
  ActivePrinterMarginInfo,
  cloneDocumentPrintMarginSettings,
  loadCachedPrinterMarginInfo,
  loadDefaultPrintMarginSettings,
  loadUsePrintMarginsAsDefault,
  resolveEffectivePrintMarginsIn,
  sanitizeDocumentPrintMarginSettings,
  saveCachedPrinterMarginInfo,
  saveDefaultPrintMarginSettings,
  saveUsePrintMarginsAsDefault,
} from './utils/printMarginSettings';
import {
  DEFAULT_BLUEPRINT_DISTANCE_SCALE,
  DEFAULT_GENERAL_APP_SETTINGS,
  DEFAULT_QUICK_TAG_SETTINGS,
  PagesPanelState,
  SavedTextPinSettings,
  loadBlueprintDistanceScale,
  loadBlueprintDistanceToolStyle,
  loadBlueprintMeasureSettings,
  loadDistanceScale,
  loadGeneralAppSettings,
  loadGlobalSnapEnabled,
  loadMainRibbonLayoutPrefs,
  loadMeasureSettings,
  loadNudgeStepPt,
  loadPagesPanelState,
  loadQuickTagSettings,
  loadSavedTextEntries,
  loadSavedTextPins,
  loadSnapOffsetSettings,
  loadSnapProximity,
  loadStamps,
  loadLockStampsByDefault,
  loadCheckmarkStampId,
  loadSymbolAlignments,
  loadToolActivePresets,
  loadToolCapLinkSettings,
  loadToolLineCapLists,
  loadToolPresets,
  loadToolSnapSettings,
  loadToolFormFieldDefaults,
  DEFAULT_TEMP_FORM_FIELD_COLOR,
  loadFormModeEditTrigger,
  loadTempFormFieldColor,
  saveFormModeEditTrigger,
  saveTempFormFieldColor,
  saveToolFormFieldDefaults,
  loadToolStyles,
  saveBlueprintDistanceScale,
  saveBlueprintDistanceToolStyle,
  saveBlueprintMeasureSettings,
  saveDistanceScale,
  saveGeneralAppSettings,
  saveGlobalSnapEnabled,
  saveMainRibbonLayoutPrefs,
  saveMeasureSettings,
  saveNudgeStepPt,
  savePagesPanelState,
  saveQuickTagSettings,
  saveSavedTextEntries,
  saveSavedTextPins,
  saveSnapOffsetSettings,
  saveSnapProximity,
  saveStamps,
  saveLockStampsByDefault,
  saveCheckmarkStampId,
  saveSymbolAlignments,
  saveToolActivePresets,
  saveToolCapLinkSettings,
  saveToolLineCapLists,
  saveToolPresets,
  saveToolSnapSettings,
  saveToolStyles,
  sanitizeToolSnapPatch,
} from './utils/settingsPersistence';
import { spotlightUiTarget } from './utils/uiSpotlight';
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
  PRESET_TOP_LEVEL_COLOR_OPACITY_KEYS,
  filterStylePatchForType,
  generatePresetAutoName,
  getLockedPresetForTool,
  getPresetTargetBucketTool,
  formatToolOrTypeLabel,
  getPresetsForTool,
  isFormFieldType,
  isLineCapToolOrType,
  isTextCapableFormFieldType,
  isTextOrMarkColorCapable,
  resolveAnnotationPresetId,
} from './utils/styleCapabilities';
import {
  applyTypewriterTextLayout,
  getTypewriterScaledOuterHeightPt,
  measureTypewriterNaturalOuterWidthPt,
} from './utils/typewriterLayout';
import {
  hydrateHezPayloadFromJson,
  loadPdfOrHezProject,
  sanitizePrintHistory,
} from './utils/hezProject';
import { ingestPdfAnnotations } from './utils/pdfIngestion';
import { createPdfJsLoadingTask, ensurePdfJsWorkerConfigured } from './utils/pdfJsConfig';
import { PdfPasswordCancelledError, sanitizeAndNormalizePdf } from './utils/pdfSanitizer';
import {
  checkAndInstallUpdateOnExit,
  getAppUpdateState,
  hideCurrentTauriWindow,
  installStagedUpdateOnExit,
  isLastTauriWindow,
  isTauriRuntime,
  refreshCurrentAppVersion,
} from './utils/appUpdater';
import {
  cancelDocSnapTasks,
  evictSnapTargetsForBudget,
  getSnapCacheMemoryStats,
  invalidateDocSnapTargets,
  setSnapTargetRamPageCap,
} from './utils/snapTargetQueue';
import {
  computeInspectZoomScale,
  pageRenderCache,
  renderPageToImageBitmapViaPdfium,
  resolveInspectBackingScale,
} from './utils/pageRenderCache';
import {
  deleteUndoBlobs,
  deleteUndoBlobsForTab,
  sweepStaleUndoBlobs,
} from './utils/undoBlobStore';
import {
  extractTabStateForStorage,
  loadPersistedWorkspace,
  savePersistedSessionMeta as savePersistedSessionMetaRaw,
  savePersistedTabBinary as savePersistedTabBinaryRaw,
  savePersistedTabState as savePersistedTabStateRaw,
} from './utils/workspacePersistence';
import {
  DEFAULT_DISTANCE_SCALE,
  createBlankPdfBytes,
  rotateAnnotationsForPages,
  rotatePdfPages,
} from './utils/pdfOperations';
import {
  createPageGroupFromRange,
  normalizeImportedPageGroups,
} from './utils/pageGroups';
import {
  formatSanitizationToast,
  sanitizeTextForWinAnsiDetailed,
} from './utils/richText';
import { RibbonToolbar, isCreationToolId } from './components/RibbonToolbar';
import { TopHeaderAndTabStrip } from './components/TopHeaderAndTabStrip';
import { ReadOnlyToolPopdown } from './components/ReadOnlyToolPopdown';
import {
  PdfPageCanvas,
  extractActivePdfTextSelectionGeometry,
} from './components/PdfPageCanvas';
import { CommandPaletteModal } from './components/CommandPaletteModal';
import {
  SETTINGS_SEARCH_CATALOG,
  type CommandItem,
  type SettingsTabId,
} from './utils/commandSearch';
import { BlankPageSetupPanel } from './components/BlankPageSetupPanel';
import { CachedGroupThumbnail, PagesFloatingPanel } from './components/PagesFloatingPanel';
import { RevisionDateModal } from './components/RevisionDateModal';
import { LinkPreviewModal } from './components/LinkPreviewModal';
import { PageQueueWidget } from './components/PageQueueWidget';
import { UiSnapSeamOverlay } from './components/UiSnapSeamOverlay';
import { PageSizePillPopover, PageSizeSeamRow } from './components/PageSizeSeamPills';
import {
  PageSizePillPrefs,
  doPageSizesDiffer,
  formatPageSizeLabel,
  loadPageSizePillPrefs,
  mergePageSizePillPrefs,
  pageDimensionToInches,
  savePageSizePillPrefs,
} from './utils/pageSizeFormat';
import { sanitizePageQueues } from './utils/pageQueues';
import {
  DEFAULT_BLUEPRINT_CACHE_SORT_ORDER,
  clearBlueprintSheetMetaCache,
  debugInspectBlueprintSheetPage,
  extractBlueprintSheetMetaFromHub,
  getCachedBlueprintSheetMeta,
  hydrateBlueprintSheetMeta,
  loadBlueprintOutlineAndSampleSidebar,
  runNeighborGuidedTitleBlockOcr,
  subscribeBlueprintSheetMeta,
} from './utils/blueprintSheetIndex';
import {
  buildPageUniversalData,
  clearPageDataHubRevision,
  clearPageDataHubTab,
  evictInactivePageDataHubTabs,
  fetchPageUniversalDataViaDesktop,
  getPageDataHubMemoryBytes,
  getPageUniversalData,
  startUniversalIndexPass,
} from './utils/pageDataHub';
import { clearBlankPageCacheForTab, detectBlankPageViaPdfium } from './utils/blankPageDetect';
import {
  type TabViewportMetrics,
  captureLiveViewportSnapshot,
  clampPreviewAspect,
  ensureTabPageTopPreview,
  evictStaleTabPreviewRevision,
  evictTabPreviews,
  getTabPreviewEntry,
  isTabPagePreviewUnavailable,
  measureLiveViewportMetrics,
  scheduleIdlePreviewCallback,
  tryPopulateTopSliceFromL1Sync,
} from './utils/tabHoverPreviews';
import {
  ensurePdfJsDocForTab,
  hasActiveDocument,
  isDesktopPdfiumActiveForDoc,
  isPdfDocDestroyed,
  registerActivePdfJsDocLoader,
  releaseLazyPdfJsDocForTab,
} from './utils/pdfJsLazyLoader';
import { FormatPresetModal } from './components/FormatPresetModal';
import { SignatureStampsModal } from './components/SignatureStampsModal';
import { ExportIndividualPdfsModal } from './components/ExportIndividualPdfsModal';
import { PrintStudioModal } from './components/PrintStudioModal';
import {
  type DesktopDropTabFilePayload,
  type DesktopHardwareInfo,
  type DesktopOpenedFile,
  type DesktopPageLink,
  type DesktopRenderEngineStatus,
  type FlatBoundsNorm,
  type FlatEditMutationResult,
  type FlatJoinParagraphRequest,
  type FlatObjectTransformOp,
  type FlatPageInspectionResult,
  type FlatReorderAction,
  type FlatTextLineObject,
  type FlatUpdatePathStyleRequest,
  type FlatUpdateTextLineRequest,
  type NativeDialogOverlayState,
  type SystemFontEntry,
  dirnameFromPath,
  getDesktopBridge,
  openExternalUrl,
  prefetchDesktopPrinters,
  startCurrentWindowDragging,
} from './utils/desktopBridge';
import {
  type FlatEditableItem,
  type FlatInlineParagraphSession,
  type FlatMissingGlyphsContext,
  type FlatPdfEditModalPayload,
  FlatPdfEditNoticeModal,
  clearFlatPageInspectionCache,
  registerCustomFlatEditFontFace,
} from './components/FlatPdfEditOverlay';
import {
  JoinParagraphMixedStyleModal,
  MissingGlyphFontModal,
  type MissingGlyphFontModalRequest,
} from './components/FlatPdfFontModals';
import {
  buildAnnotationFromFlatTextLines,
  buildSmartJoinedTextFromFlatLines,
  computeMedianFlatLineStepPt,
  hasMixedFlatTextStyles,
  sortFlatTextLinesTopToBottom,
} from './utils/flatEditConversion';
import {
  formatUriHoverLabel,
  getUriSchemeLabel,
  isAllowedExternalUri,
  isGotoPageLink,
  isUriPageLink,
  sanitizeUriForPlainTextDisplay,
} from './utils/pdfLinkUtils';
import { buildTabDetachGhostBitmap } from './utils/tabDetachSnapshot';
import {
  EmailCompressModal,
  type EmailOpenTabOption,
} from './components/EmailCompressModal';
import {
  AdjustSnapModal,
  BorderlessCheckboxOversizeModal,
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
} from './components/ModalsAndDrawers';
import {
  BASE_TIER_Z,
  OVERLAY_TIER_Z,
  OverlayPortal,
  OverlayStackProvider,
  TOOLBAR_TIER_Z,
} from './utils/uiStacking';
import {
  type BrowserFileSystemFileHandle,
  DEFAULT_RAM_TARGET_MB,
  DEFAULT_STAMPS,
  DEFAULT_TAB_SCOPED_UI,
  type PendingCloseAction,
  RAM_TARGET_STORAGE_KEY,
  type TabScopedUiState,
  clampRamTargetMb,
  cloneAnnotationDeep,
  collectStructuralBlobKeys,
  computeAutoRamTargetMb,
  deletePersistedTab,
  hasBlueprintPageDimensions,
  inspectPdfPageCountAndDimensionsFromBytes,
  loadInitialGeneralAppSettings,
  mergePageDimensionsWithTolerance,
  readFreshPageDimensionsFromDoc,
  savePersistedSessionMeta,
  savePersistedTabBinary,
  savePersistedTabState,
  toolKeyForAnnotation,
} from './utils/appHelpers';
import {
  BackgroundActivityPillHost,
  PdfPageErrorBoundary,
  VirtualizedPagePlaceholder,
} from './components/AppViewportPrimitives';
import { usePrintStudio } from './hooks/usePrintStudio';
import { usePageQueueMode, type PageQueueActionDelegates } from './hooks/usePageQueueMode';
import {
  useDocumentOcrAndSearch,
  type DocumentOcrAndSearchDelegates,
} from './hooks/useDocumentOcrAndSearch';
import { useSaveExportAndEmail } from './hooks/useSaveExportAndEmail';
import { useRotationAndScanFix } from './hooks/useRotationAndScanFix';
import { useStructuralPageOps } from './hooks/useStructuralPageOps';
import {
  useViewportZoomAndPan,
  type ViewportZoomAndPanDelegates,
} from './hooks/useViewportZoomAndPan';
import {
  useAnnotationActions,
  type AnnotationActionsDelegates,
  type AnnotationContextMenuState,
} from './hooks/useAnnotationActions';
import {
  AnnotationContextMenu,
  type OverlapHoverPreview,
} from './components/AnnotationContextMenu';

void ensurePdfJsWorkerConfigured();

export default function App() {
  const isSecondaryWindow =
    Boolean(getDesktopBridge()?.isSecondaryWindow) ||
    new URLSearchParams(window.location.search).get('hez_window') === 'blank';

  // Multi-tab document workspace state
  const [docTabs, setDocTabs] = useState<PdfDocumentTab[]>([]);
  const [activeDocTabId, setActiveDocTabId] = useState<string | null>(null);
  const activeDocTabIdRef = useRef<string | null>(activeDocTabId);
  activeDocTabIdRef.current = activeDocTabId;

  // Per-tab modal & floating-panel open states (preserved across tab switches, cleaned up on tab close)
  const EMPTY_WORKSPACE_TAB_UI_KEY = '__empty_workspace__';
  const [tabUiByTabId, setTabUiByTabId] = useState<Record<string, TabScopedUiState>>({});
  const tabUiByTabIdRef = useRef<Record<string, TabScopedUiState>>(tabUiByTabId);
  tabUiByTabIdRef.current = tabUiByTabId;
  const activeUiTabKey = activeDocTabId || EMPTY_WORKSPACE_TAB_UI_KEY;
  const activeTabUi = tabUiByTabId[activeUiTabKey] || DEFAULT_TAB_SCOPED_UI;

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

  const revDateModalState = activeTabUi.revDateModalState;
  const setRevDateModalStateForTab = useCallback(
    (tabId: string | null | undefined, v: React.SetStateAction<RevDateModalState>) =>
      setTabUiFieldForTab(tabId, 'revDateModalState', v),
    [setTabUiFieldForTab]
  );
  const setRevDateModalState: React.Dispatch<React.SetStateAction<RevDateModalState>> = useCallback(
    (v) => setTabUiFieldForTab(activeDocTabIdRef.current, 'revDateModalState', v),
    [setTabUiFieldForTab]
  );
  const [revDateLoadingPage, setRevDateLoadingPage] = useState<number | null>(null);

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
  const [fixScanModalInitialMode, setFixScanModalInitialMode] = useState<'run' | 'revert'>('run');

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

  const [focusedFillFormFieldId, setFocusedFillFormFieldId] = useState<string | null>(null);
  const focusedFillFormFieldIdRef = useRef<string | null>(null);
  focusedFillFormFieldIdRef.current = focusedFillFormFieldId;
  const [applyToAllFormTextSourceId, setApplyToAllFormTextSourceId] = useState<string | null>(null);
  const [showFixFormModal, setShowFixFormModal] = useState(false);
  const [fixFormRunning, setFixFormRunning] = useState(false);
  const [recentFormValues, setRecentFormValues] = useState<string[]>([]);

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

  const presetModalOpen = activeTabUi.presetModalOpen;
  const setPresetModalOpen: React.Dispatch<React.SetStateAction<boolean>> = useCallback(
    (v) =>
      setTabUiFieldForTab(
        activeDocTabIdRef.current || EMPTY_WORKSPACE_TAB_UI_KEY,
        'presetModalOpen',
        v
      ),
    [setTabUiFieldForTab]
  );
  const [presetModalInitialSection, setPresetModalInitialSection] = useState<
    'border' | 'fill' | 'text' | undefined
  >(undefined);
  const [presetModalInitialPresetRequest, setPresetModalInitialPresetRequest] = useState<
    { id: string; nonce: number } | undefined
  >(undefined);

  const capListModalTool = activeTabUi.capListModalTool;
  const setCapListModalTool: React.Dispatch<React.SetStateAction<ToolId | null>> = useCallback(
    (v) =>
      setTabUiFieldForTab(
        activeDocTabIdRef.current || EMPTY_WORKSPACE_TAB_UI_KEY,
        'capListModalTool',
        v
      ),
    [setTabUiFieldForTab]
  );

  const savedTextModalOpen = activeTabUi.savedTextModalOpen;
  const setSavedTextModalOpen: React.Dispatch<React.SetStateAction<boolean>> = useCallback(
    (v) =>
      setTabUiFieldForTab(
        activeDocTabIdRef.current || EMPTY_WORKSPACE_TAB_UI_KEY,
        'savedTextModalOpen',
        v
      ),
    [setTabUiFieldForTab]
  );

  const signatureStampsModalScope = activeTabUi.signatureStampsModalScope;
  const setSignatureStampsModalScope: React.Dispatch<
    React.SetStateAction<'signature' | 'stamp' | null>
  > = useCallback(
    (v) =>
      setTabUiFieldForTab(
        activeDocTabIdRef.current || EMPTY_WORKSPACE_TAB_UI_KEY,
        'signatureStampsModalScope',
        v
      ),
    [setTabUiFieldForTab]
  );
  const [signatureStampsInitialSubView, setSignatureStampsInitialSubView] = useState<
    'list' | 'add-symbol' | 'add-text' | 'add-picture'
  >('list');

  const clipboardModalOpen = activeTabUi.clipboardModalOpen;
  const setClipboardModalOpen: React.Dispatch<React.SetStateAction<boolean>> = useCallback(
    (v) =>
      setTabUiFieldForTab(
        activeDocTabIdRef.current || EMPTY_WORKSPACE_TAB_UI_KEY,
        'clipboardModalOpen',
        v
      ),
    [setTabUiFieldForTab]
  );

  const snapSettingsOpen = activeTabUi.snapSettingsOpen;
  const setSnapSettingsOpen: React.Dispatch<React.SetStateAction<boolean>> = useCallback(
    (v) =>
      setTabUiFieldForTab(
        activeDocTabIdRef.current || EMPTY_WORKSPACE_TAB_UI_KEY,
        'snapSettingsOpen',
        v
      ),
    [setTabUiFieldForTab]
  );

  const adjustSnapModalState = activeTabUi.adjustSnapModalState;
  const setAdjustSnapModalState: React.Dispatch<
    React.SetStateAction<{ open: boolean; initialTool: 'typewriter' | 'signature' }>
  > = useCallback(
    (v) =>
      setTabUiFieldForTab(
        activeDocTabIdRef.current || EMPTY_WORKSPACE_TAB_UI_KEY,
        'adjustSnapModalState',
        v
      ),
    [setTabUiFieldForTab]
  );

  const [borderlessOversizeModalTool, setBorderlessOversizeModalTool] = useState<
    'form-checkbox' | 'form-radio' | null
  >(null);

  const exportDiagnostic = activeTabUi.exportDiagnostic;
  const setExportDiagnostic: React.Dispatch<
    React.SetStateAction<ExportDiagnosticReport | null>
  > = useCallback(
    (v) =>
      setTabUiFieldForTab(
        activeDocTabIdRef.current || EMPTY_WORKSPACE_TAB_UI_KEY,
        'exportDiagnostic',
        v
      ),
    [setTabUiFieldForTab]
  );

  const exportSanitizationNotice = activeTabUi.exportSanitizationNotice;
  const setExportSanitizationNotice: React.Dispatch<
    React.SetStateAction<ExportSanitizationSummary | null>
  > = useCallback(
    (v) =>
      setTabUiFieldForTab(
        activeDocTabIdRef.current || EMPTY_WORKSPACE_TAB_UI_KEY,
        'exportSanitizationNotice',
        v
      ),
    [setTabUiFieldForTab]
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
  useEffect(() => {
    const win = window as Window & {
      __hezDebugSheet?: (pageNumber: number) => unknown;
    };
    const debugSheet = (pageNumber: number) => {
      const tabId = activeDocTabIdRef.current;
      if (!tabId) return null;
      return debugInspectBlueprintSheetPage(tabId, pdfDocRevisionRef.current, pageNumber);
    };
    win.__hezDebugSheet = debugSheet;
    return () => {
      if (win.__hezDebugSheet === debugSheet) {
        delete win.__hezDebugSheet;
      }
    };
  }, []);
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
  const startBackgroundSanitizationForTabRef = useRef<
    ((tabId: string, sourceBytes: Uint8Array, tabFileName: string, isHezProject?: boolean) => void) | null
  >(null);
  const [fileName, setFileName] = useState<string>('');
  const fileNameRef = useRef<string>('');
  fileNameRef.current = fileName;
  const [numPages, setNumPages] = useState<number>(0);
  const numPagesRef = useRef<number>(numPages);
  numPagesRef.current = numPages;
  const [currentPage, setCurrentPage] = useState<number>(1);
  const currentPageRef = useRef<number>(currentPage);
  currentPageRef.current = currentPage;
  const [viewMode, setViewMode] = useState<DocumentViewMode>('default');
  const viewModeRef = useRef<DocumentViewMode>(viewMode);
  viewModeRef.current = viewMode;
  const [viewModeUserOverridden, setViewModeUserOverridden] = useState<boolean>(false);
  const viewModeUserOverriddenRef = useRef<boolean>(viewModeUserOverridden);
  viewModeUserOverriddenRef.current = viewModeUserOverridden;
  const [previousViewMode, setPreviousViewMode] = useState<'default' | 'blueprint' | undefined>(
    undefined
  );
  const previousViewModeRef = useRef<'default' | 'blueprint' | undefined>(previousViewMode);
  previousViewModeRef.current = previousViewMode;
  const [activeIsReadOnly, setActiveIsReadOnly] = useState<boolean>(false);
  const activeIsReadOnlyRef = useRef<boolean>(activeIsReadOnly);
  activeIsReadOnlyRef.current = activeIsReadOnly;
  const [activeIsDuplicateReadOnlyClone, setActiveIsDuplicateReadOnlyClone] =
    useState<boolean>(false);
  const activeIsDuplicateReadOnlyCloneRef = useRef<boolean>(activeIsDuplicateReadOnlyClone);
  activeIsDuplicateReadOnlyCloneRef.current = activeIsDuplicateReadOnlyClone;
  const quickAccessRef = useRef<HTMLDivElement | null>(null);
  const pendingReadOnlyJumpRef = useRef<{
    tabId: string;
    targetPage: number;
    targetYNorm?: number;
  } | null>(null);
  const [tabModeMenu, setTabModeMenu] = useState<{
    tabId: string;
    left: number;
    top: number;
  } | null>(null);
  const [tabContextMenu, setTabContextMenu] = useState<{
    tabId: string | null;
    filePath: string | null;
    left: number;
    top: number;
  } | null>(null);
  const [closedWindowCount, setClosedWindowCount] = useState<number>(0);
  useEffect(() => {
    if (!tabContextMenu) return;
    let cancelled = false;
    const desktop = getDesktopBridge();
    if (!desktop?.getClosedWindowCount) {
      setClosedWindowCount(0);
      return;
    }
    void desktop
      .getClosedWindowCount()
      .then((count) => {
        if (!cancelled) {
          setClosedWindowCount(typeof count === 'number' && count > 0 ? Math.floor(count) : 0);
        }
      })
      .catch(() => {
        if (!cancelled) setClosedWindowCount(0);
      });
    return () => {
      cancelled = true;
    };
  }, [tabContextMenu]);
  const [closedTabsHistory, setClosedTabsHistory] = useState<ClosedTabHistoryEntry[]>([]);
  const reopenableClosedTabs = useMemo(() => {
    if (closedTabsHistory.length === 0) return [];
    const openPathSet = new Set<string>();
    const openTabIdSet = new Set<string>();
    for (const tab of docTabs) {
      openTabIdSet.add(tab.id);
      if (tab.filePath && tab.filePath.trim()) {
        openPathSet.add(tab.filePath.trim().toLowerCase());
      }
    }
    return closedTabsHistory.filter((entry) => {
      if (openTabIdSet.has(entry.tabId)) return false;
      if (entry.filePath && entry.filePath.trim()) {
        if (openPathSet.has(entry.filePath.trim().toLowerCase())) return false;
      }
      return true;
    });
  }, [closedTabsHistory, docTabs]);
  const tabStripContainerRef = useRef<HTMLDivElement | null>(null);
  const tabElementRefs = useRef<Record<string, HTMLDivElement | null>>({});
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
  const detachTabToNewWindowRef = useRef<
    | ((
        tabId: string,
        options?: {
          mode?: 'move' | 'copy';
          targetLabel?: string | null;
          dropPosition?: { x: number; y: number; physW: number; physH: number; scale: number } | null;
        }
      ) => Promise<void>)
    | null
  >(null);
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
    isRightClick: boolean;
    isLoneTab: boolean;
    loneTabCheckingWindowCount: boolean;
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
  const suppressNextTabContextMenuRef = useRef<boolean>(false);
  const pendingTabFlipsRef = useRef<Array<{ tabId: string; fromDeltaX: number }>>([]);
  const [pageDimensions, setPageDimensions] = useState<Record<number, PageDimension>>({});
  const pageDimensionsRef = useRef<Record<number, PageDimension>>(pageDimensions);
  pageDimensionsRef.current = pageDimensions;
  const [pageSizePillPrefs, setPageSizePillPrefs] = useState<PageSizePillPrefs>(() =>
    loadPageSizePillPrefs()
  );
  const [pageSizePopover, setPageSizePopover] = useState<{
    pillId: string;
    anchorRect: DOMRect;
  } | null>(null);
  const handleChangePageSizePillPrefs = useCallback((patch: Partial<PageSizePillPrefs>) => {
    setPageSizePillPrefs((prev) => {
      const next = mergePageSizePillPrefs(prev, patch);
      savePageSizePillPrefs(next);
      return next;
    });
  }, []);
  const handlePageSizePillClick = useCallback((anchorRect: DOMRect, pillId: string) => {
    setPageSizePopover((prev) =>
      prev && prev.pillId === pillId ? null : { pillId, anchorRect }
    );
  }, []);
  const handleClosePageSizePopover = useCallback(() => {
    setPageSizePopover(null);
  }, []);
  useEffect(() => {
    setPageSizePopover(null);
  }, [activeDocTabId]);
  const [importedPageGroups, setImportedPageGroups] = useState<ImportedPageGroup[]>([]);
  const importedPageGroupsRef = useRef<ImportedPageGroup[]>(importedPageGroups);
  importedPageGroupsRef.current = importedPageGroups;
  const pagesAutoSplitByTabRef = useRef<Record<string, boolean>>({});
  const [printHistory, setPrintHistory] = useState<PrintHistoryEntry[]>([]);
  const printHistoryRef = useRef<PrintHistoryEntry[]>(printHistory);
  printHistoryRef.current = printHistory;
  const [printMarginSettings, setPrintMarginSettings] = useState<DocumentPrintMarginSettings>(() =>
    loadDefaultPrintMarginSettings()
  );
  const printMarginSettingsRef = useRef<DocumentPrintMarginSettings>(printMarginSettings);
  printMarginSettingsRef.current = printMarginSettings;
  const [usePrintMarginsAsDefault, setUsePrintMarginsAsDefault] = useState<boolean>(() =>
    loadUsePrintMarginsAsDefault()
  );
  const usePrintMarginsAsDefaultRef = useRef<boolean>(usePrintMarginsAsDefault);
  usePrintMarginsAsDefaultRef.current = usePrintMarginsAsDefault;
  const [activePrinterMarginInfo, setActivePrinterMarginInfo] =
    useState<ActivePrinterMarginInfo | null>(() => loadCachedPrinterMarginInfo());
  const [printStudioAdvancedNonce, setPrintStudioAdvancedNonce] = useState<number>(0);
  const [printStudioFocusSection, setPrintStudioFocusSection] = useState<
    'margins' | 'advanced' | 'presets' | 'custom-paper' | null
  >(null);
  const [emailCompressViewRequest, setEmailCompressViewRequest] = useState<{
    view: 'step2' | 'all-settings';
    nonce: number;
  } | null>(null);
  const [exportIndividualRevealRequest, setExportIndividualRevealRequest] = useState<{
    section: 'per-group' | 'trade-naming' | 'base-name' | 'filler-words' | 'include-markups';
    nonce: number;
  } | null>(null);

  const effectivePrintMarginsIn = useMemo(
    () => resolveEffectivePrintMarginsIn(printMarginSettings, activePrinterMarginInfo),
    [printMarginSettings, activePrinterMarginInfo]
  );

  const handleChangePrintMarginSettings = useCallback((next: DocumentPrintMarginSettings) => {
    const clean = sanitizeDocumentPrintMarginSettings(next);
    printMarginSettingsRef.current = clean;
    setPrintMarginSettings(clean);
    if (usePrintMarginsAsDefaultRef.current) {
      saveDefaultPrintMarginSettings(clean);
    }
  }, []);

  const handleToggleUsePrintMarginsAsDefault = useCallback((enabled: boolean) => {
    usePrintMarginsAsDefaultRef.current = enabled;
    setUsePrintMarginsAsDefault(enabled);
    saveUsePrintMarginsAsDefault(enabled);
    if (enabled) {
      saveDefaultPrintMarginSettings(printMarginSettingsRef.current);
    }
  }, []);

  const handleActivePrinterMarginInfoChange = useCallback((info: ActivePrinterMarginInfo) => {
    setActivePrinterMarginInfo((prev) => {
      if (
        prev &&
        prev.printerName === info.printerName &&
        prev.hardwareMarginIn === info.hardwareMarginIn &&
        prev.printerMarginIn === info.printerMarginIn &&
        prev.userOverrodePrinterMargin === info.userOverrodePrinterMargin
      ) {
        return prev;
      }
      saveCachedPrinterMarginInfo(info);
      return info;
    });
  }, []);

  const handleOpenPrintMarginSettings = useCallback(() => {
    setPrintStudioFocusSection('margins');
    setPrintStudioAdvancedNonce((n) => n + 1);
    setPrintModalOpen(true);
  }, []);

  const [isBusy, setIsBusy] = useState<boolean>(false);
  const isBusyRef = useRef<boolean>(false);
  isBusyRef.current = isBusy;

  // Ribbon & tool state (per-tool independent settings memory + double-click sticky lock + persistence)
  const [activeTab, setActiveTabState] = useState<RibbonTab>('home');
  const activeTabRef = useRef<RibbonTab>(activeTab);
  activeTabRef.current = activeTab;
  const lastNonContextualTabRef = useRef<RibbonTab>('home');
  const setActiveTab: React.Dispatch<React.SetStateAction<RibbonTab>> = useCallback(
    (nextOrUpdater) => {
      setActiveTabState((prev) => {
        const next =
          typeof nextOrUpdater === 'function' ? nextOrUpdater(prev) : nextOrUpdater;
        activeTabRef.current = next;
        if (next !== 'format' && next !== 'align') {
          lastNonContextualTabRef.current = next;
        }
        return next;
      });
    },
    []
  );
  const getNonContextualFallbackTab = useCallback((): RibbonTab => {
    if (viewModeRef.current === 'form') {
      return 'forms';
    }
    const last = lastNonContextualTabRef.current;
    if (last && last !== 'format' && last !== 'align' && last !== 'forms') {
      return last;
    }
    return 'home';
  }, []);
  const [activeTool, setActiveToolState] = useState<ToolId>('hand');
  const activeToolRef = useRef<ToolId>(activeTool);
  activeToolRef.current = activeTool;
  const setActiveTool = useCallback((next: React.SetStateAction<ToolId>) => {
    const resolved = typeof next === 'function' ? next(activeToolRef.current) : next;
    activeToolRef.current = resolved;
    setActiveToolState(resolved);
  }, []);
  const dismissContextualTab = useCallback(() => {
    if (activeToolRef.current === 'flat-edit') {
      setActiveTab((prev) => (prev === 'align' ? 'format' : prev));
      return;
    }
    const fallback = getNonContextualFallbackTab();
    setActiveTab((prev) => (prev === 'format' || prev === 'align' ? fallback : prev));
  }, [getNonContextualFallbackTab, setActiveTab]);
  const [lockedTool, setLockedTool] = useState<ToolId | null>(null);
  const lockedToolRef = useRef<ToolId | null>(lockedTool);
  lockedToolRef.current = lockedTool;
  const [lastCreationTool, setLastCreationTool] = useState<ToolId | null>(null);
  // Edit Flat PDF state hooks
  const [flatEditScope, setFlatEditScope] = useState<FlatEditScope>('flat-only');
  const [flatEditFilters, setFlatEditFilters] = useState<FlatEditFilters>({
    text: true,
    images: true,
    shapes: true,
    showWhiteOrHidden: false,
  });
  const [flatEditAutoGrowRight, setFlatEditAutoGrowRight] = useState<boolean>(false);
  const [flatEditAutoGrowDown, setFlatEditAutoGrowDown] = useState<boolean>(true);
  const [flatEditCustomFontVersion, setFlatEditCustomFontVersion] = useState<number>(0);
  const [flatEditSelection, setFlatEditSelection] = useState<{
    pageNumber: number;
    itemIds: string[];
    objects: FlatEditableItem[];
  } | null>(null);
  const [flatEditModal, setFlatEditModal] = useState<FlatPdfEditModalPayload | null>(null);
  const [flatEditInlineEditing, setFlatEditInlineEditing] = useState<boolean>(false);
  const [flatEditSystemFonts, setFlatEditSystemFonts] = useState<SystemFontEntry[]>([]);
  const flatEditSystemFontsRef = useRef<SystemFontEntry[]>(flatEditSystemFonts);
  flatEditSystemFontsRef.current = flatEditSystemFonts;
  const flatEditFontsLoadedRef = useRef<boolean>(false);
  const flatEditFontsInFlightRef = useRef<Promise<SystemFontEntry[]> | null>(null);
  const [flatEditMissingGlyphRequest, setFlatEditMissingGlyphRequest] =
    useState<MissingGlyphFontModalRequest | null>(null);
  const [flatEditMixedStyleConfirmOpen, setFlatEditMixedStyleConfirmOpen] =
    useState<boolean>(false);
  const [flatEditParagraphSession, setFlatEditParagraphSession] =
    useState<FlatInlineParagraphSession | null>(null);
  const flatEditParagraphSessionRef = useRef<FlatInlineParagraphSession | null>(
    flatEditParagraphSession
  );
  flatEditParagraphSessionRef.current = flatEditParagraphSession;
  const flatEditActivePersistedParagraphIdRef = useRef<string | null>(null);
  const committingFlatParagraphRef = useRef<boolean>(false);
  const handleCommitFlatEditParagraphRef = useRef<
    ((options?: { exitToHand?: boolean }) => Promise<void>) | null
  >(null);
  const activeTabFlatJoinedParagraphs = useMemo<PersistedFlatJoinedParagraph[]>(() => {
    if (!activeDocTabId) return [];
    const tab = docTabs.find((t) => t.id === activeDocTabId);
    return tab?.flatJoinedParagraphs ?? [];
  }, [activeDocTabId, docTabs]);
  const [flatEditPageMetaByKey, setFlatEditPageMetaByKey] = useState<
    Record<
      string,
      {
        pageNumber: number;
        isLikelyScan: boolean;
        pathsTruncated: boolean;
        shownCount: number;
        totalPathCount: number;
        widthPt: number;
        heightPt: number;
      }
    >
  >({});
  const flatEditNoticeShownByTabRef = useRef<
    Map<string, { scanned: boolean; pathsTruncated: boolean }>
  >(new Map());
  const TYPEWRITER_IDLE_RESET_MS = 5 * 60 * 1000;
  const buildTypewriterStylePatchForPreset = (
    presetId: string,
    presetsMap: ToolPresetsMap
  ): Partial<AnnotationStyle> => {
    const list = getPresetsForTool('typewriter', presetsMap);
    const preset =
      list.find((p) => p.id === presetId) ??
      list.find((p) => p.id === LOCKED_TYPEWRITER_PRESET.id) ??
      LOCKED_TYPEWRITER_PRESET;
    const baselineDefault: AnnotationStyle = {
      ...DEFAULT_STYLE,
      ...(INITIAL_TOOL_STYLES.typewriter || {}),
    };
    const resolvedStrokeColor =
      preset.borderColor ?? preset.overrideValues?.strokeColor ?? baselineDefault.strokeColor;
    const resolvedFillColor =
      preset.fillColor ?? preset.overrideValues?.fillColor ?? baselineDefault.fillColor;
    const resolvedBorderOpacity =
      preset.borderOpacity ??
      preset.overrideValues?.borderOpacity ??
      baselineDefault.borderOpacity;
    const resolvedFillOpacity =
      preset.fillOpacity ??
      preset.overrideValues?.fillOpacity ??
      (resolvedFillColor === 'transparent' ? 0 : baselineDefault.fillOpacity);
    const patch: Partial<AnnotationStyle> = {
      strokeColor: resolvedStrokeColor,
      fillColor: resolvedFillColor,
      borderOpacity: resolvedBorderOpacity,
      fillOpacity: resolvedFillOpacity,
      textColor:
        preset.textColor ??
        preset.overrideValues?.textColor ??
        baselineDefault.textColor ??
        DEFAULT_STYLE.textColor,
      textOpacity:
        preset.textOpacity ??
        preset.overrideValues?.textOpacity ??
        baselineDefault.textOpacity ??
        1,
      textHighlightColor: 'transparent',
      autoShrink: baselineDefault.autoShrink ?? true,
    };
    if (preset.saveMoreOptions) {
      preset.overrideKeys.forEach((key) => {
        const val = preset.overrideValues[key];
        if (val !== undefined) {
          (patch as Record<string, unknown>)[key] = val;
        }
      });
    }
    return filterStylePatchForType('typewriter', patch);
  };

  const [toolStyles, setToolStyles] = useState<ToolStyleMap>(() => {
    const loaded = loadToolStyles(INITIAL_TOOL_STYLES);
    const twLockedPatch = buildTypewriterStylePatchForPreset(
      LOCKED_TYPEWRITER_PRESET.id,
      DEFAULT_TOOL_PRESETS
    );
    return {
      ...loaded,
      typewriter: {
        ...(loaded.typewriter || INITIAL_TOOL_STYLES.typewriter || DEFAULT_STYLE),
        ...twLockedPatch,
      },
    };
  });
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
  const [nudgeStepPt, setNudgeStepPt] = useState<number>(() => loadNudgeStepPt(2));
  const [globalSnapEnabled, setGlobalSnapEnabled] = useState<boolean>(() =>
    loadGlobalSnapEnabled()
  );
  const [toolSnapSettings, setToolSnapSettings] = useState<ToolSnapSettingsMap>(() =>
    loadToolSnapSettings()
  );
  const [toolFormFieldDefaults, setToolFormFieldDefaults] = useState<ToolFormFieldDefaultsMap>(
    () => loadToolFormFieldDefaults()
  );
  const handleUpdateToolFormFieldDefault = useCallback(
    (tool: FormFieldToolId, patch: Partial<FormFieldConfig>) => {
      setToolFormFieldDefaults((prev) => ({
        ...prev,
        [tool]: {
          ...(prev[tool] || {}),
          ...patch,
        },
      }));
    },
    []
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
  const [tempFormFieldColor, setTempFormFieldColor] = useState<string>(() =>
    loadTempFormFieldColor()
  );
  const handleChangeTempFormFieldColor = useCallback((color: string) => {
    const trimmed = color.trim();
    const normalized = /^#[0-9a-fA-F]{6}$/.test(trimmed)
      ? trimmed.toUpperCase()
      : DEFAULT_TEMP_FORM_FIELD_COLOR;
    setTempFormFieldColor(normalized);
    saveTempFormFieldColor(normalized);
  }, []);
  const [formModeEditTrigger, setFormModeEditTrigger] = useState<FormModeEditTrigger>(() =>
    loadFormModeEditTrigger()
  );
  const handleChangeFormModeEditTrigger = useCallback((trigger: FormModeEditTrigger) => {
    setFormModeEditTrigger(trigger);
    saveFormModeEditTrigger(trigger);
  }, []);
  const [formModeOtherMarkupsMode, setFormModeOtherMarkupsMode] = useState<FormModeOtherMarkupsMode>(() => {
    try {
      const stored = sessionStorage.getItem('hezpdf_form_other_markups_mode');
      if (stored === 'locked' || stored === 'dimmed' || stored === 'editable') {
        return stored;
      }
    } catch {
      // Ignore storage errors
    }
    return 'locked';
  });
  const formModeOtherMarkupsModeRef = useRef<FormModeOtherMarkupsMode>(formModeOtherMarkupsMode);
  formModeOtherMarkupsModeRef.current = formModeOtherMarkupsMode;
  const handleChangeFormModeOtherMarkupsMode = useCallback(
    (mode: FormModeOtherMarkupsMode) => {
      formModeOtherMarkupsModeRef.current = mode;
      setFormModeOtherMarkupsMode(mode);
      try {
        sessionStorage.setItem('hezpdf_form_other_markups_mode', mode);
      } catch {
        // Ignore storage errors
      }
      const currentTabId = activeDocTabIdRef.current;
      if (currentTabId) {
        setDocTabs((prev) =>
          prev.map((t) =>
            t.id === currentTabId ? { ...t, formModeOtherMarkupsMode: mode } : t
          )
        );
      }
      if (mode === 'locked' && viewModeRef.current === 'form') {
        setSelectedAnnotationIds((prev) =>
          prev.filter((id) => {
            const target = annotationsRef.current.find((a) => a.id === id);
            return isFormFieldType(target?.type);
          })
        );
      }
    },
    []
  );
  const [activeRadioGroupName, setActiveRadioGroupName] = useState<string>('RadioGroup_1');
  const handleStartNewRadioGroup = useCallback(() => {
    const existingGroupNames = new Set(
      annotationsRef.current
        .filter((a) => a.type === 'form-radio' && a.fieldName)
        .map((a) => (a.fieldName || '').trim())
    );
    existingGroupNames.add(activeRadioGroupName.trim());
    let nextIdx = 1;
    while (existingGroupNames.has(`RadioGroup_${nextIdx}`)) {
      nextIdx++;
    }
    const nextGroupName = `RadioGroup_${nextIdx}`;
    setActiveRadioGroupName(nextGroupName);
    setActiveTool('form-radio');
  }, [activeRadioGroupName]);
  const [lastAssignedTabNumber, setLastAssignedTabNumber] = useState<number | null>(null);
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
  const [showNearTextAltHint, setShowNearTextAltHint] = useState<boolean>(() => {
    try {
      const stored = localStorage.getItem('hezpdf_show_near_text_alt_hint');
      return stored === null ? true : stored !== 'false';
    } catch {
      return true;
    }
  });
  const handleToggleShowNearTextAltHint = useCallback(() => {
    setShowNearTextAltHint((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('hezpdf_show_near_text_alt_hint', String(next));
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
  const hoveredTextPageRef = useRef<number | null>(null);
  const [isHandTextHoverActive, setIsHandTextHoverActive] = useState<boolean>(false);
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
  const handleHandTextHoverChange = useCallback((pageNum: number, hoveringText: boolean) => {
    if (hoveringText) {
      hoveredTextPageRef.current = pageNum;
      isHoveringPdfTextRef.current = true;
      setIsHandTextHoverActive(true);
    } else if (hoveredTextPageRef.current === pageNum || hoveredTextPageRef.current === null) {
      hoveredTextPageRef.current = null;
      isHoveringPdfTextRef.current = false;
      setIsHandTextHoverActive(false);
    }
  }, []);
  const handleHandInteractionTarget = useCallback((target: 'annotation' | 'text') => {
    lastHandTargetRef.current = target;
  }, []);
  const [contextMenu, setContextMenu] = useState<AnnotationContextMenuState | null>(null);
  const [overlapHoverPreview, setOverlapHoverPreview] = useState<OverlapHoverPreview | null>(null);
  const [pageContextMenu, setPageContextMenu] = useState<{
    x: number;
    y: number;
    pageNumber: number;
    normX: number;
    normY: number;
  } | null>(null);
  const [linkContextMenu, setLinkContextMenu] = useState<{
    x: number;
    y: number;
    link: DesktopPageLink;
    sheetNumber?: string | null;
  } | null>(null);
  const [blockedLinkModalUri, setBlockedLinkModalUri] = useState<string | null>(null);
  const [blockedLinkCopied, setBlockedLinkCopied] = useState<boolean>(false);
  useEffect(() => {
    if (blockedLinkModalUri === null) return;
    setBlockedLinkCopied(false);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setBlockedLinkModalUri(null);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [blockedLinkModalUri]);
  const [showRibbonInReadOnlyByTab, setShowRibbonInReadOnlyByTab] = useState<
    Record<string, boolean>
  >({});
  const [isReadingMode, setIsReadingMode] = useState<boolean>(false);
  const isReadingModeRef = useRef<boolean>(isReadingMode);
  isReadingModeRef.current = isReadingMode;
  const [isReadingHeaderRevealed, setIsReadingHeaderRevealed] = useState<boolean>(false);
  const isReadingHeaderRevealedRef = useRef<boolean>(isReadingHeaderRevealed);
  isReadingHeaderRevealedRef.current = isReadingHeaderRevealed;
  const readingHeaderRef = useRef<HTMLDivElement | null>(null);
  const readingRibbonOverlayRef = useRef<HTMLDivElement | null>(null);
  const readingHeaderHideTimerRef = useRef<number | null>(null);
  const readingLastPointerYRef = useRef<number>(9999);
  const [readOnlyDuplicateModalOpen, setReadOnlyDuplicateModalOpen] = useState<boolean>(false);
  useEffect(() => {
    if (!readOnlyDuplicateModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setReadOnlyDuplicateModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [readOnlyDuplicateModalOpen]);
  const [linkPreviewState, setLinkPreviewState] = useState<{
    tabId: string;
    targetPage: number;
    targetYNorm?: number;
    sheetLabel?: string | null;
    launchNonce?: number;
  } | null>(null);
  const linkPreviewStateRef = useRef(linkPreviewState);
  linkPreviewStateRef.current = linkPreviewState;

  const activeStyle = toolStyles[activeTool] || DEFAULT_STYLE;

  // Tool-Specific Presets & Alignment state
  const [toolPresets, setToolPresets] = useState<ToolPresetsMap>(() =>
    loadToolPresets(DEFAULT_TOOL_PRESETS)
  );
  const toolPresetsRef = useRef<ToolPresetsMap>(toolPresets);
  toolPresetsRef.current = toolPresets;
  const [toolActivePresets, setToolActivePresets] = useState<ToolActivePresetMap>(() =>
    loadToolActivePresets()
  );
  const toolActivePresetsRef = useRef<ToolActivePresetMap>(toolActivePresets);
  toolActivePresetsRef.current = toolActivePresets;

  // Per-tab Typewriter preset & temporary color/highlight session state
  const typewriterTabSessionRef = useRef<
    Record<
      string,
      {
        presetId: string;
        lastActivityAt: number | null;
        tempOverrides: Partial<Pick<AnnotationStyle, 'textColor' | 'textHighlightColor'>>;
      }
    >
  >({});
  const isAutoPostDropHandRef = useRef<boolean>(false);

  const getTypewriterSessionTabKey = useCallback(
    (tabId?: string | null) => tabId || activeDocTabIdRef.current || '__default__',
    []
  );

  const applyTypewriterPresetAndTempToStyles = useCallback(
    (
      presetId: string,
      tempOverrides?: Partial<Pick<AnnotationStyle, 'textColor' | 'textHighlightColor'>>
    ) => {
      const basePatch = buildTypewriterStylePatchForPreset(presetId, toolPresetsRef.current);
      const mergedPatch: Partial<AnnotationStyle> = {
        ...basePatch,
        ...(tempOverrides || {}),
      };
      const keys = Object.keys(mergedPatch) as Array<keyof AnnotationStyle>;
      if (keys.length === 0) return;
      const baselineDefault: AnnotationStyle = {
        ...DEFAULT_STYLE,
        ...(INITIAL_TOOL_STYLES.typewriter || {}),
      };
      setToolStyles((prev) => {
        const cur = prev.typewriter || baselineDefault;
        const hasDiff = keys.some((k) => cur[k] !== mergedPatch[k]);
        if (!hasDiff) return prev;
        return {
          ...prev,
          typewriter: {
            ...cur,
            ...mergedPatch,
          },
        };
      });
    },
    []
  );

  const applyTypewriterSessionToWorkspace = useCallback(
    (tabId: string) => {
      const session = typewriterTabSessionRef.current[tabId];
      const list = getPresetsForTool('typewriter', toolPresetsRef.current);
      const resolvedPresetId =
        session && list.some((p) => p.id === session.presetId)
          ? session.presetId
          : LOCKED_TYPEWRITER_PRESET.id;
      const resolvedTemp = session ? session.tempOverrides : {};
      setToolActivePresets((prev) =>
        prev.typewriter === resolvedPresetId ? prev : { ...prev, typewriter: resolvedPresetId }
      );
      applyTypewriterPresetAndTempToStyles(resolvedPresetId, resolvedTemp);
    },
    [applyTypewriterPresetAndTempToStyles]
  );

  const resetTypewriterToLockedPreset = useCallback(
    (tabId?: string | null) => {
      const tabKey = getTypewriterSessionTabKey(tabId);
      typewriterTabSessionRef.current[tabKey] = {
        presetId: LOCKED_TYPEWRITER_PRESET.id,
        lastActivityAt: null,
        tempOverrides: {},
      };
      isAutoPostDropHandRef.current = false;
      setToolActivePresets((prev) =>
        prev.typewriter === LOCKED_TYPEWRITER_PRESET.id
          ? prev
          : { ...prev, typewriter: LOCKED_TYPEWRITER_PRESET.id }
      );
      applyTypewriterPresetAndTempToStyles(LOCKED_TYPEWRITER_PRESET.id);
    },
    [getTypewriterSessionTabKey, applyTypewriterPresetAndTempToStyles]
  );

  const touchTypewriterActivity = useCallback(
    (
      tabId?: string | null,
      updates?: {
        presetId?: string;
        clearTemp?: boolean;
        tempPatch?: Partial<Pick<AnnotationStyle, 'textColor' | 'textHighlightColor'>>;
      }
    ) => {
      const tabKey = getTypewriterSessionTabKey(tabId);
      const existing = typewriterTabSessionRef.current[tabKey] || {
        presetId: toolActivePresetsRef.current.typewriter || LOCKED_TYPEWRITER_PRESET.id,
        lastActivityAt: null,
        tempOverrides: {},
      };
      const nextPresetId = updates?.presetId ?? existing.presetId;
      const nextTempOverrides = updates?.clearTemp
        ? {}
        : {
            ...existing.tempOverrides,
            ...(updates?.tempPatch || {}),
          };
      typewriterTabSessionRef.current[tabKey] = {
        presetId: nextPresetId,
        lastActivityAt: Date.now(),
        tempOverrides: nextTempOverrides,
      };
    },
    [getTypewriterSessionTabKey]
  );

  const maybeResetTypewriterIfIdle = useCallback(
    (tabId?: string | null) => {
      if (lockedToolRef.current === 'typewriter') return;
      const tabKey = getTypewriterSessionTabKey(tabId);
      const session = typewriterTabSessionRef.current[tabKey];
      if (
        session &&
        session.lastActivityAt !== null &&
        Date.now() - session.lastActivityAt >= TYPEWRITER_IDLE_RESET_MS
      ) {
        resetTypewriterToLockedPreset(tabKey);
      }
    },
    [getTypewriterSessionTabKey, resetTypewriterToLockedPreset]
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

  const [lockStampsByDefault, setLockStampsByDefault] = useState<boolean>(() =>
    loadLockStampsByDefault()
  );

  useEffect(() => {
    saveLockStampsByDefault(lockStampsByDefault);
  }, [lockStampsByDefault]);

  const [pendingTypewriterText, setPendingTypewriterText] = useState<string | null>(null);
  const [selectedSavedChunk, setSelectedSavedChunk] =
    useState<SelectedSavedTextSelection | null>(null);
  const [savedTextWidgetLayout, setSavedTextWidgetLayout] = useState<{
    isDetached: boolean;
    x: number;
    y: number;
    anchorX: number;
    anchorY: number;
  }>({
    isDetached: false,
    x: 160,
    y: 120,
    anchorX: 160,
    anchorY: 120,
  });
  const savedTextWidgetLayoutRef = useRef(savedTextWidgetLayout);
  savedTextWidgetLayoutRef.current = savedTextWidgetLayout;
  const savedTextWidget = useMemo(
    () => ({
      ...savedTextWidgetLayout,
      open: activeTabUi.savedTextWidgetOpen,
    }),
    [savedTextWidgetLayout, activeTabUi.savedTextWidgetOpen]
  );
  const setSavedTextWidget: React.Dispatch<
    React.SetStateAction<{
      open: boolean;
      isDetached: boolean;
      x: number;
      y: number;
      anchorX: number;
      anchorY: number;
    }>
  > = useCallback(
    (valueOrUpdater) => {
      const tabKey = activeDocTabIdRef.current || EMPTY_WORKSPACE_TAB_UI_KEY;
      const curTabUi = tabUiByTabIdRef.current[tabKey] || DEFAULT_TAB_SCOPED_UI;
      const prevCombined = {
        ...savedTextWidgetLayoutRef.current,
        open: curTabUi.savedTextWidgetOpen,
      };
      const nextCombined =
        typeof valueOrUpdater === 'function' ? valueOrUpdater(prevCombined) : valueOrUpdater;

      if (
        nextCombined.isDetached !== prevCombined.isDetached ||
        nextCombined.x !== prevCombined.x ||
        nextCombined.y !== prevCombined.y ||
        nextCombined.anchorX !== prevCombined.anchorX ||
        nextCombined.anchorY !== prevCombined.anchorY
      ) {
        const nextLayout = {
          isDetached: nextCombined.isDetached,
          x: nextCombined.x,
          y: nextCombined.y,
          anchorX: nextCombined.anchorX,
          anchorY: nextCombined.anchorY,
        };
        savedTextWidgetLayoutRef.current = nextLayout;
        setSavedTextWidgetLayout(nextLayout);
      }
      if (nextCombined.open !== curTabUi.savedTextWidgetOpen) {
        setTabUiFieldForTab(tabKey, 'savedTextWidgetOpen', nextCombined.open);
      }
    },
    [setTabUiFieldForTab]
  );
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

  const [mainRibbonLayoutPrefs, setMainRibbonLayoutPrefs] = useState<MainRibbonLayoutPrefs>(() =>
    loadMainRibbonLayoutPrefs()
  );
  const mainRibbonLayoutPrefsRef = useRef<MainRibbonLayoutPrefs>(mainRibbonLayoutPrefs);
  mainRibbonLayoutPrefsRef.current = mainRibbonLayoutPrefs;
  const [customizeRibbonState, setCustomizeRibbonState] = useState<{
    open: boolean;
    mode: MainRibbonMode;
  }>({ open: false, mode: 'default' });
  const pagesPanelTriggerSourceRef = useRef<'tabrow-pages-pill' | 'ribbon-pages-btn'>(
    'tabrow-pages-pill'
  );

  const handleOpenCustomizeRibbon = useCallback((mode?: MainRibbonMode) => {
    const resolvedMode: MainRibbonMode =
      mode ?? (viewModeRef.current === 'blueprint' ? 'blueprint' : 'default');
    setCustomizeRibbonState({ open: true, mode: resolvedMode });
  }, []);

  const handleUpdateMainRibbonLayoutPrefs = useCallback((next: MainRibbonLayoutPrefs) => {
    setMainRibbonLayoutPrefs(next);
    mainRibbonLayoutPrefsRef.current = next;
    saveMainRibbonLayoutPrefs(next);

    const activeMode: MainRibbonMode =
      viewModeRef.current === 'blueprint' ? 'blueprint' : 'default';
    const effective = resolveMainRibbonEntries(next, activeMode, {
      showTagInput: generalSettingsRef.current.showTagInput,
    });
    const hasQuickTag = effective.some((e) => e.type === 'item' && e.id === 'quick-tag');
    if (hasQuickTag !== generalSettingsRef.current.showTagInput) {
      const updatedGeneral: GeneralAppSettings = {
        ...generalSettingsRef.current,
        showTagInput: hasQuickTag,
      };
      setGeneralSettings(updatedGeneral);
      generalSettingsRef.current = updatedGeneral;
      saveGeneralAppSettings(updatedGeneral);
    }
  }, []);

  const handleResetMainRibbonMode = useCallback(
    (mode: MainRibbonMode) => {
      const cur = mainRibbonLayoutPrefsRef.current;
      const next: MainRibbonLayoutPrefs = {
        ...cur,
        defaultMode: mode === 'default' ? null : cur.defaultMode,
        blueprintMode: mode === 'blueprint' ? null : cur.blueprintMode,
      };
      const activeMode: MainRibbonMode =
        viewModeRef.current === 'blueprint' ? 'blueprint' : 'default';
      if (mode === activeMode && !generalSettingsRef.current.showTagInput) {
        const updatedGeneral: GeneralAppSettings = {
          ...generalSettingsRef.current,
          showTagInput: true,
        };
        setGeneralSettings(updatedGeneral);
        generalSettingsRef.current = updatedGeneral;
        saveGeneralAppSettings(updatedGeneral);
      }
      setMainRibbonLayoutPrefs(next);
      mainRibbonLayoutPrefsRef.current = next;
      saveMainRibbonLayoutPrefs(next);
    },
    []
  );

  const reconcileModeEntriesForQuickTag = useCallback(
    (entries: MainRibbonEntry[] | null, showQuickTag: boolean): MainRibbonEntry[] | null => {
      if (entries === null) return null;
      const hasQuickTag = entries.some((e) => e.type === 'item' && e.id === 'quick-tag');
      if (showQuickTag && !hasQuickTag) {
        const next = cloneMainRibbonEntries(entries);
        const stampIdx = next.findIndex((e) => e.type === 'item' && e.id === 'stamp');
        const sigIdx = next.findIndex((e) => e.type === 'item' && e.id === 'signature');
        const insertAt = stampIdx >= 0 ? stampIdx + 1 : sigIdx >= 0 ? sigIdx + 1 : next.length;
        next.splice(insertAt, 0, { type: 'item', id: 'quick-tag', size: 'medium' });
        return next;
      }
      if (!showQuickTag && hasQuickTag) {
        return collapseMainRibbonDividers(
          entries.filter((e) => !(e.type === 'item' && e.id === 'quick-tag'))
        );
      }
      return entries;
    },
    []
  );

  const handleUpdateGeneralSettings = useCallback(
    (next: GeneralAppSettings) => {
      const prevShowTagInput = generalSettingsRef.current.showTagInput;
      const normalized: GeneralAppSettings = {
        ...next,
        pageCacheBudgetMb: clampRamTargetMb(next.pageCacheBudgetMb),
      };
      setGeneralSettings(normalized);
      generalSettingsRef.current = normalized;
      saveGeneralAppSettings(normalized);

      if (normalized.showTagInput !== prevShowTagInput) {
        const curRibbon = mainRibbonLayoutPrefsRef.current;
        const nextDefault = reconcileModeEntriesForQuickTag(
          curRibbon.defaultMode,
          normalized.showTagInput
        );
        const nextBlueprint = reconcileModeEntriesForQuickTag(
          curRibbon.blueprintMode,
          normalized.showTagInput
        );
        if (nextDefault !== curRibbon.defaultMode || nextBlueprint !== curRibbon.blueprintMode) {
          const updatedRibbon: MainRibbonLayoutPrefs = {
            ...curRibbon,
            defaultMode: nextDefault,
            blueprintMode: nextBlueprint,
          };
          setMainRibbonLayoutPrefs(updatedRibbon);
          mainRibbonLayoutPrefsRef.current = updatedRibbon;
          saveMainRibbonLayoutPrefs(updatedRibbon);
        }
      }

      if (normalized.permanentInsertionMode) {
        setInsertionMode(false);
        setInsertionModalOpen(false);
      }
      try {
        localStorage.setItem(RAM_TARGET_STORAGE_KEY, String(normalized.pageCacheBudgetMb));
      } catch {
        // ignore storage write errors
      }
    },
    [reconcileModeEntriesForQuickTag]
  );

  useEffect(() => {
    pageRenderCache.setBlueprintCacheSortConfig(
      Boolean(generalSettings.blueprintCacheSortEnabled),
      generalSettings.blueprintCacheSortOrder ?? [...DEFAULT_BLUEPRINT_CACHE_SORT_ORDER]
    );
  }, [generalSettings.blueprintCacheSortEnabled, generalSettings.blueprintCacheSortOrder]);

  useEffect(() => {
    const mode = generalSettings.themeMode ?? 'system';
    const mediaQuery =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : null;

    const applyTheme = () => {
      const isDark = mode === 'dark' || (mode === 'system' && Boolean(mediaQuery?.matches));
      document.documentElement.classList.toggle('dark', isDark);
      document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';
    };

    applyTheme();

    if (mode !== 'system' || !mediaQuery) return;
    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', applyTheme);
      return () => mediaQuery.removeEventListener('change', applyTheme);
    }
    mediaQuery.addListener(applyTheme);
    return () => mediaQuery.removeListener(applyTheme);
  }, [generalSettings.themeMode]);

  useEffect(() => {
    document.documentElement.classList.toggle(
      'reveal-pdf-text-selection',
      Boolean(generalSettings.revealTextLayerOnSelection)
    );
  }, [generalSettings.revealTextLayerOnSelection]);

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
  const rustDocAheadByTabRef = useRef<Set<string>>(new Set());
  const rustStructuralDirtySinceSaveRef = useRef<Set<string>>(new Set());
  const jsBytesBehindRustAfterDirectSaveRef = useRef<Set<string>>(new Set());
  const rustSyncInFlightByTabRef = useRef<Record<string, Promise<Uint8Array | null>>>({});
  const [rustDocAheadVersion, setRustDocAheadVersion] = useState(0);

  const registerTabWithPdfium = useCallback(
    (
      tabId: string,
      revision: number,
      workingBytes: Uint8Array | null,
      filePath?: string | null,
      hasEmbeddedHez?: boolean
    ) => {
      if (!tabId || !workingBytes || workingBytes.byteLength === 0) return;
      // Rust already owns the latest structural revision for this tab; never overwrite it with stale JS bytes
      if (
        rustDocAheadByTabRef.current.has(tabId) ||
        jsBytesBehindRustAfterDirectSaveRef.current.has(tabId)
      ) {
        return;
      }
      const tabObj = docTabsRef.current.find((t) => t.id === tabId);
      const isHezTab = Boolean(hasEmbeddedHez || tabObj?.hasEmbeddedHez);
      const diskEntry = diskSyncedBytesByTabRef.current[tabId];
      const trimmedPath = filePath?.trim() || '';
      const syncedDiskPath =
        diskEntry &&
        diskEntry.bytes === workingBytes &&
        diskEntry.filePath.trim() &&
        (diskEntry.isCleanHezPath ||
          (!isHezTab &&
            diskEntry.filePath === trimmedPath &&
            !rustStructuralDirtySinceSaveRef.current.has(tabId)))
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
            const rawIgpuBudget = hw.vramBudgetBytes || hw.sharedSystemMemoryBytes || 0;
            const vramCapBytes = hw.isIntegratedGpu
              ? rawIgpuBudget >= 4 * 1024 * 1024 * 1024
                ? Math.min(rawIgpuBudget, 1536 * 1024 * 1024)
                : rawIgpuBudget >= 2 * 1024 * 1024 * 1024
                ? Math.min(rawIgpuBudget, 1024 * 1024 * 1024)
                : Math.min(rawIgpuBudget, 512 * 1024 * 1024)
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

  const findPagesPanelTriggerRect = useCallback(
    (preferredSource: 'tabrow-pages-pill' | 'ribbon-pages-btn'): DOMRect | null => {
      const trySelector = (selector: string): DOMRect | null => {
        const nodes = document.querySelectorAll<HTMLElement>(selector);
        for (const el of Array.from(nodes)) {
          const rect = el.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) return rect;
        }
        return null;
      };
      return (
        trySelector(`[data-pages-panel-trigger-id="${preferredSource}"]`) ||
        trySelector('[data-pages-panel-trigger-id="tabrow-pages-pill"]') ||
        trySelector('[data-pages-panel-trigger="true"]')
      );
    },
    []
  );

  // Keep docked Pages panel aligned with whichever Pages trigger opened it across resize, horizontal ribbon scroll, & layout changes
  useEffect(() => {
    if (!pagesPanelOpen || pagesPanelState.isDetached) return;
    const syncToTrigger = () => {
      const panelWidth = pagesPanelState.width ?? 312;
      const rect = findPagesPanelTriggerRect(pagesPanelTriggerSourceRef.current);
      if (rect) {
        const left = Math.max(8, Math.min(rect.left, window.innerWidth - panelWidth - 8));
        const top = Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 64));
        setPagesPanelAnchor({ x: left, y: top });
        return;
      }
      setPagesPanelAnchor((prev) => ({
        x: Math.max(8, Math.min(Math.max(8, window.innerWidth - panelWidth - 8), prev.x)),
        y: Math.max(8, Math.min(Math.max(8, window.innerHeight - 64), prev.y)),
      }));
    };
    syncToTrigger();
    const rafId = requestAnimationFrame(syncToTrigger);
    window.addEventListener('resize', syncToTrigger);
    const ribbonScrollEl = document.querySelector<HTMLElement>('[data-ribbon-scroll="true"]');
    ribbonScrollEl?.addEventListener('scroll', syncToTrigger, { passive: true });
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', syncToTrigger);
      ribbonScrollEl?.removeEventListener('scroll', syncToTrigger);
    };
  }, [
    pagesPanelOpen,
    pagesPanelState.isDetached,
    pagesPanelState.width,
    findPagesPanelTriggerRect,
    activeTab,
    viewMode,
    mainRibbonLayoutPrefs,
    generalSettings.showTagInput,
  ]);

  const handleTogglePagesPanel = useCallback(
    (
      anchorRect: { left: number; top: number },
      triggerSource?: 'tabrow-pages-pill' | 'ribbon-pages-btn'
    ) => {
      if (!activeDocTabId || numPages === 0) return;
      if (triggerSource) {
        pagesPanelTriggerSourceRef.current = triggerSource;
      }
      const panelWidth = pagesPanelState.width ?? 312;
      const clampedLeft = Math.max(
        8,
        Math.min(anchorRect.left, window.innerWidth - panelWidth - 8)
      );
      setPagesPanelAnchor({ x: clampedLeft, y: anchorRect.top });
      setPagesPanelOpen((prev) => !prev);
    },
    [activeDocTabId, numPages, pagesPanelState.width]
  );

  const handleDockPagesPanel = useCallback(() => {
    const panelWidth = pagesPanelState.width ?? 312;
    const rect = findPagesPanelTriggerRect(pagesPanelTriggerSourceRef.current);
    if (rect) {
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - panelWidth - 8));
      const top = Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 64));
      setPagesPanelAnchor({ x: left, y: top });
    }
    setPagesPanelState((prev) => ({ ...prev, isDetached: false }));
  }, [pagesPanelState.width, findPagesPanelTriggerRect]);

  const resolveSavedTextAnchor = useCallback((): { left: number; top: number } => {
    const triggers = document.querySelectorAll<HTMLElement>('[data-saved-text-trigger="true"]');
    for (const el of Array.from(triggers)) {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const container = el.closest<HTMLElement>('[data-saved-text-anchor-container="true"]');
        const containerRect = container?.getBoundingClientRect();
        const useRect =
          containerRect && containerRect.width > 0 && containerRect.height > 0
            ? containerRect
            : rect;
        const left = Math.max(8, Math.min(useRect.left, Math.max(8, window.innerWidth - 280)));
        const top = Math.max(8, Math.min(useRect.bottom + 4, Math.max(8, window.innerHeight - 80)));
        return { left, top };
      }
    }
    return {
      left: Math.max(8, Math.min(16, Math.max(8, window.innerWidth - 280))),
      top: Math.max(8, Math.min(112, Math.max(8, window.innerHeight - 80))),
    };
  }, []);

  // Keep docked Saved Text widget dynamically anchored across resize, horizontal ribbon scroll, & ribbon layout edits
  useEffect(() => {
    if (!savedTextWidget.open || savedTextWidget.isDetached) return;
    const syncSavedTextAnchor = () => {
      const next = resolveSavedTextAnchor();
      setSavedTextWidget((prev) => {
        if (prev.isDetached) return prev;
        if (Math.abs(prev.anchorX - next.left) < 0.5 && Math.abs(prev.anchorY - next.top) < 0.5) {
          return prev;
        }
        return { ...prev, anchorX: next.left, anchorY: next.top };
      });
    };
    syncSavedTextAnchor();
    const rafId = requestAnimationFrame(syncSavedTextAnchor);
    window.addEventListener('resize', syncSavedTextAnchor);
    const ribbonScrollEl = document.querySelector<HTMLElement>('[data-ribbon-scroll="true"]');
    ribbonScrollEl?.addEventListener('scroll', syncSavedTextAnchor, { passive: true });
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', syncSavedTextAnchor);
      ribbonScrollEl?.removeEventListener('scroll', syncSavedTextAnchor);
    };
  }, [
    savedTextWidget.open,
    savedTextWidget.isDetached,
    resolveSavedTextAnchor,
    setSavedTextWidget,
    activeTab,
    viewMode,
    mainRibbonLayoutPrefs,
    generalSettings.showTagInput,
  ]);

  // Modals (per-tab open states stored in tabUiByTabId)
  const [exportSheetMetaVersion, setExportSheetMetaVersion] = useState<number>(0);
  const universalIndexCompletedKeyRef = useRef<string | null>(null);
  const [openSignatureDropdownNonce, setOpenSignatureDropdownNonce] = useState<number>(0);
  const [openStampDropdownNonce, setOpenStampDropdownNonce] = useState<number>(0);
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
  const [pageSetupOpenByTab, setPageSetupOpenByTab] = useState<Record<string, boolean>>({});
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

  const [stamps, setStamps] = useState<PredefinedStamp[]>(() => loadStamps(DEFAULT_STAMPS));
  const [activeSignature, setActiveSignature] = useState<PredefinedStamp | null>(() => {
    const initial = loadStamps(DEFAULT_STAMPS).filter((s) => s.kind === 'signature-image');
    return initial.find((s) => s.visible !== false) || initial[0] || null;
  });
  const [activeStamp, setActiveStamp] = useState<PredefinedStamp | null>(() => {
    const initial = loadStamps(DEFAULT_STAMPS).filter((s) => s.kind !== 'signature-image');
    return initial.find((s) => s.visible !== false) || initial[0] || null;
  });
  const savedSignatures = useMemo(
    () => stamps.filter((s) => s.kind === 'signature-image' && s.visible !== false),
    [stamps]
  );

  const [checkmarkStampId, setCheckmarkStampId] = useState<string | null>(() =>
    loadCheckmarkStampId()
  );
  const resolvedCheckmarkStamp = useMemo<PredefinedStamp>(() => {
    if (
      checkmarkStampId &&
      checkmarkStampId !== 'plain' &&
      checkmarkStampId !== BUILTIN_SIMPLE_CHECKMARK_STAMP.id
    ) {
      const found = stamps.find(
        (s) => s.id === checkmarkStampId && s.kind !== 'signature-image'
      );
      if (found) return found;
    }
    return BUILTIN_SIMPLE_CHECKMARK_STAMP;
  }, [checkmarkStampId, stamps]);
  const resolvedCheckmarkStampRef = useRef<PredefinedStamp>(resolvedCheckmarkStamp);
  resolvedCheckmarkStampRef.current = resolvedCheckmarkStamp;

  useEffect(() => {
    saveCheckmarkStampId(checkmarkStampId);
  }, [checkmarkStampId]);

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
    if (activeStamp?.id === BUILTIN_SIMPLE_CHECKMARK_STAMP.id) {
      // Preserve virtual built-in simple checkmark fallback stamp
    } else if (stampItems.length === 0) {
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
      const tabKey = activeDocTabIdRef.current || '__default__';
      const twSession = typewriterTabSessionRef.current[tabKey];
      const twPresetId = twSession?.presetId || LOCKED_TYPEWRITER_PRESET.id;
      const twSessionPatch = {
        ...buildTypewriterStylePatchForPreset(twPresetId, toolPresetsRef.current),
        ...(twSession?.tempOverrides || {}),
      };
      const normalizedStyles: ToolStyleMap = {
        ...loadedStyles,
        typewriter: {
          ...(loadedStyles.typewriter || INITIAL_TOOL_STYLES.typewriter || DEFAULT_STYLE),
          ...twSessionPatch,
        },
      };
      defaultDistanceStyleRef.current =
        normalizedStyles.distance || INITIAL_TOOL_STYLES.distance || DEFAULT_STYLE;
      if (viewModeRef.current === 'blueprint') {
        setToolStyles({
          ...normalizedStyles,
          distance: loadBlueprintDistanceToolStyle(defaultDistanceStyleRef.current),
        });
      } else {
        setToolStyles(normalizedStyles);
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
      if (syncAll || key === 'hezpdf.toolFormFieldDefaults.v1') {
        setToolFormFieldDefaults(loadToolFormFieldDefaults());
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
        const syncedActivePresets = loadToolActivePresets();
        setToolActivePresets((prev) => ({
          ...syncedActivePresets,
          ...(prev.typewriter ? { typewriter: prev.typewriter } : {}),
        }));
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
      if (syncAll || key === 'hezpdf.stamps.v1') {
        setStamps(loadStamps(DEFAULT_STAMPS));
      }
      if (syncAll || key === 'hezpdf.lockStampsByDefault.v1') {
        setLockStampsByDefault(loadLockStampsByDefault());
      }
      if (syncAll || key === 'hezpdf.tempFormFieldColor.v1') {
        setTempFormFieldColor(loadTempFormFieldColor());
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
    };

    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  const [userCachePaused, setUserCachePaused] = useState<boolean>(false);
  const handleToggleCachePaused = useCallback(() => {
    setUserCachePaused((p) => !p);
  }, []);
  const [deskewJobsByTab, setDeskewJobsByTab] = useState<Record<string, DeskewJobState>>({});
  const deskewJobsByTabRef = useRef<Record<string, DeskewJobState>>(deskewJobsByTab);
  deskewJobsByTabRef.current = deskewJobsByTab;
  const pdfBytesRef = useRef<Uint8Array | null>(pdfBytes);
  pdfBytesRef.current = pdfBytes;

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

  // Feedback toast
  const [toast, setToast] = useState<string | null>(null);
  const [toastAction, setToastAction] = useState<{ label: string; onClick: () => void } | null>(
    null
  );
  const [toastDurationMs, setToastDurationMs] = useState<number | null>(null);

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
        printMarginSettingsKey?: string;
      }
    >
  >({});

  // Refs
  const openFileInputRef = useRef<HTMLInputElement | null>(null);
  const insertFileInputRef = useRef<HTMLInputElement | null>(null);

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

  const deferredDiskHydrationByTabRef = useRef<
    Record<string, { filePath: string; fileName: string; fileSizeBytes: number }>
  >({});
  const deferredNeedsSanitizeByTabRef = useRef<Set<string>>(new Set());

  const isTabDocumentBacked = useCallback(
    (tab: PdfDocumentTab | null | undefined): boolean =>
      Boolean(
        tab &&
          (tab.pdfBytes ||
            (typeof tab.filePath === 'string' &&
              tab.filePath.trim().length > 0 &&
              (tab.numPages ?? 0) > 0))
      ),
    []
  );

  const markTabRustDocAhead = useCallback((tabId: string) => {
    if (!tabId) return;
    rustDocAheadByTabRef.current.add(tabId);
    rustStructuralDirtySinceSaveRef.current.add(tabId);
    delete diskSyncedBytesByTabRef.current[tabId];
    delete deferredDiskHydrationByTabRef.current[tabId];
    deferredNeedsSanitizeByTabRef.current.delete(tabId);
    dirtyTabIdsRef.current = { ...dirtyTabIdsRef.current, [tabId]: true };
    setDirtyTabIds((prev) => (prev[tabId] ? prev : { ...prev, [tabId]: true }));
    setRustDocAheadVersion((v) => v + 1);
  }, []);

  const ensureTabBytesSyncedFromRust = useCallback(
    async (
      tabId: string | null,
      options?: { sanitizeIfDeferred?: boolean; actionLabel?: string }
    ): Promise<Uint8Array | null> => {
      if (!tabId) return pdfBytesRef.current;
      const sanitizeIfDeferred = Boolean(options?.sanitizeIfDeferred);
      const isActive = tabId === activeDocTabIdRef.current;
      const tabObj = docTabsRef.current.find((t) => t.id === tabId);
      const currentTabBytes = isActive ? pdfBytesRef.current : tabObj?.pdfBytes ?? null;
      const needsRustPull =
        rustDocAheadByTabRef.current.has(tabId) ||
        jsBytesBehindRustAfterDirectSaveRef.current.has(tabId);
      const deferredEntry = deferredDiskHydrationByTabRef.current[tabId];
      const desktop = getDesktopBridge();
      const diskPath =
        deferredEntry?.filePath?.trim() || tabObj?.filePath?.trim() || '';
      const needsLazyDiskRead =
        !needsRustPull &&
        !currentTabBytes &&
        Boolean(
          deferredEntry ||
            (desktop && diskPath && (tabObj?.numPages ?? 0) > 0)
        );
      const needsLazySanitize =
        !needsRustPull &&
        sanitizeIfDeferred &&
        deferredNeedsSanitizeByTabRef.current.has(tabId);

      if (!needsRustPull && !needsLazyDiskRead && !needsLazySanitize) {
        return currentTabBytes;
      }

      const existingInFlight = rustSyncInFlightByTabRef.current[tabId];
      if (existingInFlight) {
        const waited = await existingInFlight;
        if (!sanitizeIfDeferred || !deferredNeedsSanitizeByTabRef.current.has(tabId)) {
          return waited;
        }
      }

      const syncPromise: Promise<Uint8Array | null> = (async (): Promise<Uint8Array | null> => {
        try {
          if (
            rustDocAheadByTabRef.current.has(tabId) ||
            jsBytesBehindRustAfterDirectSaveRef.current.has(tabId)
          ) {
            if (!desktop?.structuralGetDocBytes) {
              return currentTabBytes;
            }
            const bytes = await desktop.structuralGetDocBytes(tabId);
            if (!bytes || bytes.byteLength === 0) {
              return currentTabBytes;
            }
            rustDocAheadByTabRef.current.delete(tabId);
            jsBytesBehindRustAfterDirectSaveRef.current.delete(tabId);
            delete deferredDiskHydrationByTabRef.current[tabId];
            deferredNeedsSanitizeByTabRef.current.delete(tabId);
            if (activeDocTabIdRef.current === tabId) {
              const prevBytes = pdfBytesRef.current;
              const shouldUpdateOrig =
                Boolean(prevBytes) && originalRawPdfBytesRef.current === prevBytes;
              if (shouldUpdateOrig) {
                originalRawPdfBytesRef.current = bytes;
                setOriginalRawPdfBytes(bytes);
              }
              silentSanitizedBytesRef.current = bytes;
              pdfBytesRef.current = bytes;
              pdfDocForBytesRef.current = bytes;
              setPdfBytes(bytes);
            }
            setDocTabs((prevTabs) => {
              const nextTabs = prevTabs.map((t) => {
                if (t.id !== tabId) return t;
                const shouldUpdateTabOrig =
                  Boolean(t.pdfBytes) && t.originalRawPdfBytes === t.pdfBytes;
                return {
                  ...t,
                  pdfBytes: bytes,
                  ...(shouldUpdateTabOrig ? { originalRawPdfBytes: bytes } : {}),
                };
              });
              docTabsRef.current = nextTabs;
              return nextTabs;
            });
            setRustDocAheadVersion((v) => v + 1);
            return bytes;
          }

          // Lazy disk hydration (and optional Tier-1 sanitization) for deferred disk-backed Tauri tabs
          const liveIsActive = activeDocTabIdRef.current === tabId;
          const liveTab = docTabsRef.current.find((t) => t.id === tabId);
          let rawBytes: Uint8Array | null = liveIsActive
            ? pdfBytesRef.current ?? liveTab?.pdfBytes ?? null
            : liveTab?.pdfBytes ?? null;

          if (!rawBytes || rawBytes.byteLength === 0) {
            const resolvedPath =
              deferredDiskHydrationByTabRef.current[tabId]?.filePath?.trim() ||
              liveTab?.filePath?.trim() ||
              diskPath;
            if (resolvedPath && desktop?.readPdfFile) {
              try {
                const loaded = await desktop.readPdfFile(resolvedPath);
                if (loaded instanceof Uint8Array && loaded.byteLength > 0) {
                  rawBytes = loaded;
                } else if (loaded instanceof ArrayBuffer && loaded.byteLength > 0) {
                  rawBytes = new Uint8Array(loaded);
                }
              } catch (readErr) {
                console.warn(`[HezPDF] Lazy readPdfFile failed for ${tabId}:`, readErr);
              }
            }
            if ((!rawBytes || rawBytes.byteLength === 0) && resolvedPath && desktop?.readFileFromPath) {
              try {
                const loaded = await desktop.readFileFromPath(resolvedPath);
                if (loaded?.bytes && loaded.bytes.byteLength > 0) {
                  rawBytes = loaded.bytes;
                }
              } catch (readErr) {
                console.warn(`[HezPDF] Lazy readFileFromPath failed for ${tabId}:`, readErr);
              }
            }
            if ((!rawBytes || rawBytes.byteLength === 0) && desktop?.structuralGetDocBytes) {
              try {
                const rustBytes = await desktop.structuralGetDocBytes(tabId);
                if (rustBytes && rustBytes.byteLength > 0) {
                  rawBytes = rustBytes;
                }
              } catch (rustErr) {
                console.warn(`[HezPDF] Lazy structuralGetDocBytes fallback failed for ${tabId}:`, rustErr);
              }
            }
          }

          if (!rawBytes || rawBytes.byteLength === 0) {
            return currentTabBytes;
          }
          if (!docTabsRef.current.some((t) => t.id === tabId)) {
            return null;
          }

          let finalBytes = rawBytes;
          let wasRepairedOrUnlocked = false;
          if (sanitizeIfDeferred && deferredNeedsSanitizeByTabRef.current.has(tabId)) {
            const tabFileName =
              deferredDiskHydrationByTabRef.current[tabId]?.fileName ||
              liveTab?.fileName ||
              'Document.pdf';
            try {
              const sanRes = await sanitizeAndNormalizePdf(
                rawBytes,
                requestPdfPassword(tabFileName)
              );
              finalBytes = sanRes.cleanPdfBytes;
              wasRepairedOrUnlocked = sanRes.wasRepairedOrUnlocked;
              deferredNeedsSanitizeByTabRef.current.delete(tabId);
            } catch (sanErr) {
              console.warn(`[HezPDF] Lazy Tier-1 sanitization skipped for "${tabFileName}":`, sanErr);
              deferredNeedsSanitizeByTabRef.current.delete(tabId);
            }
          }

          if (!docTabsRef.current.some((t) => t.id === tabId)) {
            return null;
          }

          const resolvedDiskPath =
            deferredDiskHydrationByTabRef.current[tabId]?.filePath?.trim() ||
            liveTab?.filePath?.trim() ||
            diskPath;
          delete deferredDiskHydrationByTabRef.current[tabId];

          if (!wasRepairedOrUnlocked && resolvedDiskPath) {
            // Preserve Rust's DocSource::Path — do NOT upload 100 MB InlineBytes back to Rust
            diskSyncedBytesByTabRef.current[tabId] = {
              filePath: resolvedDiskPath,
              bytes: finalBytes,
            };
            pageRenderCache.updateTabBytesRefSilently(tabId, finalBytes);
          } else if (wasRepairedOrUnlocked) {
            delete diskSyncedBytesByTabRef.current[tabId];
            pageRenderCache.invalidateTab(tabId);
            const repairedRev = pageRenderCache.getTabRevision(tabId);
            clearPageDataHubRevision(tabId, repairedRev);
            invalidateDocSnapTargets(tabId);
            registerTabWithPdfium(tabId, repairedRev, finalBytes, null);
          }

          // Keep clean/dirty baseline valid so lazy hydration alone never marks a clean tab dirty
          const existingBaseline = cleanBaselineByTabRef.current[tabId];
          if (
            existingBaseline &&
            !rustDocAheadByTabRef.current.has(tabId) &&
            existingBaseline.pageQueuesKey !== '__detached_dirty__' &&
            (existingBaseline.pdfBytes === null || existingBaseline.pdfBytes === rawBytes)
          ) {
            existingBaseline.pdfBytes = finalBytes;
          }

          if (activeDocTabIdRef.current === tabId) {
            const shouldUpdateOrig =
              !originalRawPdfBytesRef.current || originalRawPdfBytesRef.current === rawBytes;
            if (shouldUpdateOrig) {
              originalRawPdfBytesRef.current = finalBytes;
              setOriginalRawPdfBytes(finalBytes);
            }
            silentSanitizedBytesRef.current = finalBytes;
            pdfBytesRef.current = finalBytes;
            pdfDocForBytesRef.current = finalBytes;
            setPdfBytes(finalBytes);
          }

          setDocTabs((prevTabs) => {
            const nextTabs = prevTabs.map((t) => {
              if (t.id !== tabId) return t;
              const shouldUpdateTabOrig =
                !t.originalRawPdfBytes || t.originalRawPdfBytes === rawBytes;
              return {
                ...t,
                pdfBytes: finalBytes,
                ...(shouldUpdateTabOrig ? { originalRawPdfBytes: finalBytes } : {}),
              };
            });
            docTabsRef.current = nextTabs;
            return nextTabs;
          });

          return finalBytes;
        } catch (err) {
          console.warn(`[HezPDF] ensureTabBytesSyncedFromRust failed for ${tabId}:`, err);
          return currentTabBytes;
        }
      })();

      rustSyncInFlightByTabRef.current[tabId] = syncPromise;
      void syncPromise.finally(() => {
        if (rustSyncInFlightByTabRef.current[tabId] === syncPromise) {
          delete rustSyncInFlightByTabRef.current[tabId];
        }
      });
      return syncPromise;
    },
    [requestPdfPassword, registerTabWithPdfium]
  );

  const isDesktopPdfiumActive = Boolean(
    getDesktopBridge() &&
      (renderEngineStatus?.pdfiumAvailable ||
        pageRenderCache.isPdfiumAvailable() ||
        isDesktopPdfiumActiveForDoc(activeDocTabId, pdfDocRevision))
  );
  const hasActiveDoc = hasActiveDocument({
    pdfDoc,
    numPages,
    tabId: activeDocTabId,
    revision: pdfDocRevision,
    isDesktopPdfiumActive,
  });
  const hasActiveDocNow = useCallback((): boolean => {
    const tabId = activeDocTabIdRef.current;
    const rev = pdfDocRevisionRef.current;
    return hasActiveDocument({
      pdfDoc: pdfDocRef.current,
      numPages: numPagesRef.current,
      tabId,
      revision: rev,
      isDesktopPdfiumActive: isDesktopPdfiumActiveForDoc(tabId, rev),
    });
  }, []);

  const ensurePdfJsDoc = useCallback(
    async function ensurePdfJsDocCallback(
      requestedTabId?: string | null,
      reason?: string
    ): Promise<PDFDocumentProxy | null> {
      const targetTabId = requestedTabId || activeDocTabIdRef.current;
      if (!targetTabId) {
        return pdfDocRef.current && !isPdfDocDestroyed(pdfDocRef.current)
          ? pdfDocRef.current
          : null;
      }
      const isTargetActive = targetTabId === activeDocTabIdRef.current;
      if (isTargetActive && pdfDocRef.current && !isPdfDocDestroyed(pdfDocRef.current)) {
        return pdfDocRef.current;
      }
      if (rustDocAheadByTabRef.current.has(targetTabId)) {
        await ensureTabBytesSyncedFromRust(targetTabId);
      }
      const targetTab = docTabsRef.current.find((t) => t.id === targetTabId) || null;
      const revision = isTargetActive
        ? pdfDocRevisionRef.current
        : Math.max(pageRenderCache.getTabRevision(targetTabId), 0);
      const diskEntry = diskSyncedBytesByTabRef.current[targetTabId];
      const bytesInRam = isTargetActive
        ? pdfBytesRef.current ?? targetTab?.pdfBytes ?? diskEntry?.bytes ?? null
        : targetTab?.pdfBytes ?? diskEntry?.bytes ?? null;
      const diskPath =
        targetTab?.filePath?.trim() || diskEntry?.filePath?.trim() || null;

      return ensurePdfJsDocForTab({
        tabId: targetTabId,
        docRevision: revision,
        currentPdfDoc: isTargetActive ? pdfDocRef.current : null,
        getPdfBytes: () => bytesInRam,
        getFilePath: () => diskPath,
        reason,
        onDocLoaded: (loadedDoc, resolvedBytes) => {
          if (activeDocTabIdRef.current === targetTabId && pdfDocRevisionRef.current === revision) {
            pdfDocRef.current = loadedDoc;
            pdfDocForBytesRef.current = resolvedBytes;
            setPdfDoc(loadedDoc);
            setNumPages((prev) => (prev > 0 ? prev : loadedDoc.numPages));
          }
        },
      });
    },
    [ensureTabBytesSyncedFromRust]
  );

  useEffect(() => {
    registerActivePdfJsDocLoader(function activePdfJsDocLoaderProxy(targetTabId, reason) {
      return ensurePdfJsDoc(targetTabId, reason);
    });
    return () => {
      registerActivePdfJsDocLoader(null);
    };
  }, [ensurePdfJsDoc]);

  useEffect(() => {
    if (!activeDocTabId) return;
    releaseLazyPdfJsDocForTab(activeDocTabId, { nextRevision: pdfDocRevision });
  }, [activeDocTabId, pdfDocRevision]);

  // Per-tab View History (Previous View / Next View)
  const MAX_VIEW_HISTORY_ENTRIES = 60;
  const viewHistoryByTabRef = useRef<
    Record<string, { entries: ViewHistoryEntry[]; index: number }>
  >({});
  const [viewHistory, setViewHistory] = useState<ViewHistoryEntry[]>([]);
  const [viewHistoryIndex, setViewHistoryIndex] = useState<number>(-1);
  const canGoBack = viewHistoryIndex > 0;
  const previousViewPage = canGoBack
    ? viewHistory[viewHistoryIndex - 1]?.pageNumber ?? null
    : null;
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
    (
      msg: string,
      options?:
        | { label: string; onClick: () => void; durationMs?: number }
        | { actionLabel?: string; onAction?: () => void; durationMs?: number }
        | null
    ) => {
      setToast(msg);
      if (options && 'actionLabel' in options && options.actionLabel && options.onAction) {
        setToastAction({ label: options.actionLabel, onClick: options.onAction });
      } else if (options && 'label' in options && options.label && options.onClick) {
        setToastAction({ label: options.label, onClick: options.onClick });
      } else {
        setToastAction(null);
      }
      setToastDurationMs(
        options && typeof options.durationMs === 'number' && options.durationMs > 0
          ? options.durationMs
          : null
      );
    },
    []
  );

  // Previous View "Where's Previous View?" manual spotlight + post-Link-Jump micro-hint
  const HIDE_LINK_JUMP_BACK_HINT_STORAGE_KEY = 'hezpdf_hide_link_jump_back_hint';
  const [previousViewSpotlight, setPreviousViewSpotlight] = useState<{
    mode: 'manual' | 'post-jump';
    tabId: string;
    prevPage: number | null;
    nonce: number;
    rect: {
      left: number;
      top: number;
      width: number;
      height: number;
    };
  } | null>(null);
  const previousViewSpotlightNonceRef = useRef<number>(0);
  const previousViewHintRafRef = useRef<number | null>(null);
  const previousViewPillRef = useRef<HTMLDivElement | null>(null);
  const [previousViewPillWidth, setPreviousViewPillWidth] = useState<number>(0);
  const hasHoveredPillRef = useRef<boolean>(false);

  const dismissPreviousViewSpotlight = useCallback(() => {
    if (previousViewHintRafRef.current !== null) {
      window.cancelAnimationFrame(previousViewHintRafRef.current);
      previousViewHintRafRef.current = null;
    }
    hasHoveredPillRef.current = false;
    setPreviousViewPillWidth(0);
    setPreviousViewSpotlight(null);
  }, []);

  const triggerPreviousViewSpotlight = useCallback(
    (mode: 'manual' | 'post-jump', explicitPrevPage?: number | null) => {
      if (mode === 'post-jump') {
        try {
          if (localStorage.getItem(HIDE_LINK_JUMP_BACK_HINT_STORAGE_KEY) === '1') {
            return;
          }
        } catch {
          // ignore localStorage read errors
        }
      }

      const tabId = activeDocTabIdRef.current;
      if (!tabId) return;
      const bucket = viewHistoryByTabRef.current[tabId];
      const resolvedPrevPage =
        explicitPrevPage !== undefined
          ? explicitPrevPage
          : bucket && bucket.index > 0
            ? bucket.entries[bucket.index - 1]?.pageNumber ?? null
            : null;

      const el = document.querySelector<HTMLElement>('[data-previous-view-button="true"]');
      const r = el?.getBoundingClientRect();
      if (!el || !r || r.width <= 0 || r.height <= 0) {
        showToast('Use Previous View in the toolbar to go back.', { durationMs: 3600 });
        return;
      }

      const nonce = ++previousViewSpotlightNonceRef.current;
      hasHoveredPillRef.current = false;
      setPreviousViewPillWidth(0);
      setPreviousViewSpotlight({
        mode,
        tabId,
        prevPage: resolvedPrevPage,
        nonce,
        rect: {
          left: r.left,
          top: r.top,
          width: r.width,
          height: r.height,
        },
      });
    },
    [showToast]
  );

  // Non-destructive blank-page notice across all non-Blueprint viewports (desktop PDFium only)
  const [blankPageNotice, setBlankPageNotice] = useState<{
    tabId: string;
    revision: number;
    pageNumber: number;
    nextPageNumber: number;
  } | null>(null);
  const blankPageNoticeRef = useRef(blankPageNotice);
  blankPageNoticeRef.current = blankPageNotice;
  const blankPageCheckTokenRef = useRef<number>(0);
  const blankPageCheckTimerRef = useRef<number | null>(null);
  const dismissedBlankPageKeyRef = useRef<string | null>(null);

  const dismissBlankPageNotice = useCallback(() => {
    blankPageCheckTokenRef.current += 1;
    if (blankPageCheckTimerRef.current !== null) {
      window.clearTimeout(blankPageCheckTimerRef.current);
      blankPageCheckTimerRef.current = null;
    }
    setBlankPageNotice(null);
  }, []);

  const handleUserDismissBlankPageNotice = useCallback(() => {
    const notice = blankPageNoticeRef.current;
    const key = notice
      ? `${notice.tabId}:${notice.revision}:${notice.pageNumber}`
      : `${activeDocTabIdRef.current ?? ''}:${pdfDocRevisionRef.current}:${currentPageRef.current}`;
    dismissedBlankPageKeyRef.current = key;
    dismissBlankPageNotice();
  }, [dismissBlankPageNotice]);

  const scheduleBlankPageCheck = useCallback(
    (targetPage: number, effectiveTotalPages: number, delayMs = 250) => {
      blankPageCheckTokenRef.current += 1;
      if (blankPageCheckTimerRef.current !== null) {
        window.clearTimeout(blankPageCheckTimerRef.current);
        blankPageCheckTimerRef.current = null;
      }
      if (viewModeRef.current === 'blueprint') {
        setBlankPageNotice(null);
        return;
      }
      if (targetPage < 1 || targetPage >= effectiveTotalPages) {
        setBlankPageNotice(null);
        return;
      }

      const tabId = activeDocTabIdRef.current;
      if (!tabId) {
        setBlankPageNotice(null);
        return;
      }
      const revision = pdfDocRevisionRef.current;
      const pageKey = `${tabId}:${revision}:${targetPage}`;
      if (dismissedBlankPageKeyRef.current === pageKey) {
        setBlankPageNotice(null);
        return;
      }
      const curNotice = blankPageNoticeRef.current;
      if (
        curNotice &&
        (curNotice.tabId !== tabId ||
          curNotice.revision !== revision ||
          curNotice.pageNumber !== targetPage)
      ) {
        setBlankPageNotice(null);
      }

      const desktop = getDesktopBridge();
      if (!desktop?.renderPageRgba || !pageRenderCache.isPdfiumAvailable()) return;

      const token = ++blankPageCheckTokenRef.current;
      const isStale = () =>
        blankPageCheckTokenRef.current !== token ||
        activeDocTabIdRef.current !== tabId ||
        pdfDocRevisionRef.current !== revision ||
        viewModeRef.current === 'blueprint' ||
        currentPageRef.current !== targetPage ||
        dismissedBlankPageKeyRef.current === pageKey;

      blankPageCheckTimerRef.current = window.setTimeout(() => {
        blankPageCheckTimerRef.current = null;
        if (isStale()) return;

        void (async () => {
          const isBlank = await detectBlankPageViaPdfium({
            tabId,
            revision,
            pageNumber: targetPage,
            pageDimensions: pageDimensionsRef.current[targetPage] || null,
            fallbackDimensions: pageDimensionsRef.current[1] || null,
            isStale,
          });
          if (isStale()) return;
          if (!isBlank) {
            setBlankPageNotice(null);
            return;
          }

          setBlankPageNotice({
            tabId,
            revision,
            pageNumber: targetPage,
            nextPageNumber: targetPage + 1,
          });
        })();
      }, delayMs);
    },
    []
  );

  const scheduleBlankPageCheckAfterLinkJump = useCallback(
    (targetPage: number, effectiveTotalPages: number) => {
      scheduleBlankPageCheck(targetPage, effectiveTotalPages, 140);
    },
    [scheduleBlankPageCheck]
  );

  useEffect(() => {
    return () => {
      if (previousViewHintRafRef.current !== null) {
        window.cancelAnimationFrame(previousViewHintRafRef.current);
        previousViewHintRafRef.current = null;
      }
      if (blankPageCheckTimerRef.current !== null) {
        window.clearTimeout(blankPageCheckTimerRef.current);
        blankPageCheckTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const currentKey = `${activeDocTabId ?? ''}:${pdfDocRevision}:${currentPage}`;
    if (dismissedBlankPageKeyRef.current && dismissedBlankPageKeyRef.current !== currentKey) {
      dismissedBlankPageKeyRef.current = null;
    }
    if (!hasActiveDoc || viewMode === 'blueprint' || !activeDocTabId || currentPage >= numPages) {
      dismissBlankPageNotice();
      return;
    }
    if (
      blankPageNoticeRef.current &&
      (activeDocTabId !== blankPageNoticeRef.current.tabId ||
        pdfDocRevision !== blankPageNoticeRef.current.revision ||
        currentPage !== blankPageNoticeRef.current.pageNumber)
    ) {
      setBlankPageNotice(null);
    }
    scheduleBlankPageCheck(currentPage, numPages, 250);
  }, [
    hasActiveDoc,
    viewMode,
    activeDocTabId,
    pdfDocRevision,
    currentPage,
    numPages,
    dismissBlankPageNotice,
    scheduleBlankPageCheck,
  ]);

  useEffect(() => {
    if (!previousViewSpotlight) return;
    if (!hasActiveDoc || !activeDocTabId || activeDocTabId !== previousViewSpotlight.tabId) {
      dismissPreviousViewSpotlight();
    }
  }, [previousViewSpotlight, hasActiveDoc, activeDocTabId, dismissPreviousViewSpotlight]);

  useLayoutEffect(() => {
    if (!previousViewSpotlight) return;
    const pillEl = previousViewPillRef.current;
    if (!pillEl) return;
    const measured = Math.round(pillEl.offsetWidth);
    if (measured > 0) {
      setPreviousViewPillWidth((prev) => (prev !== measured ? measured : prev));
    }
  }, [
    previousViewSpotlight?.nonce,
    previousViewSpotlight?.mode,
    previousViewSpotlight?.prevPage,
    previousViewSpotlight?.rect.left,
    previousViewSpotlight?.rect.width,
  ]);

  useEffect(() => {
    if (!previousViewSpotlight) return;
    const mode = previousViewSpotlight.mode;
    const targetEl = document.querySelector<HTMLElement>('[data-previous-view-button="true"]');
    if (!targetEl) {
      dismissPreviousViewSpotlight();
      return;
    }

    const updateRect = () => {
      const el = document.querySelector<HTMLElement>('[data-previous-view-button="true"]');
      const r = el?.getBoundingClientRect();
      if (!el || !r || r.width <= 0 || r.height <= 0) {
        dismissPreviousViewSpotlight();
        return;
      }
      setPreviousViewSpotlight((prev) =>
        prev
          ? {
              ...prev,
              rect: {
                left: r.left,
                top: r.top,
                width: r.width,
                height: r.height,
              },
            }
          : null
      );
    };

    const dismiss = () => {
      dismissPreviousViewSpotlight();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        dismiss();
      }
    };

    let rafId: number | null = null;
    let handleGlobalPointerDown: (() => void) | null = null;
    let handlePostJumpPointerMove: ((e: PointerEvent) => void) | null = null;

    if (mode === 'manual') {
      let armed = false;
      rafId = window.requestAnimationFrame(() => {
        armed = true;
      });
      handleGlobalPointerDown = () => {
        if (!armed) return;
        dismiss();
      };
      window.addEventListener('pointerdown', handleGlobalPointerDown, { capture: true });
    } else {
      hasHoveredPillRef.current = false;
      handlePostJumpPointerMove = (e: PointerEvent) => {
        if (!hasHoveredPillRef.current) return;
        const pillEl = previousViewPillRef.current;
        if (!pillEl) return;
        const rect = pillEl.getBoundingClientRect();
        const dx = Math.max(rect.left - e.clientX, 0, e.clientX - rect.right);
        const dy = Math.max(rect.top - e.clientY, 0, e.clientY - rect.bottom);
        const dist = Math.hypot(dx, dy);
        if (dist <= 24) return;

        const btnEl = document.querySelector<HTMLElement>('[data-previous-view-button="true"]');
        const btnRect = btnEl?.getBoundingClientRect();
        const insidePrevButton = Boolean(
          btnRect &&
            e.clientX >= btnRect.left &&
            e.clientX <= btnRect.right &&
            e.clientY >= btnRect.top &&
            e.clientY <= btnRect.bottom
        );
        if (!insidePrevButton) {
          dismiss();
        }
      };
      window.addEventListener('pointermove', handlePostJumpPointerMove, { passive: true });
    }

    targetEl.addEventListener('click', dismiss, { capture: true });
    window.addEventListener('resize', updateRect);
    window.addEventListener('scroll', updateRect, { capture: true });
    window.addEventListener('keydown', handleKeyDown, { capture: true });

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (handleGlobalPointerDown) {
        window.removeEventListener('pointerdown', handleGlobalPointerDown, { capture: true });
      }
      if (handlePostJumpPointerMove) {
        window.removeEventListener('pointermove', handlePostJumpPointerMove);
      }
      targetEl.removeEventListener('click', dismiss, { capture: true });
      window.removeEventListener('resize', updateRect);
      window.removeEventListener('scroll', updateRect, { capture: true });
      window.removeEventListener('keydown', handleKeyDown, { capture: true });
    };
  }, [previousViewSpotlight?.nonce, previousViewSpotlight?.mode, dismissPreviousViewSpotlight]);

  const maybeAutoUnlockNonFormMarkups = useCallback(
    (tool: ToolId | AnnotationType | null | undefined): boolean => {
      if (!tool) return false;
      if (viewModeRef.current !== 'form') return false;
      if (formModeOtherMarkupsModeRef.current !== 'locked') return false;
      if (isFormFieldType(tool)) return false;
      const isNonFormCreation =
        tool === 'typewriter' ||
        tool === 'textbox' ||
        tool === 'callout' ||
        tool === 'rect' ||
        tool === 'oval' ||
        tool === 'cloud' ||
        tool === 'line' ||
        tool === 'arrow' ||
        tool === 'distance' ||
        tool === 'ink' ||
        tool === 'highlight' ||
        tool === 'area-highlight' ||
        tool === 'signature' ||
        tool === 'stamp' ||
        tool === 'image-stamp';
      if (!isNonFormCreation) return false;
      handleChangeFormModeOtherMarkupsMode('editable');
      const displayName =
        tool === 'typewriter'
          ? 'Typewriter'
          : tool === 'textbox'
          ? 'Text Box'
          : tool === 'callout'
          ? 'Callout'
          : tool === 'rect'
          ? 'Rectangle'
          : tool === 'oval'
          ? 'Oval'
          : tool === 'cloud'
          ? 'Cloud'
          : tool === 'line'
          ? 'Line'
          : tool === 'arrow'
          ? 'Arrow'
          : tool === 'ink'
          ? 'Pencil'
          : tool === 'highlight'
          ? 'Highlight'
          : (() => {
              const raw = formatToolOrTypeLabel(tool);
              return raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : 'Markup Tool';
            })();
      showToast(`Unlocked non-form annotations to use ${displayName}`, {
        actionLabel: 'Re-lock',
        onAction: () => handleChangeFormModeOtherMarkupsMode('locked'),
      });
      return true;
    },
    [handleChangeFormModeOtherMarkupsMode, showToast]
  );

  useEffect(() => {
    if (!toast) return;
    const duration = toastDurationMs ?? (toastAction ? 5500 : 3200);
    const t = setTimeout(() => {
      setToast(null);
      setToastAction(null);
      setToastDurationMs(null);
    }, duration);
    return () => clearTimeout(t);
  }, [toast, toastAction, toastDurationMs]);

  // Wait for any in-flight background sanitization (or lazily hydrate + sanitize deferred disk-backed tabs)
  // before mutating, saving, exporting, or printing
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
      const tabObj = docTabsRef.current.find((t) => t.id === tabId);
      const currentBytes =
        tabId === activeDocTabIdRef.current ? pdfBytesRef.current : tabObj?.pdfBytes ?? null;
      if (
        rustDocAheadByTabRef.current.has(tabId) ||
        jsBytesBehindRustAfterDirectSaveRef.current.has(tabId) ||
        !currentBytes ||
        Boolean(deferredDiskHydrationByTabRef.current[tabId]) ||
        deferredNeedsSanitizeByTabRef.current.has(tabId)
      ) {
        const synced = await ensureTabBytesSyncedFromRust(tabId, {
          sanitizeIfDeferred: true,
          actionLabel,
        });
        if (synced) {
          return synced;
        }
      }
      return tabId === activeDocTabIdRef.current
        ? pdfBytesRef.current
        : docTabsRef.current.find((t) => t.id === tabId)?.pdfBytes ?? pdfBytesRef.current;
    },
    [showToast, ensureTabBytesSyncedFromRust]
  );

  const annotationActionsDelegatesRef = useRef<AnnotationActionsDelegates | null>(null);
  const {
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
    handleSelectClipboardHistoryItem,
    handleRemoveClipboardHistoryItem,
    handleClearClipboardHistory,
  } = useAnnotationActions({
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
    focusedFillFormFieldId,
    getActiveCalculationOrder: () => {
      const tid = activeDocTabIdRef.current;
      return tid ? docTabsRef.current.find((t) => t.id === tid)?.calculationOrder : undefined;
    },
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
    onAutoUnlockOtherMarkupsForTool: maybeAutoUnlockNonFormMarkups,
    activeStyle,
    setToolStyles,
    persistToolStylesForMode,
    setToolPresets,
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
    adjustSnapModalOpen: adjustSnapModalState.open || borderlessOversizeModalTool !== null,
    presetModalOpen,
    capListModalTool,
    savedTextModalOpen,
    showToast,
    delegatesRef: annotationActionsDelegatesRef,
    ensureTabBytesSyncedFromRust,
    markTabRustDocAhead,
    isReadOnlyRef: activeIsReadOnlyRef,
    onRestoreRichTextFocus: handleRestoreRichTextFocus,
  });

  const hasBlockingModalForInspectZoom =
    rotateModalOpen ||
    pageModalMode !== null ||
    signatureStampsModalScope !== null ||
    clipboardModalOpen ||
    fixScanModalOpen ||
    ocrOptionsModalOpen ||
    snapSettingsOpen ||
    closeConfirmModalOpen ||
    adjustSnapModalState.open ||
    borderlessOversizeModalTool !== null ||
    presetModalOpen ||
    capListModalTool !== null ||
    savedTextModalOpen ||
    Boolean(formFieldPropsAnnotId) ||
    Boolean(passwordPromptState) ||
    Boolean(exportDiagnostic) ||
    Boolean(exportSanitizationNotice) ||
    blockedLinkModalUri !== null ||
    readOnlyDuplicateModalOpen ||
    printModalOpen ||
    insertionModalOpen;

  const viewportDelegatesRef = useRef<ViewportZoomAndPanDelegates>({
    scheduleDebouncedViewHistoryCapture: () => {},
    activeEmptyTypewriterId: null,
    isHandTextHoverActive: false,
  });
  viewportDelegatesRef.current.isHandTextHoverActive =
    isHandTextHoverActive || isHoveringPdfTextRef.current;

  const {
    virtualWindow,
    setVirtualWindow,
    virtualWindowRef,
    jumpExpandTimer1Ref,
    pendingJumpTargetRef,
    jumpProgrammaticScrollTopRef,
    fitMode,
    setFitMode,
    zoomMode,
    setZoomMode,
    scale,
    setScale,
    scaleRef,
    renderScale,
    setRenderScale,
    neighborRenderScale,
    isWheelZoomRef,
    inspectZoomSettings,
    handleUpdateInspectZoomSettings,
    inspectScale,
    isInspectPeekActive,
    viewportRef,
    pageRefs,
    pendingZoomAnchorRef,
    globalPanX,
    setGlobalPanX,
    globalPanXRef,
    localPanByPage,
    setLocalPanByPage,
    localPanByPageRef,
    clearLocalPanByPage,
    viewportSize,
    minScale,
    clearJumpExpandTimers,
    runJumpExpandStep1,
    handlePrimaryPageRenderComplete,
    centerPageHorizontally,
    recalculateFitScale,
    applyZoomMode,
    focusViewport,
    handleInspectZoom,
    handleSetZoomScale,
    handleZoomStep,
    recomputeVirtualWindow,
    handleViewportScroll,
    handleViewportPointerDown,
    handleViewportPointerEnter,
    handleViewportPointerMove,
    handleViewportPointerUp,
    handleViewportPointerLeave,
  } = useViewportZoomAndPan({
    activeDocTabId,
    activeDocTabIdRef,
    pdfDoc,
    pdfDocRef,
    pdfDocRevision,
    pdfDocRevisionRef,
    numPages,
    numPagesRef,
    currentPage,
    currentPageRef,
    setCurrentPage,
    viewMode,
    pageDimensions,
    pageDimensionsRef,
    activeTool,
    lockedTool,
    setActiveTab,
    setSelectedAnnotationIds,
    discardEmptyTypewriter,
    savedTextPopulatedAnnotIdRef,
    setSavedTextSelectionResetNonce,
    tabScrollMapRef,
    pendingScrollRestoreRef,
    isHydratingTabRef,
    isRestoringViewRef,
    pendingDigitalAutoRotateTabsRef,
    digitalAutoRotateTriggeredTabsRef,
    runDigitalAutoRotateForTabRef,
    hasBlockingModal: hasBlockingModalForInspectZoom,
    delegatesRef: viewportDelegatesRef,
  });
  const renderScaleRef = useRef<number>(renderScale);
  renderScaleRef.current = renderScale;

  const [showVectorLineDebugOverlay, setShowVectorLineDebugOverlay] = useState(false);
  const [showLineEquivDebugOverlay, setShowLineEquivDebugOverlay] = useState(false);

  const ocrAndSearchDelegatesRef = useRef<DocumentOcrAndSearchDelegates | null>(null);
  const {
    searchQuery,
    setSearchQuery,
    searchMatches,
    setSearchMatches,
    activeMatchIdx,
    setActiveMatchIdx,
    isSearching,
    lastCompletedQueryRef,
    searchIndexProgress,
    queueJumpOnSearchReady,
    searchFocusNonce,
    setSearchFocusNonce,
    searchHasUnocrdScannedPage,
    setSearchHasUnocrdScannedPage,
    ocrOptionsDefaultSpeedMode,
    setOcrOptionsDefaultSpeedMode,
    ocrBlocks,
    setOcrBlocks,
    ocrBlocksRef,
    ocrPageMeta,
    setOcrPageMeta,
    ocrPageMetaRef,
    detectedLinesByPage,
    setDetectedLinesByPage,
    detectedLinesByPageRef,
    setPageTriageByPage,
    ocrJobsByTab,
    setOcrJobsByTab,
    ocrJobsByTabRef,
    postOcrHeadsUpByTab,
    setPostOcrHeadsUpByTab,
    autoScanCompletePillByTab,
    setAutoScanCompletePillByTab,
    ocrDiagnosticsByTab,
    setOcrDiagnosticsByTab,
    prevOcrDiagnosticsByTab,
    setPrevOcrDiagnosticsByTab,
    lastOcrDiagnosticsByTab,
    setLastOcrDiagnosticsByTab,
    ocrSpaceGapMultiplier,
    setOcrSpaceGapMultiplier,
    ocrSpaceGapMultiplierRef,
    showRasterLineDebugOverlay,
    setShowRasterLineDebugOverlay,
    cancelOcrJobForTab,
    scrollToSearchMatch,
    handlePageTriage,
    handleDetectedRasterLines,
    startBackgroundOcrJob,
    handleRunQuickOcr,
    handleRunOcrSpeedMode,
    handleRunFormRecognition,
    handleConvertMatchesToHighlights,
  } = useDocumentOcrAndSearch({
    activeDocTabId,
    activeDocTabIdRef,
    docTabsRef,
    setDocTabs,
    pdfDoc,
    pdfDocRevision,
    pdfBytes,
    pdfBytesRef,
    numPages,
    currentPage,
    currentPageRef,
    setCurrentPage,
    virtualWindowRef,
    isRestoringViewRef,
    viewHistoryScrollDebounceRef,
    searchOpen,
    setOcrOptionsModalOpen,
    annotations,
    setAnnotations,
    activeStyle,
    toolStyles,
    toolSnapSettings,
    setIsBusy,
    recordHistory,
    showToast,
    ensureTabBytesSyncedFromRust,
    delegatesRef: ocrAndSearchDelegatesRef,
  });

  const pageQueueDelegatesRef = useRef<PageQueueActionDelegates | null>(null);
  const {
    pageQueues,
    setPageQueues,
    pageQueuesRef,
    activePageQueueId,
    setActivePageQueueId,
    activePageQueueIdRef,
    pageQueueHotkeys,
    autoAddOnScroll,
    autoAddAnchorPage,
    lastAutoAddSkippedPage,
    setLastAutoAddSkippedPage,
    lastQueuedPage,
    setLastQueuedPage,
    resetAutoAddSession,
    pageQueueModeActive,
    activePageQueue,
    activeQueuePageSet,
    otherQueueNamesByPage,
    searchMatchingPages,
    handleTogglePageQueueMode,
    handleClosePageQueueMode,
    handleSelectPageQueue,
    handleCreatePageQueue,
    handleCreateQueueWithPages,
    handleSetQueuePages,
    handleRenamePageQueue,
    handleDeletePageQueue,
    handleAddQueuePages,
    handleToggleQueuePage,
    handleTogglePageInQueue,
    handleToggleQueuePagesGroup,
    handleClearActiveQueue,
    handleToggleAutoAddOnScroll,
    handleUpdatePageQueueHotkeys,
    handlePrintQueuedPages,
    handleExtractQueuedPages,
    handleRotateQueuedPages,
    handleDeleteQueuedPages,
  } = usePageQueueMode({
    activeDocTabId,
    tabUiByTabId,
    setTabUiFieldForTab,
    pdfDoc,
    pdfBytes,
    fileName,
    numPages,
    currentPage,
    currentPageRef,
    isBusy,
    deskewJobsByTab,
    searchOpen,
    searchMatches,
    setPrintModalOpen,
    rotateModalOpen,
    pageModalMode,
    signatureStampsModalScope,
    clipboardModalOpen,
    fixScanModalOpen,
    ocrOptionsModalOpen,
    snapSettingsOpen,
    adjustSnapModalOpen: adjustSnapModalState.open || borderlessOversizeModalTool !== null,
    presetModalOpen,
    capListModalTool,
    savedTextModalOpen,
    formFieldPropsAnnotId,
    passwordPromptState,
    exportDiagnostic,
    exportSanitizationNotice,
    printModalOpen,
    insertionModalOpen,
    showToast,
    delegatesRef: pageQueueDelegatesRef,
  });

  annotationActionsDelegatesRef.current = {
    viewportRef,
    pageRefs,
    globalPanXRef,
    setGlobalPanX,
    clearLocalPanByPage,
    setVirtualWindow,
    ocrBlocksRef,
    setOcrBlocks,
    ocrPageMetaRef,
    setOcrPageMeta,
    detectedLinesByPageRef,
    setDetectedLinesByPage,
    setSearchMatches,
    pageQueuesRef,
    setPageQueues,
    activePageQueueIdRef,
    setActivePageQueueId,
    presetScopeTool: annotationActionsDelegatesRef.current?.presetScopeTool ?? null,
    activePresetId: annotationActionsDelegatesRef.current?.activePresetId ?? null,
    onTypewriterPlaced: () => {
      touchTypewriterActivity();
    },
    onTypewriterAutoPostDrop: () => {
      isAutoPostDropHandRef.current = true;
    },
    onTypewriterTempStyleChange: (tempPatch) => {
      const cleaned: Partial<Pick<AnnotationStyle, 'textColor' | 'textHighlightColor'>> = {};
      if (tempPatch.textColor !== undefined) cleaned.textColor = tempPatch.textColor;
      if (tempPatch.textHighlightColor !== undefined) {
        cleaned.textHighlightColor = tempPatch.textHighlightColor;
      }
      if (Object.keys(cleaned).length > 0) {
        touchTypewriterActivity(undefined, { tempPatch: cleaned });
      }
    },
  };

  const {
    isPrintModalVisibleOnActiveTabRef,
    printProgress,
    isRenderingExactPrint,
    isCancellingPrint,
    printAbortControllerRef,
    printSettingsByTabRef,
    activePrintSettings,
    setActivePrintSettings,
    resolveInitialPrintSettingsForTab,
    handleChangePrintSettings,
    handlePrintPdf,
    handleCancelHtmlPrint,
    handleExecuteHtmlPrint,
  } = usePrintStudio({
    printModalOpen,
    setPrintModalOpen,
    setPrintModalOpenForTab,
    activeDocTabId,
    activeDocTabIdRef,
    tabUiByTabId,
    pdfDoc,
    pdfBytes,
    fileName,
    numPages,
    currentPage,
    isBusy,
    deskewJobsByTab,
    pageQueues,
    activePageQueueId,
    annotations,
    measureSettings,
    distanceScale,
    virtualWindowRef,
    viewModeRef,
    pdfDocRevisionRef,
    printHistoryRef,
    setPrintHistory,
    setDocTabs,
    pageDimensions,
    bgSanitizePromisesRef,
    ensureTabBytesSyncedFromRust,
    awaitTabSanitizationIfPending,
    showToast,
  });

  // Lazy idle pre-warm of desktop printer catalog so Print Studio opens without delay
  // while never competing with cold launch or initial blueprint rendering.
  useEffect(() => {
    let idleId: number | null = null;
    let fallbackTimerId: number | null = null;
    const delayTimerId = window.setTimeout(() => {
      const ric = (
        window as unknown as {
          requestIdleCallback?: (cb: () => void) => number;
        }
      ).requestIdleCallback;
      if (typeof ric === 'function') {
        idleId = ric(() => {
          idleId = null;
          prefetchDesktopPrinters();
        });
      } else {
        fallbackTimerId = window.setTimeout(() => {
          fallbackTimerId = null;
          prefetchDesktopPrinters();
        }, 0);
      }
    }, 3000);
    return () => {
      window.clearTimeout(delayTimerId);
      if (fallbackTimerId !== null) {
        window.clearTimeout(fallbackTimerId);
      }
      if (idleId !== null) {
        const cic = (
          window as unknown as { cancelIdleCallback?: (id: number) => void }
        ).cancelIdleCallback;
        if (typeof cic === 'function') {
          cic(idleId);
        }
      }
    };
  }, []);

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
      const persistableTabs = snapshotTabs.filter((t) => isTabDocumentBacked(t));
      const filePathMap: Record<string, string> = {};
      for (const tab of persistableTabs) {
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
      const desktop = getDesktopBridge();
      const canReopenFromDisk = Boolean(desktop?.openPdfDiskFast || desktop?.readPdfFile);
      for (const tab of persistableTabs) {
        if (tab.pdfBytes) {
          const hasDiskPath = Boolean(tab.filePath && tab.filePath.trim());
          const isTabDirty = Boolean(dirtyTabIdsRef.current[tab.id]);
          const baseline = cleanBaselineByTabRef.current[tab.id];
          const bytesMatchCleanBaseline = Boolean(
            baseline && baseline.pdfBytes && baseline.pdfBytes === tab.pdfBytes
          );
          const hasUnsavedRustEdits =
            rustDocAheadByTabRef.current.has(tab.id) ||
            rustStructuralDirtySinceSaveRef.current.has(tab.id);
          const skipRedundantBlobRewrite =
            canReopenFromDisk &&
            hasDiskPath &&
            !isTabDirty &&
            !hasUnsavedRustEdits &&
            bytesMatchCleanBaseline;
          if (!skipRedundantBlobRewrite) {
            await savePersistedTabBinaryRaw(
              tab.id,
              tab.originalRawPdfBytes || tab.pdfBytes,
              tab.pdfBytes
            );
          }
        }
        await savePersistedTabStateRaw(extractTabStateForStorage(tab));
      }
      const persistedIds = persistableTabs.map((t) => t.id);
      const activePersistedId =
        activeId && persistedIds.includes(activeId) ? activeId : persistedIds[0] ?? null;
      await savePersistedSessionMetaRaw(activePersistedId, persistedIds);
    },
    [isTabDocumentBacked]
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
        printMarginSettings?: DocumentPrintMarginSettings;
      }
    ) => {
      const bytesVal = snapshot ? snapshot.pdfBytes : pdfBytesRef.current;
      const annotsVal = snapshot ? snapshot.annotations : annotationsRef.current;
      const ocrVal = snapshot ? snapshot.ocrBlocks : ocrBlocksRef.current;
      const queuesVal = snapshot ? snapshot.pageQueues : pageQueuesRef.current;
      const marginsVal =
        snapshot && snapshot.printMarginSettings !== undefined
          ? snapshot.printMarginSettings
          : printMarginSettingsRef.current;
      cleanBaselineByTabRef.current[tabId] = {
        pdfBytes: bytesVal,
        annotations: annotsVal,
        ocrBlocks: ocrVal,
        pageQueuesKey: JSON.stringify(queuesVal || []),
        printMarginSettingsKey: JSON.stringify(sanitizeDocumentPrintMarginSettings(marginsVal)),
      };
      rustDocAheadByTabRef.current.delete(tabId);
      rustStructuralDirtySinceSaveRef.current.delete(tabId);
      setRustDocAheadVersion((v) => v + 1);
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

  const onDirectRustSaveCommitted = useCallback((tabId: string) => {
    if (!tabId) return;
    jsBytesBehindRustAfterDirectSaveRef.current.add(tabId);
  }, []);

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
        savedTextModalOpen ||
        signatureStampsModalScope !== null
      ) {
        return;
      }
      setSavedTextWidget((prev) => ({ ...prev, open: false }));
    };
    window.addEventListener('mousedown', onMouseDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
    };
  }, [savedTextWidget.open, activeSavedTextPin, savedTextModalOpen, signatureStampsModalScope]);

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
        target.closest('[data-page-queue-trigger="true"]') ||
        target.closest('[data-rev-date-modal="true"]') ||
        target.closest('[data-rev-date-trigger="true"]')
      ) {
        return;
      }
      setPagesPanelOpen(false);
    };
    window.addEventListener('mousedown', onMouseDown);
    return () => window.removeEventListener('mousedown', onMouseDown);
  }, [pagesPanelOpen, pagesPanelState.isPinned]);

  // Revision Date modal: auto-close when unpinned and user clicks inside main PDF viewport or ribbon
  useEffect(() => {
    if (!revDateModalState.open || revDateModalState.isPinned) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (
        target.closest('[data-rev-date-modal="true"]') ||
        target.closest('[data-rev-date-trigger="true"]')
      ) {
        return;
      }
      const clickedMainViewport = Boolean(viewportRef.current && viewportRef.current.contains(target));
      const clickedRibbon = Boolean(target.closest('[data-ui-snap-ribbon]'));
      if (clickedMainViewport || clickedRibbon) {
        setRevDateModalState((prev) => (prev.open ? { ...prev, open: false, isMinimized: false } : prev));
      }
    };
    window.addEventListener('mousedown', onMouseDown);
    return () => window.removeEventListener('mousedown', onMouseDown);
  }, [revDateModalState.open, revDateModalState.isPinned, setRevDateModalState, viewportRef]);

  // Reset Rev. Date card loading spinner when switching tabs
  useEffect(() => {
    setRevDateLoadingPage(null);
  }, [activeDocTabId]);

  // Close Pages panel cleanly if no document is open
  useEffect(() => {
    if (!hasActiveDoc || docTabs.length === 0) {
      setPagesPanelOpen(false);
    }
  }, [hasActiveDoc, docTabs.length]);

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
    saveToolFormFieldDefaults(toolFormFieldDefaults);
  }, [toolFormFieldDefaults]);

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

  const hydrateTabToWorkspace = useCallback(
    (tab: PdfDocumentTab) => {
      isHydratingTabRef.current = true;
      pendingUndoRedoQueueRef.current = [];
      clearJumpExpandTimers();
      clearViewHistoryTimers();
      viewHistoryRestoreNonceRef.current += 1;
      isRestoringViewRef.current = false;
      syncActiveTabViewHistoryState(tab.id);
      applyTypewriterSessionToWorkspace(tab.id);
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
      const restoredMargins = tab.printMarginSettings
        ? sanitizeDocumentPrintMarginSettings(tab.printMarginSettings)
        : loadDefaultPrintMarginSettings();
      printMarginSettingsRef.current = restoredMargins;
      setPrintMarginSettings(restoredMargins);
      resetAutoAddSession();
      setLastQueuedPage(null);
      const resolvedCurrentPage = tab.currentPage || 1;
      currentPageRef.current = resolvedCurrentPage;
      setCurrentPage(resolvedCurrentPage);
      const resolvedIsReadOnly = Boolean(tab.isReadOnly);
      const resolvedIsDuplicateReadOnlyClone = Boolean(tab.isDuplicateReadOnlyClone);
      activeIsReadOnlyRef.current = resolvedIsReadOnly;
      setActiveIsReadOnly(resolvedIsReadOnly);
      activeIsDuplicateReadOnlyCloneRef.current = resolvedIsDuplicateReadOnlyClone;
      setActiveIsDuplicateReadOnlyClone(resolvedIsDuplicateReadOnlyClone);

      const resolvedUserOverridden = Boolean(tab.viewModeUserOverridden);
      const rawResolvedViewMode: DocumentViewMode =
        tab.viewMode === 'form'
          ? 'form'
          : resolvedUserOverridden
          ? tab.viewMode || 'default'
          : tab.viewMode === 'blueprint' || hasBlueprintPageDimensions(tab.pageDimensions)
          ? 'blueprint'
          : 'default';
      const resolvedPreviousViewMode: 'default' | 'blueprint' | undefined =
        tab.previousViewMode === 'default' || tab.previousViewMode === 'blueprint'
          ? tab.previousViewMode
          : undefined;
      const resolvedViewMode: DocumentViewMode =
        resolvedIsReadOnly && rawResolvedViewMode === 'form'
          ? resolvedPreviousViewMode ??
            (hasBlueprintPageDimensions(tab.pageDimensions) ? 'blueprint' : 'default')
          : rawResolvedViewMode;
      viewModeUserOverriddenRef.current = resolvedUserOverridden;
      setViewModeUserOverridden(resolvedUserOverridden);
      viewModeRef.current = resolvedViewMode;
      setViewMode(resolvedViewMode);
      previousViewModeRef.current = resolvedPreviousViewMode;
      setPreviousViewMode(resolvedPreviousViewMode);
      const resolvedOtherMarkupsMode: FormModeOtherMarkupsMode =
        tab.formModeOtherMarkupsMode ||
        (() => {
          try {
            const s = sessionStorage.getItem('hezpdf_form_other_markups_mode');
            if (s === 'locked' || s === 'dimmed' || s === 'editable') return s;
          } catch {
            // Ignore storage errors
          }
          return 'locked';
        })();
      formModeOtherMarkupsModeRef.current = resolvedOtherMarkupsMode;
      setFormModeOtherMarkupsMode(resolvedOtherMarkupsMode);
      const modeMeasureBundle = loadMeasureBundleForMode(
        resolvedViewMode === 'form'
          ? resolvedPreviousViewMode ??
              (hasBlueprintPageDimensions(tab.pageDimensions) ? 'blueprint' : 'default')
          : resolvedViewMode
      );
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
      setActiveDebugHighlight(null);
      setContextMenu(null);
      setFormFieldPropsAnnotId(null);
      setPendingCursorPaste(null);
      setPendingTypewriterText(null);
      setSelectedSavedChunk(null);
      setFlatEditSelection(null);

      // Restore per-tab tool, locked tool, and ribbon tab state while enforcing all 5 mode invariants in order.
      let nextTool: ToolId = tab.activeTool ?? 'hand';
      let nextLocked: ToolId | null = tab.lockedTool ?? null;
      const rawLastNonCtx = tab.lastNonContextualTab ?? 'home';
      let nextLastNonCtx: RibbonTab =
        rawLastNonCtx !== 'format' && rawLastNonCtx !== 'align' ? rawLastNonCtx : 'home';
      let nextTab: RibbonTab = tab.activeTab ?? 'home';

      // 1. Read-Only invariant
      if (resolvedIsReadOnly) {
        nextLocked = null;
        if (
          nextTool !== 'hand' &&
          nextTool !== 'text-select' &&
          nextTool !== 'annot-select'
        ) {
          nextTool = 'hand';
        }
        if (nextLastNonCtx === 'forms') {
          nextLastNonCtx = 'home';
        }
        if (nextTab === 'forms' || nextTab === 'format' || nextTab === 'align') {
          nextTab = nextLastNonCtx || 'home';
        }
      }

      // 2. Form Mode invariant
      if (resolvedViewMode === 'form') {
        if (
          nextTool === 'flat-edit' ||
          (isCreationToolId(nextTool) && !isFormFieldType(nextTool))
        ) {
          nextTool = 'hand';
        }
        if (nextLocked !== null && !isFormFieldType(nextLocked)) {
          nextLocked = null;
        }
        if (nextTab === 'format' || nextTab === 'align') {
          nextTab = 'forms';
        }
      }

      // 3. Non-Form Mode invariant
      if (resolvedViewMode !== 'form') {
        if (nextLastNonCtx === 'forms') {
          nextLastNonCtx = 'home';
        }
        if (nextTab === 'forms') {
          nextTab = 'home';
        }
        if (isFormFieldType(nextLocked)) {
          nextLocked = null;
        }
        if (isFormFieldType(nextTool)) {
          nextTool = 'hand';
        }
      }

      // 4. Flat-Edit / Contextual Ribbon invariant
      if (nextTool === 'flat-edit') {
        if (nextTab === 'align') {
          nextTab = 'format';
        }
      } else if (nextLocked === null && (nextTab === 'format' || nextTab === 'align')) {
        nextTab = nextLastNonCtx || 'home';
      }

      // 5. Blank tab invariant
      if (!tab.pdfBytes && !(tab.numPages && tab.numPages > 0) && nextLocked === null) {
        if (
          nextTab === 'format' ||
          nextTab === 'align' ||
          (nextTab === 'forms' && resolvedViewMode !== 'form')
        ) {
          nextTab = 'home';
        }
      }

      // Sync refs BEFORE isHydratingTabRef clears so effects never fight hydration
      const resolvedLastNonCtx: RibbonTab =
        nextTab !== 'format' && nextTab !== 'align' ? nextTab : nextLastNonCtx;
      activeToolRef.current = nextTool;
      lockedToolRef.current = nextLocked;
      lastNonContextualTabRef.current = resolvedLastNonCtx;
      activeTabRef.current = nextTab;
      setActiveTool(nextTool);
      setLockedTool(nextLocked);
      setActiveTabState(nextTab);

      queueMicrotask(() => {
        isHydratingTabRef.current = false;
      });
    },
    [
      clearJumpExpandTimers,
      clearViewHistoryTimers,
      syncActiveTabViewHistoryState,
      applyTypewriterSessionToWorkspace,
      loadMeasureBundleForMode,
      setActiveTool,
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
              printMarginSettings,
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
              previousViewMode,
              formModeOtherMarkupsMode,
              isReadOnly: activeIsReadOnly,
              isDuplicateReadOnlyClone: activeIsDuplicateReadOnlyClone,
              activeTool: activeToolRef.current,
              lockedTool: lockedToolRef.current,
              activeTab: activeTabRef.current,
              lastNonContextualTab: lastNonContextualTabRef.current,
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
      printMarginSettings,
      currentPage,
      scale,
      fitMode,
      zoomMode,
      distanceScale,
      measureSettings,
      viewMode,
      viewModeUserOverridden,
      previousViewMode,
      formModeOtherMarkupsMode,
      activeIsReadOnly,
      activeIsDuplicateReadOnlyClone,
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
        const savedFilePaths = loadPersistedTabFilePaths();
        const snapshot = await loadPersistedWorkspace(savedFilePaths);
        if (cancelled) return;
        let activeTabListForSweep = docTabsRef.current;
        if (snapshot.tabs.length > 0) {
          const restoredBlueprintMeta = snapshot.blueprintSheetMetaByTab || {};
          const desktop = getDesktopBridge();
          const normalizedTabs: PdfDocumentTab[] = [];
          const tabsNeedingStartupSanitize: Array<{
            tabId: string;
            bytes: Uint8Array;
            fileName: string;
            isHezProject: boolean;
          }> = [];
          for (const t of snapshot.tabs) {
            const restoredFilePath = t.filePath ?? savedFilePaths[t.id] ?? null;
            let workingTab: PdfDocumentTab = restoredFilePath
              ? { ...t, filePath: restoredFilePath }
              : t;

            // Tauri disk-backed tab restored without an IndexedDB binary blob:
            // re-open via openPdfDiskFast so clean blueprints stay 0 bytes in JS RAM across restarts.
            if (!workingTab.pdfBytes) {
              const trimmedDiskPath = restoredFilePath?.trim() || '';
              if (!trimmedDiskPath || !desktop?.openPdfDiskFast) {
                continue;
              }
              try {
                const fastInfo = await desktop.openPdfDiskFast(workingTab.id, 1, trimmedDiskPath);
                if (cancelled) return;
                if (!fastInfo || fastInfo.pageCount <= 0) {
                  continue;
                }
                pageRenderCache.markPdfiumDocRegisteredFromDisk(workingTab.id, 1, trimmedDiskPath);
                const nextDims: Record<number, PageDimension> = { ...(workingTab.pageDimensions || {}) };
                if (Array.isArray(fastInfo.pages) && fastInfo.pages.length > 0) {
                  for (const p of fastInfo.pages) {
                    if (!nextDims[p.pageNumber] && p.widthPt > 0 && p.heightPt > 0) {
                      nextDims[p.pageNumber] = {
                        pageNumber: p.pageNumber,
                        width: p.widthPt,
                        height: p.heightPt,
                        rotation: p.rotation || 0,
                      };
                    }
                  }
                } else if (!nextDims[1] && fastInfo.page1WidthPt > 0 && fastInfo.page1HeightPt > 0) {
                  nextDims[1] = {
                    pageNumber: 1,
                    width: fastInfo.page1WidthPt,
                    height: fastInfo.page1HeightPt,
                    rotation: fastInfo.page1Rotation || 0,
                  };
                }
                workingTab = {
                  ...workingTab,
                  numPages: fastInfo.pageCount,
                  diskFileSizeBytes: fastInfo.fileSizeBytes,
                  pageDimensions: nextDims,
                };
                // Verify file on disk wasn't modified externally to add /HezProject, external annotations, encryption, or AcroForm
                let keepDeferredOnStartup = !fastInfo.hasHezProject;
                if (keepDeferredOnStartup && desktop.extractHezProjectFast) {
                  try {
                    const startupHez = await desktop.extractHezProjectFast(
                      workingTab.id,
                      2,
                      trimmedDiskPath
                    );
                    if (cancelled) return;
                    keepDeferredOnStartup = Boolean(
                      startupHez &&
                        startupHez.status === 'none' &&
                        startupHez.hasExternalAnnots === false &&
                        !startupHez.isEncrypted &&
                        !startupHez.hasAcroForm
                    );
                  } catch {
                    keepDeferredOnStartup = false;
                  }
                }
                if (keepDeferredOnStartup) {
                  deferredDiskHydrationByTabRef.current[workingTab.id] = {
                    filePath: trimmedDiskPath,
                    fileName: workingTab.fileName,
                    fileSizeBytes: fastInfo.fileSizeBytes || 0,
                  };
                  deferredNeedsSanitizeByTabRef.current.add(workingTab.id);
                } else if (desktop.readPdfFile) {
                  const loadedBytes = await desktop.readPdfFile(trimmedDiskPath);
                  if (cancelled) return;
                  const hydratedBytes =
                    loadedBytes instanceof Uint8Array
                      ? loadedBytes
                      : loadedBytes instanceof ArrayBuffer
                      ? new Uint8Array(loadedBytes)
                      : null;
                  if (hydratedBytes && hydratedBytes.byteLength > 0) {
                    workingTab = {
                      ...workingTab,
                      pdfBytes: hydratedBytes,
                      originalRawPdfBytes: hydratedBytes,
                    };
                    tabsNeedingStartupSanitize.push({
                      tabId: workingTab.id,
                      bytes: hydratedBytes,
                      fileName: workingTab.fileName,
                      isHezProject: Boolean(workingTab.hasEmbeddedHez || fastInfo.hasHezProject),
                    });
                  } else {
                    deferredDiskHydrationByTabRef.current[workingTab.id] = {
                      filePath: trimmedDiskPath,
                      fileName: workingTab.fileName,
                      fileSizeBytes: fastInfo.fileSizeBytes || 0,
                    };
                    deferredNeedsSanitizeByTabRef.current.add(workingTab.id);
                  }
                }
              } catch (reopenErr) {
                console.warn(
                  `[HezPDF] Skipping unavailable persisted disk tab "${workingTab.fileName}":`,
                  reopenErr
                );
                continue;
              }
            }

            tabScrollMapRef.current[workingTab.id] = {
              left: workingTab.scrollLeft || 0,
              top: workingTab.scrollTop || 0,
            };
            cleanBaselineByTabRef.current[workingTab.id] = {
              pdfBytes: workingTab.pdfBytes,
              annotations: workingTab.annotations || [],
              ocrBlocks: workingTab.ocrBlocks || [],
              pageQueuesKey: JSON.stringify(workingTab.pageQueues || []),
              printMarginSettingsKey: JSON.stringify(
                workingTab.printMarginSettings
                  ? sanitizeDocumentPrintMarginSettings(workingTab.printMarginSettings)
                  : loadDefaultPrintMarginSettings()
              ),
            };
            const savedSheetMeta = restoredBlueprintMeta[workingTab.id];
            if (savedSheetMeta && savedSheetMeta.length > 0) {
              hydrateBlueprintSheetMeta(
                workingTab.id,
                pageRenderCache.getTabRevision(workingTab.id),
                savedSheetMeta
              );
            }
            if (
              workingTab.viewMode !== 'form' &&
              !workingTab.viewModeUserOverridden &&
              hasBlueprintPageDimensions(workingTab.pageDimensions)
            ) {
              workingTab = {
                ...workingTab,
                viewMode: 'blueprint' as DocumentViewMode,
              };
            }
            normalizedTabs.push(workingTab);
          }

          if (normalizedTabs.length > 0) {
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
              if (normPath && !t.isDuplicateReadOnlyClone && existingPaths.has(normPath)) {
                return false;
              }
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
            if (tabsNeedingStartupSanitize.length > 0) {
              const mergedIds = new Set(mergedTabs.map((t) => t.id));
              for (const item of tabsNeedingStartupSanitize) {
                if (mergedIds.has(item.tabId)) {
                  startBackgroundSanitizationForTabRef.current?.(
                    item.tabId,
                    item.bytes,
                    item.fileName,
                    item.isHezProject
                  );
                }
              }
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
      (!pdfBytes && !hasActiveDoc)
    ) {
      return;
    }
    const pageQueuesKey = JSON.stringify(pageQueues || []);
    const printMarginSettingsKey = JSON.stringify(
      sanitizeDocumentPrintMarginSettings(printMarginSettings)
    );
    const baseline = cleanBaselineByTabRef.current[activeDocTabId];
    if (!baseline) {
      cleanBaselineByTabRef.current[activeDocTabId] = {
        pdfBytes,
        annotations,
        ocrBlocks,
        pageQueuesKey,
        printMarginSettingsKey,
      };
      return;
    }
    const isDirty = activeIsReadOnly
      ? false
      : rustDocAheadByTabRef.current.has(activeDocTabId) ||
        baseline.pdfBytes !== pdfBytes ||
        baseline.annotations !== annotations ||
        baseline.ocrBlocks !== ocrBlocks ||
        baseline.pageQueuesKey !== pageQueuesKey ||
        (baseline.printMarginSettingsKey !== undefined &&
          baseline.printMarginSettingsKey !== printMarginSettingsKey);
    setDirtyTabIds((prev) => {
      if (Boolean(prev[activeDocTabId]) === isDirty) return prev;
      return { ...prev, [activeDocTabId]: isDirty };
    });
  }, [
    isRestoringWorkspace,
    activeDocTabId,
    activeIsReadOnly,
    pdfBytes,
    hasActiveDoc,
    annotations,
    ocrBlocks,
    pageQueues,
    printMarginSettings,
    rustDocAheadVersion,
  ]);

  useEffect(() => {
    const desktop = getDesktopBridge();
    if (!desktop?.setHasUnsavedChanges) return;
    const shouldPrompt = generalSettings.confirmCloseUnsavedTabs !== false;
    const hasAnyDirty = shouldPrompt && Object.values(dirtyTabIds).some(Boolean);
    desktop.setHasUnsavedChanges(hasAnyDirty);
  }, [dirtyTabIds, generalSettings.confirmCloseUnsavedTabs]);

  const recordClosedDesktopWindowSnapshot = useCallback(
    async (tabsSnapshot: PdfDocumentTab[], dirtyMapOverride?: Record<string, boolean>) => {
      const desktop = getDesktopBridge();
      if (!desktop?.getWindowSnapshotInfo || !desktop?.recordClosedWindow) return;
      const openTabs = tabsSnapshot.filter((t) =>
        Boolean(t.pdfBytes || (t.filePath && t.filePath.trim()))
      );
      if (openTabs.length === 0) return;

      try {
        const snapInfo = await desktop.getWindowSnapshotInfo();
        if (!snapInfo?.bounds) return;

        const dirtyMap = dirtyMapOverride ?? dirtyTabIdsRef.current;
        const serializedFiles: DesktopDropTabFilePayload[] = [];
        for (const tab of openTabs) {
          const hasSavedPath = Boolean(tab.filePath && tab.filePath.trim());
          const isDirty = Boolean(dirtyMap[tab.id]);
          const needsBytesForSnapshot =
            isDirty || !hasSavedPath || rustDocAheadByTabRef.current.has(tab.id);
          const pendingSanitize = bgSanitizePromisesRef.current[tab.id];
          const syncedBytes = needsBytesForSnapshot
            ? await ensureTabBytesSyncedFromRust(tab.id)
            : null;
          const workingBytes =
            (pendingSanitize ? await pendingSanitize : null) ?? syncedBytes ?? tab.pdfBytes;
          const bytesToSend = workingBytes && workingBytes.byteLength > 0 ? workingBytes : null;
          if (!bytesToSend && !hasSavedPath) continue;

          const useBytes = Boolean((isDirty || !hasSavedPath) && bytesToSend);
          const tabStatePayload: DetachedTabStatePayload = {
            isDirty,
            annotations: tab.annotations || [],
            undoStack: sanitizeUndoStackForHandoff(tab.undoStack),
            redoStack: sanitizeUndoStackForHandoff(tab.redoStack),
            ocrBlocks: tab.ocrBlocks || [],
            ocrPageMeta: tab.ocrPageMeta || {},
            detectedLinesByPage: tab.detectedLinesByPage || {},
            pageDimensions: tab.pageDimensions || {},
            importedPageGroups: tab.importedPageGroups || [],
            pageQueues: tab.pageQueues || [],
            activePageQueueId: tab.activePageQueueId ?? null,
            printHistory: tab.printHistory || [],
            printMarginSettings: tab.printMarginSettings,
            distanceScale: tab.distanceScale,
            measureSettings: tab.measureSettings,
            hasEmbeddedHez: Boolean(tab.hasEmbeddedHez),
            hasHezDistanceScale: Boolean(tab.hasHezDistanceScale),
            currentPage: tab.currentPage || 1,
            scale: tab.scale || 1.15,
            fitMode: tab.fitMode,
            zoomMode: tab.zoomMode,
            scrollLeft: Number.isFinite(tab.scrollLeft) ? tab.scrollLeft : 0,
            scrollTop: Number.isFinite(tab.scrollTop) ? tab.scrollTop : 0,
            viewMode: tab.viewMode,
            viewModeUserOverridden: Boolean(tab.viewModeUserOverridden),
            previousViewMode: tab.previousViewMode,
            activeTool: tab.activeTool,
            lockedTool: tab.lockedTool,
            activeTab: tab.activeTab,
            lastNonContextualTab: tab.lastNonContextualTab,
            ...(tab.flatJoinedParagraphs && tab.flatJoinedParagraphs.length > 0
              ? { flatJoinedParagraphs: tab.flatJoinedParagraphs }
              : {}),
          };
          const tabStateJson = serializeDetachedTabState(tabStatePayload);
          serializedFiles.push({
            name: tab.fileName || 'Document.pdf',
            path: hasSavedPath ? tab.filePath! : null,
            bytes: useBytes ? bytesToSend : null,
            isDirty,
            useBytes,
            retainTransferFile: true,
            tabStateJson,
          });
        }
        if (serializedFiles.length > 0) {
          await desktop.recordClosedWindow(snapInfo.bounds, serializedFiles);
        }
      } catch (err) {
        console.warn('Failed to record closed window snapshot:', err);
      }
    },
    []
  );

  const isClosingWindowRef = useRef(false);

  const finalizeDesktopWindowClose = async (
    hintIsLastWindow?: boolean,
    alreadyHidden?: boolean
  ) => {
    isClosingWindowRef.current = true;
    const isTauri = isTauriRuntime();
    let lastWindow = Boolean(hintIsLastWindow);
    if (isTauri) {
      try {
        lastWindow = await isLastTauriWindow(hintIsLastWindow);
      } catch {
        lastWindow = Boolean(hintIsLastWindow);
      }
    }

    // Skip in-memory closed-window snapshot on last-window exit (discarded immediately on process exit)
    if (!lastWindow && !hintIsLastWindow) {
      try {
        const openSnapshotTabs = buildActiveTabSnapshot(docTabsRef.current);
        if (openSnapshotTabs.length > 0) {
          await recordClosedDesktopWindowSnapshot(openSnapshotTabs);
        }
      } catch {
        // Never block window closing if recording closed window fails
      }
    }

    try {
      if (isTauri) {
        const hasStagedUpdate = getAppUpdateState().status === 'ready';
        const autoUpdateOnExit = generalSettingsRef.current.autoInstallUpdatesSilently !== false;
        if (lastWindow && (hasStagedUpdate || autoUpdateOnExit)) {
          if (!alreadyHidden) {
            await hideCurrentTauriWindow();
          }
          const exitResult = hasStagedUpdate
            ? await installStagedUpdateOnExit()
            : await checkAndInstallUpdateOnExit();
          if (exitResult.abortedForReopen) {
            isClosingWindowRef.current = false;
            return;
          }
        }
      }
    } catch {
      // Never block window closing if silent update check/installation fails
    }
    await getDesktopBridge()?.forceCloseWindow?.();
  };

  const handleWindowCloseRequestedRef = useRef<(info?: { isLastWindow?: boolean }) => void>(
    () => {}
  );
  handleWindowCloseRequestedRef.current = (info?: { isLastWindow?: boolean }) => {
    if (isPrintModalVisibleOnActiveTabRef.current || isClosingWindowRef.current) {
      return;
    }
    void (async () => {
      const isLastWindow = Boolean(info?.isLastWindow);
      const snapshotTabs = buildActiveTabSnapshot(docTabsRef.current);

      // Case 1: Closing the last window with "Restore open tabs on startup" ON -> hide immediately, save session, and close
      if (isLastWindow && generalSettingsRef.current.restoreTabsOnStartup) {
        isClosingWindowRef.current = true;
        await hideCurrentTauriWindow();
        try {
          await flushWindowSessionForNextStartup(snapshotTabs, activeDocTabIdRef.current);
        } catch (err) {
          console.error('Failed to flush last-window session before close:', err);
        }
        await finalizeDesktopWindowClose(isLastWindow, true);
        return;
      }

      // Case 2: Non-last window OR "Restore open tabs on startup" OFF -> check for dirty tabs
      const shouldPromptUnsaved = generalSettingsRef.current.confirmCloseUnsavedTabs !== false;
      const dirtyTabs = shouldPromptUnsaved
        ? snapshotTabs.filter((t) => Boolean(dirtyTabIdsRef.current[t.id]) && isTabDocumentBacked(t))
        : [];
      if (dirtyTabs.length === 0) {
        isClosingWindowRef.current = true;
        let didHideWindow = false;
        if (isLastWindow) {
          await hideCurrentTauriWindow();
          didHideWindow = true;
        }
        if (isLastWindow && !generalSettingsRef.current.restoreTabsOnStartup) {
          try {
            await clearPersistedSessionForBlankStartup();
          } catch (err) {
            console.error('Failed to clear persisted session before close:', err);
          }
        }
        await finalizeDesktopWindowClose(isLastWindow, didHideWindow);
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

  // Populate current Tauri app version badge for Settings (updates check & install silently on last-window exit)
  useEffect(() => {
    if (!isTauriRuntime()) return;
    void refreshCurrentAppVersion();
  }, []);

  // Synchronize active document state edits back into docTabs and debounce-persist to IndexedDB
  useEffect(() => {
    if (
      isRestoringWorkspace ||
      isHydratingTabRef.current ||
      !activeDocTabId ||
      (!pdfBytes && !hasActiveDoc)
    ) {
      return;
    }
    const existingTab = docTabsRef.current.find((t) => t.id === activeDocTabId);
    const scrollEntry = tabScrollMapRef.current[activeDocTabId] || { left: 0, top: 0 };
    const syncPatch: Partial<PdfDocumentTab> = {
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
      printMarginSettings,
      currentPage,
      scale,
      fitMode,
      zoomMode,
      scrollLeft: scrollEntry.left,
      scrollTop: scrollEntry.top,
      distanceScale,
      measureSettings,
      viewMode,
      viewModeUserOverridden,
      previousViewMode,
      formModeOtherMarkupsMode,
    };

    const mergeIntoTab = (baseTab: PdfDocumentTab | undefined, scrollOverride?: { left: number; top: number }): PdfDocumentTab => ({
      ...(baseTab || {}),
      id: activeDocTabId,
      fileName,
      filePath: baseTab?.filePath ?? null,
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
      printMarginSettings,
      currentPage,
      scale,
      fitMode,
      zoomMode,
      scrollLeft: scrollOverride ? scrollOverride.left : scrollEntry.left,
      scrollTop: scrollOverride ? scrollOverride.top : scrollEntry.top,
      distanceScale,
      measureSettings,
      hasEmbeddedHez: baseTab?.hasEmbeddedHez,
      hasHezDistanceScale: baseTab?.hasHezDistanceScale,
      viewMode,
      viewModeUserOverridden,
      previousViewMode,
      formModeOtherMarkupsMode,
      createdAt: baseTab?.createdAt || Date.now(),
      updatedAt: Date.now(),
    });

    const tabHeaderOrBytesChanged =
      !existingTab ||
      existingTab.fileName !== fileName ||
      existingTab.pdfBytes !== pdfBytes ||
      existingTab.viewMode !== viewMode ||
      Boolean(existingTab.viewModeUserOverridden) !== viewModeUserOverridden ||
      existingTab.previousViewMode !== previousViewMode;

    if (tabHeaderOrBytesChanged) {
      setDocTabs((prev) =>
        prev.map((t) =>
          t.id === activeDocTabId
            ? {
                ...t,
                ...syncPatch,
                filePath: t.filePath ?? null,
                updatedAt: Date.now(),
              }
            : t
        )
      );
    }

    const timer = window.setTimeout(() => {
      const latestExisting = docTabsRef.current.find((t) => t.id === activeDocTabId);
      if (!tabHeaderOrBytesChanged) {
        const latestScroll = tabScrollMapRef.current[activeDocTabId] || scrollEntry;
        const finalTab = mergeIntoTab(latestExisting, latestScroll);
        setDocTabs((prev) =>
          prev.map((t) =>
            t.id === activeDocTabId
              ? {
                  ...t,
                  ...syncPatch,
                  filePath: t.filePath ?? null,
                  scrollLeft: latestScroll.left,
                  scrollTop: latestScroll.top,
                  updatedAt: Date.now(),
                }
              : t
          )
        );
        savePersistedTabState(extractTabStateForStorage(finalTab));
      } else {
        savePersistedTabState(extractTabStateForStorage(mergeIntoTab(latestExisting)));
      }
    }, 220);
    return () => window.clearTimeout(timer);
  }, [
    isRestoringWorkspace,
    activeDocTabId,
    fileName,
    originalRawPdfBytes,
    pdfBytes,
    hasActiveDoc,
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
    printMarginSettings,
    currentPage,
    scale,
    fitMode,
    zoomMode,
    distanceScale,
    measureSettings,
    viewMode,
    viewModeUserOverridden,
    previousViewMode,
    formModeOtherMarkupsMode,
  ]);

  // Keep 'forms' ribbon tab hidden whenever the active tab is not in Form Mode
  useEffect(() => {
    if (viewMode !== 'form' && activeTab === 'forms') {
      setActiveTab('home');
    }
  }, [viewMode, activeTab]);

  // Auto-detect Blueprint Mode for large-format sheets (> 9" x 14.5" / 648pt x 1044pt) unless user overrode mode
  useEffect(() => {
    if (
      !activeDocTabId ||
      isHydratingTabRef.current ||
      viewModeUserOverridden ||
      viewModeUserOverriddenRef.current
    ) {
      return;
    }
    if (viewMode === 'blueprint' || viewMode === 'form') return;
    if (hasBlueprintPageDimensions(pageDimensions)) {
      const existingTab = docTabsRef.current.find((t) => t.id === activeDocTabId);
      if (existingTab?.viewModeUserOverridden) return;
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

  const resolveNonFormFallbackMode = useCallback(
    (
      recorded?: 'default' | 'blueprint',
      dims: Record<number, PageDimension> = pageDimensionsRef.current
    ): 'default' | 'blueprint' => {
      if (recorded === 'default' || recorded === 'blueprint') return recorded;
      return hasBlueprintPageDimensions(dims) ? 'blueprint' : 'default';
    },
    []
  );

  // Intentionally never clears or filters undoStack/redoStack so form-mode edits
  // remain in the single unified Ctrl+Z / Ctrl+Y history across Form Mode and Fill Mode.
  const applyFormModeExitCleanup = useCallback(() => {
    focusedFillFormFieldIdRef.current = null;
    setFocusedFillFormFieldId(null);
    if (typeof document !== 'undefined') {
      const activeEl = document.activeElement;
      if (
        activeEl instanceof HTMLElement &&
        (activeEl.tagName === 'INPUT' ||
          activeEl.tagName === 'TEXTAREA' ||
          activeEl.tagName === 'SELECT')
      ) {
        activeEl.blur();
      }
    }
    setLockedTool((prev) => (isFormFieldType(prev) ? null : prev));
    setActiveTool((prev) => (isFormFieldType(prev) ? 'hand' : prev));
    setSelectedAnnotationIds((prev) => {
      if (prev.length === 0) return prev;
      const formFieldIds = new Set(
        annotationsRef.current
          .filter((a) => isFormFieldType(a.type))
          .map((a) => a.id)
      );
      if (formFieldIds.size === 0) return prev;
      const next = prev.filter((id) => !formFieldIds.has(id));
      return next.length === prev.length ? prev : next;
    });
    setFormFieldPropsAnnotId(null);
    setContextMenu((prev) => (isFormFieldType(prev?.annotType) ? null : prev));
    setActiveTab((prev) => (prev === 'forms' ? 'home' : prev));
  }, [annotationsRef, setSelectedAnnotationIds]);

  const handleSelectTabViewMode = useCallback(
    (nextMode: DocumentViewMode) => {
      const targetTabId = activeDocTabIdRef.current;
      setTabModeMenu(null);
      const prevMode = viewModeRef.current;
      const existingTab = targetTabId
        ? docTabsRef.current.find((t) => t.id === targetTabId)
        : undefined;
      const tabDims = existingTab?.pageDimensions ?? pageDimensionsRef.current;

      if (nextMode === 'form') {
        if (activeIsReadOnlyRef.current) {
          showToast('Form Mode is unavailable while Read-Only is enabled.');
          return;
        }
        const savedPrevMode: 'default' | 'blueprint' =
          prevMode === 'default' || prevMode === 'blueprint'
            ? prevMode
            : resolveNonFormFallbackMode(
                previousViewModeRef.current ?? existingTab?.previousViewMode,
                tabDims
              );
        previousViewModeRef.current = savedPrevMode;
        setPreviousViewMode(savedPrevMode);
        viewModeUserOverriddenRef.current = true;
        setViewModeUserOverridden(true);
        viewModeRef.current = 'form';
        setViewMode('form');
        if (targetTabId) {
          setDocTabs((prev) =>
            prev.map((t) =>
              t.id === targetTabId
                ? {
                    ...t,
                    viewMode: 'form',
                    viewModeUserOverridden: true,
                    previousViewMode: savedPrevMode,
                  }
                : t
            )
          );
        }
        if (prevMode !== 'form') {
          setLockedTool((prev) => (prev && !isFormFieldType(prev) ? null : prev));
          setActiveTool((prev) =>
            prev === 'flat-edit' || (isCreationToolId(prev) && !isFormFieldType(prev))
              ? 'hand'
              : prev
          );
          setFlatEditSelection(null);
        }
        if (formModeOtherMarkupsModeRef.current === 'locked') {
          setSelectedAnnotationIds((prev) =>
            prev.filter((id) => {
              const target = annotationsRef.current.find((a) => a.id === id);
              return isFormFieldType(target?.type);
            })
          );
        }
        setActiveTab('forms');
        if (prevMode !== 'form') {
          showToast('Switched to Form Mode');
        }
        return;
      }

      // Leaving Form Mode or switching between Default & Blueprint
      const priorNonFormMode: 'default' | 'blueprint' =
        prevMode === 'form'
          ? resolveNonFormFallbackMode(
              previousViewModeRef.current ?? existingTab?.previousViewMode,
              tabDims
            )
          : prevMode;

      if (prevMode === 'form') {
        applyFormModeExitCleanup();
      }

      const nonFormModeChanged = nextMode !== priorNonFormMode;
      viewModeUserOverriddenRef.current = true;
      setViewModeUserOverridden(true);
      viewModeRef.current = nextMode;
      setViewMode(nextMode);
      previousViewModeRef.current = nextMode;
      setPreviousViewMode(nextMode);

      if (nonFormModeChanged) {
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
        if (targetTabId) {
          setDocTabs((prev) =>
            prev.map((t) =>
              t.id === targetTabId
                ? {
                    ...t,
                    viewMode: nextMode,
                    viewModeUserOverridden: true,
                    previousViewMode: nextMode,
                    distanceScale: nextDistScale,
                    measureSettings: nextMeasure,
                  }
                : t
            )
          );
        }
      } else if (targetTabId) {
        setDocTabs((prev) =>
          prev.map((t) =>
            t.id === targetTabId
              ? {
                  ...t,
                  viewMode: nextMode,
                  viewModeUserOverridden: true,
                  previousViewMode: nextMode,
                }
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
    [applyFormModeExitCleanup, loadMeasureBundleForMode, resolveNonFormFallbackMode, showToast]
  );

  const exitFormMode = useCallback(() => {
    setFocusedFillFormFieldId(null);
    const targetTabId = activeDocTabIdRef.current;
    const existingTab = targetTabId
      ? docTabsRef.current.find((t) => t.id === targetTabId)
      : undefined;
    const returnMode = resolveNonFormFallbackMode(
      previousViewModeRef.current ?? existingTab?.previousViewMode,
      existingTab?.pageDimensions ?? pageDimensionsRef.current
    );
    handleSelectTabViewMode(returnMode);
  }, [handleSelectTabViewMode, resolveNonFormFallbackMode]);

  const handleEnterFormMode = useCallback(() => {
    setFocusedFillFormFieldId(null);
    if (viewModeRef.current === 'form') {
      setActiveTab('forms');
      return;
    }
    handleSelectTabViewMode('form');
  }, [handleSelectTabViewMode]);

  const handleChangeFocusedFillFormFieldId = useCallback(
    (id: string | null) => {
      focusedFillFormFieldIdRef.current = id;
      setFocusedFillFormFieldId(id);
      if (id !== null) {
        if (viewModeRef.current !== 'form') {
          setActiveTab('format');
        }
      } else if (
        viewModeRef.current !== 'form' &&
        selectedAnnotationIdsRef.current.length === 0 &&
        lockedToolRef.current === null
      ) {
        dismissContextualTab();
      }
    },
    [dismissContextualTab, lockedToolRef, selectedAnnotationIdsRef]
  );

  // Flush active tab scroll/state before browser unload or refresh
  useEffect(() => {
    const flushActiveTab = () => {
      if (!generalSettingsRef.current.restoreTabsOnStartup) return;
      const currentTabId = activeDocTabIdRef.current;
      if (!currentTabId) return;
      const existing = docTabsRef.current.find((t) => t.id === currentTabId);
      if (!existing) return;
      if (isTabDocumentBacked(existing)) {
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
        .filter((t) => isTabDocumentBacked(t))
        .map((t) => t.id);
      const persistedActiveId = isTabDocumentBacked(existing)
        ? currentTabId
        : persistedIds[0] ?? null;
      void savePersistedSessionMeta(persistedActiveId, persistedIds);
    };

    window.addEventListener('pagehide', flushActiveTab);
    window.addEventListener('beforeunload', flushActiveTab);
    return () => {
      window.removeEventListener('pagehide', flushActiveTab);
      window.removeEventListener('beforeunload', flushActiveTab);
    };
  }, []);

  // Parse pdfBytes into PDF.js document proxy via live multi-tab cache (or keep pdfDoc === null on desktop when PDFium is active)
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
    if (
      pdfBytes === silentSanitizedBytesRef.current &&
      (pdfDocRef.current || isDesktopPdfiumActiveForDoc(activeDocTabId))
    ) {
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
        const desktop = getDesktopBridge();
        const wantsDesktopPdfium = Boolean(
          desktop && (pageRenderCache.isPdfiumAvailable() || renderEngineStatus?.pdfiumAvailable)
        );
        if (wantsDesktopPdfium) {
          const activeTabObj = docTabsRef.current.find((t) => t.id === tabIdAtStart);
          const isHezTab = Boolean(activeTabObj?.hasEmbeddedHez);
          const diskEntry = diskSyncedBytesByTabRef.current[tabIdAtStart];
          const effectiveRev = pageRenderCache.getTabRevision(tabIdAtStart);
          const effectivePath =
            diskEntry && diskEntry.isCleanHezPath && diskEntry.bytes === targetBytes
              ? diskEntry.filePath
              : isHezTab
              ? null
              : activeTabObj?.filePath ?? null;
          const useDiskPath = Boolean(
            effectivePath &&
              diskEntry &&
              diskEntry.filePath === effectivePath &&
              diskEntry.bytes === targetBytes &&
              (!isHezTab || diskEntry.isCleanHezPath)
          );
          const pdfiumOk = await pageRenderCache.registerPdfiumDocument({
            docKey: tabIdAtStart,
            revision: effectiveRev,
            filePath: effectivePath,
            bytes: targetBytes,
            useDiskPath,
          });
          if (cancelled || activeDocTabIdRef.current !== tabIdAtStart) {
            return;
          }
          if (pdfiumOk) {
            releaseLazyPdfJsDocForTab(tabIdAtStart, { destroyInCache: true });
            const existingDimsCount = Object.keys(pageDimensionsRef.current).length;
            const knownTabPages = activeTabObj?.numPages ?? 0;
            let resolvedNumPages = knownTabPages > 0 ? knownTabPages : numPagesRef.current;
            let inspectedDims: Record<number, PageDimension> | null = null;
            if (resolvedNumPages <= 0 || existingDimsCount === 0 || targetBytes !== activeTabObj?.pdfBytes) {
              try {
                const inspected = await inspectPdfPageCountAndDimensionsFromBytes(targetBytes, {
                  populateAllDimensions: existingDimsCount === 0,
                });
                if (cancelled || activeDocTabIdRef.current !== tabIdAtStart) {
                  return;
                }
                if (inspected.numPages > 0) {
                  resolvedNumPages = inspected.numPages;
                }
                if (Object.keys(inspected.pageDimensions).length > 0) {
                  inspectedDims = inspected.pageDimensions;
                }
              } catch {
                // Non-fatal
              }
            }
            const safeTotalPages = Math.max(1, resolvedNumPages);
            pdfDocForBytesRef.current = targetBytes;
            pdfDocRef.current = null;
            setPdfDoc(null);
            setPdfDocRevision(effectiveRev);
            setNumPages(safeTotalPages);
            if (inspectedDims) {
              setPageDimensions((prev) => mergePageDimensionsWithTolerance(prev, inspectedDims));
            }
            const clampedPage = Math.min(Math.max(1, currentPageRef.current), safeTotalPages);
            setCurrentPage(clampedPage);
            setVirtualWindow((prev) => {
              const nextStart = Math.max(1, clampedPage - 2);
              const nextEnd = Math.min(safeTotalPages, clampedPage + 2);
              if (
                prev.start >= 1 &&
                prev.end <= safeTotalPages &&
                prev.start <= clampedPage &&
                prev.end >= clampedPage
              ) {
                return prev;
              }
              return { start: nextStart, end: nextEnd };
            });
            setImportedPageGroups((prev) =>
              normalizeImportedPageGroups(
                prev,
                safeTotalPages,
                fileNameRef.current || 'Document.pdf'
              )
            );
            return;
          }
        }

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
  }, [pdfBytes, activeDocTabId, showToast, renderEngineStatus?.pdfiumAvailable]);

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
    if (!hasActiveDoc || !activeDocTabId) return;
    if (pdfDoc && pdfBytes && pdfDocForBytesRef.current !== pdfBytes) return;
    const totalPages = pdfDoc?.numPages || numPages;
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

    sheetIndexingActiveRef.current = true;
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
        if (disposed || fallbackAbortController.signal.aborted) {
          sheetIndexingActiveRef.current = false;
          return;
        }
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
            ensurePdfJsDoc: () => ensurePdfJsDoc(tabId, 'blueprint-titleblock-ocr-fallback'),
            tabId,
            revision,
            numPages: totalPages,
            signal: fallbackAbortController.signal,
            isPageProtected,
          }).finally(() => {
            if (!disposed) {
              sheetIndexingActiveRef.current = false;
            }
          });
        } else {
          sheetIndexingActiveRef.current = false;
        }
      },
    });

    return () => {
      disposed = true;
      sheetIndexingActiveRef.current = false;
      fallbackAbortController.abort();
      stopIndexPass();
    };
  }, [hasActiveDoc, numPages, pdfDoc, pdfBytes, activeDocTabId, pdfDocRevision]);

  // Blueprint Mode: immediate outline + page labels + 1-2 sample-page sidebar detection & debounced IndexedDB persistence
  useEffect(() => {
    if (viewMode !== 'blueprint' || !hasActiveDoc || !activeDocTabId) return;
    const totalPages = pdfDoc?.numPages || numPages;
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
      ensurePdfJsDoc: () => ensurePdfJsDoc(tabId, 'blueprint-outline-fallback'),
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
          ensurePdfJsDoc: () => ensurePdfJsDoc(tabId, 'blueprint-titleblock-ocr-fallback'),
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
  }, [viewMode, hasActiveDoc, pdfDoc, numPages, activeDocTabId, pdfDocRevision, ensurePdfJsDoc]);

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

  const handleOpenRevDateModal = useCallback(
    (pageNum: number) => {
      const tabId = activeDocTabIdRef.current;
      if (!tabId) return;
      const curState = (tabUiByTabIdRef.current[tabId] || DEFAULT_TAB_SCOPED_UI).revDateModalState;
      const isSameOpenPage = curState.open && curState.targetPage === pageNum;
      if (!isSameOpenPage) {
        // Only show loading spinner if targetPage is not already cached in L1 at >= Inspect Zoom
        const rev = pdfDocRevisionRef.current;
        const dim = pageDimensionsRef.current[pageNum] || pageDimensionsRef.current[1];
        const pageW = Math.max(1, dim?.width || 2592);
        const pageH = Math.max(1, dim?.height || 1728);
        const dpr = Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
        const inspectScaleForCheck = computeInspectZoomScale(inspectZoomSettings.blueprint12ptPx);
        const minBacking = resolveInspectBackingScale(inspectScaleForCheck, pageW, pageH, dpr) * dpr;
        const hasImmediateCache = Boolean(
          pageRenderCache.getL1EntryAtLeastScale(tabId, rev, pageNum, minBacking, 0.05)
        );
        setRevDateLoadingPage(hasImmediateCache ? null : pageNum);
      }
      setTabUiFieldForTab(tabId, 'revDateModalState', (prev) => ({
        ...prev,
        open: true,
        targetPage: pageNum,
        isMinimized: false,
      }));
    },
    [setTabUiFieldForTab, inspectZoomSettings.blueprint12ptPx]
  );

  const handleMergeRevDateOcrBlocks = useCallback(
    (tabId: string, pageNum: number, incomingBlocks: OcrResultBlock[]) => {
      if (!tabId || incomingBlocks.length === 0) return;
      const mergeInto = (existing: OcrResultBlock[]): OcrResultBlock[] => {
        const existingIds = new Set(existing.map((b) => b.id));
        const toAdd = incomingBlocks.filter(
          (b) => b.pageNumber === pageNum && !existingIds.has(b.id)
        );
        return toAdd.length > 0 ? [...existing, ...toAdd] : existing;
      };
      if (activeDocTabIdRef.current === tabId) {
        setOcrBlocks((prev) => mergeInto(prev));
      }
      setDocTabs((prevTabs) =>
        prevTabs.map((t) => {
          if (t.id !== tabId) return t;
          const nextBlocks = mergeInto(t.ocrBlocks || []);
          if (nextBlocks === t.ocrBlocks) return t;
          const updatedTab: PdfDocumentTab = {
            ...t,
            ocrBlocks: nextBlocks,
            updatedAt: Date.now(),
          };
          void savePersistedTabState(extractTabStateForStorage(updatedTab));
          return updatedTab;
        })
      );
    },
    [setOcrBlocks]
  );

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
    if (!activeDocTabId || !hasActiveDoc || numPages <= 0) {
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
    hasActiveDoc,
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

  const getMainViewportSnapshot = useCallback(
    (
      overridePageNumber?: number
    ): {
      pageNumber: number;
      scale: number;
      centerXNorm: number;
      centerYNorm: number;
    } | null => {
      const liveNumPages = numPagesRef.current;
      if (!hasActiveDocNow() || liveNumPages < 1) return null;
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
      if (!tabId || !hasActiveDocNow() || numPagesRef.current < 1) return;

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
    [buildViewHistoryEntry, hasActiveDocNow, setTabViewHistory]
  );

  const scheduleDebouncedViewHistoryCapture = useCallback(() => {
    if (
      isRestoringViewRef.current ||
      isHydratingTabRef.current ||
      pendingScrollRestoreRef.current !== null ||
      !activeDocTabIdRef.current ||
      !hasActiveDocNow()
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
  }, [hasActiveDocNow, recordViewHistorySnapshot]);
  viewportDelegatesRef.current.scheduleDebouncedViewHistoryCapture =
    scheduleDebouncedViewHistoryCapture;

  const scheduleDiscreteDestinationCapture = useCallback(
    (targetPage: number, label?: string, delayMs = 90) => {
      if (viewHistoryScrollDebounceRef.current !== null) {
        window.clearTimeout(viewHistoryScrollDebounceRef.current);
        viewHistoryScrollDebounceRef.current = null;
      }
      if (viewHistoryDiscreteTimerRef.current !== null) {
        window.clearTimeout(viewHistoryDiscreteTimerRef.current);
      }
      const capturedTabId = activeDocTabIdRef.current;
      viewHistoryDiscreteTimerRef.current = window.setTimeout(() => {
        viewHistoryDiscreteTimerRef.current = null;
        if (viewHistoryScrollDebounceRef.current !== null) {
          window.clearTimeout(viewHistoryScrollDebounceRef.current);
          viewHistoryScrollDebounceRef.current = null;
        }
        if (isRestoringViewRef.current) return;
        recordViewHistorySnapshot('discrete-destination', label, targetPage);
        if (label === 'Link Jump' && capturedTabId && activeDocTabIdRef.current === capturedTabId) {
          if (previousViewHintRafRef.current !== null) {
            window.cancelAnimationFrame(previousViewHintRafRef.current);
          }
          previousViewHintRafRef.current = window.requestAnimationFrame(() => {
            previousViewHintRafRef.current = null;
            if (activeDocTabIdRef.current !== capturedTabId) return;
            const bucket = viewHistoryByTabRef.current[capturedTabId];
            if (!bucket || bucket.index <= 0) return;
            if (bucket.entries[bucket.index]?.label !== 'Link Jump') return;
            const prevEntry = bucket.entries[bucket.index - 1];
            if (!prevEntry) return;
            triggerPreviousViewSpotlight('post-jump', prevEntry.pageNumber);
          });
        }
      }, delayMs);
    },
    [recordViewHistorySnapshot, triggerPreviousViewSpotlight]
  );

  // Jump to page instantly with staggered ±2 mounting when jumping outside the current virtual window
  const jumpToPage = useCallback(
    (
      pageNum: number,
      options?: {
        skipHistory?: boolean;
        historyLabel?: string;
        totalPagesOverride?: number;
        targetYNorm?: number;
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
        const hasTargetYNorm =
          typeof options?.targetYNorm === 'number' &&
          Number.isFinite(options.targetYNorm) &&
          options.targetYNorm >= 0 &&
          options.targetYNorm <= 1;
        if (hasTargetYNorm && vp) {
          const destTop =
            destEl.offsetParent === vp ? destEl.offsetTop : destEl.offsetTop - vp.offsetTop;
          const maxScrollTop = Math.max(0, vp.scrollHeight - vp.clientHeight);
          const targetScrollTop = Math.max(
            0,
            Math.min(maxScrollTop, destTop + options.targetYNorm! * destEl.offsetHeight - 20)
          );
          vp.scrollTop = targetScrollTop;
        } else if (viewModeRef.current === 'blueprint') {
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
        if (vp && vp.scrollLeft !== 0) {
          vp.scrollLeft = 0;
        }
        if (isOutsideWindow && vp) {
          jumpProgrammaticScrollTopRef.current = vp.scrollTop;
        }
      }

      if (!options?.skipHistory && !isRestoringViewRef.current) {
        scheduleDiscreteDestinationCapture(clamped, options?.historyLabel || 'Page Jump', 90);
      }

      if (viewModeRef.current !== 'blueprint' && clamped < effectiveTotalPages) {
        if (
          options?.historyLabel === 'Link Jump' &&
          !options?.skipHistory &&
          !isRestoringViewRef.current
        ) {
          scheduleBlankPageCheckAfterLinkJump(clamped, effectiveTotalPages);
        } else {
          scheduleBlankPageCheck(clamped, effectiveTotalPages, 250);
        }
      } else {
        dismissBlankPageNotice();
      }
    },
    [
      clearJumpExpandTimers,
      dismissBlankPageNotice,
      numPages,
      recordViewHistorySnapshot,
      runJumpExpandStep1,
      scheduleBlankPageCheck,
      scheduleBlankPageCheckAfterLinkJump,
      scheduleDiscreteDestinationCapture,
    ]
  );
  const handleOpenExternalUri = useCallback(
    (uri: string) => {
      if (isAllowedExternalUri(uri)) {
        void openExternalUrl(uri).then((ok) => {
          if (!ok) {
            showToast('Could not open external link.');
          }
        });
      } else {
        setBlockedLinkCopied(false);
        setBlockedLinkModalUri(uri);
      }
    },
    [showToast]
  );

  const handleNavigatePdfLink = useCallback(
    (link: DesktopPageLink) => {
      if (isUriPageLink(link)) {
        handleOpenExternalUri(link.uri);
        return;
      }
      if (isGotoPageLink(link)) {
        jumpToPage(link.targetPage, {
          historyLabel: 'Link Jump',
          targetYNorm: link.targetYNorm,
        });
      }
    },
    [handleOpenExternalUri, jumpToPage]
  );

  // Execute deferred jump when an "Open in new tab (Read-Only)" link clone mounts
  useEffect(() => {
    const pending = pendingReadOnlyJumpRef.current;
    if (!pending || pending.tabId !== activeDocTabId || numPages <= 0) return;
    pendingReadOnlyJumpRef.current = null;
    const clampedPage = Math.max(1, Math.min(numPages, pending.targetPage));
    const rafId = window.requestAnimationFrame(() => {
      jumpToPage(clampedPage, {
        skipHistory: true,
        targetYNorm: pending.targetYNorm,
      });
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [activeDocTabId, numPages, pdfDocRevision, jumpToPage]);
  jumpToPageRef.current = jumpToPage;
  ocrAndSearchDelegatesRef.current = {
    jumpToPage,
    recordViewHistorySnapshot,
    scheduleDiscreteDestinationCapture,
    centerHorizontalPanOnMatch: (pageNum: number, matchEl: HTMLElement) => {
      const vp = viewportRef.current;
      const pageEl =
        matchEl.closest<HTMLElement>('[data-page-number]') ||
        pageRefs.current[pageNum] ||
        null;
      if (!vp || !pageEl) return;
      const pageRect = pageEl.getBoundingClientRect();
      const matchRect = matchEl.getBoundingClientRect();
      if (pageRect.width <= 0) return;

      const targetMaxPan = Math.max(0, (pageRect.width - vp.clientWidth) / 2);
      const matchCenterInPagePx = matchRect.left + matchRect.width / 2 - pageRect.left;
      const desiredPanX = matchCenterInPagePx - pageRect.width / 2;
      const nextPanX =
        targetMaxPan > 0.5
          ? Math.max(-targetMaxPan, Math.min(targetMaxPan, desiredPanX))
          : 0;

      clearLocalPanByPage();
      globalPanXRef.current = nextPanX;
      setGlobalPanX(nextPanX);
      vp.scrollLeft = 0;
      if (activeDocTabIdRef.current) {
        tabScrollMapRef.current[activeDocTabIdRef.current] = {
          left: nextPanX,
          top: vp.scrollTop,
        };
      }
    },
  };

  // Restore a saved ViewHistoryEntry by index without recording duplicate history entries
  const restoreViewHistoryIndex = useCallback(
    (targetIndex: number) => {
      const tabId = activeDocTabIdRef.current;
      if (!tabId || !hasActiveDocNow()) return;
      const bucket = viewHistoryByTabRef.current[tabId];
      if (!bucket || targetIndex < 0 || targetIndex >= bucket.entries.length) return;
      const entry = bucket.entries[targetIndex];
      if (!entry) return;

      clearViewHistoryTimers();
      isRestoringViewRef.current = true;
      const restoreNonce = ++viewHistoryRestoreNonceRef.current;
      setTabViewHistory(tabId, bucket.entries, targetIndex);

      const safeNumPages = Math.max(1, numPagesRef.current || pdfDocRef.current?.numPages || 1);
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
    [clearViewHistoryTimers, hasActiveDocNow, jumpToPage, setTabViewHistory, clearLocalPanByPage]
  );

  const handlePreviousView = useCallback(() => {
    dismissPreviousViewSpotlight();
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
  }, [dismissPreviousViewSpotlight, recordViewHistorySnapshot, restoreViewHistoryIndex]);

  const handleNextView = useCallback(() => {
    dismissPreviousViewSpotlight();
    const tabId = activeDocTabIdRef.current;
    if (!tabId) return;
    const bucket = viewHistoryByTabRef.current[tabId];
    if (!bucket || bucket.index < 0 || bucket.index >= bucket.entries.length - 1) return;
    restoreViewHistoryIndex(bucket.index + 1);
  }, [dismissPreviousViewSpotlight, restoreViewHistoryIndex]);

  // Debounced view-history recording on scale changes and initial document settle
  useEffect(() => {
    if (!hasActiveDoc || numPages < 1 || !activeDocTabId) return;
    if (isRestoringViewRef.current || isHydratingTabRef.current) return;
    scheduleDebouncedViewHistoryCapture();
  }, [scale, hasActiveDoc, numPages, activeDocTabId, scheduleDebouncedViewHistoryCapture]);

  // Two-way Debug Inspector: click an element on the PDF canvas -> select & scroll to its row
  const handleDebugCanvasPick = useCallback(
    async (pageNumber: number, xPt: number, yPt: number) => {
      try {
        const doc = pdfDoc ?? (await ensurePdfJsDoc(activeDocTabIdRef.current, 'debug-canvas-pick'));
        if (!doc || isPdfDocDestroyed(doc)) return;
        const page = await doc.getPage(pageNumber);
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

  const isRenderingExactPrintRef = useRef<boolean>(false);
  isRenderingExactPrintRef.current = isRenderingExactPrint;
  const sheetIndexingActiveRef = useRef<boolean>(false);

  const getTabPreviewRevision = useCallback((tabId: string): number => {
    const cacheRev = pageRenderCache.getTabRevision(tabId);
    if (tabId === activeDocTabIdRef.current) {
      return Math.max(pdfDocRevisionRef.current, cacheRev);
    }
    return cacheRev;
  }, []);

  const getPreviewAspectRatio = useCallback((): number => {
    const rect = viewportRef.current?.getBoundingClientRect();
    return clampPreviewAspect(rect?.width || 1200, rect?.height || 800);
  }, []);

  const getActiveViewportMetrics = useCallback((): TabViewportMetrics | null => {
    if (!hasActiveDocNow()) return null;
    return (
      measureLiveViewportMetrics(viewportRef.current, currentPageRef.current || 1)?.metrics ?? null
    );
  }, []);

  // Capture outgoing tab's visible viewport snapshot + sync L1 top-slice crops before unmounting canvases
  const captureOutgoingActiveTabPreview = useCallback(() => {
    const outgoingTabId = activeDocTabIdRef.current;
    if (!outgoingTabId || !hasActiveDocNow()) return;
    const outgoingRev = getTabPreviewRevision(outgoingTabId);
    const activePage = Math.max(1, currentPageRef.current || 1);
    const vpEl = viewportRef.current;
    captureLiveViewportSnapshot({
      tabId: outgoingTabId,
      revision: outgoingRev,
      viewportEl: vpEl,
      currentPage: activePage,
    });
    const vpAspect = getPreviewAspectRatio();
    tryPopulateTopSliceFromL1Sync({
      tabId: outgoingTabId,
      revision: outgoingRev,
      pageNumber: 1,
      slot: 'page1Top',
      viewportAspect: vpAspect,
    });
    if (activePage > 1) {
      tryPopulateTopSliceFromL1Sync({
        tabId: outgoingTabId,
        revision: outgoingRev,
        pageNumber: activePage,
        slot: 'currentPageTop',
        viewportAspect: vpAspect,
      });
    }
  }, [getPreviewAspectRatio, getTabPreviewRevision]);

  // Evict stale hover previews whenever active tab's pdfDocRevision changes
  useEffect(() => {
    if (!activeDocTabId) return;
    evictStaleTabPreviewRevision(activeDocTabId, getTabPreviewRevision(activeDocTabId));
  }, [activeDocTabId, pdfDocRevision, getTabPreviewRevision]);

  // Immediate on-demand preview trigger when a user hovers a tab whose idle pre-render hasn't finished
  const handleRequestTabHoverPreview = useCallback(
    (tabId: string) => {
      const tab = docTabsRef.current.find((t) => t.id === tabId);
      if (!tab || !isTabDocumentBacked(tab) || tab.isLoading) return;
      const rev = getTabPreviewRevision(tabId);
      const isAct = tabId === activeDocTabIdRef.current;
      const pageNum = Math.max(1, isAct ? currentPageRef.current || 1 : tab.currentPage || 1);
      const vpAspect = getPreviewAspectRatio();
      const dimsMap = isAct ? pageDimensionsRef.current : tab.pageDimensions || {};
      const bytesForTab = isAct ? pdfBytesRef.current : tab.pdfBytes;
      const docForTab = isAct ? pdfDocRef.current : null;

      const entry = getTabPreviewEntry(tabId, rev);
      if (!entry?.page1Top && !isTabPagePreviewUnavailable(tabId, rev, 'page1Top', 1)) {
        void ensureTabPageTopPreview({
          tabId,
          revision: rev,
          pageNumber: 1,
          slot: 'page1Top',
          viewportAspect: vpAspect,
          pdfDoc: docForTab,
          pdfBytes: bytesForTab,
          pageSizePt: dimsMap[1] ?? null,
          priority: 'immediate',
        });
      }
      if (
        pageNum > 1 &&
        (!entry?.currentPageTop || entry.currentPageTop.pageNumber !== pageNum) &&
        !isTabPagePreviewUnavailable(tabId, rev, 'currentPageTop', pageNum)
      ) {
        void ensureTabPageTopPreview({
          tabId,
          revision: rev,
          pageNumber: pageNum,
          slot: 'currentPageTop',
          viewportAspect: vpAspect,
          pdfDoc: docForTab,
          pdfBytes: bytesForTab,
          pageSizePt: dimsMap[pageNum] ?? null,
          priority: 'immediate',
        });
      }
    },
    [getPreviewAspectRatio, getTabPreviewRevision, isTabDocumentBacked]
  );

  // Ultra-low-priority idle pre-render for page1Top & currentPageTop across open tabs
  useEffect(() => {
    let cancelled = false;
    let cancelIdle: (() => void) | null = null;
    let backoffTimer: number | null = null;

    const isSystemIdleForTabPreviews = (): boolean => {
      if (isBusyRef.current) return false;
      if (isRenderingExactPrintRef.current) return false;
      if (sheetIndexingActiveRef.current) return false;
      if (docTabsRef.current.some((t) => Boolean(t.isLoading))) return false;
      if (Object.keys(ocrJobsByTabRef.current).length > 0) return false;
      if (Object.keys(deskewJobsByTabRef.current).length > 0) return false;
      if (
        Object.values(bgSanitizeProgressByTabRef.current).some(
          (entry) => entry?.status === 'running'
        )
      ) {
        return false;
      }
      if (pageRenderCache.hasQueuedForegroundRender()) return false;
      const curActiveId = activeDocTabIdRef.current;
      if (curActiveId) {
        const cacheProg = pageRenderCache.getProgress(curActiveId);
        if (cacheProg.isRunning || cacheProg.stage !== 'idle') {
          return false;
        }
      }
      return true;
    };

    const findNextMissingJob = (): {
      tab: PdfDocumentTab;
      rev: number;
      slot: 'page1Top' | 'currentPageTop';
      pageNumber: number;
      isAct: boolean;
    } | null => {
      const tabs = docTabsRef.current;
      // Prioritize inactive tabs first, then active tab
      const ordered = [
        ...tabs.filter((t) => t.id !== activeDocTabIdRef.current),
        ...tabs.filter((t) => t.id === activeDocTabIdRef.current),
      ];
      for (const tab of ordered) {
        if (!isTabDocumentBacked(tab) || tab.isLoading) continue;
        const isAct = tab.id === activeDocTabIdRef.current;
        const rev = getTabPreviewRevision(tab.id);
        const entry = getTabPreviewEntry(tab.id, rev);
        if (!entry?.page1Top && !isTabPagePreviewUnavailable(tab.id, rev, 'page1Top', 1)) {
          return { tab, rev, slot: 'page1Top', pageNumber: 1, isAct };
        }
        const pageNum = Math.max(1, isAct ? currentPageRef.current || 1 : tab.currentPage || 1);
        if (
          pageNum > 1 &&
          (!entry?.currentPageTop || entry.currentPageTop.pageNumber !== pageNum) &&
          !isTabPagePreviewUnavailable(tab.id, rev, 'currentPageTop', pageNum)
        ) {
          return { tab, rev, slot: 'currentPageTop', pageNumber: pageNum, isAct };
        }
      }
      return null;
    };

    const scheduleNext = (delayMs = 0) => {
      if (cancelled) return;
      if (delayMs > 0) {
        backoffTimer = window.setTimeout(() => {
          backoffTimer = null;
          if (!cancelled) scheduleNext(0);
        }, delayMs);
        return;
      }
      cancelIdle = scheduleIdlePreviewCallback(() => {
        cancelIdle = null;
        if (cancelled) return;
        const nextJob = findNextMissingJob();
        if (!nextJob) return;
        if (!isSystemIdleForTabPreviews()) {
          scheduleNext(1800);
          return;
        }
        const { tab, rev, slot, pageNumber, isAct } = nextJob;
        const vpAspect = getPreviewAspectRatio();
        const dimsMap = isAct ? pageDimensionsRef.current : tab.pageDimensions || {};
        const bytesForTab = isAct ? pdfBytesRef.current : tab.pdfBytes;
        const docForTab = isAct ? pdfDocRef.current : null;

        void ensureTabPageTopPreview({
          tabId: tab.id,
          revision: rev,
          pageNumber,
          slot,
          viewportAspect: vpAspect,
          pdfDoc: docForTab,
          pdfBytes: bytesForTab,
          pageSizePt: dimsMap[pageNumber] ?? null,
          priority: 'idle',
        }).finally(() => {
          if (!cancelled) {
            scheduleNext(250);
          }
        });
      });
    };

    scheduleNext(600);

    return () => {
      cancelled = true;
      cancelIdle?.();
      if (backoffTimer !== null) {
        window.clearTimeout(backoffTimer);
      }
    };
  }, [
    docTabs,
    activeDocTabId,
    currentPage,
    pdfDocRevision,
    isBusy,
    isRenderingExactPrint,
    getPreviewAspectRatio,
    getTabPreviewRevision,
    isTabDocumentBacked,
  ]);

  // Switch between open PDF document tabs while preserving per-tab state & scroll
  const handleSwitchDocTab = useCallback(
    (targetTabId: string) => {
      if (targetTabId === activeDocTabIdRef.current) return;
      // Capture outgoing tab's visible viewport snapshot before canvases unmount
      captureOutgoingActiveTabPreview();
      const updatedTabs = buildActiveTabSnapshot(docTabsRef.current);
      const prevActive = updatedTabs.find((t) => t.id === activeDocTabIdRef.current);
      if (prevActive && isTabDocumentBacked(prevActive)) {
        void savePersistedTabState(extractTabStateForStorage(prevActive));
      }
      const nextTab = updatedTabs.find((t) => t.id === targetTabId);
      if (!nextTab) return;
      setDocTabs(updatedTabs);
      const persistedIds = updatedTabs.filter((t) => isTabDocumentBacked(t)).map((t) => t.id);
      void savePersistedSessionMeta(
        isTabDocumentBacked(nextTab) ? nextTab.id : persistedIds[0] ?? null,
        persistedIds
      );
      hydrateTabToWorkspace(nextTab);
    },
    [
      buildActiveTabSnapshot,
      captureOutgoingActiveTabPreview,
      hydrateTabToWorkspace,
      isTabDocumentBacked,
    ]
  );

  const showRibbonInReadOnly = Boolean(
    activeDocTabId && showRibbonInReadOnlyByTab[activeDocTabId]
  );

  const findLiveEditableSiblingTabId = useCallback((targetTabId: string): string | null => {
    const tabs = docTabsRef.current;
    const targetTab = tabs.find((t) => t.id === targetTabId);
    const normPath = targetTab?.filePath?.trim().toLowerCase();
    if (!normPath) return null;
    const sibling = tabs.find(
      (t) =>
        t.id !== targetTabId &&
        !t.isReadOnly &&
        !t.isDuplicateReadOnlyClone &&
        t.filePath?.trim().toLowerCase() === normPath
    );
    return sibling?.id ?? null;
  }, []);

  const editableSiblingTabIdForActive = useMemo(() => {
    if (!activeDocTabId) return null;
    const activeTabItem = docTabs.find((t) => t.id === activeDocTabId);
    const normPath = activeTabItem?.filePath?.trim().toLowerCase();
    if (!normPath) return null;
    const sibling = docTabs.find(
      (t) =>
        t.id !== activeDocTabId &&
        !t.isReadOnly &&
        !t.isDuplicateReadOnlyClone &&
        t.filePath?.trim().toLowerCase() === normPath
    );
    return sibling?.id ?? null;
  }, [activeDocTabId, docTabs]);

  const handleSwitchToEditableSiblingTab = useCallback(() => {
    const targetTabId = activeDocTabIdRef.current;
    const liveSiblingId = targetTabId
      ? findLiveEditableSiblingTabId(targetTabId)
      : editableSiblingTabIdForActive;
    if (!liveSiblingId) return;
    setReadOnlyDuplicateModalOpen(false);
    handleSwitchDocTab(liveSiblingId);
  }, [editableSiblingTabIdForActive, findLiveEditableSiblingTabId, handleSwitchDocTab]);

  const handleToggleShowRibbonInReadOnly = useCallback(() => {
    const targetTabId = activeDocTabIdRef.current;
    if (!targetTabId) return;
    const preservedScrollTop = viewportRef.current?.scrollTop ?? null;
    setShowRibbonInReadOnlyByTab((prev) => ({
      ...prev,
      [targetTabId]: !prev[targetTabId],
    }));
    if (preservedScrollTop !== null) {
      window.requestAnimationFrame(() => {
        const vp = viewportRef.current;
        if (vp && Math.abs(vp.scrollTop - preservedScrollTop) > 1) {
          vp.scrollTop = preservedScrollTop;
        }
      });
    }
  }, []);

  const handleToggleActiveTabReadOnly = useCallback(() => {
    const targetTabId = activeDocTabIdRef.current;
    if (!targetTabId) return;
    const currentlyReadOnly = activeIsReadOnlyRef.current;

    // Live-check against current docTabs whether another editable tab for the same file is open
    if (currentlyReadOnly) {
      const liveEditableSiblingId = findLiveEditableSiblingTabId(targetTabId);
      if (liveEditableSiblingId) {
        setReadOnlyDuplicateModalOpen(true);
        return;
      }
    }

    const nextReadOnly = !currentlyReadOnly;
    const preservedScrollTop = viewportRef.current?.scrollTop ?? null;

    if (nextReadOnly) {
      const existingTab = docTabsRef.current.find((t) => t.id === targetTabId);
      const tabDims = existingTab?.pageDimensions ?? pageDimensionsRef.current;
      let nextViewMode: DocumentViewMode = viewModeRef.current;
      if (viewModeRef.current === 'form') {
        nextViewMode = resolveNonFormFallbackMode(
          previousViewModeRef.current ?? existingTab?.previousViewMode,
          tabDims
        );
        applyFormModeExitCleanup();
        viewModeRef.current = nextViewMode;
        setViewMode(nextViewMode);
        previousViewModeRef.current = nextViewMode;
        setPreviousViewMode(nextViewMode);
      }

      activeIsReadOnlyRef.current = true;
      setActiveIsReadOnly(true);
      setActiveTab('home');
      setShowRibbonInReadOnlyByTab((prev) =>
        prev[targetTabId] ? { ...prev, [targetTabId]: false } : prev
      );
      setLockedTool(null);
      setActiveTool((prev) =>
        prev === 'hand' || prev === 'text-select' || prev === 'annot-select' ? prev : 'hand'
      );
      setPendingCursorPaste(null);
      setPendingTypewriterText(null);
      setFocusedFillFormFieldId(null);
      setContextMenu(null);
      setPageContextMenu(null);
      dirtyTabIdsRef.current = { ...dirtyTabIdsRef.current, [targetTabId]: false };
      setDirtyTabIds((prev) => (prev[targetTabId] ? { ...prev, [targetTabId]: false } : prev));
      setDocTabs((prev) =>
        prev.map((t) =>
          t.id === targetTabId
            ? {
                ...t,
                isReadOnly: true,
                viewMode: nextViewMode,
              }
            : t
        )
      );
      showToast('Read-Only Mode enabled — hover top-left for Hand / Text / Annot tools');
    } else {
      activeIsReadOnlyRef.current = false;
      setActiveIsReadOnly(false);
      activeIsDuplicateReadOnlyCloneRef.current = false;
      setActiveIsDuplicateReadOnlyClone(false);
      setShowRibbonInReadOnlyByTab((prev) =>
        prev[targetTabId] ? { ...prev, [targetTabId]: false } : prev
      );
      setDocTabs((prev) =>
        prev.map((t) =>
          t.id === targetTabId
            ? {
                ...t,
                isReadOnly: false,
                isDuplicateReadOnlyClone: false,
              }
            : t
        )
      );
      showToast('Read-Only Mode disabled');
    }

    if (preservedScrollTop !== null) {
      window.requestAnimationFrame(() => {
        const vp = viewportRef.current;
        if (vp && Math.abs(vp.scrollTop - preservedScrollTop) > 1) {
          vp.scrollTop = preservedScrollTop;
        }
      });
    }
  }, [applyFormModeExitCleanup, findLiveEditableSiblingTabId, setActiveTab, showToast]);

  const handleRequestTurnOffReadOnly = useCallback(() => {
    if (!activeIsReadOnlyRef.current) return;
    handleToggleActiveTabReadOnly();
  }, [handleToggleActiveTabReadOnly]);

  // Open a new tab displaying the initial drag-and-drop target view
  const handleCreateEmptyTab = useCallback(() => {
    captureOutgoingActiveTabPreview();
    const updatedTabs = buildActiveTabSnapshot(docTabsRef.current);
    const prevActive = updatedTabs.find((t) => t.id === activeDocTabIdRef.current);
    if (prevActive && isTabDocumentBacked(prevActive)) {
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
      printMarginSettings: loadDefaultPrintMarginSettings(),
      currentPage: 1,
      scale: 1.15,
      fitMode: 'fit-width',
      zoomMode: 'fit-width',
      scrollLeft: 0,
      scrollTop: 0,
      distanceScale: loadDistanceScale(DEFAULT_DISTANCE_SCALE),
      measureSettings: loadMeasureSettings(DEFAULT_MEASURE_SETTINGS),
      activeTool: 'hand',
      lockedTool: null,
      activeTab: 'home',
      lastNonContextualTab: 'home',
      createdAt: now,
      updatedAt: now,
    };
    const nextTabs = [...updatedTabs, emptyTab];
    setDocTabs(nextTabs);
    hydrateTabToWorkspace(emptyTab);
  }, [buildActiveTabSnapshot, captureOutgoingActiveTabPreview, hydrateTabToWorkspace]);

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
      if (e.button !== 0 && e.button !== 2) return;
      if ((e.target as HTMLElement | null)?.closest('[data-tab-close-btn="true"]')) return;
      if (docTabsRef.current.length === 0) return;

      const desktop = getDesktopBridge();
      const isRightClick = e.button === 2;
      const isLoneTab = docTabsRef.current.length === 1;
      if ((isLoneTab || isRightClick) && !desktop) return;

      tabPointerCleanupRef.current?.();
      tabPointerCleanupRef.current = null;

      const draggedTab = docTabsRef.current.find((t) => t.id === tabId);
      const canDetach = Boolean(desktop?.openFilesInNewWindow || desktop?.dropTabIntoWindow);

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
        isRightClick,
        isLoneTab,
        loneTabCheckingWindowCount: false,
        stripRect: null as { left: number; right: number; top: number; bottom: number } | null,
        tabWidth: 0,
        gapPx: 4,
        stripMinLeft: 0,
        stripMaxRight: 0,
        widthsById: {} as Record<string, number>,
        prevBodyUserSelect: '',
      };
      tabPointerDragRef.current = dragState;

      const installOneShotContextMenuBlocker = () => {
        suppressNextTabContextMenuRef.current = true;
        const onContextMenuBlock = (cmEvent: MouseEvent) => {
          cmEvent.preventDefault();
          cmEvent.stopPropagation();
          suppressNextTabContextMenuRef.current = false;
          window.removeEventListener('contextmenu', onContextMenuBlock, true);
        };
        window.addEventListener('contextmenu', onContextMenuBlock, true);
        window.setTimeout(() => {
          window.removeEventListener('contextmenu', onContextMenuBlock, true);
          suppressNextTabContextMenuRef.current = false;
        }, 400);
      };

      const enterGhostDetachMode = (
        drag: typeof dragState,
        moveEvent: PointerEvent
      ) => {
        const bridge = getDesktopBridge();
        if (!drag.stripRect) {
          const rawStripRect = tabStripContainerRef.current?.getBoundingClientRect();
          if (rawStripRect) {
            drag.stripRect = {
              left: rawStripRect.left,
              right: rawStripRect.right,
              top: rawStripRect.top,
              bottom: rawStripRect.bottom,
            };
          }
        }
        if (!drag.isDragging) {
          drag.isDragging = true;
          drag.prevBodyUserSelect = document.body.style.userSelect;
          document.body.style.userSelect = 'none';
          setTabModeMenu(null);
          setTabContextMenu(null);
        }
        if (!drag.isDetaching) {
          drag.isDetaching = true;
          const draggedTabObj = docTabsRef.current.find((t) => t.id === drag.tabId);
          const tabFileName = draggedTabObj?.fileName || drag.fileName || 'Document.pdf';
          const isActiveDraggedTab = drag.tabId === activeDocTabIdRef.current;
          const isDirtyDraggedTab = Boolean(dirtyTabIdsRef.current[drag.tabId]);
          const isBlueprintDraggedTab = isActiveDraggedTab
            ? viewModeRef.current === 'blueprint'
            : draggedTabObj?.viewMode === 'blueprint';

          const snap = bridge?.showTabDetachGhostBitmap
            ? buildTabDetachGhostBitmap({
                fileName: tabFileName,
                isDirty: isDirtyDraggedTab,
                isBlueprintMode: isBlueprintDraggedTab,
                viewportEl: isActiveDraggedTab ? viewportRef.current : null,
              })
            : null;

          if (snap && bridge?.showTabDetachGhostBitmap) {
            void bridge
              .showTabDetachGhostBitmap(snap.width, snap.height, snap.rgba)
              .catch(() => {
                void bridge?.showTabDetachGhost?.(tabFileName);
              });
          } else {
            void bridge?.showTabDetachGhost?.(tabFileName);
          }
          setTabDragVisual({ tabId: drag.tabId, offsetX: 0, isDetaching: true });
        }
        if (!bridge?.showTabDetachGhost && !bridge?.showTabDetachGhostBitmap) {
          setTabDetachPreview({
            tabId: drag.tabId,
            fileName: drag.fileName,
            x: moveEvent.clientX,
            y: moveEvent.clientY,
          });
        }
      };

      const onPointerMove = (moveEvent: PointerEvent) => {
        const drag = tabPointerDragRef.current;
        if (!drag || moveEvent.pointerId !== drag.pointerId) return;
        if (drag.loneTabCheckingWindowCount) return;

        if (!drag.isDragging) {
          const moveDist =
            drag.canDetach || drag.isRightClick || drag.isLoneTab
              ? Math.hypot(
                  moveEvent.clientX - drag.startClientX,
                  moveEvent.clientY - drag.startClientY
                )
              : Math.abs(moveEvent.clientX - drag.startClientX);
          if (moveDist < 5) {
            return;
          }

          // Right-click drag >= 5px: suppress DOM context menu and immediately enter ghost detach mode
          if (drag.isRightClick) {
            installOneShotContextMenuBlocker();
            enterGhostDetachMode(drag, moveEvent);
            return;
          }

          // Lone-tab left-click drag >= 5px: start native OS window drag if single window, or ghost detach if >= 2 windows
          if (drag.isLoneTab || docTabsRef.current.length <= 1) {
            drag.isLoneTab = true;
            drag.loneTabCheckingWindowCount = true;
            const bridge = getDesktopBridge();
            void (async () => {
              const windowCount = (await bridge?.getWindowCount?.().catch(() => 1)) ?? 1;
              if (tabPointerDragRef.current !== drag) return;
              drag.loneTabCheckingWindowCount = false;

              if (windowCount <= 1) {
                suppressNextTabClickRef.current = true;
                window.setTimeout(() => {
                  suppressNextTabClickRef.current = false;
                }, 0);
                finishDrag(undefined, true);
                void startCurrentWindowDragging();
                return;
              }

              enterGhostDetachMode(drag, moveEvent);
            })();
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

        // Right-click drags and lone-tab drags allow dragging back onto the tab strip to cancel
        if (drag.isRightClick || drag.isLoneTab) {
          const insideStrip =
            drag.stripRect !== null &&
            moveEvent.clientX >= drag.stripRect.left - 12 &&
            moveEvent.clientX <= drag.stripRect.right + 12 &&
            moveEvent.clientY >= drag.stripRect.top - 12 &&
            moveEvent.clientY <= drag.stripRect.bottom + 12;

          if (insideStrip) {
            if (drag.isDetaching) {
              drag.isDetaching = false;
              void getDesktopBridge()?.hideTabDetachGhost?.();
              setTabDetachPreview(null);
              setTabDragVisual(null);
            }
            return;
          }

          if (!drag.isDetaching) {
            enterGhostDetachMode(drag, moveEvent);
            return;
          }

          const bridge = getDesktopBridge();
          if (!bridge?.showTabDetachGhost && !bridge?.showTabDetachGhostBitmap) {
            setTabDetachPreview({
              tabId: drag.tabId,
              fileName: drag.fileName,
              x: moveEvent.clientX,
              y: moveEvent.clientY,
            });
          }
          return;
        }

        // Check Drop-to-Detach thresholds when dragging with >= 2 tabs on desktop
        if (drag.canDetach && drag.stripRect && docTabsRef.current.length >= 2) {
          const pastDown = moveEvent.clientY > drag.stripRect.bottom + 36;
          const pastLeft = moveEvent.clientX < drag.stripRect.left - 48;
          const pastRight = moveEvent.clientX > drag.stripRect.right + 48;
          const shouldDetach = pastDown || pastLeft || pastRight;

          if (shouldDetach) {
            enterGhostDetachMode(drag, moveEvent);
            return;
          }

          if (drag.isDetaching) {
            drag.isDetaching = false;
            void getDesktopBridge()?.hideTabDetachGhost?.();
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
        window.removeEventListener('blur', onWindowBlur);
        tabPointerCleanupRef.current = null;
        tabPointerDragRef.current = null;

        const bridge = getDesktopBridge();

        if (!drag.isDragging) {
          if (cancelled) {
            void bridge?.hideTabDetachGhost?.();
          }
          return;
        }

        document.body.style.userSelect = drag.prevBodyUserSelect;
        setTabDragVisual(null);
        setTabDetachPreview(null);
        suppressNextTabClickRef.current = true;
        window.setTimeout(() => {
          suppressNextTabClickRef.current = false;
        }, 0);
        if (drag.isRightClick) {
          installOneShotContextMenuBlocker();
        }

        if (!cancelled && drag.isDetaching) {
          const draggedTabId = drag.tabId;
          const wasRightClick = drag.isRightClick;
          void (async () => {
            // Query hovered drop target BEFORE hiding the ghost (hide clears hovered target on native side)
            const hovered = (await bridge?.getHoveredTabDropTarget?.().catch(() => null)) ?? null;
            await bridge?.hideTabDetachGhost?.().catch(() => undefined);

            const dropPosition = hovered
              ? {
                  x: hovered.x,
                  y: hovered.y,
                  physW: hovered.physW,
                  physH: hovered.physH,
                  scale: hovered.scale,
                }
              : null;

            let action: 'move' | 'copy' | 'cancel' = 'move';
            if (wasRightClick) {
              const isLoneNow = docTabsRef.current.length <= 1;
              const items = hovered
                ? ['Move here', 'Copy here (keep original open)', 'Cancel']
                : [
                    isLoneNow ? 'Move window here' : 'Move to new window',
                    'Duplicate in new window',
                    'Cancel',
                  ];
              const choice = await bridge?.showTabDragContextMenu?.(items).catch(() => null);
              if (choice === 0) {
                action = 'move';
              } else if (choice === 1) {
                action = 'copy';
              } else {
                action = 'cancel';
              }
            }

            if (action === 'cancel') return;

            if (hovered) {
              await detachTabToNewWindowRef.current?.(draggedTabId, {
                mode: action,
                targetLabel: hovered.targetLabel,
                dropPosition,
              });
              return;
            }

            if (docTabsRef.current.length <= 1 && action === 'move') {
              await bridge?.moveWindowToCursor?.();
              return;
            }

            await detachTabToNewWindowRef.current?.(draggedTabId, {
              mode: action,
              targetLabel: null,
              dropPosition: null,
            });
          })();
          return;
        }

        void bridge?.hideTabDetachGhost?.();

        if (drag.didReorder) {
          const finalTabs = docTabsRef.current;
          const persistedIds = finalTabs.filter((t) => isTabDocumentBacked(t)).map((t) => t.id);
          const activeTab = finalTabs.find((t) => t.id === activeDocTabIdRef.current);
          void savePersistedSessionMeta(
            isTabDocumentBacked(activeTab) ? activeTab!.id : persistedIds[0] ?? null,
            persistedIds
          );
        }
      };

      const onPointerUp = (upEvent: PointerEvent) => finishDrag(upEvent, false);
      const onPointerCancel = (cancelEvent: PointerEvent) => finishDrag(cancelEvent, true);
      const onWindowBlur = () => finishDrag(undefined, true);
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
      window.addEventListener('blur', onWindowBlur);
      tabPointerCleanupRef.current = () => finishDrag(undefined, true);
    },
    [buildActiveTabSnapshot]
  );

  // Page Rotation, Scan Straightening / Deskew, and Fix Scan
  const {
    deskewDiagnosticsByTab,
    setDeskewDiagnosticsByTab,
    deskewBatchSummaryByTab,
    setDeskewBatchSummaryByTab,
    rotationActivityStatus,
    cancelDeskewJobForTab,
    runWithDeskewPdfLock,
    rotatePagesInternal,
    handleRotateCurrent,
    handleRevertAutoRotate,
    estimateAndStraightenPages,
    handleApplyRotateModal,
    handleRunFixScan,
    handleRevertScanFix,
  } = useRotationAndScanFix({
    activeDocTabId,
    activeDocTabIdRef,
    docTabsRef,
    setDocTabs,
    pdfDoc,
    setPdfDoc,
    pdfDocForBytesRef,
    setPdfDocRevision,
    pdfBytes,
    setPdfBytes,
    pdfBytesRef,
    originalRawPdfBytes,
    originalRawPdfBytesRef,
    numPages,
    isReadOnlyRef: activeIsReadOnlyRef,
    currentPage,
    currentPageRef,
    measureSettings,
    annotations,
    setAnnotations,
    annotationsRef,
    pageQueuesRef,
    activePageQueueIdRef,
    pageDimensions,
    setPageDimensions,
    pageDimensionsRef,
    importedPageGroupsRef,
    ocrBlocks,
    setOcrBlocks,
    ocrBlocksRef,
    ocrPageMeta,
    setOcrPageMeta,
    ocrPageMetaRef,
    ocrJobsByTab,
    ocrSpaceGapMultiplierRef,
    setOcrDiagnosticsByTab,
    setPrevOcrDiagnosticsByTab,
    detectedLinesByPage,
    setDetectedLinesByPage,
    detectedLinesByPageRef,
    setSearchMatches,
    setIsBusy,
    setRotateModalOpen,
    setFixScanModalOpen,
    deskewJobsByTab,
    setDeskewJobsByTab,
    pageTransformHistoryByTabRef,
    setPageTransformRevision,
    handleUndoRef,
    showToast,
    cancelOcrJobForTab,
    handleDetectedRasterLines,
    startBackgroundOcrJob,
    awaitTabSanitizationIfPending,
    pushStructuralUndoPoint,
    rollbackStructuralUndoPoint,
    ensureTabBytesSyncedFromRust,
    markTabRustDocAhead,
    bgSanitizePromisesRef,
  });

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
        releaseLazyPdfJsDocForTab(tabId, { destroyInCache: true });
        pageRenderCache.destroyTabPdfDoc(tabId);
        pageRenderCache.invalidateTab(tabId);
        evictTabPreviews(tabId);
        pageRenderCache.unregisterPdfiumDocument(tabId);
        delete diskSyncedBytesByTabRef.current[tabId];
        delete deferredDiskHydrationByTabRef.current[tabId];
        deferredNeedsSanitizeByTabRef.current.delete(tabId);
        rustDocAheadByTabRef.current.delete(tabId);
        rustStructuralDirtySinceSaveRef.current.delete(tabId);
        jsBytesBehindRustAfterDirectSaveRef.current.delete(tabId);
        delete rustSyncInFlightByTabRef.current[tabId];
        void deleteUndoBlobsForTab(tabId);
        clearBlueprintSheetMetaCache(tabId);
        clearPageDataHubTab(tabId);
        clearBlankPageCacheForTab(tabId);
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
      setShowRibbonInReadOnlyByTab(omitClosedTabs);
      setAutoScanCompletePillByTab(omitClosedTabs);
      setDeskewDiagnosticsByTab(omitClosedTabs);
      setDeskewBatchSummaryByTab(omitClosedTabs);
      setDirtyTabIds(omitClosedTabs);
      setAutoScanRunningByTab(omitClosedTabs);
      setTabUiByTabId(omitClosedTabs);
    },
    [cancelOcrJobForTab, cancelDeskewJobForTab, deletePersistedTabFilePath]
  );

  const hasRevertableAutoScanEditsForActiveTab = useMemo(() => {
    if (!activeDocTabId || !originalRawPdfBytes) return false;
    void pageTransformRevision;
    const activeDeskewDiags = deskewDiagnosticsByTab[activeDocTabId] || {};
    const activeTabHist = pageTransformHistoryByTabRef.current[activeDocTabId] || {};
    return (
      Object.values(activeDeskewDiags).some(
        (d) =>
          !d.reverted &&
          (d.outcome === 'straightened' ||
            d.coarseRotationAppliedDeg !== 0 ||
            Boolean(d.colorModeApplied && d.colorModeApplied !== 'none'))
      ) ||
      Object.values(activeTabHist).some(
        (entry) =>
          entry.coarseDeg !== 0 ||
          Boolean(entry.isDeskewed) ||
          Boolean(entry.isColorCleaned)
      )
    );
  }, [activeDocTabId, deskewDiagnosticsByTab, originalRawPdfBytes, pageTransformRevision]);

  useEffect(() => {
    if (!activeDocTabId) return;
    if (!autoScanCompletePillByTab[activeDocTabId]) return;
    if (ocrJobsByTab[activeDocTabId]) return;
    if (!hasRevertableAutoScanEditsForActiveTab) {
      setAutoScanCompletePillByTab((prev) => {
        if (!prev[activeDocTabId]) return prev;
        const next = { ...prev };
        delete next[activeDocTabId];
        return next;
      });
    }
  }, [
    activeDocTabId,
    autoScanCompletePillByTab,
    hasRevertableAutoScanEditsForActiveTab,
    ocrJobsByTab,
    setAutoScanCompletePillByTab,
  ]);

  // Reset active workspace state to clean landing drop zone when zero tabs remain
  const resetWorkspaceToCleanEmpty = useCallback(() => {
    clearViewHistoryTimers();
    viewHistoryRestoreNonceRef.current += 1;
    isRestoringViewRef.current = false;
    syncActiveTabViewHistoryState(null);
    resetTypewriterToLockedPreset('__default__');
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
      dismissContextualTab();
    }
    void savePersistedSessionMeta(null, []);
  }, [
    clearViewHistoryTimers,
    syncActiveTabViewHistoryState,
    resetTypewriterToLockedPreset,
    setAnnotations,
    setUndoStack,
    setRedoStack,
    setSelectedAnnotationIds,
  ]);

  const recordClosedTabs = useCallback((closedTabs: PdfDocumentTab[]) => {
    const now = Date.now();
    const newEntries: ClosedTabHistoryEntry[] = [];
    const seenBatchKeys = new Set<string>();
    // Walk in reverse so the last/rightmost closed tab sits at the top of history
    for (let i = closedTabs.length - 1; i >= 0; i--) {
      const tab = closedTabs[i];
      if (!tab) continue;
      const trimmedPath = tab.filePath?.trim() || null;
      const rawBytes = tab.pdfBytes ?? tab.originalRawPdfBytes ?? null;
      // Ignore blank placeholder tabs (e.g. empty "New Tab")
      if (!rawBytes && !trimmedPath) continue;
      const key = trimmedPath ? `path:${trimmedPath.toLowerCase()}` : `tab:${tab.id}`;
      if (seenBatchKeys.has(key)) continue;
      seenBatchKeys.add(key);
      newEntries.push({
        key,
        tabId: tab.id,
        fileName:
          tab.fileName ||
          (trimmedPath ? trimmedPath.split(/[\\/]/).pop() || 'Document.pdf' : 'Document.pdf'),
        filePath: trimmedPath,
        fallbackBytes: trimmedPath ? null : rawBytes ? new Uint8Array(rawBytes) : null,
        closedAt: now,
      });
    }
    if (newEntries.length === 0) return;
    setClosedTabsHistory((prev) => {
      const filteredPrev = prev.filter((item) => !seenBatchKeys.has(item.key));
      return [...newEntries, ...filteredPrev].slice(0, 20);
    });
  }, []);

  // Immediately close a document tab and activate neighbor or return to clean landing drop zone
  const executeCloseDocTab = useCallback(
    (tabId: string) => {
      const currentList = buildActiveTabSnapshot(docTabsRef.current);
      const idx = currentList.findIndex((t) => t.id === tabId);
      if (idx === -1) return;

      const closedTab = currentList[idx];
      const dirtySnapshotBeforeClose = { ...dirtyTabIdsRef.current };
      recordClosedTabs([closedTab]);
      cleanupClosedTabResources([tabId]);
      const remaining = currentList.filter((t) => t.id !== tabId);
      docTabsRef.current = remaining;
      setDocTabs(remaining);
      const persistedIds = remaining.filter((t) => isTabDocumentBacked(t)).map((t) => t.id);

      if (activeDocTabIdRef.current === tabId) {
        if (remaining.length > 0) {
          const nextTab = remaining[Math.min(idx, remaining.length - 1)];
          void savePersistedSessionMeta(
            isTabDocumentBacked(nextTab) ? nextTab.id : persistedIds[0] ?? null,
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
                  await recordClosedDesktopWindowSnapshot([closedTab], dirtySnapshotBeforeClose);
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
          isTabDocumentBacked(activeTabObj) ? activeTabObj!.id : persistedIds[0] ?? null,
          persistedIds
        );
      }
    },
    [
      buildActiveTabSnapshot,
      cleanupClosedTabResources,
      hydrateTabToWorkspace,
      isTabDocumentBacked,
      recordClosedDesktopWindowSnapshot,
      recordClosedTabs,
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

      recordClosedTabs(tabsToClose);
      cleanupClosedTabResources(tabsToClose.map((t) => t.id));

      docTabsRef.current = remaining;
      setDocTabs(remaining);
      const persistedIds = remaining.filter((t) => isTabDocumentBacked(t)).map((t) => t.id);

      if (activeDocTabIdRef.current && closedIdSet.has(activeDocTabIdRef.current)) {
        const anchorTab = remaining[anchorIdx];
        void savePersistedSessionMeta(
          isTabDocumentBacked(anchorTab) ? anchorTab.id : persistedIds[0] ?? null,
          persistedIds
        );
        hydrateTabToWorkspace(anchorTab);
      } else {
        const activeTabObj = remaining.find((t) => t.id === activeDocTabIdRef.current);
        void savePersistedSessionMeta(
          isTabDocumentBacked(activeTabObj) ? activeTabObj!.id : persistedIds[0] ?? null,
          persistedIds
        );
      }
    },
    [
      buildActiveTabSnapshot,
      cleanupClosedTabResources,
      hydrateTabToWorkspace,
      isTabDocumentBacked,
      recordClosedTabs,
    ]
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

      recordClosedTabs(tabsToClose);
      cleanupClosedTabResources(tabsToClose.map((t) => t.id));

      docTabsRef.current = remaining;
      setDocTabs(remaining);
      const persistedIds = remaining.filter((t) => isTabDocumentBacked(t)).map((t) => t.id);
      void savePersistedSessionMeta(
        isTabDocumentBacked(keepTab) ? keepTab.id : persistedIds[0] ?? null,
        persistedIds
      );

      if (activeDocTabIdRef.current && closedIdSet.has(activeDocTabIdRef.current)) {
        hydrateTabToWorkspace(keepTab);
      }
    },
    [
      buildActiveTabSnapshot,
      cleanupClosedTabResources,
      hydrateTabToWorkspace,
      isTabDocumentBacked,
      recordClosedTabs,
    ]
  );

  // Immediately batch-close all open tabs and reset workspace to clean empty landing state
  const executeCloseAllTabs = useCallback(() => {
    const currentList = buildActiveTabSnapshot(docTabsRef.current);
    if (currentList.length === 0) return;
    if (currentList.length === 1 && !isTabDocumentBacked(currentList[0])) return;

    const dirtySnapshotBeforeClose = { ...dirtyTabIdsRef.current };
    recordClosedTabs(currentList);
    cleanupClosedTabResources(currentList.map((t) => t.id));

    docTabsRef.current = [];
    setDocTabs([]);
    const desktop = getDesktopBridge();
    if (desktop?.forceCloseWindow) {
      void (async () => {
        try {
          const winCount = desktop.getWindowCount ? await desktop.getWindowCount() : 1;
          if (winCount > 1) {
            await recordClosedDesktopWindowSnapshot(currentList, dirtySnapshotBeforeClose);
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
  }, [
    buildActiveTabSnapshot,
    cleanupClosedTabResources,
    isTabDocumentBacked,
    recordClosedDesktopWindowSnapshot,
    recordClosedTabs,
    resetWorkspaceToCleanEmpty,
  ]);

  // Guarded tab-close handlers that open the 3-button Save / Don't Save / Cancel modal if closing dirty tab(s)
  const handleCloseDocTab = useCallback(
    (tabId: string) => {
      const target = docTabsRef.current.find((t) => t.id === tabId);
      if (!target) return;
      if (
        generalSettingsRef.current.confirmCloseUnsavedTabs !== false &&
        Boolean(dirtyTabIdsRef.current[target.id]) &&
        isTabDocumentBacked(target)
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
    [executeCloseDocTab, isTabDocumentBacked]
  );

  const handleCloseTabsToRight = useCallback(
    (anchorTabId: string) => {
      const currentList = docTabsRef.current;
      const anchorIdx = currentList.findIndex((t) => t.id === anchorTabId);
      if (anchorIdx === -1 || anchorIdx >= currentList.length - 1) return;

      if (generalSettingsRef.current.confirmCloseUnsavedTabs !== false) {
        const tabsToClose = currentList.slice(anchorIdx + 1);
        const dirtyIds = tabsToClose
          .filter((t) => Boolean(dirtyTabIdsRef.current[t.id]) && isTabDocumentBacked(t))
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
    [executeCloseTabsToRight, isTabDocumentBacked]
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
          .filter((t) => Boolean(dirtyTabIdsRef.current[t.id]) && isTabDocumentBacked(t))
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
    [executeCloseOtherTabs, isTabDocumentBacked]
  );

  const handleCloseAllTabs = useCallback(() => {
    const currentList = docTabsRef.current;
    if (currentList.length === 0) return;
    if (currentList.length === 1 && !isTabDocumentBacked(currentList[0])) return;

    if (generalSettingsRef.current.confirmCloseUnsavedTabs !== false) {
      const dirtyIds = currentList
        .filter((t) => Boolean(dirtyTabIdsRef.current[t.id]) && isTabDocumentBacked(t))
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
  }, [executeCloseAllTabs, isTabDocumentBacked]);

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

          let sanitizedBytes = result.cleanPdfBytes;
          let workingBytes = sanitizedBytes;
          let ingestedAnnotations: PdfAnnotation[] = [];
          let ingestedPageTabOrders: Record<number, PageTabOrderMode> | undefined;
          let ingestedCalculationOrder: string[] | undefined;
          let detectedCustomFormJs = false;
          let detectedXfaForm = false;

          const runIngestionPass = async (inputBytes: Uint8Array, label: string) => {
            if (isHezProject || result.hasIngestableAnnotations === false) return;
            try {
              const ingested = await ingestPdfAnnotations(inputBytes);
              if (ingested.hasXfaForm) {
                detectedXfaForm = true;
              }
              if (ingested.hasCustomFormJs) {
                detectedCustomFormJs = true;
              }
              if (ingested.calculationOrder && ingested.calculationOrder.length > 0) {
                ingestedCalculationOrder = ingested.calculationOrder;
              }
              if (ingested.pageTabOrders && Object.keys(ingested.pageTabOrders).length > 0) {
                ingestedPageTabOrders = ingested.pageTabOrders;
              }
              if (ingested.ingestedAnnotations.length > 0) {
                workingBytes = ingested.cleanedBytes;
                ingestedAnnotations = ingested.ingestedAnnotations;
              }
            } catch (ingestErr) {
              console.warn(`${label} skipped for "${tabFileName}":`, ingestErr);
            }
          };

          await runIngestionPass(sanitizedBytes, 'PDF annotation ingestion');

          if (!docTabsRef.current.some((t) => t.id === tabId)) {
            return null;
          }

          // Guard against structural ops that raced ahead on Rust before sanitization finished:
          // pull the latest bytes from Rust and re-run ingestion before committing so we never
          // mount interactive overlays on top of an un-stripped Rust document.
          let syncedAheadFromRust = false;
          for (let rustSyncAttempt = 0; rustSyncAttempt < 2; rustSyncAttempt++) {
            if (!rustDocAheadByTabRef.current.has(tabId)) break;
            const syncedRustBytes = await ensureTabBytesSyncedFromRust(tabId);
            if (!docTabsRef.current.some((t) => t.id === tabId)) {
              return null;
            }
            if (syncedRustBytes && syncedRustBytes.byteLength > 0) {
              syncedAheadFromRust = true;
              sanitizedBytes = syncedRustBytes;
              workingBytes = syncedRustBytes;
              ingestedAnnotations = [];
              ingestedPageTabOrders = undefined;
              ingestedCalculationOrder = undefined;
              await runIngestionPass(
                syncedRustBytes,
                'PDF annotation re-ingestion after Rust structural sync'
              );
              if (!docTabsRef.current.some((t) => t.id === tabId)) {
                return null;
              }
            } else {
              break;
            }
          }

          const hasIngestedAnnots = ingestedAnnotations.length > 0;
          const isSilentTier1 =
            !hasIngestedAnnots &&
            !syncedAheadFromRust &&
            result.tierUsed === 1 &&
            !result.wasRepairedOrUnlocked;

          let sanitizedRev: number | null = null;
          if (!isSilentTier1) {
            delete diskSyncedBytesByTabRef.current[tabId];
            pageRenderCache.invalidateTab(tabId);
            sanitizedRev = pageRenderCache.getTabRevision(tabId);
            clearPageDataHubRevision(tabId, sanitizedRev);
            invalidateDocSnapTargets(tabId);

            // Await PDFium bytes registration BEFORE committing annotations/pdfBytes/revision
            // and BEFORE resolving bgSanitizePromisesRef so no renderer can observe a stale rev-1 doc.
            const pdfiumRegistered = await pageRenderCache.registerPdfiumDocument({
              docKey: tabId,
              revision: sanitizedRev,
              bytes: workingBytes,
              useDiskPath: false,
            });

            if (!docTabsRef.current.some((t) => t.id === tabId)) {
              return null;
            }

            // Atomic Pre-Warmed L1 Swap (eliminates double-render flash with 0 ms fast-open cost):
            // pre-render the currently visible page at its effective scale into L1 before mounting overlays.
            if (
              pdfiumRegistered &&
              tabId === activeDocTabIdRef.current &&
              hasIngestedAnnots
            ) {
              try {
                const visiblePage = Math.max(1, currentPageRef.current || 1);
                const liveTabForDim = docTabsRef.current.find((t) => t.id === tabId);
                const pageDim =
                  pageDimensionsRef.current[visiblePage] ||
                  liveTabForDim?.pageDimensions?.[visiblePage] ||
                  pageDimensionsRef.current[1] ||
                  liveTabForDim?.pageDimensions?.[1];
                if (pageDim && pageDim.width > 0 && pageDim.height > 0) {
                  const isBp = viewModeRef.current === 'blueprint';
                  const defaultBaseMaxDimPx = isBp ? 2048 : 2400;
                  const maxTileDpr = isBp ? 2.0 : 2.5;
                  const dpr = Math.min(
                    maxTileDpr,
                    typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
                  );
                  const effScale =
                    renderScaleRef.current > 0
                      ? renderScaleRef.current
                      : scaleRef.current > 0
                      ? scaleRef.current
                      : 1;
                  const rawRenderScale = effScale * dpr;
                  const maxDim = Math.max(pageDim.width, pageDim.height);
                  const resolvedBaseMaxDimPx = pageRenderCache.resolveSinglePassMaxDimPx(
                    pageDim.width,
                    pageDim.height,
                    rawRenderScale,
                    defaultBaseMaxDimPx
                  );
                  let cappedAtMaxDim = maxDim * rawRenderScale > resolvedBaseMaxDimPx;
                  let safeRenderScale = cappedAtMaxDim
                    ? resolvedBaseMaxDimPx / Math.max(1, maxDim)
                    : rawRenderScale;
                  const estW = Math.max(1, Math.round(pageDim.width * safeRenderScale));
                  const estH = Math.max(1, Math.round(pageDim.height * safeRenderScale));
                  if (estW * estH > 16_777_216) {
                    cappedAtMaxDim = maxDim * rawRenderScale > defaultBaseMaxDimPx;
                    safeRenderScale = cappedAtMaxDim
                      ? defaultBaseMaxDimPx / Math.max(1, maxDim)
                      : rawRenderScale;
                  }
                  const targetW = Math.max(1, Math.round(pageDim.width * safeRenderScale));
                  const targetH = Math.max(1, Math.round(pageDim.height * safeRenderScale));
                  const prewarmedBmp = await renderPageToImageBitmapViaPdfium({
                    docKey: tabId,
                    revision: sanitizedRev,
                    pageIndex: visiblePage - 1,
                    widthPx: targetW,
                    heightPx: targetH,
                    tier: 'fg',
                  });
                  if (
                    docTabsRef.current.some((t) => t.id === tabId) &&
                    pageRenderCache.getTabRevision(tabId) === sanitizedRev
                  ) {
                    pageRenderCache.putL1Bitmap(
                      tabId,
                      sanitizedRev,
                      visiblePage,
                      prewarmedBmp,
                      safeRenderScale,
                      undefined,
                      {
                        cappedAtMaxDim: cappedAtMaxDim || safeRenderScale < rawRenderScale - 0.001,
                        targetActiveScale: effScale,
                      }
                    );
                  } else {
                    try {
                      prewarmedBmp.close();
                    } catch {
                      // ignore
                    }
                  }
                }
              } catch (prewarmErr) {
                console.warn(
                  `[HezPDF] Pre-warm L1 swap skipped for ${tabId} r${sanitizedRev}:`,
                  prewarmErr
                );
              }
            }

            if (!docTabsRef.current.some((t) => t.id === tabId)) {
              return null;
            }
          } else {
            const diskEntry = diskSyncedBytesByTabRef.current[tabId];
            if (diskEntry && diskEntry.bytes === sourceBytes) {
              diskEntry.bytes = workingBytes;
            }
            pageRenderCache.updateTabBytesRefSilently(tabId, workingBytes);
          }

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
          const wasAlreadyDirty =
            syncedAheadFromRust || Boolean(dirtyTabIdsRef.current[tabId]) || hasPendingActiveEdits;
          const nextActiveAnnotations =
            isActiveTab && hasIngestedAnnots
              ? mergeIngestedAnnotations(annotationsRef.current)
              : null;

          const updatedTabs = docTabsRef.current.map((t) => {
            if (t.id !== tabId) return t;
            const nextOrig =
              !syncedAheadFromRust && (!isHezProject || t.originalRawPdfBytes === sourceBytes)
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
              ...(ingestedPageTabOrders
                ? {
                    pageTabOrders: {
                      ...ingestedPageTabOrders,
                      ...(t.pageTabOrders || {}),
                    },
                  }
                : {}),
              ...(ingestedCalculationOrder && !t.calculationOrder?.length
                ? { calculationOrder: ingestedCalculationOrder }
                : {}),
              ...(detectedCustomFormJs ? { hasCustomFormJs: true } : {}),
              ...(detectedXfaForm ? { hasXfaForm: true } : {}),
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
              printMarginSettingsKey:
                existingBaseline?.printMarginSettingsKey ??
                JSON.stringify(
                  updatedTab?.printMarginSettings
                    ? sanitizeDocumentPrintMarginSettings(updatedTab.printMarginSettings)
                    : loadDefaultPrintMarginSettings()
                ),
            };
          }
          void savePersistedTabBinary(
            tabId,
            updatedTab?.originalRawPdfBytes || sanitizedBytes,
            workingBytes
          );

          // Commit annotations, pdfBytes, and pdfDocRevision together in one synchronous React batch
          // so interactive form fields mount in the exact same frame PdfPageCanvas swaps in the pre-warmed rev-2 L1 bitmap.
          if (isActiveTab) {
            pdfBytesRef.current = workingBytes;
            if (sanitizedRev !== null) {
              pdfDocRevisionRef.current = sanitizedRev;
            }
            if (
              !syncedAheadFromRust &&
              (!isHezProject || originalRawPdfBytesRef.current === sourceBytes)
            ) {
              originalRawPdfBytesRef.current = sanitizedBytes;
              setOriginalRawPdfBytes(sanitizedBytes);
            }
            if (hasIngestedAnnots) {
              setAnnotations(nextActiveAnnotations ?? mergeIngestedAnnotations(annotationsRef.current));
              setPdfBytes(workingBytes);
              if (sanitizedRev !== null) {
                setPdfDocRevision(sanitizedRev);
              }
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
              if (sanitizedRev !== null) {
                setPdfDocRevision(sanitizedRev);
              }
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
    [ensureTabBytesSyncedFromRust, requestPdfPassword, setAnnotations, showToast]
  );
  startBackgroundSanitizationForTabRef.current = startBackgroundSanitizationForTab;

  // Classify every page individually so mixed PDFs (e.g. vector cover pages + scanned pages),
  // 1-bit CCITT/JBIG2 scans, large-format sheets, vector overlays, existing OCR layers, and
  // interactive/markup annotations are each handled safely on a per-page basis.
  const assessPdfScanStatus = useCallback(
    async (
      bytes: Uint8Array,
      tabContext?: {
        tabId: string;
        revision: number;
        numPages?: number;
        isBlueprintMode?: boolean;
        annotatedPages?: Set<number>;
      }
    ): Promise<{
      numPages: number;
      cleanableScanPages: number[];
      rotateOnlyScanPages: number[];
      monochrome1BitPages: number[];
      ocrTargetPages: number[];
      scanDpiByPage: Record<number, number>;
    }> => {
      // Auto-only blueprint guard (never blocks manual Fix Scan).
      if (tabContext?.isBlueprintMode) {
        return {
          numPages: tabContext.numPages ?? 0,
          cleanableScanPages: [],
          rotateOnlyScanPages: [],
          monochrome1BitPages: [],
          ocrTargetPages: [],
          scanDpiByPage: {},
        };
      }

      const desktop = getDesktopBridge();
      if (
        tabContext?.tabId &&
        desktop?.inspectPrintScanPages &&
        isDesktopPdfiumActiveForDoc(tabContext.tabId, tabContext.revision)
      ) {
        try {
          const activeRev = pageRenderCache.getPdfiumDocRevision(
            tabContext.tabId,
            tabContext.revision
          );
          await pageRenderCache.waitForPdfiumDocRegistered(tabContext.tabId, activeRev);
          const pageClasses = await desktop.inspectPrintScanPages({
            docKey: tabContext.tabId,
            revision: activeRev,
          });
          if (Array.isArray(pageClasses)) {
            const cleanableScanPages: number[] = [];
            const rotateOnlyScanPages: number[] = [];
            const monochrome1BitPages: number[] = [];
            const ocrTargetPages: number[] = [];
            const scanDpiByPage: Record<number, number> = {};
            const annotatedPages = tabContext.annotatedPages;

            for (const page of pageClasses) {
              const pNum = page.pageNumber;
              if (!Number.isInteger(pNum) || pNum < 1) continue;
              // Skip pure vector pages completely (neither deskew/clean nor OCR).
              if (page.kind === 'vector') continue;
              // Auto-only large-format/blueprint guard.
              if (page.isLargeFormat) continue;
              // Skip digital/hybrid pages using the same thresholds as the Web/PDF.js fallback path.
              const hasDetailedCounts =
                typeof page.visibleTextChars === 'number' ||
                typeof page.vectorPaintOps === 'number';
              const isDigitalOrHybridPage = hasDetailedCounts
                ? (page.visibleTextChars ?? 0) >= 40 || (page.vectorPaintOps ?? 0) >= 250
                : Boolean(page.hasVisibleVectorOverlay);
              if (isDigitalOrHybridPage) {
                continue;
              }

              if (
                typeof page.maxScanDpi === 'number' &&
                Number.isFinite(page.maxScanDpi) &&
                page.maxScanDpi > 0
              ) {
                scanDpiByPage[pNum] = page.maxScanDpi;
              }

              const hasOcr = Boolean(page.hasInvisibleOcrText);
              const hasHezAnnots = Boolean(annotatedPages?.has(pNum));
              const isUnprotectedForDeskew =
                !page.hasVisibleVectorOverlay &&
                !hasOcr &&
                !page.hasInteractiveAnnots &&
                !hasHezAnnots;

              if (page.kind === 'monochrome1bit') {
                if (isUnprotectedForDeskew) {
                  // Clean 1-bit scans get coarse rotate + native 1-bit /FlateDecode deskew at 0.08°
                  // without color cleanup or RGB JPEG re-encoding.
                  cleanableScanPages.push(pNum);
                  monochrome1BitPages.push(pNum);
                } else {
                  // Protected 1-bit scans (OCR/overlays/annotations) stay lossless /Rotate only.
                  rotateOnlyScanPages.push(pNum);
                }
                if (!hasOcr) {
                  ocrTargetPages.push(pNum);
                }
                continue;
              }

              if (page.kind === 'cleanableScan') {
                if (isUnprotectedForDeskew) {
                  cleanableScanPages.push(pNum);
                } else {
                  // Lossless /Rotate never rasterizes or destroys OCR text, links, widgets, or vector markups.
                  rotateOnlyScanPages.push(pNum);
                }
                if (!hasOcr) {
                  ocrTargetPages.push(pNum);
                }
              }
            }

            const dedupCleanable = Array.from(new Set(cleanableScanPages)).sort((a, b) => a - b);
            const dedupRotateOnly = Array.from(new Set(rotateOnlyScanPages)).sort((a, b) => a - b);
            const dedupMonochrome1Bit = Array.from(new Set(monochrome1BitPages)).sort(
              (a, b) => a - b
            );
            const dedupOcrTargets = Array.from(new Set(ocrTargetPages)).sort((a, b) => a - b);

            return {
              numPages: Math.max(tabContext.numPages ?? 0, pageClasses.length),
              cleanableScanPages: dedupCleanable,
              rotateOnlyScanPages: dedupRotateOnly,
              monochrome1BitPages: dedupMonochrome1Bit,
              ocrTargetPages: dedupOcrTargets,
              scanDpiByPage,
            };
          }
        } catch {
          // Fall back to PDF.js assessment if desktop RPC fails
        }
      }

      if (!bytes || bytes.byteLength === 0) {
        return {
          numPages: tabContext?.numPages ?? 0,
          cleanableScanPages: [],
          rotateOnlyScanPages: [],
          monochrome1BitPages: [],
          ocrTargetPages: [],
          scanDpiByPage: {},
        };
      }

      const task = createPdfJsLoadingTask(bytes);
      try {
        const doc = await task.promise;
        const totalPages = doc.numPages;
        if (totalPages <= 0) {
          return {
            numPages: 0,
            cleanableScanPages: [],
            rotateOnlyScanPages: [],
            monochrome1BitPages: [],
            ocrTargetPages: [],
            scanDpiByPage: {},
          };
        }

        const { OPS } = pdfjsLib;
        // Guard destructive raster replacement whenever a page has Link, Widget, or markup annotations.
        const nonBlockingAnnotSubtypes = new Set(['Popup', 'PrinterMark', 'TrapNet']);
        const cleanableScanPages: number[] = [];
        const rotateOnlyScanPages: number[] = [];
        const ocrTargetPages: number[] = [];
        const annotatedPages = tabContext?.annotatedPages;

        for (let p = 1; p <= totalPages; p++) {
          const page = await doc.getPage(p);
          try {
            const vp = page.getViewport({ scale: 1 });
            const maxSidePt = Math.max(vp.width, vp.height);
            const minSidePt = Math.min(vp.width, vp.height);
            if (maxSidePt > 17.5 * 72 || minSidePt > 11.5 * 72) {
              continue;
            }

            const [tc, opList, pageAnnots] = await Promise.all([
              page.getTextContent(),
              page.getOperatorList(),
              page.getAnnotations(),
            ]);

            let chars = 0;
            for (const item of tc.items) {
              if ('str' in item && typeof item.str === 'string') {
                chars += item.str.replace(/\s+/g, '').length;
              }
            }

            let hasImageOp = false;
            let vectorOpCount = 0;
            let visibleCharsFromOps = 0;
            let invisibleOcrChars = 0;
            const renderingModeStack: number[] = [];
            let currentRenderingMode = 0;
            const fnArray = opList.fnArray;
            const argsArray = Array.isArray(opList.argsArray) ? opList.argsArray : [];
            for (let i = 0; i < fnArray.length; i++) {
              const fn = fnArray[i];
              if (fn === OPS.save) {
                renderingModeStack.push(currentRenderingMode);
              } else if (fn === OPS.restore) {
                currentRenderingMode = renderingModeStack.pop() ?? 0;
              } else if (fn === OPS.setTextRenderingMode) {
                const args = argsArray[i];
                if (Array.isArray(args) && args.length > 0) {
                  const modeVal = Number(args[0]);
                  if (Number.isFinite(modeVal)) {
                    currentRenderingMode = modeVal;
                  }
                }
              } else if (
                fn === OPS.showText ||
                fn === OPS.showSpacedText ||
                fn === OPS.nextLineShowText ||
                fn === OPS.nextLineSetSpacingShowText
              ) {
                const args = argsArray[i];
                const glyphs =
                  fn === OPS.nextLineSetSpacingShowText && Array.isArray(args) && args.length >= 3
                    ? args[2]
                    : Array.isArray(args)
                    ? args[0]
                    : undefined;
                let opCharCount = 0;
                if (typeof glyphs === 'string') {
                  opCharCount = glyphs.replace(/\s+/g, '').length;
                } else if (Array.isArray(glyphs)) {
                  for (let gIdx = 0; gIdx < glyphs.length; gIdx++) {
                    const g = glyphs[gIdx];
                    if (!g) continue;
                    if (typeof g === 'string') {
                      opCharCount += g.replace(/\s+/g, '').length;
                    } else if (
                      typeof g === 'object' &&
                      'unicode' in g &&
                      typeof (g as { unicode?: unknown }).unicode === 'string'
                    ) {
                      opCharCount += (g as { unicode: string }).unicode.replace(/\s+/g, '').length;
                    }
                  }
                }
                if (currentRenderingMode === 3) {
                  invisibleOcrChars += opCharCount;
                } else {
                  visibleCharsFromOps += opCharCount;
                }
              } else if (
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

            const hasInvisibleOcrText = invisibleOcrChars > 0;
            const effectiveVisibleChars = hasInvisibleOcrText ? visibleCharsFromOps : chars;
            const isVerifiedScanPage =
              effectiveVisibleChars < 40 && hasImageOp && vectorOpCount < 250;
            if (!isVerifiedScanPage) {
              continue;
            }

            const hasBlockingPdfAnnot = Array.isArray(pageAnnots)
              ? pageAnnots.some(
                  (annot) =>
                    typeof annot?.subtype === 'string' &&
                    annot.subtype.length > 0 &&
                    !nonBlockingAnnotSubtypes.has(annot.subtype)
                )
              : false;
            const hasHezAnnots = Boolean(annotatedPages?.has(p));

            if (!hasBlockingPdfAnnot && !hasHezAnnots && !hasInvisibleOcrText) {
              cleanableScanPages.push(p);
            } else {
              rotateOnlyScanPages.push(p);
            }
            if (!hasInvisibleOcrText) {
              ocrTargetPages.push(p);
            }
          } finally {
            try {
              page.cleanup();
            } catch {
              // ignore
            }
          }
        }

        return {
          numPages: totalPages,
          cleanableScanPages: Array.from(new Set(cleanableScanPages)).sort((a, b) => a - b),
          rotateOnlyScanPages: Array.from(new Set(rotateOnlyScanPages)).sort((a, b) => a - b),
          monochrome1BitPages: [],
          ocrTargetPages: Array.from(new Set(ocrTargetPages)).sort((a, b) => a - b),
          scanDpiByPage: {},
        };
      } finally {
        try {
          void task.destroy();
        } catch {
          // ignore
        }
      }
    },
    []
  );

  // Automatic hands-off scan pipeline for newly opened scanned/low-text PDFs:
  // 1) Per-page scan classification -> 2) Unified coarse orientation (+ deskew/clean on cleanableScanPages,
  //    lossless /Rotate only on rotateOnlyScanPages) -> 3) Fast OCR on ocrTargetPages (<=limit auto, >limit prompt)
  const runAutoScanFixPipeline = async (tab: PdfDocumentTab) => {
    const hasDeferredDisk = Boolean(
      !tab.pdfBytes && tab.filePath?.trim() && (tab.numPages ?? 0) > 0 && pageRenderCache.isPdfiumAvailable()
    );
    if ((!tab.pdfBytes && !hasDeferredDisk) || tab.hasEmbeddedHez) return;
    if (tab.ocrBlocks.length > 0 || Object.keys(tab.ocrPageMeta || {}).length > 0) return;
    if (autoScanTriggeredTabsRef.current.has(tab.id)) return;
    autoScanTriggeredTabsRef.current.add(tab.id);
    setAutoScanRunningByTab((prev) => ({ ...prev, [tab.id]: true }));

    try {
      const initialIsBlueprintMode =
        tab.viewMode === 'blueprint' ||
        (activeDocTabIdRef.current === tab.id && viewModeRef.current === 'blueprint');
      const initialAnnotatedPages = new Set<number>(
        (tab.annotations || []).map((a) => a.pageNumber)
      );
      const assessment = await assessPdfScanStatus(tab.pdfBytes ?? new Uint8Array(0), {
        tabId: tab.id,
        revision: pageRenderCache.getTabRevision(tab.id),
        numPages: tab.numPages,
        isBlueprintMode: initialIsBlueprintMode,
        annotatedPages: initialAnnotatedPages,
      });
      if (
        assessment.cleanableScanPages.length === 0 &&
        assessment.rotateOnlyScanPages.length === 0 &&
        assessment.ocrTargetPages.length === 0
      ) {
        return;
      }
      if (!docTabsRef.current.some((t) => t.id === tab.id)) {
        return;
      }

      // If background sanitization is still running (or tab is deferred disk-backed), hydrate/sanitize lazily ONLY because scan pages were detected
      const pendingSanitize = bgSanitizePromisesRef.current[tab.id];
      const sanitizedBytes = pendingSanitize
        ? await pendingSanitize
        : await awaitTabSanitizationIfPending(tab.id, 'auto-fixing scan');
      if (!docTabsRef.current.some((t) => t.id === tab.id)) {
        return;
      }
      const latestTab = docTabsRef.current.find((t) => t.id === tab.id) || tab;
      const latestIsBlueprintMode =
        latestTab.viewMode === 'blueprint' ||
        (activeDocTabIdRef.current === tab.id && viewModeRef.current === 'blueprint');
      if (latestIsBlueprintMode) {
        return;
      }

      const latestAnnotatedPages = new Set<number>(
        (latestTab.annotations || []).map((a) => a.pageNumber)
      );
      const cleanableScanPages: number[] = [];
      const newlyAnnotatedCleanablePages: number[] = [];
      for (const p of assessment.cleanableScanPages) {
        if (latestAnnotatedPages.has(p)) {
          newlyAnnotatedCleanablePages.push(p);
        } else {
          cleanableScanPages.push(p);
        }
      }
      const rotateOnlyScanPages = Array.from(
        new Set([...assessment.rotateOnlyScanPages, ...newlyAnnotatedCleanablePages])
      ).sort((a, b) => a - b);
      const monochrome1BitPages = assessment.monochrome1BitPages.filter(
        (p) => !latestAnnotatedPages.has(p)
      );
      const autoFixPages = Array.from(
        new Set([...cleanableScanPages, ...rotateOnlyScanPages])
      ).sort((a, b) => a - b);
      const ocrTargetPages = assessment.ocrTargetPages;
      if (autoFixPages.length === 0 && ocrTargetPages.length === 0) {
        return;
      }

      const workingInitialBytes = sanitizedBytes || latestTab.pdfBytes || tab.pdfBytes;
      if (!workingInitialBytes) return;

      let postDeskewBytes = workingInitialBytes;
      let autoScanModifiedPages = false;
      if (autoFixPages.length > 0) {
        const res = await estimateAndStraightenPages(autoFixPages, {
          detectCoarseFirst: true,
          colorMode: 'auto-clean',
          scanDpiByPage: assessment.scanDpiByPage,
          rotateOnlyPages: rotateOnlyScanPages,
          monochrome1BitPages,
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
        postDeskewBytes = res.workingBytes;
        autoScanModifiedPages =
          res.straightenedCount > 0 || res.coarseRotatedCount > 0 || res.colorCleanedCount > 0;
      }

      if (ocrTargetPages.length === 0) {
        return;
      }

      const desktop = getDesktopBridge();
      const isWindowsDesktopOcr = Boolean(
        desktop?.ocrRgbaNative ||
          (desktop?.isDesktop && (!desktop.platform || desktop.platform === 'windows'))
      );
      const autoOcrPageLimit = isWindowsDesktopOcr ? 100 : 5;

      if (ocrTargetPages.length <= autoOcrPageLimit) {
        void startBackgroundOcrJob(tab.id, ocrTargetPages, 'fast', postDeskewBytes, {
          fromAutoScan: autoScanModifiedPages,
        });
      } else if (activeDocTabIdRef.current === tab.id) {
        setOcrOptionsDefaultSpeedMode('fast');
        setOcrOptionsModalOpen(true);
      } else {
        showToast(
          `Fixed orientation & skew on ${ocrTargetPages.length}-page scan. Open Fix Scan to run OCR.`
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

  // Lightweight digital (non-scan) PDF auto-rotation based on PDF.js / PDFium text transform matrices.
  // Skips blueprint mode and any large-format page (> 17" on either side).
  const LARGE_FORMAT_MAX_SIDE_PT = 17 * 72; // 1224 pt

  const detectDigitalPageRotationDeltaFromHubData = (
    hubData: NonNullable<Awaited<ReturnType<typeof fetchPageUniversalDataViaDesktop>>>
  ): 0 | 90 | 180 | 270 => {
    if (hubData.width > LARGE_FORMAT_MAX_SIDE_PT || hubData.height > LARGE_FORMAT_MAX_SIDE_PT) {
      return 0;
    }
    let totalChars = 0;
    const bucketChars: Record<0 | 90 | 180 | 270, number> = {
      0: 0,
      90: 0,
      180: 0,
      270: 0,
    };
    for (const item of hubData.textItems) {
      if (typeof item.str !== 'string') continue;
      const charCount = item.str.replace(/\s+/g, '').length;
      if (charCount === 0) continue;
      totalChars += charCount;
      const angleDeg = item.angleDeg || 0;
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
    if (bucketChars[90] / totalChars >= 0.85) return 270;
    if (bucketChars[180] / totalChars >= 0.85) return 180;
    if (bucketChars[270] / totalChars >= 0.85) return 90;
    return 0;
  };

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

    // Wait for any in-flight background sanitization (or lazily hydrate deferred disk-backed tab)
    // before we rotate, keeping the tab dirty to prompt saving the upright result.
    const pendingSanitize = bgSanitizePromisesRef.current[tabId];
    if (pendingSanitize) {
      await pendingSanitize;
    } else if (
      Boolean(deferredDiskHydrationByTabRef.current[tabId]) ||
      deferredNeedsSanitizeByTabRef.current.has(tabId)
    ) {
      await ensureTabBytesSyncedFromRust(tabId, {
        sanitizeIfDeferred: true,
        actionLabel: 'auto-rotating pages',
      });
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

      let reloadedDoc: PDFDocumentProxy | null = null;
      if (pageRenderCache.isPdfiumAvailable()) {
        releaseLazyPdfJsDocForTab(tabId, { destroyInCache: true });
      } else {
        reloadedDoc = await pageRenderCache.getOrLoadTabPdfDoc(tabId, nextBytes);
      }
      await pageRenderCache.applyStructuralCacheTransform(
        tabId,
        { kind: 'rotate', pages: rotatedPages },
        'forward'
      );
      const nextRev = pageRenderCache.getTabRevision(tabId);
      clearPageDataHubRevision(tabId, nextRev);
      invalidateDocSnapTargets(tabId);
      if (pageRenderCache.isPdfiumAvailable()) {
        await pageRenderCache.registerPdfiumDocument({
          docKey: tabId,
          revision: nextRev,
          filePath: null,
          bytes: nextBytes,
          useDiskPath: false,
        });
      }
      const freshDims = await readFreshPageDimensionsFromDoc(reloadedDoc, rotatedPages, nextBytes);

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
    const hasDeferredDisk = Boolean(
      initialTab &&
        !initialTab.pdfBytes &&
        initialTab.filePath?.trim() &&
        (initialTab.numPages ?? 0) > 0
    );
    if (!initialTab || initialTab.hasEmbeddedHez || (!initialTab.pdfBytes && !hasDeferredDisk)) {
      return;
    }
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
      const initialRev = pageRenderCache.getTabRevision(tabId);
      if (isDesktopPdfiumActiveForDoc(tabId, initialRev) && getDesktopBridge()?.extractPageText) {
        let totalPages = initialTab.numPages ?? 0;
        if (totalPages <= 0 && initialTab.pdfBytes) {
          try {
            const inspected = await inspectPdfPageCountAndDimensionsFromBytes(initialTab.pdfBytes);
            totalPages = inspected.numPages;
          } catch {
            totalPages = 0;
          }
        }
        if (totalPages <= 0) return;

        try {
          const activeRev1 = pageRenderCache.getPdfiumDocRevision(tabId, initialRev);
          await pageRenderCache.waitForPdfiumDocRegistered(tabId, activeRev1);
          const hub1 = await fetchPageUniversalDataViaDesktop(tabId, activeRev1, 1);
          if (hub1) {
            const delta1 = detectDigitalPageRotationDeltaFromHubData(hub1);
            if (delta1 !== 0 && docTabsRef.current.some((t) => t.id === tabId)) {
              await applyDigitalAutoRotationsForTab(tabId, { 1: delta1 });
            }
          }
        } catch (err) {
          console.warn('Digital auto-rotate Page 1 check skipped (desktop):', err);
        }

        if (totalPages <= 1) return;

        await yieldToBrowser();
        if (!docTabsRef.current.some((t) => t.id === tabId)) return;
        if (isTabBlueprintForDigitalAutoRotate(tabId)) return;

        const bgDeltas: Record<number, 90 | 180 | 270> = {};
        for (let pNum = 2; pNum <= totalPages; pNum++) {
          if (!docTabsRef.current.some((t) => t.id === tabId)) return;
          if (isTabBlueprintForDigitalAutoRotate(tabId)) return;
          if (deskewJobsByTabRef.current[tabId]) return;
          try {
            const curRev = pageRenderCache.getPdfiumDocRevision(
              tabId,
              pageRenderCache.getTabRevision(tabId)
            );
            const hubPage = await fetchPageUniversalDataViaDesktop(tabId, curRev, pNum);
            if (hubPage) {
              const delta = detectDigitalPageRotationDeltaFromHubData(hubPage);
              if (delta !== 0) {
                bgDeltas[pNum] = delta;
              }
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
        return;
      }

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
      tabStateJson?: string | null;
      insertAtTabIndex?: number | null;
      allowDuplicatePath?: boolean;
      isReadOnly?: boolean;
      isDuplicateReadOnlyClone?: boolean;
      initialViewMode?: 'default' | 'blueprint';
      initialJumpTarget?: { pageNumber: number; targetYNorm?: number } | null;
    }>,
    options?: { sourceKind?: 'os' | 'drag-drop' | 'import'; forceCurrentWindow?: boolean }
  ) => {
    if (incomingSources.length === 0) {
      showToast('Please select valid PDF file(s).');
      return;
    }

    const sourceKind = options?.sourceKind;
    const hasExplicitTabIndex = incomingSources.some(
      (s) => typeof s.insertAtTabIndex === 'number' && Number.isFinite(s.insertAtTabIndex)
    );
    const forceCurrentWindow = Boolean(options?.forceCurrentWindow || hasExplicitTabIndex);
    const currentGeneralSettings = generalSettingsRef.current;
    const hasOpenPdfInWindow = docTabsRef.current.some(
      (t) => isTabDocumentBacked(t) || Boolean(t.isLoading)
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
                tabStateJson: src.tabStateJson ?? null,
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
    const detachedHydratedTabIds = new Set<string>();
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

      // Deduplicate incoming desktop file opens by exact filePath so OS file-open requests focus existing editable tabs
      const seenBatchPaths = new Set<string>();
      const sourcesToOpen: Array<{
        name: string;
        bytes?: Uint8Array;
        readBytes?: () => Promise<Uint8Array>;
        filePath?: string | null;
        tabStateJson?: string | null;
        insertAtTabIndex?: number | null;
        allowDuplicatePath?: boolean;
        isReadOnly?: boolean;
        isDuplicateReadOnlyClone?: boolean;
        initialViewMode?: 'default' | 'blueprint';
        initialJumpTarget?: { pageNumber: number; targetYNorm?: number } | null;
      }> = [];
      for (const src of incomingSources) {
        const normalizedPath = src.filePath?.trim() || null;
        if (normalizedPath && !src.allowDuplicatePath) {
          const normalizedKey = normalizedPath.toLowerCase();
          const existingMatch = snapshottedTabs.find(
            (t) =>
              !t.isReadOnly &&
              !t.isDuplicateReadOnlyClone &&
              t.filePath?.trim().toLowerCase() === normalizedKey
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
      if (prevActive && isTabDocumentBacked(prevActive)) {
        void savePersistedTabState(extractTabStateForStorage(prevActive));
      }
      captureOutgoingActiveTabPreview();

      const defaultDistScale = loadDistanceScale(DEFAULT_DISTANCE_SCALE);
      const defaultMeasureCfg = loadMeasureSettings(DEFAULT_MEASURE_SETTINGS);

      // Immediately create lightweight placeholder loading tabs and switch to the incoming tab BEFORE parsing
      const batchNow = Date.now();
      const pendingEntries = sourcesToOpen.map((source, idx) => {
        const tabId = `doc-${batchNow}-${idx}-${Math.random().toString(36).slice(2, 8)}`;
        batchPlaceholderIds.add(tabId);
        const restoredTabState: DetachedTabStatePayload | null = parseDetachedTabStateJson(
          source.tabStateJson
        );
        if (restoredTabState) {
          detachedHydratedTabIds.add(tabId);
        }
        const restoredScrollLeft =
          typeof restoredTabState?.scrollLeft === 'number' &&
          Number.isFinite(restoredTabState.scrollLeft)
            ? restoredTabState.scrollLeft
            : 0;
        const restoredScrollTop =
          typeof restoredTabState?.scrollTop === 'number' &&
          Number.isFinite(restoredTabState.scrollTop)
            ? restoredTabState.scrollTop
            : 0;
        const restoredQueues = Array.isArray(restoredTabState?.pageQueues)
          ? restoredTabState.pageQueues.length === 0
            ? []
            : sanitizePageQueues(restoredTabState.pageQueues)
          : [];
        const placeholderTab: PdfDocumentTab = {
          id: tabId,
          fileName: source.name,
          filePath: source.filePath ?? null,
          originalRawPdfBytes: null,
          pdfBytes: null,
          annotations: Array.isArray(restoredTabState?.annotations)
            ? restoredTabState.annotations
            : [],
          undoStack: sanitizeUndoStackForHandoff(restoredTabState?.undoStack),
          redoStack: sanitizeUndoStackForHandoff(restoredTabState?.redoStack),
          ocrBlocks: Array.isArray(restoredTabState?.ocrBlocks)
            ? restoredTabState.ocrBlocks
            : [],
          ocrPageMeta: restoredTabState?.ocrPageMeta || {},
          detectedLinesByPage: restoredTabState?.detectedLinesByPage || {},
          pageDimensions: restoredTabState?.pageDimensions || {},
          importedPageGroups: Array.isArray(restoredTabState?.importedPageGroups)
            ? restoredTabState.importedPageGroups
            : [],
          pageQueues: restoredQueues,
          activePageQueueId:
            restoredTabState?.activePageQueueId &&
            restoredQueues.some((q) => q.id === restoredTabState.activePageQueueId)
              ? restoredTabState.activePageQueueId
              : restoredQueues[0]?.id ?? null,
          printHistory: Array.isArray(restoredTabState?.printHistory)
            ? sanitizePrintHistory(restoredTabState.printHistory)
            : [],
          printMarginSettings: restoredTabState?.printMarginSettings
            ? sanitizeDocumentPrintMarginSettings(restoredTabState.printMarginSettings)
            : loadDefaultPrintMarginSettings(),
          ...(Array.isArray(restoredTabState?.flatJoinedParagraphs) &&
          restoredTabState.flatJoinedParagraphs.length > 0
            ? { flatJoinedParagraphs: restoredTabState.flatJoinedParagraphs }
            : {}),
          currentPage:
            typeof restoredTabState?.currentPage === 'number' &&
            Number.isFinite(restoredTabState.currentPage) &&
            restoredTabState.currentPage >= 1
              ? Math.floor(restoredTabState.currentPage)
              : 1,
          scale:
            typeof restoredTabState?.scale === 'number' &&
            Number.isFinite(restoredTabState.scale) &&
            restoredTabState.scale > 0
              ? restoredTabState.scale
              : 1.15,
          fitMode: restoredTabState?.fitMode || 'fit-width',
          zoomMode: restoredTabState?.zoomMode || 'fit-width',
          scrollLeft: restoredScrollLeft,
          scrollTop: restoredScrollTop,
          distanceScale: restoredTabState?.distanceScale || { ...defaultDistScale },
          measureSettings: restoredTabState?.measureSettings || { ...defaultMeasureCfg },
          hasEmbeddedHez: Boolean(restoredTabState?.hasEmbeddedHez),
          hasHezDistanceScale: Boolean(restoredTabState?.hasHezDistanceScale),
          viewMode: source.initialViewMode ?? restoredTabState?.viewMode,
          viewModeUserOverridden: Boolean(
            source.initialViewMode || restoredTabState?.viewModeUserOverridden
          ),
          previousViewMode: restoredTabState?.previousViewMode,
          isReadOnly: Boolean(source.isReadOnly || restoredTabState?.isReadOnly),
          isDuplicateReadOnlyClone: Boolean(
            source.isDuplicateReadOnlyClone || restoredTabState?.isDuplicateReadOnlyClone
          ),
          activeTool: restoredTabState?.activeTool ?? 'hand',
          lockedTool: restoredTabState?.lockedTool ?? null,
          activeTab: restoredTabState?.activeTab ?? 'home',
          lastNonContextualTab: restoredTabState?.lastNonContextualTab ?? 'home',
          isLoading: true,
          createdAt: batchNow + idx,
          updatedAt: batchNow + idx,
        };
        if (restoredTabState) {
          tabScrollMapRef.current[tabId] = {
            left: restoredScrollLeft,
            top: restoredScrollTop,
          };
          if (restoredTabState.isDirty === true) {
            cleanBaselineByTabRef.current[tabId] = {
              pdfBytes: null,
              annotations: [],
              ocrBlocks: [],
              pageQueuesKey: '__detached_dirty__',
              printMarginSettingsKey: '__detached_dirty__',
            };
            dirtyTabIdsRef.current = { ...dirtyTabIdsRef.current, [tabId]: true };
            setDirtyTabIds((prev) => (prev[tabId] ? prev : { ...prev, [tabId]: true }));
          }
        }
        return { source, tabId, placeholderTab, restoredTabState };
      });

      const activeIdx = snapshottedTabs.findIndex((t) => t.id === activeDocTabIdRef.current);
      const activeIsEmpty =
        activeIdx !== -1 &&
        !isTabDocumentBacked(snapshottedTabs[activeIdx]) &&
        !snapshottedTabs[activeIdx].isLoading;
      if (activeIsEmpty) {
        delete tabScrollMapRef.current[snapshottedTabs[activeIdx].id];
      }
      const placeholderTabs = pendingEntries.map((entry) => entry.placeholderTab);
      const explicitInsertIdx = pendingEntries.find(
        (entry) =>
          typeof entry.source.insertAtTabIndex === 'number' &&
          Number.isFinite(entry.source.insertAtTabIndex)
      )?.source.insertAtTabIndex;
      let tabsWithPlaceholders: PdfDocumentTab[];
      if (activeIsEmpty) {
        tabsWithPlaceholders = [
          ...snapshottedTabs.slice(0, activeIdx),
          ...placeholderTabs,
          ...snapshottedTabs.slice(activeIdx + 1),
        ];
      } else if (typeof explicitInsertIdx === 'number' && Number.isFinite(explicitInsertIdx)) {
        const clampedIdx = Math.max(0, Math.min(Math.floor(explicitInsertIdx), snapshottedTabs.length));
        tabsWithPlaceholders = [
          ...snapshottedTabs.slice(0, clampedIdx),
          ...placeholderTabs,
          ...snapshottedTabs.slice(clampedIdx),
        ];
      } else {
        tabsWithPlaceholders = [...snapshottedTabs, ...placeholderTabs];
      }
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
        const { source, tabId, restoredTabState } = pendingEntries[entryIdx];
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
              const mergedFastDims =
                restoredTabState?.pageDimensions &&
                Object.keys(restoredTabState.pageDimensions).length > 0
                  ? mergePageDimensionsWithTolerance(fastDims, restoredTabState.pageDimensions)
                  : fastDims;
              const page1Dim: PageDimension = mergedFastDims[1] || fallbackPage1Dim;
              const isFastBlueprint =
                restoredTabState?.viewMode === 'blueprint' ||
                hasBlueprintPageDimensions(mergedFastDims);
              const nowFast = Date.now();
              const initialFastGroups =
                restoredTabState?.importedPageGroups &&
                restoredTabState.importedPageGroups.length > 0
                  ? normalizeImportedPageGroups(
                      restoredTabState.importedPageGroups,
                      fast.pageCount,
                      source.name,
                      nowFast
                    )
                  : [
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
              const computedFastScale =
                fastVpWidth > 0
                  ? Number(
                      Math.max(
                        0.05,
                        Math.min(32.0, Math.max(240, fastVpWidth - 20) / Math.max(1, page1Dim.width))
                      ).toFixed(3)
                    )
                  : 1.15;
              const initialFastScale =
                typeof restoredTabState?.scale === 'number' &&
                Number.isFinite(restoredTabState.scale) &&
                restoredTabState.scale > 0
                  ? restoredTabState.scale
                  : computedFastScale;
              const initialFastAnnotations: PdfAnnotation[] = Array.isArray(
                restoredTabState?.annotations
              )
                ? restoredTabState.annotations
                : [];
              const initialFastUndoStack = sanitizeUndoStackForHandoff(
                restoredTabState?.undoStack
              );
              const initialFastRedoStack = sanitizeUndoStackForHandoff(
                restoredTabState?.redoStack
              );
              const initialFastOcrBlocks: OcrResultBlock[] = Array.isArray(
                restoredTabState?.ocrBlocks
              )
                ? restoredTabState.ocrBlocks
                : [];
              const initialFastPageQueues: PageQueue[] = Array.isArray(
                restoredTabState?.pageQueues
              )
                ? restoredTabState.pageQueues.length === 0
                  ? []
                  : sanitizePageQueues(restoredTabState.pageQueues, fast.pageCount)
                : [];
              const initialFastActiveQueueId =
                restoredTabState?.activePageQueueId &&
                initialFastPageQueues.some((q) => q.id === restoredTabState.activePageQueueId)
                  ? restoredTabState.activePageQueueId
                  : initialFastPageQueues[0]?.id ?? null;
              const initialFastPrintHistory = Array.isArray(restoredTabState?.printHistory)
                ? sanitizePrintHistory(restoredTabState.printHistory)
                : [];
              const initialFastPrintMargins = restoredTabState?.printMarginSettings
                ? sanitizeDocumentPrintMarginSettings(restoredTabState.printMarginSettings)
                : loadDefaultPrintMarginSettings();
              const initialFastCurrentPage =
                source.initialJumpTarget && Number.isFinite(source.initialJumpTarget.pageNumber)
                  ? Math.max(
                      1,
                      Math.min(fast.pageCount, Math.floor(source.initialJumpTarget.pageNumber))
                    )
                  : typeof restoredTabState?.currentPage === 'number' &&
                    Number.isFinite(restoredTabState.currentPage)
                  ? Math.max(1, Math.min(fast.pageCount, Math.floor(restoredTabState.currentPage)))
                  : 1;
              const initialFastScrollLeft =
                typeof restoredTabState?.scrollLeft === 'number' &&
                Number.isFinite(restoredTabState.scrollLeft)
                  ? restoredTabState.scrollLeft
                  : 0;
              const initialFastScrollTop =
                typeof restoredTabState?.scrollTop === 'number' &&
                Number.isFinite(restoredTabState.scrollTop)
                  ? restoredTabState.scrollTop
                  : 0;
              const resolvedFastReadOnly = Boolean(
                source.isReadOnly || restoredTabState?.isReadOnly
              );
              const resolvedFastDuplicateClone = Boolean(
                source.isDuplicateReadOnlyClone || restoredTabState?.isDuplicateReadOnlyClone
              );
              const fastTab: PdfDocumentTab = {
                id: tabId,
                fileName: source.name,
                filePath: source.filePath ?? null,
                originalRawPdfBytes: null,
                pdfBytes: null,
                numPages: fast.pageCount,
                annotations: initialFastAnnotations,
                undoStack: initialFastUndoStack,
                redoStack: initialFastRedoStack,
                ocrBlocks: initialFastOcrBlocks,
                ocrPageMeta: restoredTabState?.ocrPageMeta || {},
                detectedLinesByPage: restoredTabState?.detectedLinesByPage || {},
                pageDimensions: mergedFastDims,
                importedPageGroups: initialFastGroups,
                pageQueues: initialFastPageQueues,
                activePageQueueId: initialFastActiveQueueId,
                printHistory: initialFastPrintHistory,
                printMarginSettings: initialFastPrintMargins,
                ...(Array.isArray(restoredTabState?.flatJoinedParagraphs) &&
                restoredTabState.flatJoinedParagraphs.length > 0
                  ? { flatJoinedParagraphs: restoredTabState.flatJoinedParagraphs }
                  : {}),
                currentPage: initialFastCurrentPage,
                scale: initialFastScale,
                fitMode: restoredTabState?.fitMode || 'fit-width',
                zoomMode: restoredTabState?.zoomMode || 'fit-width',
                scrollLeft: initialFastScrollLeft,
                scrollTop: initialFastScrollTop,
                distanceScale:
                  restoredTabState?.distanceScale ||
                  (isFastBlueprint
                    ? loadBlueprintDistanceScale(DEFAULT_BLUEPRINT_DISTANCE_SCALE)
                    : { ...defaultDistScale }),
                measureSettings:
                  restoredTabState?.measureSettings ||
                  (isFastBlueprint
                    ? loadBlueprintMeasureSettings(DEFAULT_MEASURE_SETTINGS)
                    : { ...defaultMeasureCfg }),
                hasEmbeddedHez:
                  restoredTabState?.hasEmbeddedHez !== undefined
                    ? Boolean(restoredTabState.hasEmbeddedHez)
                    : fast.hasHezProject,
                hasHezDistanceScale:
                  restoredTabState?.hasHezDistanceScale !== undefined
                    ? Boolean(restoredTabState.hasHezDistanceScale)
                    : false,
                viewMode:
                  source.initialViewMode !== undefined
                    ? source.initialViewMode
                    : restoredTabState?.viewMode !== undefined
                    ? restoredTabState.viewMode
                    : isFastBlueprint
                    ? 'blueprint'
                    : undefined,
                viewModeUserOverridden: Boolean(
                  source.initialViewMode || restoredTabState?.viewModeUserOverridden
                ),
                previousViewMode: restoredTabState?.previousViewMode,
                isReadOnly: resolvedFastReadOnly,
                isDuplicateReadOnlyClone: resolvedFastDuplicateClone,
                activeTool: restoredTabState?.activeTool ?? 'hand',
                lockedTool: restoredTabState?.lockedTool ?? null,
                activeTab: restoredTabState?.activeTab ?? 'home',
                lastNonContextualTab: restoredTabState?.lastNonContextualTab ?? 'home',
                isLoading: false,
                createdAt: nowFast,
                updatedAt: nowFast,
              };

              tabScrollMapRef.current[tabId] = {
                left: initialFastScrollLeft,
                top: initialFastScrollTop,
              };
              if (source.filePath) {
                persistTabFilePath(tabId, source.filePath);
              }
              if (restoredTabState?.isDirty === true && !resolvedFastReadOnly) {
                cleanBaselineByTabRef.current[tabId] = {
                  pdfBytes: null,
                  annotations: [],
                  ocrBlocks: [],
                  pageQueuesKey: '__detached_dirty__',
                  printMarginSettingsKey: '__detached_dirty__',
                };
                dirtyTabIdsRef.current = { ...dirtyTabIdsRef.current, [tabId]: true };
                setDirtyTabIds((prev) => (prev[tabId] ? prev : { ...prev, [tabId]: true }));
              } else {
                markTabClean(tabId, {
                  pdfBytes: null,
                  annotations: initialFastAnnotations,
                  ocrBlocks: initialFastOcrBlocks,
                  pageQueues: initialFastPageQueues,
                  printMarginSettings: initialFastPrintMargins,
                });
              }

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
              if (source.initialJumpTarget) {
                pendingReadOnlyJumpRef.current = {
                  tabId,
                  targetPage: initialFastCurrentPage,
                  targetYNorm: source.initialJumpTarget.targetYNorm,
                };
              }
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
                        const hasDetachedState = Boolean(restoredTabState);
                        const userEditedBeforeStage1 = hasDetachedState
                          ? Boolean(restoredTabState?.isDirty || dirtyTabIdsRef.current[tabId])
                          : Boolean(
                              dirtyTabIdsRef.current[tabId] ||
                                liveAnnotsStage1.length > 0 ||
                                liveOcrStage1.length > 0 ||
                                liveQueuesStage1.length > 0
                            );

                        const stage1Annotations: PdfAnnotation[] = hasDetachedState
                          ? liveAnnotsStage1
                          : hydratedFastHez.annotations.length > 0
                          ? liveAnnotsStage1.length > 0
                            ? [
                                ...hydratedFastHez.annotations,
                                ...liveAnnotsStage1.filter(
                                  (a) => !hydratedFastHez.annotations.some((la) => la.id === a.id)
                                ),
                              ]
                            : hydratedFastHez.annotations
                          : liveAnnotsStage1;
                        const stage1OcrBlocks: OcrResultBlock[] = hasDetachedState
                          ? liveOcrStage1
                          : hydratedFastHez.ocrBlocks.length > 0
                          ? hydratedFastHez.ocrBlocks
                          : liveOcrStage1;
                        const stage1OcrPageMeta = hasDetachedState
                          ? existingTabStage1.ocrPageMeta || {}
                          : hydratedFastHez.ocrPageMeta &&
                            Object.keys(hydratedFastHez.ocrPageMeta).length > 0
                          ? hydratedFastHez.ocrPageMeta
                          : existingTabStage1.ocrPageMeta || {};
                        const stage1DetectedLines = hasDetachedState
                          ? existingTabStage1.detectedLinesByPage || {}
                          : hydratedFastHez.detectedLinesByPage &&
                            Object.keys(hydratedFastHez.detectedLinesByPage).length > 0
                          ? hydratedFastHez.detectedLinesByPage
                          : existingTabStage1.detectedLinesByPage || {};
                        const stage1PageDimensions = hasDetachedState
                          ? existingTabStage1.pageDimensions
                          : mergePageDimensionsWithTolerance(
                              existingTabStage1.pageDimensions,
                              uModFast?.pageDimensions
                            );
                        const stage1Groups =
                          !hasDetachedState &&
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
                        const stage1Queues: PageQueue[] = hasDetachedState
                          ? liveQueuesStage1
                          : hydratedFastHez.pageQueues && hydratedFastHez.pageQueues.length > 0
                          ? sanitizePageQueues(hydratedFastHez.pageQueues, fast.pageCount)
                          : liveQueuesStage1;
                        const stage1ActiveQueueId =
                          !hasDetachedState &&
                          hydratedFastHez.activePageQueueId &&
                          stage1Queues.some((q) => q.id === hydratedFastHez.activePageQueueId)
                            ? hydratedFastHez.activePageQueueId
                            : existingTabStage1.activePageQueueId ?? stage1Queues[0]?.id ?? null;
                        const stage1PrintHistory =
                          !hasDetachedState &&
                          hydratedFastHez.printHistory &&
                          hydratedFastHez.printHistory.length > 0
                            ? sanitizePrintHistory(hydratedFastHez.printHistory)
                            : existingTabStage1.printHistory || [];
                        const stage1PrintMargins =
                          !hasDetachedState && hydratedFastHez.printMarginSettings
                            ? sanitizeDocumentPrintMarginSettings(
                                hydratedFastHez.printMarginSettings
                              )
                            : existingTabStage1.printMarginSettings ||
                              loadDefaultPrintMarginSettings();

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
                          printMarginSettings: stage1PrintMargins,
                          ...(!hasDetachedState &&
                          hydratedFastHez.project.pageTabOrders &&
                          Object.keys(hydratedFastHez.project.pageTabOrders).length > 0
                            ? {
                                pageTabOrders: {
                                  ...hydratedFastHez.project.pageTabOrders,
                                  ...(existingTabStage1.pageTabOrders || {}),
                                },
                              }
                            : {}),
                          ...(!hasDetachedState &&
                          hydratedFastHez.project.calculationOrder &&
                          hydratedFastHez.project.calculationOrder.length > 0 &&
                          !existingTabStage1.calculationOrder?.length
                            ? { calculationOrder: hydratedFastHez.project.calculationOrder }
                            : {}),
                          ...(!hasDetachedState && hydratedFastHez.project.hasCustomFormJs
                            ? { hasCustomFormJs: true }
                            : {}),
                          ...(!hasDetachedState && uModFast?.distanceScale
                            ? { distanceScale: uModFast.distanceScale }
                            : {}),
                          ...(!hasDetachedState && uModFast?.measureSettings
                            ? { measureSettings: uModFast.measureSettings }
                            : {}),
                          ...(!hasDetachedState &&
                          uModFast?.viewMode &&
                          !existingTabStage1.viewModeUserOverridden &&
                          (activeDocTabIdRef.current !== tabId || !viewModeUserOverriddenRef.current)
                            ? {
                                viewMode: uModFast.viewMode,
                                viewModeUserOverridden: Boolean(
                                  uModFast.viewModeUserOverridden || uModFast.viewMode === 'default'
                                ),
                                previousViewMode: uModFast.previousViewMode,
                              }
                            : {}),
                          hasEmbeddedHez: hasDetachedState
                            ? existingTabStage1.hasEmbeddedHez
                            : true,
                          hasHezDistanceScale: hasDetachedState
                            ? existingTabStage1.hasHezDistanceScale
                            : Boolean(uModFast?.distanceScale),
                          isLoading: false,
                          updatedAt: nowStage1,
                        };

                        if (!userEditedBeforeStage1) {
                          markTabClean(tabId, {
                            pdfBytes: existingTabStage1.pdfBytes,
                            annotations: stage1Annotations,
                            ocrBlocks: stage1OcrBlocks,
                            pageQueues: stage1Queues,
                            printMarginSettings: stage1PrintMargins,
                          });
                        } else if (!hasDetachedState) {
                          cleanBaselineByTabRef.current[tabId] = {
                            pdfBytes: existingTabStage1.pdfBytes,
                            annotations: hydratedFastHez.annotations,
                            ocrBlocks: hydratedFastHez.ocrBlocks,
                            pageQueuesKey: JSON.stringify(
                              hydratedFastHez.pageQueues && hydratedFastHez.pageQueues.length > 0
                                ? sanitizePageQueues(hydratedFastHez.pageQueues, fast.pageCount)
                                : []
                            ),
                            printMarginSettingsKey: JSON.stringify(stage1PrintMargins),
                          };
                        }

                        const stage1List = docTabsRef.current.map((t) =>
                          t.id === tabId ? stage1Tab : t
                        );
                        docTabsRef.current = stage1List;
                        setDocTabs(stage1List);

                        if (activeDocTabIdRef.current === tabId) {
                          pdfDocRevisionRef.current = cleanRev;
                          setPdfDocRevision(cleanRev);
                          if (!hasDetachedState) {
                            annotationsRef.current = stage1Annotations;
                            ocrBlocksRef.current = stage1OcrBlocks;
                            pageQueuesRef.current = stage1Queues;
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
                            if (hydratedFastHez.printMarginSettings) {
                              printMarginSettingsRef.current = stage1PrintMargins;
                              setPrintMarginSettings(stage1PrintMargins);
                            }
                            if (uModFast?.distanceScale) {
                              setDistanceScale(uModFast.distanceScale);
                            }
                            if (uModFast?.measureSettings) {
                              setMeasureSettings(uModFast.measureSettings);
                            }
                            if (
                              uModFast?.viewMode &&
                              !existingTabStage1.viewModeUserOverridden &&
                              !viewModeUserOverriddenRef.current
                            ) {
                              const restoredOverride = Boolean(
                                uModFast.viewModeUserOverridden || uModFast.viewMode === 'default'
                              );
                              viewModeUserOverriddenRef.current = restoredOverride;
                              setViewModeUserOverridden(restoredOverride);
                              viewModeRef.current = uModFast.viewMode;
                              setViewMode(uModFast.viewMode);
                              previousViewModeRef.current = uModFast.previousViewMode;
                              setPreviousViewMode(uModFast.previousViewMode);
                              setDocTabs((prev) =>
                                prev.map((t) =>
                                  t.id === tabId
                                    ? {
                                        ...t,
                                        viewMode: uModFast.viewMode,
                                        viewModeUserOverridden: restoredOverride,
                                        previousViewMode: uModFast.previousViewMode,
                                      }
                                    : t
                                )
                              );
                            }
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
                        let externalPageTabOrders: Record<number, PageTabOrderMode> | undefined;
                        let externalCalculationOrder: string[] | undefined;
                        let fastHezHasCustomFormJs = false;
                        let fastHezHasXfa = false;
                        if (fastHez.hasExternalAnnots) {
                          try {
                            const ingested = await ingestPdfAnnotations(cleanBaseBytes);
                            if (ingested.hasXfaForm) {
                              fastHezHasXfa = true;
                            }
                            if (ingested.hasCustomFormJs) {
                              fastHezHasCustomFormJs = true;
                            }
                            if (ingested.calculationOrder && ingested.calculationOrder.length > 0) {
                              externalCalculationOrder = ingested.calculationOrder;
                            }
                            if (ingested.pageTabOrders && Object.keys(ingested.pageTabOrders).length > 0) {
                              externalPageTabOrders = ingested.pageTabOrders;
                            }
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

                        let docBg: PDFDocumentProxy | null = null;
                        if (pageRenderCache.isPdfiumAvailable()) {
                          releaseLazyPdfJsDocForTab(tabId, { destroyInCache: true });
                        } else {
                          const pdfJsLoadStart = performance.now();
                          docBg = await pageRenderCache.getOrLoadTabPdfDoc(tabId, cleanBytes);
                          pageRenderCache.recordPdfJsLoadComplete(
                            tabId,
                            performance.now() - pdfJsLoadStart
                          );
                        }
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

                        const resolvedNumPagesStage2 = Math.max(
                          1,
                          docBg?.numPages ?? existingTabStage2.numPages ?? fast.pageCount ?? 1
                        );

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
                          !hasDetachedState && externalIngestedAnnots.length > 0
                            ? [
                                ...liveAnnotsStage2,
                                ...externalIngestedAnnots.filter(
                                  (a) => !liveAnnotsStage2.some((la) => la.id === a.id)
                                ),
                              ]
                            : liveAnnotsStage2;
                        const baselineHezAnnotations: PdfAnnotation[] =
                          !hasDetachedState && externalIngestedAnnots.length > 0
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
                          resolvedNumPagesStage2,
                          source.name,
                          nowStage2
                        );

                        const hydratedTabStage2: PdfDocumentTab = {
                          ...existingTabStage2,
                          originalRawPdfBytes: cleanBytes,
                          pdfBytes: cleanBytes,
                          numPages: resolvedNumPagesStage2,
                          annotations: finalStage2Annotations,
                          ocrBlocks: liveOcrStage2,
                          importedPageGroups: stage2Groups,
                          pageQueues: liveQueuesStage2,
                          ...(externalPageTabOrders
                            ? {
                                pageTabOrders: {
                                  ...externalPageTabOrders,
                                  ...(existingTabStage2.pageTabOrders || {}),
                                },
                              }
                            : {}),
                          ...(externalCalculationOrder && !existingTabStage2.calculationOrder?.length
                            ? { calculationOrder: externalCalculationOrder }
                            : {}),
                          ...(fastHezHasCustomFormJs ? { hasCustomFormJs: true } : {}),
                          hasEmbeddedHez: hasDetachedState
                            ? existingTabStage2.hasEmbeddedHez
                            : true,
                          ...(fastHezHasXfa ? { hasXfaForm: true } : {}),
                          isLoading: false,
                          updatedAt: nowStage2,
                        };

                        backgroundHydratingTabsRef.current.delete(tabId);
                        if (!userEditedDuringFastHez && restoredTabState?.isDirty !== true) {
                          markTabClean(tabId, {
                            pdfBytes: cleanBytes,
                            annotations: finalStage2Annotations,
                            ocrBlocks: liveOcrStage2,
                            pageQueues: liveQueuesStage2,
                            printMarginSettings: existingTabStage2.printMarginSettings,
                          });
                          dirtyTabIdsRef.current = { ...dirtyTabIdsRef.current, [tabId]: false };
                          setDirtyTabIds((prev) =>
                            prev[tabId] ? { ...prev, [tabId]: false } : prev
                          );
                        } else {
                          cleanBaselineByTabRef.current[tabId] = hasDetachedState
                            ? {
                                pdfBytes: null,
                                annotations: [],
                                ocrBlocks: [],
                                pageQueuesKey: '__detached_dirty__',
                                printMarginSettingsKey: '__detached_dirty__',
                              }
                            : {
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
                          pdfDocRef.current = docBg;
                          if (finalStage2Annotations !== annotationsRef.current) {
                            annotationsRef.current = finalStage2Annotations;
                            setAnnotations(finalStage2Annotations);
                          }
                          setOriginalRawPdfBytes(cleanBytes);
                          setPdfBytes(cleanBytes);
                          setPdfDoc(docBg);
                          setPdfDocRevision(finalRev);
                          setNumPages(resolvedNumPagesStage2);
                          setImportedPageGroups(stage2Groups);
                        }

                        void savePersistedTabBinary(tabId, cleanBytes, cleanBytes).then(() =>
                          savePersistedTabState(extractTabStateForStorage(hydratedTabStage2))
                        );
                        void savePersistedSessionMeta(
                          activeDocTabIdRef.current &&
                            nextListStage2.some(
                              (t) => t.id === activeDocTabIdRef.current && isTabDocumentBacked(t)
                            )
                            ? activeDocTabIdRef.current
                            : hydratedTabStage2.id,
                          nextListStage2.filter((t) => isTabDocumentBacked(t)).map((t) => t.id)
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

                      const existingTabPreRead = docTabsRef.current.find((t) => t.id === tabId);
                      if (!existingTabPreRead) return;
                      const isActivePreRead = activeDocTabIdRef.current === tabId;
                      const liveAnnotsPreRead = isActivePreRead
                        ? annotationsRef.current
                        : existingTabPreRead.annotations;
                      const liveOcrPreRead = isActivePreRead
                        ? ocrBlocksRef.current
                        : existingTabPreRead.ocrBlocks;
                      const liveQueuesPreRead = isActivePreRead
                        ? pageQueuesRef.current
                        : existingTabPreRead.pageQueues || [];
                      const hasDetachedStateCaseBPre = Boolean(restoredTabState);
                      const userEditedBeforeHydrationPre = hasDetachedStateCaseBPre
                        ? Boolean(restoredTabState?.isDirty || dirtyTabIdsRef.current[tabId])
                        : Boolean(
                            dirtyTabIdsRef.current[tabId] ||
                              rustDocAheadByTabRef.current.has(tabId) ||
                              liveAnnotsPreRead.length > 0 ||
                              liveOcrPreRead.length > 0 ||
                              liveQueuesPreRead.length > 0
                          );

                      // Zero-JS-RAM deferred path for clean, unencrypted, form-free, annotation-free disk-backed Tauri tabs.
                      // Strictly requires fastHez.hasExternalAnnots === false (NOT undefined) to protect WYSIWYG fidelity.
                      const canDeferCleanDiskHydration = Boolean(
                        isTauriRuntime() &&
                          Boolean(desktop) &&
                          trimmedFastPath &&
                          source.readBytes &&
                          pageRenderCache.isPdfiumAvailable() &&
                          fastHez.hasExternalAnnots === false &&
                          !fastHez.isEncrypted &&
                          !fastHez.hasAcroForm &&
                          !hasDetachedStateCaseBPre &&
                          !userEditedBeforeHydrationPre &&
                          restoredTabState?.isDirty !== true &&
                          !dirtyTabIdsRef.current[tabId] &&
                          !rustDocAheadByTabRef.current.has(tabId)
                      );

                      if (canDeferCleanDiskHydration) {
                        releaseLazyPdfJsDocForTab(tabId, { destroyInCache: true });
                        const resolvedNumPagesDeferred = Math.max(
                          1,
                          existingTabPreRead.numPages ?? fast.pageCount ?? 1
                        );
                        const currentRevDeferred = pageRenderCache.getTabRevision(tabId);
                        delete diskSyncedBytesByTabRef.current[tabId];
                        deferredDiskHydrationByTabRef.current[tabId] = {
                          filePath: trimmedFastPath,
                          fileName: source.name,
                          fileSizeBytes: fast.fileSizeBytes || 0,
                        };
                        deferredNeedsSanitizeByTabRef.current.add(tabId);

                        const nowDeferred = Date.now();
                        const mergedGroupsDeferred = normalizeImportedPageGroups(
                          existingTabPreRead.importedPageGroups,
                          resolvedNumPagesDeferred,
                          source.name,
                          nowDeferred
                        );
                        const deferredTab: PdfDocumentTab = {
                          ...existingTabPreRead,
                          originalRawPdfBytes: null,
                          pdfBytes: null,
                          diskFileSizeBytes: fast.fileSizeBytes,
                          numPages: resolvedNumPagesDeferred,
                          annotations: liveAnnotsPreRead,
                          ocrBlocks: liveOcrPreRead,
                          importedPageGroups: mergedGroupsDeferred,
                          pageQueues: liveQueuesPreRead,
                          hasEmbeddedHez: false,
                          hasHezDistanceScale: false,
                          isLoading: false,
                          updatedAt: nowDeferred,
                        };

                        backgroundHydratingTabsRef.current.delete(tabId);
                        markTabClean(tabId, {
                          pdfBytes: null,
                          annotations: liveAnnotsPreRead,
                          ocrBlocks: liveOcrPreRead,
                          pageQueues: liveQueuesPreRead,
                          printMarginSettings: existingTabPreRead.printMarginSettings,
                        });
                        dirtyTabIdsRef.current = { ...dirtyTabIdsRef.current, [tabId]: false };
                        setDirtyTabIds((prev) =>
                          prev[tabId] ? { ...prev, [tabId]: false } : prev
                        );

                        const nextListDeferred = docTabsRef.current.map((t) =>
                          t.id === tabId ? deferredTab : t
                        );
                        docTabsRef.current = nextListDeferred;
                        setDocTabs(nextListDeferred);

                        if (activeDocTabIdRef.current === tabId) {
                          pdfDocForBytesRef.current = null;
                          pdfBytesRef.current = null;
                          originalRawPdfBytesRef.current = null;
                          pdfDocRevisionRef.current = currentRevDeferred;
                          pdfDocRef.current = null;
                          setOriginalRawPdfBytes(null);
                          setPdfBytes(null);
                          setPdfDoc(null);
                          setPdfDocRevision(currentRevDeferred);
                          setNumPages(resolvedNumPagesDeferred);
                          setImportedPageGroups(mergedGroupsDeferred);
                        }

                        // Persist lightweight metadata only (never write 100-200 MB binary blobs to IndexedDB)
                        void savePersistedTabState(extractTabStateForStorage(deferredTab));
                        void savePersistedSessionMeta(
                          activeDocTabIdRef.current &&
                            nextListDeferred.some(
                              (t) => t.id === activeDocTabIdRef.current && isTabDocumentBacked(t)
                            )
                            ? activeDocTabIdRef.current
                            : deferredTab.id,
                          nextListDeferred.filter((t) => isTabDocumentBacked(t)).map((t) => t.id)
                        );

                        // Keep digital auto-rotate and auto-scan assessment zero-JS-RAM:
                        // blueprints and read-only tabs skip auto-rotate/auto-scan mutations.
                        if (!deferredTab.isReadOnly) {
                          pendingDigitalAutoRotateTabsRef.current.add(tabId);
                          if (
                            deferredTab.ocrBlocks.length === 0 &&
                            Object.keys(deferredTab.ocrPageMeta || {}).length === 0
                          ) {
                            void runAutoScanFixPipeline(deferredTab);
                          }
                        }
                      } else {
                        const rawBytes = await source.readBytes!();
                        if (!docTabsRef.current.some((t) => t.id === tabId)) return;

                        let docBg: Awaited<
                          ReturnType<typeof pageRenderCache.getOrLoadTabPdfDoc>
                        > | null = null;
                        const isPdfiumReadyCaseB = pageRenderCache.isPdfiumAvailable();
                        if (isPdfiumReadyCaseB) {
                          releaseLazyPdfJsDocForTab(tabId, { destroyInCache: true });
                        } else {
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
                        }

                        if (fastHezHandled && (isPdfiumReadyCaseB || docBg)) {
                          if (!docTabsRef.current.some((t) => t.id === tabId)) return;

                          const existingTabBeforeCommit = docTabsRef.current.find(
                            (t) => t.id === tabId
                          );
                          if (!existingTabBeforeCommit) return;

                          const resolvedNumPagesCaseB = Math.max(
                            1,
                            docBg?.numPages ?? existingTabBeforeCommit.numPages ?? fast.pageCount ?? 1
                          );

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
                          const hasDetachedStateCaseB = Boolean(restoredTabState);
                          const userEditedBeforeHydration = hasDetachedStateCaseB
                            ? Boolean(restoredTabState?.isDirty || dirtyTabIdsRef.current[tabId])
                            : Boolean(
                                dirtyTabIdsRef.current[tabId] ||
                                  liveAnnotsBeforeCommit.length > 0 ||
                                  liveOcrBeforeCommit.length > 0 ||
                                  liveQueuesBeforeCommit.length > 0
                              );

                          const currentRev = pageRenderCache.getTabRevision(tabId);
                          if (trimmedFastPath && restoredTabState?.isDirty !== true) {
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
                            resolvedNumPagesCaseB,
                            source.name,
                            nowBg
                          );
                          const hydratedTab: PdfDocumentTab = {
                            ...existingTabBeforeCommit,
                            originalRawPdfBytes: rawBytes,
                            pdfBytes: rawBytes,
                            diskFileSizeBytes: fast.fileSizeBytes,
                            numPages: resolvedNumPagesCaseB,
                            annotations: liveAnnotsBeforeCommit,
                            ocrBlocks: liveOcrBeforeCommit,
                            importedPageGroups: mergedGroups,
                            pageQueues: liveQueuesBeforeCommit,
                            hasEmbeddedHez: hasDetachedStateCaseB
                              ? existingTabBeforeCommit.hasEmbeddedHez
                              : false,
                            hasHezDistanceScale: hasDetachedStateCaseB
                              ? existingTabBeforeCommit.hasHezDistanceScale
                              : false,
                            isLoading: false,
                            updatedAt: nowBg,
                          };

                          backgroundHydratingTabsRef.current.delete(tabId);
                          if (!userEditedBeforeHydration && restoredTabState?.isDirty !== true) {
                            markTabClean(tabId, {
                              pdfBytes: rawBytes,
                              annotations: liveAnnotsBeforeCommit,
                              ocrBlocks: liveOcrBeforeCommit,
                              pageQueues: liveQueuesBeforeCommit,
                              printMarginSettings: existingTabBeforeCommit.printMarginSettings,
                            });
                            dirtyTabIdsRef.current = { ...dirtyTabIdsRef.current, [tabId]: false };
                            setDirtyTabIds((prev) =>
                              prev[tabId] ? { ...prev, [tabId]: false } : prev
                            );
                          } else {
                            cleanBaselineByTabRef.current[tabId] = hasDetachedStateCaseB
                              ? {
                                  pdfBytes: null,
                                  annotations: [],
                                  ocrBlocks: [],
                                  pageQueuesKey: '__detached_dirty__',
                                  printMarginSettingsKey: '__detached_dirty__',
                                }
                              : {
                                  pdfBytes: rawBytes,
                                  annotations: [],
                                  ocrBlocks: [],
                                  pageQueuesKey: JSON.stringify([]),
                                };
                            if (restoredTabState?.isDirty === true) {
                              dirtyTabIdsRef.current = { ...dirtyTabIdsRef.current, [tabId]: true };
                              setDirtyTabIds((prev) =>
                                prev[tabId] ? prev : { ...prev, [tabId]: true }
                              );
                            }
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
                            pdfDocRef.current = docBg;
                            setOriginalRawPdfBytes(rawBytes);
                            setPdfBytes(rawBytes);
                            setPdfDoc(docBg);
                            setPdfDocRevision(currentRev);
                            setNumPages(resolvedNumPagesCaseB);
                            setImportedPageGroups(mergedGroups);
                          }

                          void savePersistedTabBinary(tabId, rawBytes, rawBytes).then(() =>
                            savePersistedTabState(extractTabStateForStorage(hydratedTab))
                          );
                          void savePersistedSessionMeta(
                            activeDocTabIdRef.current &&
                              nextList.some(
                                (t) => t.id === activeDocTabIdRef.current && isTabDocumentBacked(t)
                              )
                              ? activeDocTabIdRef.current
                              : hydratedTab.id,
                            nextList.filter((t) => isTabDocumentBacked(t)).map((t) => t.id)
                          );

                          if (!hasDetachedStateCaseB) {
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
                      knownPageCount: fast.pageCount,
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
                    let docBg: PDFDocumentProxy | null = null;
                    if (pageRenderCache.isPdfiumAvailable()) {
                      releaseLazyPdfJsDocForTab(tabId, { destroyInCache: true });
                    } else {
                      const pdfJsLoadStart = performance.now();
                      docBg = await pageRenderCache.getOrLoadTabPdfDoc(
                        tabId,
                        cleanWorkingBytesBg
                      );
                      pageRenderCache.recordPdfJsLoadComplete(
                        tabId,
                        performance.now() - pdfJsLoadStart
                      );
                    }
                    if (!docTabsRef.current.some((t) => t.id === tabId)) return;

                    const existingTabBeforeCommit = docTabsRef.current.find((t) => t.id === tabId);
                    if (!existingTabBeforeCommit) return;

                    const resolvedNumPagesCaseC = Math.max(
                      1,
                      docBg?.numPages ??
                        loadedBg.pageCount ??
                        existingTabBeforeCommit.numPages ??
                        fast.pageCount ??
                        1
                    );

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
                    const hasDetachedStateCaseC = Boolean(restoredTabState);
                    const userEditedBeforeHydration = hasDetachedStateCaseC
                      ? Boolean(restoredTabState?.isDirty || dirtyTabIdsRef.current[tabId])
                      : Boolean(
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
                    } else if (trimmedFastPath && restoredTabState?.isDirty !== true) {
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
                    const restoredAnnotations: PdfAnnotation[] = hasDetachedStateCaseC
                      ? liveAnnots
                      : loadedBg.annotations.length > 0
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
                    const restoredOcrBlocks: OcrResultBlock[] = hasDetachedStateCaseC
                      ? liveOcrBlocks
                      : loadedBg.ocrBlocks.length > 0
                      ? loadedBg.ocrBlocks
                      : liveOcrBlocks;
                    const mergedOcrPageMeta = hasDetachedStateCaseC
                      ? existingTab.ocrPageMeta || {}
                      : loadedBg.ocrPageMeta && Object.keys(loadedBg.ocrPageMeta).length > 0
                      ? loadedBg.ocrPageMeta
                      : existingTab.ocrPageMeta || {};
                    const mergedDetectedLines = hasDetachedStateCaseC
                      ? existingTab.detectedLinesByPage || {}
                      : loadedBg.detectedLinesByPage &&
                        Object.keys(loadedBg.detectedLinesByPage).length > 0
                      ? loadedBg.detectedLinesByPage
                      : existingTab.detectedLinesByPage || {};
                    const mergedPageDimensions = hasDetachedStateCaseC
                      ? existingTab.pageDimensions
                      : mergePageDimensionsWithTolerance(
                          existingTab.pageDimensions,
                          uModBg?.pageDimensions
                        );
                    const mergedGroups =
                      !hasDetachedStateCaseC &&
                      loadedBg.importedPageGroups &&
                      loadedBg.importedPageGroups.length > 0
                        ? normalizeImportedPageGroups(
                            loadedBg.importedPageGroups,
                            resolvedNumPagesCaseC,
                            source.name,
                            nowBg
                          )
                        : normalizeImportedPageGroups(
                            existingTab.importedPageGroups,
                            resolvedNumPagesCaseC,
                            source.name,
                            nowBg
                          );
                    const liveQueues = isCurrentlyActive
                      ? pageQueuesRef.current
                      : existingTab.pageQueues || [];
                    const restoredQueues: PageQueue[] = hasDetachedStateCaseC
                      ? liveQueues
                      : loadedBg.pageQueues && loadedBg.pageQueues.length > 0
                      ? sanitizePageQueues(loadedBg.pageQueues)
                      : liveQueues;
                    const resolvedActiveQueueId =
                      !hasDetachedStateCaseC &&
                      loadedBg.activePageQueueId &&
                      restoredQueues.some((q) => q.id === loadedBg.activePageQueueId)
                        ? loadedBg.activePageQueueId
                        : existingTab.activePageQueueId ?? restoredQueues[0]?.id ?? null;
                    const restoredPrintHistory =
                      !hasDetachedStateCaseC &&
                      loadedBg.printHistory &&
                      loadedBg.printHistory.length > 0
                        ? sanitizePrintHistory(loadedBg.printHistory)
                        : existingTab.printHistory || [];
                    const restoredPrintMargins =
                      !hasDetachedStateCaseC && loadedBg.printMarginSettings
                        ? sanitizeDocumentPrintMarginSettings(loadedBg.printMarginSettings)
                        : existingTab.printMarginSettings || loadDefaultPrintMarginSettings();

                    const hydratedTab: PdfDocumentTab = {
                      ...existingTab,
                      originalRawPdfBytes: loadedBg.originalRawPdfBytes,
                      pdfBytes: cleanWorkingBytesBg,
                      numPages: resolvedNumPagesCaseC,
                      annotations: restoredAnnotations,
                      ocrBlocks: restoredOcrBlocks,
                      ocrPageMeta: mergedOcrPageMeta,
                      detectedLinesByPage: mergedDetectedLines,
                      pageDimensions: mergedPageDimensions,
                      importedPageGroups: mergedGroups,
                      pageQueues: restoredQueues,
                      activePageQueueId: resolvedActiveQueueId,
                      printHistory: restoredPrintHistory,
                      printMarginSettings: restoredPrintMargins,
                      ...(!hasDetachedStateCaseC &&
                      loadedBg.pageTabOrders &&
                      Object.keys(loadedBg.pageTabOrders).length > 0
                        ? {
                            pageTabOrders: {
                              ...loadedBg.pageTabOrders,
                              ...(existingTab.pageTabOrders || {}),
                            },
                          }
                        : {}),
                      ...(!hasDetachedStateCaseC &&
                      loadedBg.calculationOrder &&
                      loadedBg.calculationOrder.length > 0
                        ? { calculationOrder: loadedBg.calculationOrder }
                        : {}),
                      ...(!hasDetachedStateCaseC && loadedBg.hasCustomFormJs
                        ? { hasCustomFormJs: true }
                        : {}),
                      ...(!hasDetachedStateCaseC && loadedBg.hasXfaForm
                        ? { hasXfaForm: true }
                        : {}),
                      ...(!hasDetachedStateCaseC && uModBg?.distanceScale
                        ? { distanceScale: uModBg.distanceScale }
                        : {}),
                      ...(!hasDetachedStateCaseC && uModBg?.measureSettings
                        ? { measureSettings: uModBg.measureSettings }
                        : {}),
                      ...(!hasDetachedStateCaseC &&
                      uModBg?.viewMode &&
                      !existingTab.viewModeUserOverridden &&
                      (activeDocTabIdRef.current !== tabId || !viewModeUserOverriddenRef.current)
                        ? {
                            viewMode: uModBg.viewMode,
                            viewModeUserOverridden: Boolean(
                              uModBg.viewModeUserOverridden || uModBg.viewMode === 'default'
                            ),
                            previousViewMode: uModBg.previousViewMode,
                          }
                        : {}),
                      hasEmbeddedHez: hasDetachedStateCaseC
                        ? existingTab.hasEmbeddedHez
                        : isHezRestoredBg,
                      hasHezDistanceScale: hasDetachedStateCaseC
                        ? existingTab.hasHezDistanceScale
                        : Boolean(isHezRestoredBg && uModBg?.distanceScale),
                      isLoading: false,
                      updatedAt: nowBg,
                    };

                    backgroundHydratingTabsRef.current.delete(tabId);
                    if (!userEditedBeforeHydration && restoredTabState?.isDirty !== true) {
                      markTabClean(tabId, {
                        pdfBytes: cleanWorkingBytesBg,
                        annotations: restoredAnnotations,
                        ocrBlocks: restoredOcrBlocks,
                        pageQueues: restoredQueues,
                        printMarginSettings: restoredPrintMargins,
                      });
                      dirtyTabIdsRef.current = { ...dirtyTabIdsRef.current, [tabId]: false };
                      setDirtyTabIds((prev) =>
                        prev[tabId] ? { ...prev, [tabId]: false } : prev
                      );
                    } else {
                      cleanBaselineByTabRef.current[tabId] = hasDetachedStateCaseC
                        ? {
                            pdfBytes: null,
                            annotations: [],
                            ocrBlocks: [],
                            pageQueuesKey: '__detached_dirty__',
                            printMarginSettingsKey: '__detached_dirty__',
                          }
                        : {
                            pdfBytes: cleanWorkingBytesBg,
                            annotations: loadedBg.annotations,
                            ocrBlocks: loadedBg.ocrBlocks,
                            pageQueuesKey: JSON.stringify(
                              loadedBg.pageQueues && loadedBg.pageQueues.length > 0
                                ? sanitizePageQueues(loadedBg.pageQueues)
                                : []
                            ),
                            printMarginSettingsKey: JSON.stringify(restoredPrintMargins),
                          };
                      if (restoredTabState?.isDirty === true) {
                        dirtyTabIdsRef.current = { ...dirtyTabIdsRef.current, [tabId]: true };
                        setDirtyTabIds((prev) =>
                          prev[tabId] ? prev : { ...prev, [tabId]: true }
                        );
                      }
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
                      pdfDocRef.current = docBg;
                      setOriginalRawPdfBytes(loadedBg.originalRawPdfBytes);
                      setPdfBytes(cleanWorkingBytesBg);
                      setPdfDoc(docBg);
                      setPdfDocRevision(nextRev);
                      setNumPages(resolvedNumPagesCaseC);
                      setImportedPageGroups(mergedGroups);
                      if (!hasDetachedStateCaseC) {
                        annotationsRef.current = restoredAnnotations;
                        ocrBlocksRef.current = restoredOcrBlocks;
                        pageQueuesRef.current = restoredQueues;
                        setAnnotations(restoredAnnotations);
                        setOcrBlocks(restoredOcrBlocks);
                        setPageQueues(restoredQueues);
                        setActivePageQueueId(resolvedActiveQueueId);
                        setPageDimensions((prev) =>
                          mergePageDimensionsWithTolerance(prev, uModBg?.pageDimensions)
                        );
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
                        if (loadedBg.printMarginSettings) {
                          printMarginSettingsRef.current = restoredPrintMargins;
                          setPrintMarginSettings(restoredPrintMargins);
                        }
                        if (uModBg?.distanceScale) {
                          setDistanceScale(uModBg.distanceScale);
                        }
                        if (uModBg?.measureSettings) {
                          setMeasureSettings(uModBg.measureSettings);
                        }
                        if (
                          uModBg?.viewMode &&
                          !existingTab.viewModeUserOverridden &&
                          !viewModeUserOverriddenRef.current
                        ) {
                          const restoredOverride = Boolean(
                            uModBg.viewModeUserOverridden || uModBg.viewMode === 'default'
                          );
                          viewModeUserOverriddenRef.current = restoredOverride;
                          setViewModeUserOverridden(restoredOverride);
                          viewModeRef.current = uModBg.viewMode;
                          setViewMode(uModBg.viewMode);
                          previousViewModeRef.current = uModBg.previousViewMode;
                          setPreviousViewMode(uModBg.previousViewMode);
                          setDocTabs((prev) =>
                            prev.map((t) =>
                              t.id === tabId
                                ? {
                                    ...t,
                                    viewMode: uModBg.viewMode,
                                    viewModeUserOverridden: restoredOverride,
                                    previousViewMode: uModBg.previousViewMode,
                                  }
                                : t
                            )
                          );
                        }
                      }
                    }

                    void savePersistedTabBinary(
                      tabId,
                      loadedBg.originalRawPdfBytes,
                      cleanWorkingBytesBg
                    ).then(() => savePersistedTabState(extractTabStateForStorage(hydratedTab)));
                    void savePersistedSessionMeta(
                      activeDocTabIdRef.current &&
                        nextList.some((t) => t.id === activeDocTabIdRef.current && isTabDocumentBacked(t))
                        ? activeDocTabIdRef.current
                        : hydratedTab.id,
                      nextList.filter((t) => isTabDocumentBacked(t)).map((t) => t.id)
                    );

                    if (!hasDetachedStateCaseC) {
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
        const hasDetachedState = Boolean(restoredTabState);
        const initialGroups =
          hasDetachedState &&
          Array.isArray(restoredTabState?.importedPageGroups) &&
          restoredTabState.importedPageGroups.length > 0
            ? normalizeImportedPageGroups(
                restoredTabState.importedPageGroups,
                loaded.pageCount,
                source.name,
                now
              )
            : loaded.importedPageGroups && loaded.importedPageGroups.length > 0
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
        const resolvedHasEmbeddedHez =
          restoredTabState?.hasEmbeddedHez !== undefined
            ? Boolean(restoredTabState.hasEmbeddedHez)
            : isHezRestored;
        if (
          trimmedOpenPath &&
          !isHezRestored &&
          !resolvedHasEmbeddedHez &&
          restoredTabState?.isDirty !== true &&
          rawDiskBytes &&
          cleanWorkingBytes === rawDiskBytes
        ) {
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
          trimmedOpenPath || null,
          resolvedHasEmbeddedHez
        );
        let initialPageDimensions: Record<number, PageDimension> =
          hasDetachedState &&
          restoredTabState?.pageDimensions &&
          Object.keys(restoredTabState.pageDimensions).length > 0
            ? restoredTabState.pageDimensions
            : uMod?.pageDimensions || {};
        if (
          Object.keys(initialPageDimensions).length === 0 &&
          pageRenderCache.isPdfiumAvailable()
        ) {
          try {
            const inspected = await inspectPdfPageCountAndDimensionsFromBytes(cleanWorkingBytes, {
              populateAllDimensions: true,
            });
            if (Object.keys(inspected.pageDimensions).length > 0) {
              initialPageDimensions = inspected.pageDimensions;
            }
          } catch {
            // Non-fatal
          }
        }
        const resolvedViewMode = hasDetachedState
          ? restoredTabState?.viewMode
          : uMod?.viewMode;
        const resolvedViewModeUserOverridden = hasDetachedState
          ? Boolean(restoredTabState?.viewModeUserOverridden)
          : Boolean(uMod?.viewModeUserOverridden || uMod?.viewMode === 'default');
        const isInitialBlueprint =
          resolvedViewMode === 'blueprint' ||
          (!resolvedViewModeUserOverridden && hasBlueprintPageDimensions(initialPageDimensions));
        const restoredAnnotations =
          hasDetachedState && Array.isArray(restoredTabState?.annotations)
            ? restoredTabState.annotations
            : loaded.annotations;
        const restoredUndoStack = hasDetachedState
          ? sanitizeUndoStackForHandoff(restoredTabState?.undoStack)
          : [];
        const restoredRedoStack = hasDetachedState
          ? sanitizeUndoStackForHandoff(restoredTabState?.redoStack)
          : [];
        const restoredOcrBlocks =
          hasDetachedState && Array.isArray(restoredTabState?.ocrBlocks)
            ? restoredTabState.ocrBlocks
            : loaded.ocrBlocks;
        const restoredOcrPageMeta = hasDetachedState
          ? restoredTabState?.ocrPageMeta || {}
          : loaded.ocrPageMeta || {};
        const restoredDetectedLines = hasDetachedState
          ? restoredTabState?.detectedLinesByPage || {}
          : loaded.detectedLinesByPage || {};
        const restoredPageQueues =
          hasDetachedState && Array.isArray(restoredTabState?.pageQueues)
            ? restoredTabState.pageQueues.length === 0
              ? []
              : sanitizePageQueues(restoredTabState.pageQueues, loaded.pageCount)
            : loaded.pageQueues || [];
        const restoredActiveQueueId = hasDetachedState
          ? restoredTabState?.activePageQueueId &&
            restoredPageQueues.some((q) => q.id === restoredTabState.activePageQueueId)
            ? restoredTabState.activePageQueueId
            : restoredPageQueues[0]?.id ?? null
          : loaded.activePageQueueId ?? null;
        const restoredPrintHistory =
          hasDetachedState && Array.isArray(restoredTabState?.printHistory)
            ? sanitizePrintHistory(restoredTabState.printHistory)
            : sanitizePrintHistory(loaded.printHistory || []);
        const restoredPrintMargins =
          hasDetachedState && restoredTabState?.printMarginSettings
            ? sanitizeDocumentPrintMarginSettings(restoredTabState.printMarginSettings)
            : loaded.printMarginSettings
            ? sanitizeDocumentPrintMarginSettings(loaded.printMarginSettings)
            : loadDefaultPrintMarginSettings();
        const restoredCurrentPage =
          hasDetachedState &&
          typeof restoredTabState?.currentPage === 'number' &&
          Number.isFinite(restoredTabState.currentPage)
            ? Math.max(1, Math.min(loaded.pageCount, Math.floor(restoredTabState.currentPage)))
            : uMod?.currentPage || 1;
        const restoredScale =
          hasDetachedState &&
          typeof restoredTabState?.scale === 'number' &&
          Number.isFinite(restoredTabState.scale) &&
          restoredTabState.scale > 0
            ? restoredTabState.scale
            : uMod?.scale || 1.15;
        const restoredScrollLeft =
          hasDetachedState &&
          typeof restoredTabState?.scrollLeft === 'number' &&
          Number.isFinite(restoredTabState.scrollLeft)
            ? restoredTabState.scrollLeft
            : uMod?.scrollLeft || 0;
        const restoredScrollTop =
          hasDetachedState &&
          typeof restoredTabState?.scrollTop === 'number' &&
          Number.isFinite(restoredTabState.scrollTop)
            ? restoredTabState.scrollTop
            : uMod?.scrollTop || 0;
        const resolvedTargetCurrentPage =
          source.initialJumpTarget && Number.isFinite(source.initialJumpTarget.pageNumber)
            ? Math.max(
                1,
                Math.min(loaded.pageCount, Math.floor(source.initialJumpTarget.pageNumber))
              )
            : restoredCurrentPage;
        const resolvedTabIsReadOnly = Boolean(source.isReadOnly || restoredTabState?.isReadOnly);
        const resolvedTabDuplicateClone = Boolean(
          source.isDuplicateReadOnlyClone || restoredTabState?.isDuplicateReadOnlyClone
        );
        const tab: PdfDocumentTab = {
          id: tabId,
          fileName: source.name,
          filePath: source.filePath ?? null,
          originalRawPdfBytes: loaded.originalRawPdfBytes,
          pdfBytes: cleanWorkingBytes,
          numPages: loaded.pageCount,
          annotations: restoredAnnotations,
          undoStack: restoredUndoStack,
          redoStack: restoredRedoStack,
          ocrBlocks: restoredOcrBlocks,
          ocrPageMeta: restoredOcrPageMeta,
          detectedLinesByPage: restoredDetectedLines,
          pageDimensions: initialPageDimensions,
          importedPageGroups: initialGroups,
          pageQueues: restoredPageQueues,
          activePageQueueId: restoredActiveQueueId,
          printHistory: restoredPrintHistory,
          printMarginSettings: restoredPrintMargins,
          ...(loaded.pageTabOrders && Object.keys(loaded.pageTabOrders).length > 0
            ? { pageTabOrders: loaded.pageTabOrders }
            : {}),
          ...(loaded.calculationOrder && loaded.calculationOrder.length > 0
            ? { calculationOrder: loaded.calculationOrder }
            : {}),
          ...(loaded.hasCustomFormJs ? { hasCustomFormJs: true } : {}),
          ...(hasDetachedState &&
          Array.isArray(restoredTabState?.flatJoinedParagraphs) &&
          restoredTabState.flatJoinedParagraphs.length > 0
            ? { flatJoinedParagraphs: restoredTabState.flatJoinedParagraphs }
            : {}),
          currentPage: resolvedTargetCurrentPage,
          scale: restoredScale,
          fitMode: (hasDetachedState ? restoredTabState?.fitMode : undefined) || uMod?.fitMode || 'fit-width',
          zoomMode: (hasDetachedState ? restoredTabState?.zoomMode : undefined) || uMod?.zoomMode || 'fit-width',
          scrollLeft: restoredScrollLeft,
          scrollTop: restoredScrollTop,
          distanceScale:
            (hasDetachedState ? restoredTabState?.distanceScale : undefined) ||
            uMod?.distanceScale ||
            (isInitialBlueprint
              ? loadBlueprintDistanceScale(DEFAULT_BLUEPRINT_DISTANCE_SCALE)
              : { ...defaultDistScale }),
          measureSettings:
            (hasDetachedState ? restoredTabState?.measureSettings : undefined) ||
            uMod?.measureSettings ||
            (isInitialBlueprint
              ? loadBlueprintMeasureSettings(DEFAULT_MEASURE_SETTINGS)
              : { ...defaultMeasureCfg }),
          hasEmbeddedHez: resolvedHasEmbeddedHez,
          hasHezDistanceScale:
            restoredTabState?.hasHezDistanceScale !== undefined
              ? Boolean(restoredTabState.hasHezDistanceScale)
              : Boolean(isHezRestored && uMod?.distanceScale),
          viewMode: source.initialViewMode ?? resolvedViewMode,
          viewModeUserOverridden: Boolean(source.initialViewMode || resolvedViewModeUserOverridden),
          previousViewMode: hasDetachedState
            ? restoredTabState?.previousViewMode
            : uMod?.previousViewMode,
          isReadOnly: resolvedTabIsReadOnly,
          isDuplicateReadOnlyClone: resolvedTabDuplicateClone,
          hasXfaForm: Boolean(loaded.hasXfaForm),
          xfaBannerDismissed: false,
          activeTool: (hasDetachedState ? restoredTabState?.activeTool : undefined) ?? 'hand',
          lockedTool: (hasDetachedState ? restoredTabState?.lockedTool : undefined) ?? null,
          activeTab: (hasDetachedState ? restoredTabState?.activeTab : undefined) ?? 'home',
          lastNonContextualTab:
            (hasDetachedState ? restoredTabState?.lastNonContextualTab : undefined) ?? 'home',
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
        if (restoredTabState?.isDirty === true && !resolvedTabIsReadOnly) {
          rustDocAheadByTabRef.current.delete(tabId);
          rustStructuralDirtySinceSaveRef.current.delete(tabId);
          cleanBaselineByTabRef.current[tabId] = {
            pdfBytes: null,
            annotations: [],
            ocrBlocks: [],
            pageQueuesKey: '__detached_dirty__',
            printMarginSettingsKey: '__detached_dirty__',
          };
          dirtyTabIdsRef.current = { ...dirtyTabIdsRef.current, [tabId]: true };
          setDirtyTabIds((prev) => (prev[tabId] ? prev : { ...prev, [tabId]: true }));
        } else {
          markTabClean(tabId, {
            pdfBytes: cleanWorkingBytes,
            annotations: restoredAnnotations,
            ocrBlocks: restoredOcrBlocks,
            pageQueues: restoredPageQueues,
            printMarginSettings: restoredPrintMargins,
          });
        }

        void savePersistedTabBinary(tabId, loaded.originalRawPdfBytes, cleanWorkingBytes).then(
          () => savePersistedTabState(extractTabStateForStorage(tab))
        );

        // Only run background sanitization + Foxit/native /Annots ingestion for non-.hez, non-detached PDFs
        if (!hasDetachedState && !isHezRestored && loaded.needsBackgroundSanitization) {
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
        totalLoadedAnnots += restoredAnnotations.length;
        hydratedTabIds.add(tabId);
        newlyCreatedTabs.push(tab);

        // Hydrate this placeholder tab in-place
        const updatedList = docTabsRef.current.map((t) => (t.id === tabId ? tab : t));
        docTabsRef.current = updatedList;
        setDocTabs(updatedList);
        void savePersistedSessionMeta(
          activeDocTabIdRef.current &&
            updatedList.some((t) => t.id === activeDocTabIdRef.current && isTabDocumentBacked(t))
            ? activeDocTabIdRef.current
            : tab.id,
          updatedList.filter((t) => isTabDocumentBacked(t)).map((t) => t.id)
        );
        if (source.initialJumpTarget) {
          pendingReadOnlyJumpRef.current = {
            tabId,
            targetPage: resolvedTargetCurrentPage,
            targetYNorm: source.initialJumpTarget.targetYNorm,
          };
        }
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
        if (!detachedHydratedTabIds.has(tab.id) && !tab.hasEmbeddedHez && Boolean(tab.pdfBytes)) {
          pendingDigitalAutoRotateTabsRef.current.add(tab.id);
        }
      }

      const candidateTabs = newlyCreatedTabs.filter(
        (t) =>
          !detachedHydratedTabIds.has(t.id) &&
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
        const { cleanedTabStateJson, insertRestoreMeta } = stripInsertRestoreMetaFromTabStateJson(
          f.tabStateJson
        );
        const retainedTempPath = insertRestoreMeta?.transferPath?.trim() || null;
        const readPathForLazy =
          trimmedPath || f.transferPath?.trim() || retainedTempPath || '';

        // Dropped on New Tab instead of insert zone: strip __insertRestoreMeta and delete staged undo-retention temp file
        if (retainedTempPath && (hasPreloadedBytes || retainedTempPath !== readPathForLazy)) {
          void desktop?.deleteTransferFile?.(retainedTempPath);
        }

        return {
          name: f.name || f.path.split(/[\\/]/).pop() || 'Document.pdf',
          bytes: hasPreloadedBytes ? f.bytes : undefined,
          readBytes:
            !hasPreloadedBytes && readPathForLazy && desktop?.readFileFromPath
              ? async () => {
                  try {
                    const loaded = await desktop.readFileFromPath!(readPathForLazy);
                    if (!loaded?.bytes || loaded.bytes.byteLength === 0) {
                      throw new Error(`Failed to read desktop file: ${readPathForLazy}`);
                    }
                    return loaded.bytes;
                  } finally {
                    if (retainedTempPath && retainedTempPath === readPathForLazy) {
                      void desktop?.deleteTransferFile?.(retainedTempPath);
                    }
                  }
                }
              : undefined,
          filePath: f.path,
          tabStateJson: cleanedTabStateJson,
          insertAtTabIndex:
            typeof f.insertAtTabIndex === 'number' && Number.isFinite(f.insertAtTabIndex)
              ? f.insertAtTabIndex
              : null,
        };
      });
    if (validSources.length === 0) {
      return;
    }
    await openIncomingPdfSources(validSources, { sourceKind, forceCurrentWindow });
  };

  // Reopen a recently closed document tab in the current window via the app's existing open-file pipeline
  const handleReopenClosedTab = async (entry?: ClosedTabHistoryEntry) => {
    const target = entry ?? reopenableClosedTabs[0];
    if (!target) return;

    const desktop = getDesktopBridge();
    if (target.filePath && desktop?.readFileFromPath) {
      setClosedTabsHistory((prev) => prev.filter((item) => item.key !== target.key));
      try {
        await handleOpenDesktopFiles(
          [{ path: target.filePath, name: target.fileName }],
          'import',
          true
        );
      } catch (err) {
        console.error('Failed to reopen closed tab from path:', err);
        showToast(`Could not reopen "${target.fileName}".`);
      }
      return;
    }

    if (target.fallbackBytes && target.fallbackBytes.byteLength > 0) {
      setClosedTabsHistory((prev) => prev.filter((item) => item.key !== target.key));
      try {
        await openIncomingPdfSources(
          [
            {
              name: target.fileName,
              bytes: new Uint8Array(target.fallbackBytes),
              filePath: target.filePath,
            },
          ],
          { sourceKind: 'import', forceCurrentWindow: true }
        );
      } catch (err) {
        console.error('Failed to reopen closed tab from bytes:', err);
        showToast(`Could not reopen "${target.fileName}".`);
      }
      return;
    }

    showToast(`Unable to reopen "${target.fileName}" — original file is unavailable.`);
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

  const [nativeDialogOverlay, setNativeDialogOverlay] = useState<NativeDialogOverlayState>(null);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [commandPaletteInitialQuery, setCommandPaletteInitialQuery] = useState('');
  const [recentCommandIds, setRecentCommandIds] = useState<string[]>([]);

  const openCommandPalette = useCallback((initialQuery = '') => {
    setCommandPaletteInitialQuery(initialQuery);
    setCommandPaletteOpen(true);
  }, []);

  const openSettingsTab = useCallback(
    (tab: SettingsTabId) => {
      setSnapModalTab(tab);
      setSnapSettingsOpen(true);
    },
    [setSnapSettingsOpen]
  );

  const handleExecuteCommand = useCallback((item: CommandItem) => {
    setRecentCommandIds((prev) => [item.id, ...prev.filter((id) => id !== item.id)].slice(0, 8));
    item.run();
  }, []);

  const handleCrossLinkSearchInPdf = useCallback((q: string) => {
    if (!hasActiveDocNow()) return;
    setSearchQuery(q);
    setSearchOpen(true);
    setSearchFocusNonce((n) => n + 1);
  }, []);

  // Open File trigger: uses native desktop dialog when available, else hidden <input type="file">
  const handleTriggerOpenFile = async () => {
    const desktop = getDesktopBridge();
    if (desktop?.openFileDialog) {
      const activeTab = docTabsRef.current.find((t) => t.id === activeDocTabIdRef.current);
      setNativeDialogOverlay({ kind: 'open', phase: 'picking' });
      try {
        const picked = await desktop.openFileDialog({
          multiple: true,
          defaultDir: dirnameFromPath(activeTab?.filePath),
        });
        setNativeDialogOverlay(null);
        if (picked && picked.length > 0) {
          await handleOpenDesktopFiles(picked, 'import');
        }
      } catch (err) {
        console.error('Desktop openFileDialog failed:', err);
        showToast('Failed to open file dialog.');
      } finally {
        setNativeDialogOverlay(null);
      }
      return;
    }
    openFileInputRef.current?.click();
  };

  // Create a fresh 1-page US Letter blank PDF in the current empty tab (or a new tab) and open Page Setup
  const handleCreateNewBlankDocument = async () => {
    if (isBusy) return;
    try {
      const blankBytes = await createBlankPdfBytes(612, 792);
      await openIncomingPdfSources(
        [
          {
            name: 'Untitled.pdf',
            bytes: blankBytes,
            filePath: null,
          },
        ],
        { sourceKind: 'import', forceCurrentWindow: true }
      );
      const createdTabId = activeDocTabIdRef.current;
      if (createdTabId) {
        cleanBaselineByTabRef.current[createdTabId] = {
          pdfBytes: null,
          annotations: [],
          ocrBlocks: [],
          pageQueuesKey: '',
          printMarginSettingsKey: '',
        };
        dirtyTabIdsRef.current = { ...dirtyTabIdsRef.current, [createdTabId]: true };
        setDirtyTabIds((prev) => ({ ...prev, [createdTabId]: true }));
        setPageSetupOpenByTab((prev) => ({ ...prev, [createdTabId]: true }));
      }
    } catch (err) {
      console.error('Failed to create blank PDF:', err);
      showToast('Could not create a new blank page.');
    }
  };

  const {
    saveUiState,
    triggerDownload,
    buildExportDiagnosticReport,
    handleConfirmCloseSaveAll,
    handleConfirmCloseDontSave,
    handleConfirmCloseCancel,
    handleExportPdf,
    handleSaveAsPdf,
    handleOpenEmailModal,
    handleBuildEmailScopeBytes,
    handleSaveEmailAllPages,
    handleSaveEmailExtractedPages,
    handleSaveCompressedCopy,
    handleSavePdf,
    handleSaveFormForOthers,
  } = useSaveExportAndEmail({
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
    markTabRustDocAhead,
    rustDocAheadByTabRef,
    rustStructuralDirtySinceSaveRef,
    onDirectRustSaveCommitted,
    isReadOnlyRef: activeIsReadOnlyRef,
    activeToolRef,
    lockedToolRef,
    activeTabRef,
    lastNonContextualTabRef,
    setNativeDialogOverlay,
    showToast,
  });

  const [formModeEmailWarningOpen, setFormModeEmailWarningOpen] = useState(false);

  const handleRequestOpenEmailModal = useCallback(() => {
    if (viewModeRef.current === 'form') {
      setFormModeEmailWarningOpen(true);
      return;
    }
    void handleOpenEmailModal();
  }, [handleOpenEmailModal]);

  const handleExitAndFlattenForm = useCallback(() => {
    exitFormMode();
    void handleSavePdf({ flattenFormFields: true });
  }, [exitFormMode, handleSavePdf]);

  const handleSetFormDefaults = useCallback(() => {
    const formFieldCount = annotationsRef.current.filter(
      (a) => isFormFieldType(a.type) && a.type !== 'form-button' && a.type !== 'form-signature'
    ).length;
    if (formFieldCount === 0) {
      showToast('No form fields found in this document.');
      return;
    }
    commitAnnotationsEdit((prev) =>
      prev.map((annot) => {
        if (
          !isFormFieldType(annot.type) ||
          annot.type === 'form-button' ||
          annot.type === 'form-signature'
        )
          return annot;
        if (annot.type === 'form-checkbox' || annot.type === 'form-radio') {
          return {
            ...annot,
            formField: {
              ...(annot.formField || {}),
              defaultChecked: Boolean(annot.formField?.checked),
            },
          };
        }
        if (annot.type === 'form-dropdown' || annot.type === 'form-listbox') {
          const curSel = annot.formField?.selectedValues?.length
            ? [...annot.formField.selectedValues]
            : annot.text
            ? [annot.text]
            : [];
          return {
            ...annot,
            formField: {
              ...(annot.formField || {}),
              defaultValue: curSel[0] || annot.text || '',
              defaultSelectedValues: curSel,
            },
          };
        }
        return {
          ...annot,
          formField: {
            ...(annot.formField || {}),
            defaultValue: annot.text || '',
          },
        };
      })
    );
    showToast(
      `Saved current values as defaults for ${formFieldCount} form field${
        formFieldCount === 1 ? '' : 's'
      }.`
    );
  }, [commitAnnotationsEdit, showToast]);

  const resetMatchingFormFieldsToDefaults = useCallback(
    (filter?: { fieldNames?: string[]; exclude?: boolean }) => {
      const targetNameSet =
        filter?.fieldNames && filter.fieldNames.length > 0
          ? new Set(filter.fieldNames.map((n) => n.trim()).filter(Boolean))
          : null;
      const shouldReset = (a: PdfAnnotation): boolean => {
        if (
          !isFormFieldType(a.type) ||
          a.type === 'form-button' ||
          a.type === 'form-signature' ||
          a.formField?.readOnly
        ) {
          return false;
        }
        if (!targetNameSet || targetNameSet.size === 0) return true;
        const name = (a.fieldName || '').trim();
        const inSet = name.length > 0 && targetNameSet.has(name);
        return filter?.exclude ? !inSet : inSet;
      };
      const editableFields = annotationsRef.current.filter(shouldReset);
      if (editableFields.length === 0) {
        showToast('No editable form fields to reset.');
        return;
      }
      commitAnnotationsEdit((prev) => {
        const resetMapped = prev.map((annot) => {
          if (!shouldReset(annot)) return annot;
          if (annot.type === 'form-checkbox' || annot.type === 'form-radio') {
            return {
              ...annot,
              formField: {
                ...(annot.formField || {}),
                checked: Boolean(annot.formField?.defaultChecked),
              },
            };
          }
          if (annot.type === 'form-dropdown' || annot.type === 'form-listbox') {
            const defSel = annot.formField?.defaultSelectedValues?.length
              ? [...annot.formField.defaultSelectedValues]
              : annot.formField?.defaultValue
              ? [annot.formField.defaultValue]
              : [];
            return {
              ...annot,
              text: defSel[0] || annot.formField?.defaultValue || '',
              formField: {
                ...(annot.formField || {}),
                selectedValues: defSel,
              },
            };
          }
          const nextDefaultText = annot.formField?.defaultValue || '';
          const markDirty =
            annot.type === 'form-textfield' &&
            nextDefaultText !== (annot.text || '') &&
            Boolean(annot.formField?.richTextValue) &&
            !annot.formField?.richTextDirty;
          return {
            ...annot,
            text: nextDefaultText,
            ...(markDirty
              ? {
                  formField: {
                    ...(annot.formField || {}),
                    richTextDirty: true,
                  },
                }
              : {}),
          };
        });
        const tid = activeDocTabIdRef.current;
        const tabCalcOrder = tid
          ? docTabsRef.current.find((t) => t.id === tid)?.calculationOrder
          : undefined;
        const calcUpdates = recomputeFormCalculations(resetMapped, tabCalcOrder);
        if (calcUpdates.size === 0) return resetMapped;
        return resetMapped.map((a) => {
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
      });
      showToast(
        `Reset ${editableFields.length} form field${
          editableFields.length === 1 ? '' : 's'
        } to default values.`
      );
    },
    [commitAnnotationsEdit, showToast]
  );

  const handleClearFormFields = useCallback(() => {
    resetMatchingFormFieldsToDefaults();
  }, [resetMatchingFormFieldsToDefaults]);

  const activeTabForTabOrder = useMemo(
    () => (activeDocTabId ? docTabs.find((t) => t.id === activeDocTabId) ?? null : null),
    [activeDocTabId, docTabs]
  );
  const activeTabPageTabOrders = activeTabForTabOrder?.pageTabOrders;
  const currentPageTabOrderMode: PageTabOrderMode =
    activeTabPageTabOrders?.[currentPage] ?? 'R';
  const tabOrderToolActive = Boolean(
    viewMode === 'form' && activeTabForTabOrder?.tabOrderToolActive
  );
  const showTabNumbers = Boolean(
    viewMode === 'form' && (activeTabForTabOrder?.showTabNumbers || tabOrderToolActive)
  );

  useEffect(() => {
    setLastAssignedTabNumber(null);
  }, [activeDocTabId, currentPage, viewMode]);

  useEffect(() => {
    if (viewMode === 'form') return;
    const tid = activeDocTabIdRef.current;
    if (!tid) return;
    const tab = docTabsRef.current.find((t) => t.id === tid);
    if (!tab?.tabOrderToolActive) return;
    const nextTabs = docTabsRef.current.map((t) =>
      t.id === tid ? { ...t, tabOrderToolActive: false } : t
    );
    docTabsRef.current = nextTabs;
    setDocTabs(nextTabs);
  }, [viewMode]);

  useEffect(() => {
    if (activeTool === 'annot-select') return;
    const tid = activeDocTabIdRef.current;
    if (!tid) return;
    const tab = docTabsRef.current.find((t) => t.id === tid);
    if (!tab?.tabOrderToolActive) return;
    const nextTabs = docTabsRef.current.map((t) =>
      t.id === tid ? { ...t, tabOrderToolActive: false } : t
    );
    docTabsRef.current = nextTabs;
    setDocTabs(nextTabs);
  }, [activeTool]);

  const updateActiveTabTabOrderMeta = useCallback(
    (updater: (tab: PdfDocumentTab) => PdfDocumentTab) => {
      const tid = activeDocTabIdRef.current;
      if (!tid) return;
      const nextTabs = docTabsRef.current.map((t) => (t.id === tid ? updater(t) : t));
      docTabsRef.current = nextTabs;
      setDocTabs(nextTabs);
    },
    []
  );

  const handleChangeCalculationOrder = useCallback(
    (nextOrder: string[]) => {
      const cleanedOrder = nextOrder
        .map((n) => n.trim())
        .filter((n, idx, arr) => n.length > 0 && arr.indexOf(n) === idx);
      updateActiveTabTabOrderMeta((t) => ({
        ...t,
        calculationOrder: cleanedOrder.length > 0 ? cleanedOrder : undefined,
      }));
      const calcUpdates = recomputeFormCalculations(annotationsRef.current, cleanedOrder);
      if (calcUpdates.size > 0) {
        commitAnnotationsEdit((prev) => {
          const freshUpdates = recomputeFormCalculations(prev, cleanedOrder);
          if (freshUpdates.size === 0) return prev;
          return prev.map((a) => {
            const nextVal = freshUpdates.get(a.id);
            if (nextVal === undefined) return a;
            const markDirty =
              a.type === 'form-textfield' &&
              Boolean(a.formField?.richTextValue) &&
              !a.formField?.richTextDirty;
            return {
              ...a,
              text: nextVal,
              ...(markDirty
                ? { formField: { ...(a.formField || {}), richTextDirty: true } }
                : {}),
            };
          });
        });
      }
    },
    [commitAnnotationsEdit, updateActiveTabTabOrderMeta]
  );

  const handleFormFieldUpdate = useCallback(
    (annotId: string, patch: Partial<PdfAnnotation>) => {
      const existing = annotationsRef.current.find((a) => a.id === annotId);
      const hasCalcChange =
        Boolean(patch.formField && 'calculationRule' in patch.formField) ||
        patch.fieldName !== undefined;

      if (existing && hasCalcChange) {
        const prevName = (existing.fieldName || '').trim();
        const nextName = (
          (patch.fieldName !== undefined ? patch.fieldName : existing.fieldName) || ''
        ).trim();
        const nextCalcRule =
          patch.formField && 'calculationRule' in patch.formField
            ? patch.formField.calculationRule
            : existing.formField?.calculationRule;

        const tid = activeDocTabIdRef.current;
        const tab = tid ? docTabsRef.current.find((t) => t.id === tid) : undefined;
        if (tab) {
          let nextOrder = [...(tab.calculationOrder || [])];
          if (prevName && nextName && prevName !== nextName) {
            nextOrder = nextOrder
              .map((n) => (n === prevName ? nextName : n))
              .filter((n, idx, arr) => arr.indexOf(n) === idx);
          }

          if (nextCalcRule) {
            if (nextName && !nextOrder.includes(nextName)) {
              nextOrder.push(nextName);
            }
          } else {
            const namesToMaybeRemove = new Set([prevName, nextName].filter(Boolean));
            if (namesToMaybeRemove.size > 0) {
              nextOrder = nextOrder.filter((name) => {
                if (!namesToMaybeRemove.has(name)) return true;
                const anotherHasCalc = annotationsRef.current.some(
                  (a) =>
                    a.id !== annotId &&
                    (a.fieldName || '').trim() === name &&
                    Boolean(a.formField?.calculationRule)
                );
                return anotherHasCalc;
              });
            }
          }

          const prevOrder = tab.calculationOrder || [];
          const orderChanged =
            nextOrder.length !== prevOrder.length ||
            nextOrder.some((n, idx) => n !== prevOrder[idx]);
          if (orderChanged) {
            updateActiveTabTabOrderMeta((t) => ({
              ...t,
              calculationOrder: nextOrder.length > 0 ? nextOrder : undefined,
            }));
          }
        }
      }

      handleUpdateAnnotation(annotId, patch);
    },
    [handleUpdateAnnotation, updateActiveTabTabOrderMeta]
  );

  const handleToggleTabOrderTool = useCallback(() => {
    setLastAssignedTabNumber(null);
    const tid = activeDocTabIdRef.current;
    const tab = tid ? docTabsRef.current.find((t) => t.id === tid) : undefined;
    const nextActive = !tab?.tabOrderToolActive;
    updateActiveTabTabOrderMeta((t) => ({
      ...t,
      tabOrderToolActive: nextActive,
    }));
    if (nextActive) {
      setActiveTool('annot-select');
      setSelectedAnnotationIds([]);
      setActiveTab('format');
    } else {
      dismissContextualTab();
    }
  }, [dismissContextualTab, setActiveTab, setActiveTool, setSelectedAnnotationIds, updateActiveTabTabOrderMeta]);

  const handleToggleShowTabNumbers = useCallback(() => {
    updateActiveTabTabOrderMeta((t) => ({
      ...t,
      showTabNumbers: !t.showTabNumbers,
    }));
  }, [updateActiveTabTabOrderMeta]);

  const handleSetShowTabNumbersAlways = useCallback(
    (always: boolean) => {
      updateActiveTabTabOrderMeta((t) => ({
        ...t,
        showTabNumbers: always,
      }));
    },
    [updateActiveTabTabOrderMeta]
  );

  const handleChangeCurrentPageTabOrderMode = useCallback(
    (mode: PageTabOrderMode) => {
      const pageNum = currentPageRef.current || 1;
      const tid = activeDocTabIdRef.current;
      const tab = tid ? docTabsRef.current.find((t) => t.id === tid) : undefined;
      const prevMode: PageTabOrderMode = tab?.pageTabOrders?.[pageNum] ?? 'R';
      if (mode === 'manual' && prevMode !== 'manual') {
        const pageFields = annotationsRef.current.filter(
          (a) => a.pageNumber === pageNum && isFormFieldType(a.type)
        );
        if (pageFields.length > 0) {
          const snapshot = snapshotGeometricTabOrder(pageFields, prevMode);
          commitAnnotationsEdit((prev) =>
            prev.map((a) => {
              const idx = snapshot.get(a.id);
              if (idx === undefined) return a;
              return {
                ...a,
                formField: { ...(a.formField || {}), tabOrderIndex: idx },
              };
            })
          );
        }
      }
      updateActiveTabTabOrderMeta((t) => ({
        ...t,
        pageTabOrders: {
          ...(t.pageTabOrders || {}),
          [pageNum]: mode,
        },
      }));
    },
    [commitAnnotationsEdit, updateActiveTabTabOrderMeta]
  );

  const handleApplyTabOrderToPages = useCallback(
    (
      mode: PageTabOrderMode,
      scope: 'all' | 'following' | 'specific',
      specificPages?: number[]
    ) => {
      const total = Math.max(1, numPagesRef.current || 1);
      const sourcePage = Math.max(1, Math.min(total, currentPageRef.current || 1));
      const tid = activeDocTabIdRef.current;
      const tab = tid ? docTabsRef.current.find((t) => t.id === tid) : undefined;
      const prevMap = tab?.pageTabOrders || {};

      let targetPages: number[] = [];
      if (scope === 'all') {
        for (let p = 1; p <= total; p++) targetPages.push(p);
      } else if (scope === 'following') {
        for (let p = sourcePage; p <= total; p++) targetPages.push(p);
      } else {
        const unique = Array.from(
          new Set((specificPages || []).filter((p) => Number.isInteger(p) && p >= 1 && p <= total))
        ).sort((a, b) => a - b);
        targetPages = unique;
      }

      if (targetPages.length === 0) {
        showToast('Enter at least one valid page number.');
        return;
      }

      if (mode === 'manual') {
        const sourceMode: PageTabOrderMode = prevMap[sourcePage] ?? 'R';
        const sourceFields = annotationsRef.current.filter(
          (a) => a.pageNumber === sourcePage && isFormFieldType(a.type)
        );
        const sourceOrderedFields = sortFormFieldsByMode(sourceFields, sourceMode);
        if (sourceOrderedFields.length === 0) {
          showToast(`No form fields on Page ${sourcePage} to match from.`);
          return;
        }

        const combinedUpdates = new Map<string, number>();
        if (sourceMode !== 'manual') {
          sourceOrderedFields.forEach((f, idx) => {
            combinedUpdates.set(f.id, idx + 1);
          });
        }

        let matchedPagesCount = 0;
        const targetPagesToMatch = targetPages.filter((p) => p !== sourcePage);
        for (const p of targetPagesToMatch) {
          const targetFields = annotationsRef.current.filter(
            (a) => a.pageNumber === p && isFormFieldType(a.type)
          );
          if (targetFields.length === 0) continue;
          const pageUpdates = matchManualTabOrderByPosition(
            sourceOrderedFields,
            targetFields,
            0.06
          );
          pageUpdates.forEach((orderIdx, id) => {
            combinedUpdates.set(id, orderIdx);
          });
          matchedPagesCount += 1;
        }

        if (combinedUpdates.size > 0) {
          commitAnnotationsEdit((prev) =>
            prev.map((a) => {
              const idx = combinedUpdates.get(a.id);
              if (idx === undefined) return a;
              return {
                ...a,
                formField: { ...(a.formField || {}), tabOrderIndex: idx },
              };
            })
          );
        }

        const nextOrders: Record<number, PageTabOrderMode> = { ...prevMap };
        nextOrders[sourcePage] = 'manual';
        for (const p of targetPages) {
          nextOrders[p] = 'manual';
        }
        updateActiveTabTabOrderMeta((t) => ({
          ...t,
          pageTabOrders: nextOrders,
        }));

        if (matchedPagesCount > 0) {
          showToast(
            `Matched manual tab order to ${matchedPagesCount} page${matchedPagesCount === 1 ? '' : 's'} by field position — review pages with different layouts.`
          );
        } else {
          showToast('No other target pages had form fields to match.');
        }
        return;
      }

      const nextOrders: Record<number, PageTabOrderMode> = { ...prevMap };
      for (const p of targetPages) {
        nextOrders[p] = mode;
      }
      updateActiveTabTabOrderMeta((t) => ({
        ...t,
        pageTabOrders: nextOrders,
      }));

      const modeLabel = mode === 'R' ? 'Row' : 'Column';
      if (scope === 'all') {
        showToast(`Applied ${modeLabel} tab order to all ${total} page${total === 1 ? '' : 's'}.`);
      } else if (scope === 'following') {
        showToast(`Applied ${modeLabel} tab order to Pages ${sourcePage}–${total}.`);
      } else {
        showToast(
          `Applied ${modeLabel} tab order to ${targetPages.length} page${targetPages.length === 1 ? '' : 's'}.`
        );
      }
    },
    [commitAnnotationsEdit, showToast, updateActiveTabTabOrderMeta]
  );

  const handleApplyTabOrderModeToAllPages = useCallback(
    (mode: PageTabOrderMode) => {
      handleApplyTabOrderToPages(mode, 'all');
    },
    [handleApplyTabOrderToPages]
  );

  const handleClearCurrentPageTabOrder = useCallback(() => {
    const pageNum = currentPageRef.current || 1;
    setLastAssignedTabNumber(null);
    updateActiveTabTabOrderMeta((t) => ({
      ...t,
      pageTabOrders: {
        ...(t.pageTabOrders || {}),
        [pageNum]: 'manual',
      },
    }));
    const pageFields = annotationsRef.current.filter(
      (a) => a.pageNumber === pageNum && isFormFieldType(a.type)
    );
    if (pageFields.length > 0) {
      commitAnnotationsEdit((prev) =>
        prev.map((a) => {
          if (a.pageNumber !== pageNum || !isFormFieldType(a.type)) return a;
          const nextFormField = { ...(a.formField || {}) };
          delete nextFormField.tabOrderIndex;
          return { ...a, formField: nextFormField };
        })
      );
    }
    showToast(`Cleared tab order on Page ${pageNum}. All fields moved to End.`);
  }, [commitAnnotationsEdit, showToast, updateActiveTabTabOrderMeta]);

  const handleEnsureManualModeAndApplyTabOrder = useCallback(
    (
      pageNum: number,
      updates: Map<string, number | undefined>,
      options?: { skipHistory?: boolean; snapshotBeforeManual?: Map<string, number> }
    ) => {
      updateActiveTabTabOrderMeta((t) => {
        if (t.pageTabOrders?.[pageNum] === 'manual') return t;
        return {
          ...t,
          pageTabOrders: {
            ...(t.pageTabOrders || {}),
            [pageNum]: 'manual',
          },
        };
      });
      const applyUpdater = (prev: PdfAnnotation[]): PdfAnnotation[] =>
        prev.map((a) => {
          if (a.pageNumber !== pageNum || !isFormFieldType(a.type)) return a;
          let hasChange = false;
          let nextIdx: number | undefined = a.formField?.tabOrderIndex;
          if (options?.snapshotBeforeManual?.has(a.id)) {
            nextIdx = options.snapshotBeforeManual.get(a.id);
            hasChange = true;
          }
          if (updates.has(a.id)) {
            nextIdx = updates.get(a.id);
            hasChange = true;
          }
          if (!hasChange) return a;
          const nextFormField = { ...(a.formField || {}) };
          if (nextIdx === undefined) {
            delete nextFormField.tabOrderIndex;
          } else {
            nextFormField.tabOrderIndex = nextIdx;
          }
          return { ...a, formField: nextFormField };
        });

      if (options?.skipHistory) {
        const next = applyUpdater(annotationsRef.current);
        annotationsRef.current = next;
        setAnnotations(next);
      } else {
        commitAnnotationsEdit(applyUpdater);
      }
    },
    [commitAnnotationsEdit, setAnnotations, updateActiveTabTabOrderMeta]
  );

  const handleExecuteFormButtonAction = useCallback(
    (annot: PdfAnnotation) => {
      const actionType = annot.formField?.buttonActionType || 'none';
      if (actionType === 'none') return;
      if (actionType === 'reset') {
        resetMatchingFormFieldsToDefaults({
          fieldNames: annot.formField?.buttonResetFields,
          exclude: annot.formField?.buttonResetExclude,
        });
        return;
      }
      if (actionType === 'print') {
        void handlePrintPdf();
        return;
      }
      if (actionType === 'goto') {
        const total = Math.max(1, numPagesRef.current || 1);
        const rawPage = annot.formField?.buttonActionPage ?? 1;
        const targetPage = Math.max(1, Math.min(total, Math.round(rawPage)));
        jumpToPage(targetPage, { historyLabel: 'Button Jump' });
        return;
      }
      if (actionType === 'uri') {
        const rawUrl = (annot.formField?.buttonActionUrl || '').trim();
        if (!/^(https?:\/\/|mailto:)/i.test(rawUrl)) {
          showToast('Button URL must start with http://, https://, or mailto:.');
          return;
        }
        const tauriGlobal = (window as unknown as {
          __TAURI__?: {
            opener?: { openUrl?: (url: string) => Promise<void> };
            shell?: { open?: (url: string) => Promise<void> };
          };
        }).__TAURI__;
        if (tauriGlobal?.opener?.openUrl) {
          void tauriGlobal.opener.openUrl(rawUrl).catch(() => {
            showToast(`Could not open URL: ${rawUrl}`);
          });
          return;
        }
        if (tauriGlobal?.shell?.open) {
          void tauriGlobal.shell.open(rawUrl).catch(() => {
            showToast(`Could not open URL: ${rawUrl}`);
          });
          return;
        }
        const link = document.createElement('a');
        link.href = rawUrl;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        document.body.appendChild(link);
        link.click();
        link.remove();
      }
    },
    [handlePrintPdf, jumpToPage, resetMatchingFormFieldsToDefaults, showToast]
  );

  const handleFillFormTabNavigate = useCallback(
    (currentAnnotId: string, shiftKey: boolean): boolean => {
      const tid = activeDocTabIdRef.current;
      const tab = tid ? docTabsRef.current.find((t) => t.id === tid) : undefined;
      const ordered = getOrderedFocusableFormFields(
        annotationsRef.current,
        tab?.pageTabOrders
      );
      if (ordered.length <= 1) return false;
      const curIdx = ordered.findIndex((a) => a.id === currentAnnotId);
      if (curIdx < 0) return false;
      const nextIdx = (curIdx + (shiftKey ? -1 : 1) + ordered.length) % ordered.length;
      const target = ordered[nextIdx];
      if (!target) return false;

      const tryFocus = (): boolean => {
        const selector = `[data-form-field-id="${target.id}"]`;
        const el = document.querySelector<HTMLElement>(selector);
        if (!el) return false;
        el.focus({ preventScroll: true });

        // Reset any hidden/clip ancestor scroll offsets (including viewport's hidden X axis)
        let anc: HTMLElement | null = el.parentElement;
        while (anc && anc !== document.body && anc !== document.documentElement) {
          const isMainVp = anc.hasAttribute('data-pdf-viewport');
          const cs = window.getComputedStyle(anc);
          if ((cs.overflowX === 'hidden' || cs.overflowX === 'clip') && anc.scrollLeft !== 0) {
            anc.scrollLeft = 0;
          }
          if ((cs.overflowY === 'hidden' || cs.overflowY === 'clip') && anc.scrollTop !== 0) {
            anc.scrollTop = 0;
          }
          if (isMainVp) break;
          anc = anc.parentElement;
        }

        // Pan ONLY the primary scrollable PDF viewport container if target lies outside visible bounds
        const vp =
          viewportRef.current ||
          el.closest<HTMLElement>('[data-pdf-viewport="true"]') ||
          (() => {
            let p: HTMLElement | null = el.parentElement;
            while (p && p !== document.body) {
              const cs = window.getComputedStyle(p);
              if (
                cs.overflowY === 'auto' ||
                cs.overflowY === 'scroll' ||
                cs.overflowX === 'auto' ||
                cs.overflowX === 'scroll'
              ) {
                return p;
              }
              p = p.parentElement;
            }
            return null;
          })();

        if (vp) {
          const vpRect = vp.getBoundingClientRect();
          const elRect = el.getBoundingClientRect();
          const margin = 28;
          const vpStyle = window.getComputedStyle(vp);

          if (vpStyle.overflowY === 'auto' || vpStyle.overflowY === 'scroll') {
            let nextScrollTop = vp.scrollTop;
            if (elRect.top < vpRect.top + margin) {
              nextScrollTop -= vpRect.top + margin - elRect.top;
            } else if (elRect.bottom > vpRect.bottom - margin) {
              nextScrollTop += elRect.bottom - (vpRect.bottom - margin);
            }
            const maxScrollTop = Math.max(0, vp.scrollHeight - vp.clientHeight);
            const clampedTop = Math.max(0, Math.min(maxScrollTop, nextScrollTop));
            if (Math.abs(clampedTop - vp.scrollTop) > 0.5) {
              vp.scrollTop = clampedTop;
            }
          }

          if (vpStyle.overflowX === 'auto' || vpStyle.overflowX === 'scroll') {
            let nextScrollLeft = vp.scrollLeft;
            if (elRect.left < vpRect.left + margin) {
              nextScrollLeft -= vpRect.left + margin - elRect.left;
            } else if (elRect.right > vpRect.right - margin) {
              nextScrollLeft += elRect.right - (vpRect.right - margin);
            }
            const maxScrollLeft = Math.max(0, vp.scrollWidth - vp.clientWidth);
            const clampedLeft = Math.max(0, Math.min(maxScrollLeft, nextScrollLeft));
            if (Math.abs(clampedLeft - vp.scrollLeft) > 0.5) {
              vp.scrollLeft = clampedLeft;
            }
          } else {
            if (vp.scrollLeft !== 0) {
              vp.scrollLeft = 0;
            }
            let deltaX = 0;
            if (elRect.left < vpRect.left + margin) {
              deltaX = elRect.left - (vpRect.left + margin);
            } else if (elRect.right > vpRect.right - margin) {
              deltaX = elRect.right - (vpRect.right - margin);
            }
            if (Math.abs(deltaX) > 0.5) {
              const pageEl =
                el.closest<HTMLElement>('[data-page-number]') ||
                pageRefs.current[target.pageNumber] ||
                null;
              const pageW = pageEl ? pageEl.getBoundingClientRect().width : 0;
              const maxPan = pageW > 0 ? Math.max(0, (pageW - vp.clientWidth) / 2) : 0;
              if (maxPan > 0.5) {
                const curPan =
                  localPanByPageRef.current[target.pageNumber] !== undefined
                    ? localPanByPageRef.current[target.pageNumber]
                    : globalPanXRef.current;
                const nextPanX = Math.max(-maxPan, Math.min(maxPan, curPan + deltaX));
                clearLocalPanByPage();
                globalPanXRef.current = nextPanX;
                setGlobalPanX(nextPanX);
                if (activeDocTabIdRef.current) {
                  tabScrollMapRef.current[activeDocTabIdRef.current] = {
                    left: nextPanX,
                    top: vp.scrollTop,
                  };
                }
              }
            }
          }
        }
        return true;
      };

      if (target.pageNumber === currentPageRef.current && tryFocus()) {
        return true;
      }

      if (target.pageNumber !== currentPageRef.current) {
        jumpToPage(target.pageNumber, { skipHistory: true });
      }
      let attempts = 0;
      const pollFocus = () => {
        if (tryFocus()) return;
        attempts += 1;
        if (attempts < 16) {
          window.setTimeout(pollFocus, 35);
        }
      };
      requestAnimationFrame(pollFocus);
      return true;
    },
    [clearLocalPanByPage, jumpToPage]
  );

  const handleConfirmApplyFormTextFormattingToAll = useCallback(() => {
    const sourceId = applyToAllFormTextSourceId;
    setApplyToAllFormTextSourceId(null);
    if (!sourceId) return;
    const sourceAnnot = annotationsRef.current.find((a) => a.id === sourceId);
    if (!sourceAnnot || !isTextCapableFormFieldType(sourceAnnot.type)) return;

    const srcStyle = sourceAnnot.style;
    const srcShrinkToFit = Boolean(sourceAnnot.formField?.shrinkToFit);
    const srcAlign = srcStyle.textAlign || sourceAnnot.textAlign || 'left';

    const targetCount = annotationsRef.current.filter((a) =>
      isTextCapableFormFieldType(a.type)
    ).length;

    commitAnnotationsEdit((prev) =>
      prev.map((annot) => {
        if (!isTextCapableFormFieldType(annot.type)) return annot;
        return {
          ...annot,
          textAlign: srcAlign,
          style: {
            ...annot.style,
            fontFamily: srcStyle.fontFamily,
            fontSize: srcStyle.fontSize,
            fontWeight: srcStyle.fontWeight,
            fontStyle: srcStyle.fontStyle,
            textColor: srcStyle.textColor,
            textAlign: srcAlign,
          },
          formField: {
            ...(annot.formField || {}),
            shrinkToFit: srcShrinkToFit,
          },
        };
      })
    );

    showToast(
      `Applied text formatting to all ${targetCount} text/choice form field${
        targetCount === 1 ? '' : 's'
      }.`
    );
  }, [applyToAllFormTextSourceId, commitAnnotationsEdit, showToast]);

  const activeFixFormState = useMemo(() => {
    if (!activeDocTabId) return undefined;
    return docTabs.find((t) => t.id === activeDocTabId)?.fixFormState;
  }, [docTabs, activeDocTabId]);

  const hasFormFields = useMemo(
    () => annotations.some((a) => isFormFieldType(a.type)),
    [annotations]
  );

  const handleRunFixForm = useCallback(
    async (customPageRange?: string) => {
      const tabId = activeDocTabIdRef.current;
      if (!tabId) return;

      const doc = pdfDoc ?? (await ensurePdfJsDoc(tabId, 'fix-form'));
      if (!doc) return;

      const totalPages = Math.max(1, numPages || doc.numPages);
      let targetPages: number[];
      if (customPageRange && customPageRange.trim()) {
        targetPages = parseTabOrderPageRange(customPageRange, totalPages);
        if (targetPages.length === 0) {
          showToast('Enter at least one valid page number (e.g. 1, 3-5).');
          return;
        }
      } else {
        targetPages = Array.from({ length: totalPages }, (_, i) => i + 1);
      }

      setFixFormRunning(true);
      try {
        const currentAnnotations = annotationsRef.current;
        const allPatches: Array<
          Awaited<ReturnType<typeof fixExistingFormFieldsOnPage>>['patches'][number]
        > = [];
        let pagesProcessed = 0;

        for (const p of targetPages) {
          const pageAnnots = currentAnnotations.filter((a) => a.pageNumber === p);
          const hasSingleLineTextField = pageAnnots.some(
            (a) => a.type === 'form-textfield' && !a.formField?.multiline
          );
          if (!hasSingleLineTextField) continue;

          const page = await doc.getPage(p);
          const pageOcr = ocrBlocksRef.current.filter((b) => b.pageNumber === p);
          const rasterLines = detectedLinesByPageRef.current[p] || [];

          const result = await fixExistingFormFieldsOnPage({
            page,
            pageNumber: p,
            existingPageAnnotations: pageAnnots,
            ocrBlocks: pageOcr,
            rasterLines,
            snapOffsetSettings,
          });
          pagesProcessed++;
          if (result.patches.length > 0) {
            allPatches.push(...result.patches);
          }
        }

        if (allPatches.length === 0) {
          showToast('No single-line text fields needed adjustment.');
          return;
        }

        const existingFixState = docTabsRef.current.find((t) => t.id === tabId)?.fixFormState;
        const prevSnapshots = existingFixState?.snapshotsByAnnotId || {};
        const nextSnapshots: Record<string, FixFormFieldSnapshot> = { ...prevSnapshots };
        const patchById = new Map(allPatches.map((p) => [p.annotId, p]));

        let newBaselineSnapped = 0;
        let newFontAdjusted = 0;
        let newHeightAdjusted = 0;
        let newAlignmentAdjusted = 0;

        for (const patch of allPatches) {
          if (!nextSnapshots[patch.annotId]) {
            const orig = currentAnnotations.find((a) => a.id === patch.annotId);
            if (orig) {
              nextSnapshots[patch.annotId] = {
                y: orig.y,
                height: orig.height,
                fontSize: orig.style?.fontSize,
                textAlign: orig.style?.textAlign ?? orig.textAlign,
                shrinkToFit: orig.formField?.shrinkToFit,
                scrollLongText: orig.formField?.scrollLongText,
              };
            }
            if (patch.changedFlags.baselineSnapped) newBaselineSnapped++;
            if (patch.changedFlags.fontAdjusted) newFontAdjusted++;
            if (patch.changedFlags.heightAdjusted) newHeightAdjusted++;
            if (patch.changedFlags.alignmentAdjusted) newAlignmentAdjusted++;
          }
        }

        commitAnnotationsEdit((prev) =>
          prev.map((a) => {
            const patch = patchById.get(a.id);
            if (!patch) return a;
            return {
              ...a,
              y: patch.nextY,
              height: patch.nextHeight,
              textAlign: patch.nextTextAlign,
              style: {
                ...a.style,
                fontSize: patch.nextFontSize,
                textAlign: patch.nextTextAlign,
              },
              formField: {
                ...(a.formField || {}),
                shrinkToFit: patch.nextShrinkToFit,
                scrollLongText: patch.nextScrollLongText,
              },
            };
          })
        );

        const nextSummary: FixFormSummary = existingFixState?.applied
          ? {
              totalFixed: Object.keys(nextSnapshots).length,
              baselineSnapped: existingFixState.summary.baselineSnapped + newBaselineSnapped,
              fontAdjusted: existingFixState.summary.fontAdjusted + newFontAdjusted,
              heightAdjusted: existingFixState.summary.heightAdjusted + newHeightAdjusted,
              alignmentAdjusted:
                existingFixState.summary.alignmentAdjusted + newAlignmentAdjusted,
              pagesProcessed: Math.max(existingFixState.summary.pagesProcessed, pagesProcessed),
            }
          : {
              totalFixed: allPatches.length,
              baselineSnapped: newBaselineSnapped,
              fontAdjusted: newFontAdjusted,
              heightAdjusted: newHeightAdjusted,
              alignmentAdjusted: newAlignmentAdjusted,
              pagesProcessed,
            };

        const nextFixState: FixFormTabState = {
          applied: true,
          snapshotsByAnnotId: nextSnapshots,
          summary: nextSummary,
        };

        setDocTabs((prev) =>
          prev.map((t) => (t.id === tabId ? { ...t, fixFormState: nextFixState } : t))
        );
        setShowFixFormModal(false);
        showToast(
          `Fixed ${allPatches.length} text field${allPatches.length === 1 ? '' : 's'} across ${pagesProcessed} page${pagesProcessed === 1 ? '' : 's'}.`
        );
      } catch (err) {
        console.error('Fix Form failed:', err);
        showToast('Fix Form encountered an error while analyzing this document.');
      } finally {
        setFixFormRunning(false);
      }
    },
    [
      commitAnnotationsEdit,
      detectedLinesByPageRef,
      ensurePdfJsDoc,
      numPages,
      ocrBlocksRef,
      pdfDoc,
      showToast,
      snapOffsetSettings,
    ]
  );

  const handleRestoreFixForm = useCallback(() => {
    const tabId = activeDocTabIdRef.current;
    if (!tabId) return;
    const fixState = docTabsRef.current.find((t) => t.id === tabId)?.fixFormState;
    if (!fixState?.applied) return;

    const snapshots = fixState.snapshotsByAnnotId || {};
    if (Object.keys(snapshots).length > 0) {
      commitAnnotationsEdit((prev) =>
        prev.map((a) => {
          const snap = snapshots[a.id];
          if (!snap) return a;
          const nextStyle: AnnotationStyle = { ...a.style };
          if (snap.fontSize !== undefined) {
            nextStyle.fontSize = snap.fontSize;
          }
          if (snap.textAlign !== undefined) {
            nextStyle.textAlign = snap.textAlign;
          } else {
            delete nextStyle.textAlign;
          }
          const nextFormField: FormFieldConfig = { ...(a.formField || {}) };
          if (snap.shrinkToFit !== undefined) {
            nextFormField.shrinkToFit = snap.shrinkToFit;
          } else {
            delete nextFormField.shrinkToFit;
          }
          if (snap.scrollLongText !== undefined) {
            nextFormField.scrollLongText = snap.scrollLongText;
          } else {
            delete nextFormField.scrollLongText;
          }
          return {
            ...a,
            y: snap.y,
            height: snap.height,
            textAlign: snap.textAlign,
            style: nextStyle,
            formField: nextFormField,
          };
        })
      );
    }

    setDocTabs((prev) =>
      prev.map((t) => (t.id === tabId ? { ...t, fixFormState: undefined } : t))
    );
    setShowFixFormModal(false);
    showToast('Restored original form layout (typed text preserved)');
  }, [commitAnnotationsEdit, showToast]);

  const handleRecordRecentFormValue = useCallback((rawValue: string) => {
    const trimmed = rawValue.trim();
    if (!trimmed) return;
    const lower = trimmed.toLowerCase();
    setRecentFormValues((prev) => {
      if (prev.length > 0 && prev[0].trim().toLowerCase() === lower) {
        return prev;
      }
      return [trimmed, ...prev.filter((item) => item.trim().toLowerCase() !== lower)];
    });
  }, []);

  const handleAddTextToSavedText = useCallback(
    (rawText: string) => {
      const trimmed = rawText.trim();
      if (!trimmed) return;
      setSavedTextEntries((prev) => [
        ...prev,
        {
          id: `saved-text-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          kind: 'text',
          text: trimmed,
          visible: true,
          allowSplitting: true,
        },
      ]);
      showToast('Added to Saved Text');
    },
    [showToast]
  );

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

  // Structural Page Operations, Split Export, Page Groups, and Flatten
  const {
    handleInsertBlank,
    handleResizePage,
    handleMergeExternalPdf,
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
    pageOpActivityStatus,
  } = useStructuralPageOps({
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
    isReadOnlyRef: activeIsReadOnlyRef,
  });

  // Annotations CRUD + Smart Contextual Ribbon Flow
  const activeEmptyTypewriter = useMemo(() => {
    if (selectedAnnotations.length !== 1) return null;
    const a = selectedAnnotations[0];
    return a.type === 'typewriter' && !(a.text || '').trim() ? a : null;
  }, [selectedAnnotations]);
  viewportDelegatesRef.current.activeEmptyTypewriterId = activeEmptyTypewriter?.id ?? null;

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

  const displayedPresetId = useMemo(() => {
    if (selectedAnnotations.length > 0) {
      let sharedId: string | null = null;
      for (let i = 0; i < selectedAnnotations.length; i++) {
        const item = selectedAnnotations[i];
        const itemTool = toolKeyForAnnotation(item);
        const itemPresets = getPresetsForTool(itemTool, toolPresets);
        const matchedId = resolveAnnotationPresetId(item, itemPresets);
        if (!matchedId) return null;
        if (i === 0) {
          sharedId = matchedId;
        } else if (matchedId !== sharedId) {
          return null;
        }
      }
      return sharedId;
    }
    if (!presetScopeTool) return null;
    const savedId = toolActivePresets[presetScopeTool];
    if (savedId && activePresets.some((p) => p.id === savedId)) {
      return savedId;
    }
    const lockedPreset = getLockedPresetForTool(presetScopeTool);
    if (lockedPreset) {
      return lockedPreset.id;
    }
    return null;
  }, [selectedAnnotations, toolPresets, presetScopeTool, toolActivePresets, activePresets]);

  if (annotationActionsDelegatesRef.current) {
    annotationActionsDelegatesRef.current.presetScopeTool = presetScopeTool;
    annotationActionsDelegatesRef.current.activePresetId = displayedPresetId;
    annotationActionsDelegatesRef.current.toolPresets = toolPresets;
    annotationActionsDelegatesRef.current.getCreationPresetIdForTool = (tool: ToolId) => {
      const list = getPresetsForTool(tool, toolPresets);
      const savedId = toolActivePresets[tool];
      if (savedId && list.some((p) => p.id === savedId)) {
        return savedId;
      }
      return getLockedPresetForTool(tool)?.id ?? null;
    };
  }

  const isSignatureFormatContext = useMemo(() => {
    if (selectedAnnotations.length > 0) {
      return selectedAnnotations.every((a) => a.type === 'signature');
    }
    return presetScopeTool === 'signature';
  }, [selectedAnnotations, presetScopeTool]);

  const handleSelectTool = useCallback(
    (tool: ToolId, isMultiClick = false, options?: { keepCurrentTab?: boolean }) => {
      if (
        activeIsReadOnlyRef.current &&
        tool !== 'hand' &&
        tool !== 'text-select' &&
        tool !== 'annot-select'
      ) {
        return;
      }
      if (tool === 'flat-edit' && viewModeRef.current === 'form') {
        setActiveTool('hand');
        return;
      }
      if (activeToolRef.current === 'flat-edit' && tool !== 'flat-edit') {
        const activePara = flatEditParagraphSessionRef.current;
        if (activePara && !committingFlatParagraphRef.current) {
          const primaryLine = activePara.lines[0];
          const isDirty =
            activePara.draftText !== activePara.originalText ||
            activePara.fontId !== null ||
            Boolean(activePara.boldEdited) ||
            Boolean(activePara.italicEdited) ||
            Boolean(activePara.lineHeightEdited) ||
            activePara.letterSpacingPt !== 0 ||
            (primaryLine !== undefined &&
              (activePara.align !== primaryLine.detectedAlign ||
                Math.abs(activePara.fontSizePt - (primaryLine.fontSizePt || 12)) > 0.05 ||
                activePara.fillColorHex.toUpperCase() !==
                  (primaryLine.fillColorHex || '#0F172A').toUpperCase()));
          if (isDirty) {
            void handleCommitFlatEditParagraphRef.current?.({ exitToHand: false });
          }
        }
      }
      if (tool !== 'typewriter') {
        resetTypewriterToLockedPreset();
      } else if (activeTool !== 'typewriter') {
        maybeResetTypewriterIfIdle();
      }
      setPendingCursorPaste(null);
      const keepTab = Boolean(options?.keepCurrentTab);

      // Instant Text Highlight or Area Highlight when PDF text is currently selected
      if (
        !activeIsReadOnlyRef.current &&
        (tool === 'highlight' || tool === 'area-highlight') &&
        !isMultiClick
      ) {
        const selectionPages = extractActivePdfTextSelectionGeometry(viewportRef.current);
        if (selectionPages.length > 0) {
          if (viewModeRef.current === 'form') {
            maybeAutoUnlockNonFormMarkups(tool);
          }
          const now = Date.now();
          const createdAnnotations: PdfAnnotation[] =
            tool === 'highlight'
              ? selectionPages.map((selPage, idx) => ({
                  id: `hl-${now}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
                  type: 'highlight' as const,
                  pageNumber: selPage.pageNumber,
                  x: selPage.bounds.x,
                  y: selPage.bounds.y,
                  width: selPage.bounds.width,
                  height: selPage.bounds.height,
                  rects: selPage.mergedRects,
                  text: selPage.text,
                  style: {
                    ...(toolStyles.highlight || INITIAL_TOOL_STYLES.highlight || DEFAULT_STYLE),
                  },
                  createdAt: now,
                }))
              : selectionPages.map((selPage, idx) => {
                  const dim = pageDimensionsRef.current[selPage.pageNumber];
                  const pageW = Math.max(1, dim?.width || 612);
                  const pageH = Math.max(1, dim?.height || 792);
                  const padXPt = 2;
                  const padYPt = 1.5;
                  const x1Pt = Math.max(0, selPage.bounds.x * pageW - padXPt);
                  const y1Pt = Math.max(0, selPage.bounds.y * pageH - padYPt);
                  const x2Pt = Math.min(
                    pageW,
                    (selPage.bounds.x + selPage.bounds.width) * pageW + padXPt
                  );
                  const y2Pt = Math.min(
                    pageH,
                    (selPage.bounds.y + selPage.bounds.height) * pageH + padYPt
                  );
                  return {
                    id: `area-hl-${now}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
                    type: 'area-highlight' as const,
                    pageNumber: selPage.pageNumber,
                    x: x1Pt / pageW,
                    y: y1Pt / pageH,
                    width: Math.max(0.005, (x2Pt - x1Pt) / pageW),
                    height: Math.max(0.005, (y2Pt - y1Pt) / pageH),
                    style: {
                      ...(toolStyles['area-highlight'] ||
                        INITIAL_TOOL_STYLES['area-highlight'] ||
                        DEFAULT_STYLE),
                    },
                    createdAt: now,
                  };
                });

          recordHistory();
          setAnnotations((prev) => [...prev, ...createdAnnotations]);
          setSelectedAnnotationIds(createdAnnotations.map((a) => a.id));
          window.getSelection()?.removeAllRanges();
          return;
        }
      }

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
        maybeAutoUnlockNonFormMarkups('typewriter');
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
        if (isMultiClick) {
          if (!keepTab) dismissContextualTab();
          return;
        }
        if (tool === 'typewriter') {
          resetTypewriterToLockedPreset();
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
        if (!keepTab) {
          dismissContextualTab();
        }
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
        maybeAutoUnlockNonFormMarkups(tool);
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
      if (tool === 'flat-edit') {
        setFlatEditSelection(null);
        setActiveTab('format');
      } else if (!keepTab) {
        dismissContextualTab();
      }
    },
    [
      activeTool,
      activeEmptyTypewriter,
      discardEmptyTypewriter,
      dismissContextualTab,
      maybeAutoUnlockNonFormMarkups,
      maybeResetTypewriterIfIdle,
      pendingTypewriterText,
      recordHistory,
      resetTypewriterToLockedPreset,
      savedTextWidget.isDetached,
      savedTextPins.detached,
      savedTextPins.docked,
      setActiveTab,
      setAnnotations,
      setSelectedAnnotationIds,
      toolStyles,
    ]
  );

  // Guard 'flat-edit' whenever Read-Only or Form Mode activates
  useEffect(() => {
    if ((activeIsReadOnly || viewMode === 'form') && activeTool === 'flat-edit') {
      setActiveTool('hand');
      setFlatEditSelection(null);
      setFlatEditInlineEditing(false);
      setFlatEditMixedStyleConfirmOpen(false);
      setFlatEditParagraphSession(null);
      setActiveTab(getNonContextualFallbackTab());
    }
  }, [activeIsReadOnly, viewMode, activeTool, getNonContextualFallbackTab, setActiveTab, setActiveTool]);

  // Clear flat-edit selection whenever leaving flat-edit tool (committing dirty inline paragraph edits)
  useEffect(() => {
    if (activeTool !== 'flat-edit') {
      setFlatEditSelection(null);
      setFlatEditMixedStyleConfirmOpen(false);
      const activePara = flatEditParagraphSessionRef.current;
      if (activePara && !committingFlatParagraphRef.current) {
        const primaryLine = activePara.lines[0];
        const isDirty =
          activePara.draftText !== activePara.originalText ||
          activePara.fontId !== null ||
          Boolean(activePara.boldEdited) ||
          Boolean(activePara.italicEdited) ||
          Boolean(activePara.lineHeightEdited) ||
          activePara.letterSpacingPt !== 0 ||
          (primaryLine !== undefined &&
            (activePara.align !== primaryLine.detectedAlign ||
              Math.abs(activePara.fontSizePt - (primaryLine.fontSizePt || 12)) > 0.05 ||
              activePara.fillColorHex.toUpperCase() !==
                (primaryLine.fillColorHex || '#0F172A').toUpperCase()));
        if (isDirty) {
          void handleCommitFlatEditParagraphRef.current?.({ exitToHand: false });
          return;
        }
      }
      if (!committingFlatParagraphRef.current) {
        setFlatEditInlineEditing(false);
        setFlatEditParagraphSession(null);
        flatEditActivePersistedParagraphIdRef.current = null;
      }
    }
  }, [activeTool]);

  // Clear any active inline paragraph session when switching tabs or after PDF revision changes
  useEffect(() => {
    setFlatEditParagraphSession(null);
    setFlatEditMixedStyleConfirmOpen(false);
  }, [activeDocTabId, pdfDocRevision]);

  // Single-layer mutual exclusion: selecting any React annotation clears flat PDF selection.
  // Simultaneous mixed-layer selection across React annotations and Rust PDFium flat objects
  // is intentionally disabled to prevent cross-engine drag and undo conflicts.
  useEffect(() => {
    if (selectedAnnotationIds.length > 0 && flatEditSelection !== null) {
      setFlatEditSelection(null);
    }
  }, [selectedAnnotationIds.length, flatEditSelection]);

  const handleSelectFlatEditItems = useCallback(
    (pageNumber: number, itemIds: string[], selectedObjects: FlatEditableItem[]) => {
      // Simultaneous mixed-layer selection across React annotations and Rust PDFium flat objects
      // is intentionally disabled to prevent cross-engine drag and undo conflicts.
      if (itemIds.length > 0 && selectedAnnotationIdsRef.current.length > 0) {
        setSelectedAnnotationIds([]);
      }
      setFlatEditSelection(
        itemIds.length > 0 ? { pageNumber, itemIds, objects: selectedObjects } : null
      );
    },
    [selectedAnnotationIdsRef, setSelectedAnnotationIds]
  );

  const commitFlatEditMutation = useCallback(
    async (
      pageNumber: number,
      result: FlatEditMutationResult,
      label = 'Edit Flat PDF'
    ): Promise<void> => {
      const docKey = activeDocTabIdRef.current;
      if (!docKey) return;

      const snapshotKey = result.undoSnapshotKey;
      const topUndo = undoStackRef.current[undoStackRef.current.length - 1];
      const alreadyCoalescedTop =
        Boolean(snapshotKey) &&
        topUndo !== undefined &&
        !Array.isArray(topUndo) &&
        topUndo.kind === 'structural' &&
        topUndo.blobKey === snapshotKey;

      if (snapshotKey && !alreadyCoalescedTop) {
        await pushStructuralUndoPoint({
          tabId: docKey,
          label,
          rustSnapshotKey: snapshotKey,
          cacheOp: { kind: 'flat-edit', pages: [pageNumber] },
          preAnnotations: annotationsRef.current,
          prePageQueues: pageQueuesRef.current,
          preActiveQueueId: activePageQueueIdRef.current,
          focusPage: pageNumber,
          prePageDimensions: pageDimensionsRef.current,
          preImportedPageGroups: importedPageGroupsRef.current,
          preOcrBlocks: ocrBlocksRef.current,
          preOcrPageMeta: ocrPageMetaRef.current,
          preDetectedLinesByPage: detectedLinesByPageRef.current,
        });
      }

      releaseLazyPdfJsDocForTab(docKey, { destroyInCache: true });
      await pageRenderCache.applyStructuralCacheTransform(
        docKey,
        { kind: 'flat-edit', pages: [pageNumber] },
        'forward'
      );
      pageRenderCache.markPdfiumDocRegisteredExternally(docKey, result.nextRevision);
      markTabRustDocAhead(docKey);
      clearPageDataHubRevision(docKey, result.nextRevision);
      invalidateDocSnapTargets(docKey);
      clearFlatPageInspectionCache(docKey, pageNumber);
      setPdfDoc(null);
      setPdfDocRevision(result.nextRevision);
      setDocTabs((prevTabs) =>
        prevTabs.map((t) =>
          t.id === docKey
            ? {
                ...t,
                pdfDoc: null,
                pdfDocRevision: result.nextRevision,
              }
            : t
        )
      );
    },
    [
      activeDocTabIdRef,
      activePageQueueIdRef,
      annotationsRef,
      detectedLinesByPageRef,
      importedPageGroupsRef,
      markTabRustDocAhead,
      ocrBlocksRef,
      ocrPageMetaRef,
      pageDimensionsRef,
      pageQueuesRef,
      pushStructuralUndoPoint,
      undoStackRef,
    ]
  );

  const handleFlatEditInspectionLoaded = useCallback(
    (pageNumber: number, result: FlatPageInspectionResult) => {
      const tabId = activeDocTabIdRef.current;
      if (!tabId) return;

      const metaKey = `${tabId}::${pageNumber}`;
      setFlatEditPageMetaByKey((prev) => {
        const existing = prev[metaKey];
        if (
          existing &&
          existing.isLikelyScan === result.pageClassification.isLikelyScan &&
          existing.pathsTruncated === result.pathsTruncated &&
          existing.shownCount === result.paths.length &&
          existing.totalPathCount === result.totalPathCount &&
          existing.widthPt === result.widthPt &&
          existing.heightPt === result.heightPt
        ) {
          return prev;
        }
        return {
          ...prev,
          [metaKey]: {
            pageNumber,
            isLikelyScan: result.pageClassification.isLikelyScan,
            pathsTruncated: result.pathsTruncated,
            shownCount: result.paths.length,
            totalPathCount: result.totalPathCount,
            widthPt: result.widthPt,
            heightPt: result.heightPt,
          },
        };
      });

      // Keep selected flat objects freshly synced with re-inspected geometry/styles after edits.
      // Rust assigns positional array-index IDs (txt_0_5, ...), so never re-select blindly by ID;
      // verify same kind + tight geometric overlap (IoU >= 0.55 or center distance <= 0.015) and drop
      // any object that no longer matches.
      const computeBoundsIoU = (a: FlatBoundsNorm, b: FlatBoundsNorm): number => {
        const ax1 = a.x;
        const ay1 = a.y;
        const ax2 = a.x + Math.max(0, a.width);
        const ay2 = a.y + Math.max(0, a.height);
        const bx1 = b.x;
        const by1 = b.y;
        const bx2 = b.x + Math.max(0, b.width);
        const by2 = b.y + Math.max(0, b.height);
        const interW = Math.max(0, Math.min(ax2, bx2) - Math.max(ax1, bx1));
        const interH = Math.max(0, Math.min(ay2, by2) - Math.max(ay1, by1));
        const interArea = interW * interH;
        if (interArea <= 0) return 0;
        const areaA = Math.max(0, ax2 - ax1) * Math.max(0, ay2 - ay1);
        const areaB = Math.max(0, bx2 - bx1) * Math.max(0, by2 - by1);
        const unionArea = areaA + areaB - interArea;
        return unionArea > 0 ? interArea / unionArea : 0;
      };
      const computeBoundsCenterDist = (a: FlatBoundsNorm, b: FlatBoundsNorm): number => {
        const acx = a.x + a.width * 0.5;
        const acy = a.y + a.height * 0.5;
        const bcx = b.x + b.width * 0.5;
        const bcy = b.y + b.height * 0.5;
        return Math.hypot(acx - bcx, acy - bcy);
      };

      setFlatEditSelection((prev) => {
        if (!prev || prev.pageNumber !== pageNumber || prev.objects.length === 0) {
          return prev;
        }
        const allItems: FlatEditableItem[] = [
          ...result.textLines.map((line) => ({
            kind: 'text' as const,
            id: line.id,
            boundsNorm: line.boundsNorm,
            objectPaths: line.objectPaths,
            isSharedForm: line.isSharedForm,
            inFormXObject: line.inFormXObject,
            line,
          })),
          ...result.images.map((image) => ({
            kind: 'image' as const,
            id: image.id,
            boundsNorm: image.boundsNorm,
            objectPaths: [image.objectPath],
            isSharedForm: image.isSharedForm,
            inFormXObject: image.inFormXObject,
            image,
          })),
          ...result.paths.map((path) => ({
            kind: 'shape' as const,
            id: path.id,
            boundsNorm: path.boundsNorm,
            objectPaths: [path.objectPath],
            isSharedForm: path.isSharedForm,
            inFormXObject: path.inFormXObject,
            path,
          })),
        ];

        const refreshed: FlatEditableItem[] = [];
        const usedIds = new Set<string>();
        for (const oldObj of prev.objects) {
          let best: FlatEditableItem | null = null;
          let bestIoU = -1;
          let bestDist = Infinity;

          for (const cand of allItems) {
            if (cand.kind !== oldObj.kind || usedIds.has(cand.id)) continue;
            const iou = computeBoundsIoU(oldObj.boundsNorm, cand.boundsNorm);
            const dist = computeBoundsCenterDist(oldObj.boundsNorm, cand.boundsNorm);
            if (iou < 0.55 && dist > 0.015) continue;
            if (
              iou > bestIoU + 1e-6 ||
              (Math.abs(iou - bestIoU) <= 1e-6 && dist < bestDist)
            ) {
              best = cand;
              bestIoU = iou;
              bestDist = dist;
            }
          }

          if (best) {
            usedIds.add(best.id);
            refreshed.push(best);
          }
        }
        if (refreshed.length === 0) return null;
        return {
          pageNumber,
          itemIds: refreshed.map((o) => o.id),
          objects: refreshed,
        };
      });

      // Prune any remembered joined paragraphs on this page whose lines have all been deleted
      setDocTabs((prevTabs) => {
        const targetTab = prevTabs.find((t) => t.id === tabId);
        const existingParas = targetTab?.flatJoinedParagraphs;
        if (!existingParas || existingParas.length === 0) return prevTabs;
        const nextParas = existingParas.filter((para) => {
          if (para.pageNumber !== pageNumber) return true;
          const b = para.unionBoundsNorm;
          const rx1 = b.x;
          const ry1 = b.y;
          const rx2 = b.x + b.width;
          const ry2 = b.y + b.height;
          return result.textLines.some((line) => {
            const cx = line.boundsNorm.x + line.boundsNorm.width * 0.5;
            const cy = line.boundsNorm.y + line.boundsNorm.height * 0.5;
            return cx >= rx1 && cx <= rx2 && cy >= ry1 && cy <= ry2;
          });
        });
        if (nextParas.length === existingParas.length) return prevTabs;
        return prevTabs.map((t) =>
          t.id === tabId
            ? {
                ...t,
                flatJoinedParagraphs: nextParas.length > 0 ? nextParas : undefined,
              }
            : t
        );
      });

      if (pageNumber !== currentPageRef.current) return;

      let shown = flatEditNoticeShownByTabRef.current.get(tabId);
      if (!shown) {
        shown = { scanned: false, pathsTruncated: false };
        flatEditNoticeShownByTabRef.current.set(tabId, shown);
      }

      if (result.pageClassification.isLikelyScan && !shown.scanned) {
        shown.scanned = true;
        setFlatEditModal((prev) => prev ?? { kind: 'scanned-page', pageNumber });
      } else if (result.pathsTruncated && !shown.pathsTruncated) {
        shown.pathsTruncated = true;
        setFlatEditModal(
          (prev) =>
            prev ?? {
              kind: 'paths-truncated',
              pageNumber,
              shownCount: result.paths.length,
              totalPathCount: result.totalPathCount,
            }
        );
      }
    },
    [activeDocTabIdRef, currentPageRef]
  );

  const ensureFlatEditSystemFonts = useCallback(
    async (forceRefresh = false): Promise<SystemFontEntry[]> => {
      if (!forceRefresh && flatEditFontsLoadedRef.current && flatEditSystemFontsRef.current.length > 0) {
        return flatEditSystemFontsRef.current;
      }
      if (!forceRefresh && flatEditFontsInFlightRef.current) {
        return flatEditFontsInFlightRef.current;
      }
      const desktop = getDesktopBridge();
      if (!desktop?.flatEditListSystemFonts) {
        return flatEditSystemFontsRef.current;
      }
      const pending = desktop
        .flatEditListSystemFonts()
        .then((list) => {
          const valid = Array.isArray(list) ? list : [];
          flatEditFontsLoadedRef.current = true;
          flatEditSystemFontsRef.current = valid;
          setFlatEditSystemFonts(valid);
          // Register browser @font-face for any imported custom .ttf/.otf fonts so regular
          // Typewriter/Textbox/Callout annotations and Edit Flat PDF preview them accurately.
          for (const entry of valid) {
            if (entry.source === 'custom') {
              void registerCustomFlatEditFontFace(entry).then((css) => {
                if (css) setFlatEditCustomFontVersion((v) => v + 1);
              });
            }
          }
          return valid;
        })
        .catch((err) => {
          console.warn('[HezPDF] flatEditListSystemFonts failed:', err);
          return flatEditSystemFontsRef.current;
        })
        .finally(() => {
          if (flatEditFontsInFlightRef.current === pending) {
            flatEditFontsInFlightRef.current = null;
          }
        });
      flatEditFontsInFlightRef.current = pending;
      return pending;
    },
    []
  );

  const handleLoadFlatEditFontFile = useCallback(async (): Promise<SystemFontEntry | null> => {
    const desktop = getDesktopBridge();
    if (!desktop?.pickFontFileDialog || !desktop?.flatEditLoadFontFile) return null;
    const pickedPath = await desktop.pickFontFileDialog();
    if (!pickedPath) return null;
    const loaded = await desktop.flatEditLoadFontFile(pickedPath);
    await ensureFlatEditSystemFonts(true);
    void registerCustomFlatEditFontFace(loaded).then((css) => {
      if (css) setFlatEditCustomFontVersion((v) => v + 1);
    });
    return loaded;
  }, [ensureFlatEditSystemFonts]);

  const handleFlatEditMissingGlyphsError = useCallback(
    (
      line: FlatTextLineObject,
      newText: string,
      errorMessage: string,
      context?: FlatMissingGlyphsContext
    ) => {
      const pageNumber = context?.pageNumber ?? currentPageRef.current;
      setFlatEditMissingGlyphRequest({
        pageNumber,
        line,
        newText,
        errorMessage,
        selectionRange: context?.selectionRange ?? null,
        isParagraph: context?.isParagraph ?? newText.includes('\n'),
        paragraphRequest: context?.paragraphRequest ?? null,
        mode: 'missing-glyphs',
      });
    },
    [currentPageRef]
  );

  const handleApplyFlatTextStyle = useCallback(
    async (patch: {
      fontId?: string | null;
      fontSizePt?: number | null;
      bold?: boolean | null;
      italic?: boolean | null;
      fillColorHex?: string | null;
      letterSpacingPt?: number | null;
      align?: 'left' | 'center' | 'right';
    }): Promise<void> => {
      // Live-update active inline Join-into-Paragraph session directly on canvas before commit
      if (flatEditParagraphSessionRef.current) {
        const activeSession = flatEditParagraphSessionRef.current;
        if (patch.fontId) {
          const foundFont = flatEditSystemFontsRef.current.find((f) => f.id === patch.fontId);
          if (foundFont && foundFont.source === 'custom') {
            void registerCustomFlatEditFontFace(foundFont, activeSession.draftText).then((css) => {
              if (css) setFlatEditCustomFontVersion((v) => v + 1);
            });
          }
        }
        setFlatEditParagraphSession((prev) => {
          if (!prev) return null;
          let nextFontId = prev.fontId;
          let nextFontName = prev.fontName;
          if (patch.fontId !== undefined) {
            nextFontId = patch.fontId ?? null;
            if (patch.fontId) {
              const foundFont = flatEditSystemFontsRef.current.find((f) => f.id === patch.fontId);
              if (foundFont) {
                nextFontName = foundFont.displayName || foundFont.family;
              }
            }
          }
          const hasBoldPatch = patch.bold !== undefined && patch.bold !== null;
          const hasItalicPatch = patch.italic !== undefined && patch.italic !== null;
          return {
            ...prev,
            fontId: nextFontId,
            fontName: nextFontName,
            fontSizePt:
              patch.fontSizePt !== undefined && patch.fontSizePt !== null
                ? patch.fontSizePt
                : prev.fontSizePt,
            fillColorHex:
              patch.fillColorHex !== undefined && patch.fillColorHex !== null
                ? patch.fillColorHex
                : prev.fillColorHex,
            isBold: hasBoldPatch ? patch.bold! : prev.isBold,
            isItalic: hasItalicPatch ? patch.italic! : prev.isItalic,
            boldEdited: Boolean(prev.boldEdited) || hasBoldPatch,
            italicEdited: Boolean(prev.italicEdited) || hasItalicPatch,
            letterSpacingPt:
              patch.letterSpacingPt !== undefined && patch.letterSpacingPt !== null
                ? patch.letterSpacingPt
                : prev.letterSpacingPt,
            align: patch.align ?? prev.align,
          };
        });
        return;
      }

      const docKey = activeDocTabIdRef.current;
      if (!docKey || !flatEditSelection) return;
      const textItems = flatEditSelection.objects.filter(
        (o): o is Extract<FlatEditableItem, { kind: 'text' }> => o.kind === 'text'
      );
      if (textItems.length === 0) return;

      const shared = textItems.find((o) => o.isSharedForm);
      if (shared) {
        setFlatEditModal({ kind: 'shared-form', objectLabel: 'text line' });
        return;
      }

      const desktop = getDesktopBridge();
      if (!desktop?.flatEditUpdateTextLine) return;

      const pageNumber = flatEditSelection.pageNumber;
      const coalesceKey =
        textItems.length > 1
          ? `flat-style-${pageNumber}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
          : null;

      let lastResult: FlatEditMutationResult | null = null;
      for (const item of textItems) {
        const line = item.line;
        const req: FlatUpdateTextLineRequest = {
          objectPaths: line.objectPaths,
          newText: line.text,
          align: patch.align ?? line.detectedAlign,
          fontId: patch.fontId ?? null,
          replacementScope: patch.fontId ? 'whole-block' : undefined,
          fontSizePt: patch.fontSizePt ?? null,
          fillColorHex: patch.fillColorHex ?? null,
          bold: patch.bold ?? null,
          italic: patch.italic ?? null,
          letterSpacingPt: patch.letterSpacingPt ?? null,
          coalesceKey,
        };
        try {
          lastResult = await desktop.flatEditUpdateTextLine(docKey, pageNumber - 1, req);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err ?? '');
          if (msg.includes('SHARED_FORM_XOBJECT')) {
            setFlatEditModal({ kind: 'shared-form', objectLabel: 'text line' });
            break;
          }
          if (msg.includes('MISSING_FONT_VARIANT')) {
            const desiredBold = patch.bold !== undefined && patch.bold !== null ? patch.bold : line.isBold;
            const desiredItalic =
              patch.italic !== undefined && patch.italic !== null ? patch.italic : line.isItalic;
            const requestedVariant =
              desiredBold && desiredItalic
                ? 'Bold Italic'
                : desiredBold
                ? 'Bold'
                : desiredItalic
                ? 'Italic'
                : 'Regular';
            setFlatEditModal({
              kind: 'missing-font-variant',
              fontName: line.fontName || line.rawFontName || 'PDF Font',
              requestedVariant,
              line,
              pageNumber,
              desiredBold,
              desiredItalic,
            });
            break;
          }
          if (msg.includes('MISSING_GLYPHS')) {
            setFlatEditMissingGlyphRequest({
              pageNumber,
              line,
              newText: line.text,
              errorMessage: msg,
              pendingStylePatch: patch,
              mode: 'missing-glyphs',
            });
            break;
          }
          console.error('[HezPDF] flatEditUpdateTextLine (style) failed:', err);
          setFlatEditModal({
            kind: 'error',
            title: 'Could Not Format PDF Text',
            message: msg || 'An unexpected error occurred while updating this PDF text line.',
          });
          break;
        }
      }

      if (lastResult) {
        await commitFlatEditMutation(pageNumber, lastResult, 'Format flat PDF text');
      }
    },
    [activeDocTabIdRef, flatEditSelection, commitFlatEditMutation]
  );

  const upsertTabFlatJoinedParagraph = useCallback(
    (tabId: string, entry: PersistedFlatJoinedParagraph) => {
      const margin = 0.004;
      const x1 = Math.max(0, entry.unionBoundsNorm.x - margin);
      const y1 = Math.max(0, entry.unionBoundsNorm.y - margin);
      const x2 = Math.min(1, entry.unionBoundsNorm.x + entry.unionBoundsNorm.width + margin);
      const y2 = Math.min(1, entry.unionBoundsNorm.y + entry.unionBoundsNorm.height + margin);
      const expanded: PersistedFlatJoinedParagraph = {
        ...entry,
        unionBoundsNorm: {
          x: x1,
          y: y1,
          width: Math.max(0.005, x2 - x1),
          height: Math.max(0.005, y2 - y1),
        },
      };

      const overlapsSignificantly = (
        a: PersistedFlatJoinedParagraph['unionBoundsNorm'],
        b: PersistedFlatJoinedParagraph['unionBoundsNorm']
      ): boolean => {
        const ax2 = a.x + a.width;
        const ay2 = a.y + a.height;
        const bx2 = b.x + b.width;
        const by2 = b.y + b.height;
        const iw = Math.max(0, Math.min(ax2, bx2) - Math.max(a.x, b.x));
        const ih = Math.max(0, Math.min(ay2, by2) - Math.max(a.y, b.y));
        const inter = iw * ih;
        if (inter <= 0) return false;
        const areaA = a.width * a.height;
        const areaB = b.width * b.height;
        const union = areaA + areaB - inter;
        if (union > 0 && inter / union >= 0.35) return true;
        const acx = a.x + a.width * 0.5;
        const acy = a.y + a.height * 0.5;
        const bcx = b.x + b.width * 0.5;
        const bcy = b.y + b.height * 0.5;
        return (
          (acx >= b.x && acx <= bx2 && acy >= b.y && acy <= by2) ||
          (bcx >= a.x && bcx <= ax2 && bcy >= a.y && bcy <= ay2)
        );
      };

      setDocTabs((prevTabs) =>
        prevTabs.map((t) => {
          if (t.id !== tabId) return t;
          const existing = t.flatJoinedParagraphs ?? [];
          const filtered = existing.filter(
            (p) =>
              p.id !== expanded.id &&
              (p.pageNumber !== expanded.pageNumber ||
                !overlapsSignificantly(p.unionBoundsNorm, expanded.unionBoundsNorm))
          );
          return {
            ...t,
            flatJoinedParagraphs: [...filtered, expanded],
          };
        })
      );
    },
    []
  );

  const startFlatInlineParagraphSession = useCallback(
    (
      pageNumber: number,
      lines: FlatTextLineObject[],
      persisted?: PersistedFlatJoinedParagraph
    ) => {
      if (lines.length < 2) return;
      const shared = lines.find((l) => l.isSharedForm);
      if (shared) {
        setFlatEditModal({ kind: 'shared-form', objectLabel: 'text line' });
        return;
      }
      const sorted = sortFlatTextLinesTopToBottom(lines);
      const primary = sorted[0];
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const l of sorted) {
        minX = Math.min(minX, l.boundsNorm.x);
        minY = Math.min(minY, l.boundsNorm.y);
        maxX = Math.max(maxX, l.boundsNorm.x + l.boundsNorm.width);
        maxY = Math.max(maxY, l.boundsNorm.y + l.boundsNorm.height);
      }
      const unionBoundsNorm: FlatBoundsNorm = {
        x: Math.max(0, Math.min(1, minX)),
        y: Math.max(0, Math.min(1, minY)),
        width: Math.max(0.02, Math.min(1 - Math.max(0, minX), maxX - minX)),
        height: Math.max(0.015, Math.min(1 - Math.max(0, minY), maxY - minY)),
      };

      const docKey = activeDocTabIdRef.current;
      const metaKey = docKey ? `${docKey}::${pageNumber}` : '';
      const pageWidthPt =
        (metaKey ? flatEditPageMetaByKey[metaKey]?.widthPt : undefined) ||
        pageDimensionsRef.current[pageNumber]?.width ||
        612;
      const pageHeightPt =
        (metaKey ? flatEditPageMetaByKey[metaKey]?.heightPt : undefined) ||
        pageDimensionsRef.current[pageNumber]?.height ||
        792;

      const draftText = buildSmartJoinedTextFromFlatLines(
        sorted,
        pageNumber,
        pageWidthPt,
        pageHeightPt
      );
      const computedMaxWidthPt = Math.max(
        48,
        Math.round(unionBoundsNorm.width * pageWidthPt * 10) / 10
      );
      const maxWidthPt =
        persisted && Number.isFinite(persisted.maxWidthPt) && persisted.maxWidthPt >= 24
          ? Math.max(computedMaxWidthPt, persisted.maxWidthPt)
          : computedMaxWidthPt;
      const medianStepPt = computeMedianFlatLineStepPt(sorted, pageHeightPt);
      const baseFontSizePt = Math.max(
        6,
        Math.min(144, Math.round((primary.fontSizePt || 12) * 10) / 10)
      );
      const lineHeightPt =
        persisted && Number.isFinite(persisted.lineHeightPt) && persisted.lineHeightPt >= 6
          ? Math.max(6, Math.min(200, Math.round(persisted.lineHeightPt * 10) / 10))
          : Math.max(
              6,
              Math.min(
                200,
                Math.round((medianStepPt ?? Math.max(8, baseFontSizePt * 1.25)) * 10) / 10
              )
            );

      flatEditActivePersistedParagraphIdRef.current = persisted?.id ?? null;
      setFlatEditMixedStyleConfirmOpen(false);
      setFlatEditInlineEditing(true);
      setFlatEditParagraphSession({
        pageNumber,
        lines: sorted,
        unionBoundsNorm,
        draftText,
        originalText: draftText,
        maxWidthPt,
        lineHeightPt,
        align: persisted?.align ?? primary.detectedAlign,
        fontId: null,
        fontName: primary.fontName || primary.rawFontName || 'PDF Font',
        fontSizePt: baseFontSizePt,
        fillColorHex: (primary.fillColorHex || '#0F172A').toUpperCase(),
        isBold: Boolean(primary.isBold),
        isItalic: Boolean(primary.isItalic),
        letterSpacingPt: 0,
        boldEdited: false,
        italicEdited: false,
        lineHeightEdited: false,
      });
    },
    [activeDocTabIdRef, flatEditPageMetaByKey, pageDimensionsRef]
  );

  const handleOpenPersistedFlatParagraph = useCallback(
    (paragraph: PersistedFlatJoinedParagraph, matchingLines: FlatTextLineObject[]) => {
      if (matchingLines.length < 2) return;
      startFlatInlineParagraphSession(paragraph.pageNumber, matchingLines, paragraph);
    },
    [startFlatInlineParagraphSession]
  );

  const handleTriggerJoinParagraph = useCallback(() => {
    if (!flatEditSelection) return;
    const selectedLines = flatEditSelection.objects
      .filter((o): o is Extract<FlatEditableItem, { kind: 'text' }> => o.kind === 'text')
      .map((o) => o.line);
    if (selectedLines.length < 2) return;
    const shared = selectedLines.find((l) => l.isSharedForm);
    if (shared) {
      setFlatEditModal({ kind: 'shared-form', objectLabel: 'text line' });
      return;
    }
    if (!hasMixedFlatTextStyles(selectedLines)) {
      startFlatInlineParagraphSession(flatEditSelection.pageNumber, selectedLines);
    } else {
      setFlatEditMixedStyleConfirmOpen(true);
    }
  }, [flatEditSelection, startFlatInlineParagraphSession]);

  const handleUpdateFlatEditParagraphText = useCallback((nextText: string) => {
    setFlatEditParagraphSession((prev) => (prev ? { ...prev, draftText: nextText } : null));
  }, []);

  const handleUpdateFlatParagraphLineHeight = useCallback((lineHeightPt: number) => {
    const clamped = Math.max(6, Math.min(200, Math.round(lineHeightPt * 10) / 10));
    setFlatEditParagraphSession((prev) =>
      prev ? { ...prev, lineHeightPt: clamped, lineHeightEdited: true } : null
    );
  }, []);

  const handleDeleteSelectedFlatObjects = useCallback(async (): Promise<void> => {
    const docKey = activeDocTabIdRef.current;
    if (!docKey || !flatEditSelection || flatEditSelection.objects.length === 0) return;

    const shared = flatEditSelection.objects.find((o) => o.isSharedForm);
    if (shared) {
      setFlatEditModal({ kind: 'shared-form', objectLabel: shared.kind });
      return;
    }

    const desktop = getDesktopBridge();
    if (!desktop?.flatEditDeleteObjects) return;

    const pageNumber = flatEditSelection.pageNumber;
    const allPaths = flatEditSelection.objects.flatMap((o) => o.objectPaths);
    if (allPaths.length === 0) return;

    try {
      const result = await desktop.flatEditDeleteObjects(docKey, pageNumber - 1, allPaths);
      setFlatEditSelection(null);
      await commitFlatEditMutation(pageNumber, result, 'Delete flat PDF object');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err ?? '');
      if (msg.includes('SHARED_FORM_XOBJECT')) {
        setFlatEditModal({ kind: 'shared-form' });
      } else {
        console.error('[HezPDF] flatEditDeleteObjects failed:', err);
        setFlatEditModal({
          kind: 'error',
          title: 'Could Not Delete PDF Object',
          message: msg || 'An unexpected error occurred while deleting the selected PDF objects.',
        });
      }
    }
  }, [activeDocTabIdRef, flatEditSelection, commitFlatEditMutation]);

  const handleConvertFlatLinesToAnnotation = useCallback(
    async (
      targetType: 'typewriter' | 'textbox',
      pageNumber: number,
      lines: FlatTextLineObject[]
    ): Promise<void> => {
      const docKey = activeDocTabIdRef.current;
      if (!docKey || lines.length === 0) return;

      const shared = lines.find((l) => l.isSharedForm);
      if (shared) {
        setFlatEditModal({ kind: 'shared-form', objectLabel: 'text line' });
        return;
      }

      const desktop = getDesktopBridge();
      if (!desktop?.flatEditDeleteObjects) return;

      const allObjectPaths = lines.flatMap((l) => l.objectPaths);
      if (allObjectPaths.length === 0) return;

      // 1. Snapshot annotations BEFORE mutating so 1-step Ctrl+Z restores both flat text & annotation layer
      const preAnnotations = annotationsRef.current;

      let deleteResult: FlatEditMutationResult;
      try {
        deleteResult = await desktop.flatEditDeleteObjects(docKey, pageNumber - 1, allObjectPaths);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err ?? '');
        if (msg.includes('SHARED_FORM_XOBJECT')) {
          setFlatEditModal({ kind: 'shared-form', objectLabel: 'text line' });
          return;
        }
        console.error('[HezPDF] flatEditDeleteObjects (convert) failed:', err);
        throw err;
      }

      // 2. Build the replacement Typewriter or Textbox annotation
      const metaKey = `${docKey}::${pageNumber}`;
      const pageWidthPt =
        flatEditPageMetaByKey[metaKey]?.widthPt ||
        pageDimensionsRef.current[pageNumber]?.width ||
        612;
      const pageHeightPt =
        flatEditPageMetaByKey[metaKey]?.heightPt ||
        pageDimensionsRef.current[pageNumber]?.height ||
        792;
      const newAnnot = buildAnnotationFromFlatTextLines(
        targetType,
        pageNumber,
        lines,
        pageHeightPt,
        pageWidthPt
      );
      const nextAnnotations = [...preAnnotations, newAnnot];

      // 3. Push ONE atomic structural undo entry capturing both Rust snapshot AND preAnnotations
      const undoLabel =
        targetType === 'typewriter'
          ? 'Convert Flat Text to Typewriter'
          : 'Convert Flat Text to Textbox';
      if (deleteResult.undoSnapshotKey) {
        await pushStructuralUndoPoint({
          tabId: docKey,
          label: undoLabel,
          rustSnapshotKey: deleteResult.undoSnapshotKey,
          cacheOp: { kind: 'flat-edit', pages: [pageNumber] },
          preAnnotations,
          prePageQueues: pageQueuesRef.current,
          preActiveQueueId: activePageQueueIdRef.current,
          focusPage: pageNumber,
          prePageDimensions: pageDimensionsRef.current,
          preImportedPageGroups: importedPageGroupsRef.current,
          preOcrBlocks: ocrBlocksRef.current,
          preOcrPageMeta: ocrPageMetaRef.current,
          preDetectedLinesByPage: detectedLinesByPageRef.current,
        });
      }

      // 4. Refresh PDF caches & revision atomically alongside appending the new annotation
      releaseLazyPdfJsDocForTab(docKey, { destroyInCache: true });
      await pageRenderCache.applyStructuralCacheTransform(
        docKey,
        { kind: 'flat-edit', pages: [pageNumber] },
        'forward'
      );
      pageRenderCache.markPdfiumDocRegisteredExternally(docKey, deleteResult.nextRevision);
      markTabRustDocAhead(docKey);
      clearPageDataHubRevision(docKey, deleteResult.nextRevision);
      invalidateDocSnapTargets(docKey);
      clearFlatPageInspectionCache(docKey, pageNumber);
      setPdfDoc(null);
      setPdfDocRevision(deleteResult.nextRevision);
      setAnnotations(nextAnnotations);
      setDocTabs((prevTabs) =>
        prevTabs.map((t) =>
          t.id === docKey
            ? {
                ...t,
                pdfDoc: null,
                pdfDocRevision: deleteResult.nextRevision,
                annotations: nextAnnotations,
              }
            : t
        )
      );

      // 5. Select the new annotation & switch tool unless scope is 'everything'
      setFlatEditSelection(null);
      setSelectedAnnotationIds([newAnnot.id]);
      if (flatEditScope !== 'everything') {
        setLockedTool(null);
        setActiveTool('annot-select');
        setActiveTab('format');
      }
    },
    [
      activeDocTabIdRef,
      activePageQueueIdRef,
      annotationsRef,
      detectedLinesByPageRef,
      flatEditPageMetaByKey,
      flatEditScope,
      importedPageGroupsRef,
      markTabRustDocAhead,
      ocrBlocksRef,
      ocrPageMetaRef,
      pageDimensionsRef,
      pageQueuesRef,
      pushStructuralUndoPoint,
      setActiveTab,
      setActiveTool,
      setAnnotations,
      setSelectedAnnotationIds,
    ]
  );

  const flatEditCurrentPageMeta = useMemo(() => {
    if (!activeDocTabId) return null;
    return flatEditPageMetaByKey[`${activeDocTabId}::${currentPage}`] ?? null;
  }, [activeDocTabId, currentPage, flatEditPageMetaByKey]);

  const flatEditSelectionPageHeightPt = useMemo(() => {
    const p = flatEditSelection?.pageNumber ?? currentPage;
    const metaKey = activeDocTabId ? `${activeDocTabId}::${p}` : '';
    return (
      (metaKey ? flatEditPageMetaByKey[metaKey]?.heightPt : undefined) ||
      pageDimensions[p]?.height ||
      792
    );
  }, [
    activeDocTabId,
    currentPage,
    flatEditPageMetaByKey,
    flatEditSelection?.pageNumber,
    pageDimensions,
  ]);

  const handleOpenFlatEditPageWarning = useCallback(() => {
    if (!flatEditCurrentPageMeta) return;
    if (flatEditCurrentPageMeta.isLikelyScan) {
      setFlatEditModal({
        kind: 'scanned-page',
        pageNumber: flatEditCurrentPageMeta.pageNumber,
      });
    } else if (flatEditCurrentPageMeta.pathsTruncated) {
      setFlatEditModal({
        kind: 'paths-truncated',
        pageNumber: flatEditCurrentPageMeta.pageNumber,
        shownCount: flatEditCurrentPageMeta.shownCount,
        totalPathCount: flatEditCurrentPageMeta.totalPathCount,
      });
    }
  }, [flatEditCurrentPageMeta]);

  const handleExitFlatEditToHand = useCallback(() => {
    setFlatEditSelection(null);
    setFlatEditInlineEditing(false);
    setFlatEditMixedStyleConfirmOpen(false);
    setFlatEditParagraphSession(null);
    flatEditActivePersistedParagraphIdRef.current = null;
    setFlatEditMissingGlyphRequest(null);
    setLockedTool(null);
    setActiveTool('hand');
    setActiveTab(getNonContextualFallbackTab());
  }, [getNonContextualFallbackTab, setActiveTab, setActiveTool]);

  const handleCommitFlatEditParagraph = useCallback(
    async (options?: { exitToHand?: boolean }): Promise<void> => {
      const exitToHand = Boolean(options?.exitToHand);
      if (committingFlatParagraphRef.current) return;
      const session = flatEditParagraphSessionRef.current;
      if (!session) {
        if (exitToHand) handleExitFlatEditToHand();
        return;
      }

      const docKey = activeDocTabIdRef.current;
      const desktop = getDesktopBridge();
      if (!docKey || !desktop?.flatEditJoinParagraph) {
        setFlatEditParagraphSession(null);
        flatEditActivePersistedParagraphIdRef.current = null;
        setFlatEditInlineEditing(false);
        if (exitToHand) handleExitFlatEditToHand();
        return;
      }

      const primary = session.lines[0];
      const req: FlatJoinParagraphRequest = {
        lineObjectPaths: session.lines.map((l) => l.objectPaths),
        newText: session.draftText,
        maxWidthPt: session.maxWidthPt,
        lineHeightPt: session.lineHeightEdited ? session.lineHeightPt : null,
        align: session.align,
        fontId: session.fontId,
        fontSizePt: session.fontSizePt,
        fillColorHex: session.fillColorHex,
        bold: session.boldEdited ? session.isBold : null,
        italic: session.italicEdited ? session.isItalic : null,
        letterSpacingPt: session.letterSpacingPt !== 0 ? session.letterSpacingPt : null,
        noWrap: false,
      };

      const buildPersistedParagraphEntry = (): PersistedFlatJoinedParagraph => {
        const metaKey = `${docKey}::${session.pageNumber}`;
        const pageWidthPt =
          flatEditPageMetaByKey[metaKey]?.widthPt ||
          pageDimensionsRef.current[session.pageNumber]?.width ||
          612;
        const pageHeightPt =
          flatEditPageMetaByKey[metaKey]?.heightPt ||
          pageDimensionsRef.current[session.pageNumber]?.height ||
          792;
        const avgCharWidthPt = Math.max(3, session.fontSizePt * 0.52);
        const charsPerLine = Math.max(8, Math.floor(session.maxWidthPt / avgCharWidthPt));
        const estimatedVisualLines = session.draftText
          .split(/\r?\n/)
          .reduce((acc, rawLine) => acc + Math.max(1, Math.ceil(rawLine.length / charsPerLine)), 0);
        const estimatedHeightNorm = Math.min(
          1 - session.unionBoundsNorm.y,
          ((estimatedVisualLines * session.lineHeightPt) + session.fontSizePt * 0.4) /
            Math.max(1, pageHeightPt)
        );
        const widthNorm = Math.min(
          1 - session.unionBoundsNorm.x,
          Math.max(session.unionBoundsNorm.width, session.maxWidthPt / Math.max(1, pageWidthPt))
        );
        return {
          id:
            flatEditActivePersistedParagraphIdRef.current ??
            `fpara-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          pageNumber: session.pageNumber,
          unionBoundsNorm: {
            x: session.unionBoundsNorm.x,
            y: session.unionBoundsNorm.y,
            width: widthNorm,
            height: Math.max(session.unionBoundsNorm.height, estimatedHeightNorm),
          },
          lineHeightPt: session.lineHeightPt,
          align: session.align,
          maxWidthPt: session.maxWidthPt,
        };
      };

      committingFlatParagraphRef.current = true;
      try {
        const result = await desktop.flatEditJoinParagraph(docKey, session.pageNumber - 1, req);
        const persistedEntry = buildPersistedParagraphEntry();
        // Push structural undo point BEFORE updating flatJoinedParagraphs so Undo restores pre-join state
        await commitFlatEditMutation(
          session.pageNumber,
          result,
          'Join flat PDF lines into paragraph'
        );
        upsertTabFlatJoinedParagraph(docKey, persistedEntry);
        setFlatEditParagraphSession(null);
        flatEditActivePersistedParagraphIdRef.current = null;
        setFlatEditInlineEditing(false);
        setFlatEditSelection(null);
        if (exitToHand) {
          handleExitFlatEditToHand();
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err ?? '');
        if (msg.includes('SHARED_FORM_XOBJECT')) {
          setFlatEditModal({ kind: 'shared-form', objectLabel: 'text line' });
        } else if (msg.includes('MISSING_GLYPHS') && primary) {
          const persistedEntry = buildPersistedParagraphEntry();
          setFlatEditMissingGlyphRequest({
            pageNumber: session.pageNumber,
            line: primary,
            newText: session.draftText,
            errorMessage: msg,
            isParagraph: true,
            paragraphRequest: req,
            mode: 'missing-glyphs',
            onCommittedSuccess: () => {
              upsertTabFlatJoinedParagraph(docKey, persistedEntry);
              setFlatEditParagraphSession(null);
              flatEditActivePersistedParagraphIdRef.current = null;
              setFlatEditInlineEditing(false);
              setFlatEditSelection(null);
              if (exitToHand) {
                handleExitFlatEditToHand();
              }
            },
          });
        } else if (msg.includes('MISSING_FONT_VARIANT') && primary) {
          const requestedVariant =
            session.isBold && session.isItalic
              ? 'Bold Italic'
              : session.isBold
              ? 'Bold'
              : session.isItalic
              ? 'Italic'
              : 'Regular';
          setFlatEditModal({
            kind: 'missing-font-variant',
            fontName: session.fontName || primary.fontName || primary.rawFontName || 'PDF Font',
            requestedVariant,
            line: primary,
            pageNumber: session.pageNumber,
            desiredBold: session.isBold,
            desiredItalic: session.isItalic,
          });
        } else {
          console.error('[HezPDF] flatEditJoinParagraph failed:', err);
          setFlatEditModal({
            kind: 'error',
            title: 'Could Not Join Paragraph',
            message:
              msg || 'An unexpected error occurred while committing the joined paragraph.',
          });
        }
      } finally {
        committingFlatParagraphRef.current = false;
      }
    },
    [
      activeDocTabIdRef,
      commitFlatEditMutation,
      flatEditPageMetaByKey,
      handleExitFlatEditToHand,
      pageDimensionsRef,
      upsertTabFlatJoinedParagraph,
    ]
  );
  handleCommitFlatEditParagraphRef.current = handleCommitFlatEditParagraph;

  const handleApplyFlatPathStyle = useCallback(
    async (patch: {
      strokeColorHex?: string | null;
      fillColorHex?: string | null;
      strokeWidthPt?: number | null;
      lineStyle?: 'solid' | 'dashed' | 'dotted' | null;
      opacity?: number | null;
    }): Promise<void> => {
      const docKey = activeDocTabIdRef.current;
      if (!docKey || !flatEditSelection) return;
      const shapeItems = flatEditSelection.objects.filter(
        (o): o is Extract<FlatEditableItem, { kind: 'shape' }> => o.kind === 'shape'
      );
      if (shapeItems.length === 0) return;

      const shared = shapeItems.find((o) => o.isSharedForm);
      if (shared) {
        setFlatEditModal({ kind: 'shared-form', objectLabel: 'shape' });
        return;
      }

      const desktop = getDesktopBridge();
      if (!desktop?.flatEditUpdatePathStyle) return;

      const pageNumber = flatEditSelection.pageNumber;
      const objectPaths = shapeItems.flatMap((s) => s.objectPaths);
      if (objectPaths.length === 0) return;

      const req: FlatUpdatePathStyleRequest = {
        objectPaths,
        ...(patch.strokeColorHex !== undefined ? { strokeColorHex: patch.strokeColorHex } : {}),
        ...(patch.fillColorHex !== undefined ? { fillColorHex: patch.fillColorHex } : {}),
        ...(patch.strokeWidthPt !== undefined ? { strokeWidthPt: patch.strokeWidthPt } : {}),
        ...(patch.lineStyle !== undefined ? { lineStyle: patch.lineStyle } : {}),
        ...(patch.opacity !== undefined ? { opacity: patch.opacity } : {}),
      };

      try {
        const result = await desktop.flatEditUpdatePathStyle(docKey, pageNumber - 1, req);
        await commitFlatEditMutation(pageNumber, result, 'Format flat PDF shape');
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err ?? '');
        if (msg.includes('SHARED_FORM_XOBJECT')) {
          setFlatEditModal({ kind: 'shared-form', objectLabel: 'shape' });
        } else {
          console.error('[HezPDF] flatEditUpdatePathStyle failed:', err);
          setFlatEditModal({
            kind: 'error',
            title: 'Could Not Format PDF Shape',
            message: msg || 'An unexpected error occurred while updating this PDF shape.',
          });
        }
      }
    },
    [activeDocTabIdRef, flatEditSelection, commitFlatEditMutation]
  );

  const handleTransformSelectedFlatImages = useCallback(
    async (op: 'rotate-ccw' | 'rotate-cw' | 'flip-h' | 'flip-v'): Promise<void> => {
      const docKey = activeDocTabIdRef.current;
      if (!docKey || !flatEditSelection) return;
      const imageItems = flatEditSelection.objects.filter(
        (o): o is Extract<FlatEditableItem, { kind: 'image' }> => o.kind === 'image'
      );
      if (imageItems.length === 0) return;

      const shared = imageItems.find((o) => o.isSharedForm);
      if (shared) {
        setFlatEditModal({ kind: 'shared-form', objectLabel: 'image' });
        return;
      }

      const desktop = getDesktopBridge();
      if (!desktop?.flatEditTransformObjects) return;

      const pageNumber = flatEditSelection.pageNumber;
      const metaKey = `${docKey}::${pageNumber}`;
      const pageWidthPt =
        flatEditPageMetaByKey[metaKey]?.widthPt ||
        pageDimensionsRef.current[pageNumber]?.width ||
        612;
      const pageHeightPt =
        flatEditPageMetaByKey[metaKey]?.heightPt ||
        pageDimensionsRef.current[pageNumber]?.height ||
        792;

      const ops: FlatObjectTransformOp[] = imageItems.map((item) => {
        const px = (item.boundsNorm.x + item.boundsNorm.width * 0.5) * pageWidthPt;
        const py = (item.boundsNorm.y + item.boundsNorm.height * 0.5) * pageHeightPt;
        let a = 1;
        let b = 0;
        let c = 0;
        let d = 1;
        if (op === 'rotate-cw') {
          // 90° clockwise in Y-down display space: (1,0)->(0,1), (0,1)->(-1,0)
          a = 0;
          b = 1;
          c = -1;
          d = 0;
        } else if (op === 'rotate-ccw') {
          // 90° counter-clockwise in Y-down display space: (1,0)->(0,-1), (0,1)->(1,0)
          a = 0;
          b = -1;
          c = 1;
          d = 0;
        } else if (op === 'flip-h') {
          a = -1;
          b = 0;
          c = 0;
          d = 1;
        } else {
          a = 1;
          b = 0;
          c = 0;
          d = -1;
        }
        const e = px - a * px - c * py;
        const f = py - b * px - d * py;
        return {
          objectPaths: item.objectPaths,
          displayMatrix: [a, b, c, d, e, f],
        };
      });

      const undoLabel =
        op === 'rotate-cw'
          ? 'Rotate flat PDF image 90° CW'
          : op === 'rotate-ccw'
          ? 'Rotate flat PDF image 90° CCW'
          : op === 'flip-h'
          ? 'Flip flat PDF image horizontally'
          : 'Flip flat PDF image vertically';

      try {
        const result = await desktop.flatEditTransformObjects(docKey, pageNumber - 1, ops, null);
        await commitFlatEditMutation(pageNumber, result, undoLabel);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err ?? '');
        if (msg.includes('SHARED_FORM_XOBJECT')) {
          setFlatEditModal({ kind: 'shared-form', objectLabel: 'image' });
        } else {
          console.error('[HezPDF] flatEditTransformObjects (image) failed:', err);
          setFlatEditModal({
            kind: 'error',
            title: 'Could Not Transform PDF Image',
            message: msg || 'An unexpected error occurred while transforming this PDF image.',
          });
        }
      }
    },
    [
      activeDocTabIdRef,
      commitFlatEditMutation,
      flatEditPageMetaByKey,
      flatEditSelection,
      pageDimensionsRef,
    ]
  );

  const handleReplaceSelectedFlatImage = useCallback(async (): Promise<void> => {
    const docKey = activeDocTabIdRef.current;
    if (!docKey || !flatEditSelection) return;
    const imageItems = flatEditSelection.objects.filter(
      (o): o is Extract<FlatEditableItem, { kind: 'image' }> => o.kind === 'image'
    );
    if (imageItems.length !== 1) return;

    const target = imageItems[0];
    if (target.isSharedForm) {
      setFlatEditModal({ kind: 'shared-form', objectLabel: 'image' });
      return;
    }

    const desktop = getDesktopBridge();
    if (!desktop?.pickImageFileDialog || !desktop?.flatEditReplaceImage) return;

    const pickedPath = await desktop.pickImageFileDialog();
    if (!pickedPath) return;

    const pageNumber = flatEditSelection.pageNumber;
    try {
      const result = await desktop.flatEditReplaceImage(
        docKey,
        pageNumber - 1,
        target.image.objectPath,
        pickedPath
      );
      await commitFlatEditMutation(pageNumber, result, 'Replace flat PDF image');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err ?? '');
      if (msg.includes('SHARED_FORM_XOBJECT')) {
        setFlatEditModal({ kind: 'shared-form', objectLabel: 'image' });
      } else {
        console.error('[HezPDF] flatEditReplaceImage failed:', err);
        setFlatEditModal({
          kind: 'error',
          title: 'Could Not Replace PDF Image',
          message: msg || 'An unexpected error occurred while replacing this PDF image.',
        });
      }
    }
  }, [activeDocTabIdRef, commitFlatEditMutation, flatEditSelection]);

  const handleReorderSelectedFlatObjects = useCallback(
    async (action: FlatReorderAction): Promise<void> => {
      const docKey = activeDocTabIdRef.current;
      if (!docKey || !flatEditSelection || flatEditSelection.objects.length === 0) return;

      const topLevelItems = flatEditSelection.objects.filter(
        (o) => !o.inFormXObject && !o.isSharedForm
      );
      if (topLevelItems.length === 0) return;

      const desktop = getDesktopBridge();
      if (!desktop?.flatEditReorderObjects) return;

      const pageNumber = flatEditSelection.pageNumber;
      const objectPaths = topLevelItems.flatMap((o) => o.objectPaths);
      if (objectPaths.length === 0) return;

      const actionLabel =
        action === 'front'
          ? 'Bring flat PDF object to front'
          : action === 'back'
          ? 'Send flat PDF object to back'
          : action === 'forward'
          ? 'Bring flat PDF object forward'
          : 'Send flat PDF object backward';

      try {
        const result = await desktop.flatEditReorderObjects(
          docKey,
          pageNumber - 1,
          objectPaths,
          action
        );
        await commitFlatEditMutation(pageNumber, result, actionLabel);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err ?? '');
        if (msg.includes('SHARED_FORM_XOBJECT')) {
          setFlatEditModal({ kind: 'shared-form' });
        } else {
          console.error('[HezPDF] flatEditReorderObjects failed:', err);
          setFlatEditModal({
            kind: 'error',
            title: 'Could Not Reorder PDF Object',
            message: msg || 'An unexpected error occurred while changing object layer order.',
          });
        }
      }
    },
    [activeDocTabIdRef, commitFlatEditMutation, flatEditSelection]
  );

  const handleSelectColumnMode = useCallback(
    (mode: ColumnSelectMode) => {
      resetTypewriterToLockedPreset();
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
        dismissContextualTab();
      } else {
        if (mode === 'single') {
          setColumnSelection((prev) => (prev && prev.mode === 'multi' ? null : prev));
        }
        setActiveTab('format');
      }
    },
    [
      activeEmptyTypewriter,
      discardEmptyTypewriter,
      dismissContextualTab,
      resetTypewriterToLockedPreset,
      setActiveTab,
      setSelectedAnnotationIds,
    ]
  );

  const prevHasColumnSelectionRef = useRef<boolean>(false);
  useEffect(() => {
    const hasColSel = columnSelection !== null;
    const prevHasColSel = prevHasColumnSelectionRef.current;
    prevHasColumnSelectionRef.current = hasColSel;
    if (hasColSel && !prevHasColSel && activeTool === 'text-select') {
      setActiveTab('format');
    } else if (
      !hasColSel &&
      prevHasColSel &&
      columnSelectMode === 'none' &&
      activeTool === 'text-select' &&
      selectedAnnotationIds.length === 0
    ) {
      dismissContextualTab();
    }
  }, [
    columnSelection,
    columnSelectMode,
    activeTool,
    selectedAnnotationIds.length,
    setActiveTab,
    dismissContextualTab,
  ]);

  useEffect(() => {
    setColumnSelection(null);
  }, [activeDocTabId, pdfDocRevision]);

  const handleCloseSavedTextWidget = useCallback(() => {
    resetTypewriterToLockedPreset();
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
    dismissContextualTab();
  }, [
    activeEmptyTypewriter,
    discardEmptyTypewriter,
    dismissContextualTab,
    resetTypewriterToLockedPreset,
    setSelectedAnnotationIds,
  ]);

  const handleToggleSavedTextWidget = useCallback(
    (anchorRect: { left: number; top: number }) => {
      const willOpen = !savedTextWidget.open;
      if (!willOpen) {
        handleCloseSavedTextWidget();
        return;
      }
      maybeResetTypewriterIfIdle();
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
    [
      savedTextWidget.open,
      activeTool,
      activeEmptyTypewriter,
      handleCloseSavedTextWidget,
      maybeResetTypewriterIfIdle,
    ]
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
      maybeResetTypewriterIfIdle();
      typewriterFromSavedTextRef.current = true;
      setSelectedSavedChunk(selection);
      setPendingTypewriterText(selection.text);
      setActiveTool('typewriter');
      setLastCreationTool('typewriter');
      const unlockedForSavedText = maybeAutoUnlockNonFormMarkups('typewriter');
      setSelectedAnnotationIds([]);
      setActiveTab((prev) => (prev === 'format' ? 'format' : getNonContextualFallbackTab()));
      if (!unlockedForSavedText) {
        showToast(`Typewriter armed with "${selection.text}" — click anywhere on the PDF.`);
      }
    },
    [
      targetSavedTextBox,
      activeSavedTextPin,
      pageDimensions,
      commitAnnotationsEdit,
      getNonContextualFallbackTab,
      maybeAutoUnlockNonFormMarkups,
      maybeResetTypewriterIfIdle,
      setActiveTab,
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
      if (
        activeIsReadOnlyRef.current &&
        tool !== null &&
        tool !== 'hand' &&
        tool !== 'text-select' &&
        tool !== 'annot-select'
      ) {
        return;
      }
      if (tool === 'typewriter') {
        if (lockedToolRef.current !== 'typewriter') {
          maybeResetTypewriterIfIdle();
        }
      } else if (tool !== null) {
        resetTypewriterToLockedPreset();
      }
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
          maybeAutoUnlockNonFormMarkups(tool);
        }
        const keepActiveEmptySelected =
          tool === 'typewriter' && keepTab && Boolean(activeEmptyTypewriter);
        if (!keepActiveEmptySelected) {
          setSelectedAnnotationIds([]);
        }
        if (tool === 'flat-edit') {
          setActiveTab('format');
        } else if (!keepTab) {
          dismissContextualTab();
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
      dismissContextualTab,
      maybeAutoUnlockNonFormMarkups,
      maybeResetTypewriterIfIdle,
      resetTypewriterToLockedPreset,
      savedTextWidget.isDetached,
      savedTextPins.detached,
      savedTextPins.docked,
      setActiveTab,
      setActiveTool,
      setSelectedAnnotationIds,
    ]
  );

  const handleSelectSignature = useCallback(
    (sig: PredefinedStamp) => {
      resetTypewriterToLockedPreset();
      setPendingCursorPaste(null);
      typewriterFromSavedTextRef.current = false;
      setPendingTypewriterText(null);
      setSelectedSavedChunk(null);
      setActiveSignature(sig);
      setLockedTool(null);
      setActiveTool('signature');
      setLastCreationTool('signature');
      maybeAutoUnlockNonFormMarkups('signature');
      setSelectedAnnotationIds([]);
      dismissContextualTab();
    },
    [
      dismissContextualTab,
      maybeAutoUnlockNonFormMarkups,
      resetTypewriterToLockedPreset,
      setSelectedAnnotationIds,
    ]
  );

  const handleSelectStamp = useCallback(
    (stamp: PredefinedStamp, options?: { lock?: boolean; keepCurrentTab?: boolean }) => {
      resetTypewriterToLockedPreset();
      setPendingCursorPaste(null);
      typewriterFromSavedTextRef.current = false;
      setPendingTypewriterText(null);
      setSelectedSavedChunk(null);
      setActiveStamp(stamp);
      const shouldLock = options?.lock ?? lockStampsByDefault;
      setLockedTool(shouldLock ? 'stamp' : null);
      setActiveTool('stamp');
      setLastCreationTool('stamp');
      maybeAutoUnlockNonFormMarkups('stamp');
      setSelectedAnnotationIds([]);
      if (!options?.keepCurrentTab) {
        dismissContextualTab();
      }
    },
    [
      dismissContextualTab,
      lockStampsByDefault,
      maybeAutoUnlockNonFormMarkups,
      resetTypewriterToLockedPreset,
      setSelectedAnnotationIds,
    ]
  );

  const handleToggleStampLock = useCallback(
    (options?: { keepCurrentTab?: boolean }) => {
      if (lockedTool === 'stamp') {
        setLockedTool(null);
        return;
      }
      const fallbackStamp =
        activeStamp ||
        stamps.find((s) => s.kind !== 'signature-image' && s.visible !== false) ||
        stamps.find((s) => s.kind !== 'signature-image') ||
        null;
      if (!fallbackStamp) {
        setSignatureStampsModalScope('stamp');
        return;
      }
      handleSelectStamp(fallbackStamp, {
        lock: true,
        keepCurrentTab: options?.keepCurrentTab,
      });
    },
    [activeStamp, handleSelectStamp, lockedTool, stamps]
  );

  const handleSelectCheckmarkStampId = useCallback(
    (stampId: string | null) => {
      const normalized =
        stampId && stampId !== 'plain' && stampId !== BUILTIN_SIMPLE_CHECKMARK_STAMP.id
          ? stampId
          : null;
      const prevResolvedId = resolvedCheckmarkStampRef.current.id;
      setCheckmarkStampId(normalized);
      saveCheckmarkStampId(normalized);
      const nextStamp =
        (normalized
          ? stamps.find((s) => s.id === normalized && s.kind !== 'signature-image')
          : null) ?? BUILTIN_SIMPLE_CHECKMARK_STAMP;
      resolvedCheckmarkStampRef.current = nextStamp;
      if (activeTool === 'stamp' && activeStamp?.id === prevResolvedId) {
        setActiveStamp(nextStamp);
      }
    },
    [activeStamp?.id, activeTool, stamps]
  );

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
        (presetScopeTool !== null && isTextOrMarkColorCapable(presetScopeTool)) ||
        selectedAnnotations.some((a) => isTextOrMarkColorCapable(a.type));
      if (isTargetTextCapable) {
        const resolvedTextColor = preset.textColor ?? preset.overrideValues?.textColor;
        if (resolvedTextColor !== undefined) {
          patch.textColor = resolvedTextColor;
        }
        patch.textOpacity = preset.textOpacity ?? preset.overrideValues?.textOpacity ?? 1;
        if (presetScopeTool === 'typewriter') {
          patch.textHighlightColor = 'transparent';
        }
      }

      if (preset.saveMoreOptions) {
        preset.overrideKeys.forEach((key) => {
          if (PRESET_TOP_LEVEL_COLOR_OPACITY_KEYS.has(key)) return;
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
        if (presetScopeTool === 'typewriter') {
          touchTypewriterActivity(undefined, { presetId, clearTemp: true });
        }
      }

      handleUpdateStyle(patch, { fromPreset: true, presetId });
    },
    [
      isSignatureFormatContext,
      activePresets,
      presetScopeTool,
      selectedAnnotations,
      handleUpdateStyle,
      touchTypewriterActivity,
    ]
  );

  const handleRevertToolStyleToActivePreset = useCallback(
    (tool: ToolId): boolean => {
      if (
        tool !== 'typewriter' &&
        tool !== 'textbox' &&
        tool !== 'callout' &&
        tool !== 'form-textfield' &&
        tool !== 'form-dropdown' &&
        tool !== 'form-listbox' &&
        tool !== 'form-button' &&
        tool !== 'form-signature'
      ) {
        return false;
      }
      const list = getPresetsForTool(tool, toolPresets);
      const savedId = toolActivePresets[tool];
      const lockedPreset = getLockedPresetForTool(tool);
      const preset =
        (savedId ? list.find((p) => p.id === savedId) : undefined) ??
        (lockedPreset ? list.find((p) => p.id === lockedPreset.id) ?? lockedPreset : undefined) ??
        list[0];
      if (!preset) return false;

      const baselineDefault: AnnotationStyle = {
        ...DEFAULT_STYLE,
        ...(INITIAL_TOOL_STYLES[tool] || {}),
      };
      const resolvedStrokeColor =
        preset.borderColor ?? preset.overrideValues?.strokeColor ?? baselineDefault.strokeColor;
      const resolvedFillColor =
        preset.fillColor ?? preset.overrideValues?.fillColor ?? baselineDefault.fillColor;
      const resolvedBorderOpacity =
        preset.borderOpacity ??
        preset.overrideValues?.borderOpacity ??
        (isFormFieldType(tool) && resolvedStrokeColor === 'transparent'
          ? 0
          : baselineDefault.borderOpacity);
      const resolvedFillOpacity =
        preset.fillOpacity ??
        preset.overrideValues?.fillOpacity ??
        (resolvedFillColor === 'transparent' ? 0 : baselineDefault.fillOpacity);

      const patch: Partial<AnnotationStyle> = {
        strokeColor: resolvedStrokeColor,
        fillColor: resolvedFillColor,
        borderOpacity: resolvedBorderOpacity,
        fillOpacity: resolvedFillOpacity,
      };
      if (isTextOrMarkColorCapable(tool)) {
        patch.textColor =
          preset.textColor ??
          preset.overrideValues?.textColor ??
          baselineDefault.textColor ??
          DEFAULT_STYLE.textColor;
        patch.textOpacity =
          preset.textOpacity ??
          preset.overrideValues?.textOpacity ??
          baselineDefault.textOpacity ??
          1;
        patch.textHighlightColor = 'transparent';
      }
      if (preset.saveMoreOptions) {
        preset.overrideKeys.forEach((key) => {
          if (PRESET_TOP_LEVEL_COLOR_OPACITY_KEYS.has(key)) return;
          const val = preset.overrideValues[key];
          if (val !== undefined) {
            (patch as Record<string, unknown>)[key] = val;
          }
        });
      }

      let validPatch = filterStylePatchForType(tool, patch);
      if (
        isFormFieldType(tool) &&
        validPatch.strokeColor === 'transparent' &&
        validPatch.borderOpacity === undefined
      ) {
        validPatch = { ...validPatch, borderOpacity: 0 };
      }
      const keys = Object.keys(validPatch) as Array<keyof AnnotationStyle>;
      if (keys.length === 0) return false;

      const currentBase = toolStyles[tool] || baselineDefault;
      const changed = keys.some((k) => currentBase[k] !== validPatch[k]);

      setToolStyles((prev) => {
        const base = prev[tool] || baselineDefault;
        const hasDiff = keys.some((k) => base[k] !== validPatch[k]);
        if (!hasDiff) return prev;
        const next = { ...prev, [tool]: { ...base, ...validPatch } };
        persistToolStylesForMode(next);
        return next;
      });
      return changed;
    },
    [toolPresets, toolActivePresets, toolStyles, setToolStyles, persistToolStylesForMode]
  );

  const isFormModeNow = viewMode === 'form';
  const prevActiveToolRef = useRef<ToolId>(activeTool);
  const prevIsFormModeRef = useRef<boolean>(isFormModeNow);
  useEffect(() => {
    const prevTool = prevActiveToolRef.current;
    const prevFormMode = prevIsFormModeRef.current;
    if (prevTool !== activeTool || prevFormMode !== isFormModeNow) {
      prevActiveToolRef.current = activeTool;
      prevIsFormModeRef.current = isFormModeNow;
      if (prevTool === 'typewriter') {
        if (prevFormMode !== isFormModeNow) {
          isAutoPostDropHandRef.current = false;
          resetTypewriterToLockedPreset();
        } else if (activeTool === 'hand' && isAutoPostDropHandRef.current) {
          // Automatic post-drop drop back to 'hand' keeps Typewriter preset & temp colors active
          isAutoPostDropHandRef.current = false;
        }
      } else {
        isAutoPostDropHandRef.current = false;
        handleRevertToolStyleToActivePreset(prevTool);
      }
    }
  }, [activeTool, isFormModeNow, handleRevertToolStyleToActivePreset, resetTypewriterToLockedPreset]);

  const [pendingFormRecRun, setPendingFormRecRun] = useState<{
    request?: FormRecognitionRequest;
  } | null>(null);

  const handleRunFormRecognitionWithPresetRevert = useCallback(
    (request?: FormRecognitionRequest) => {
      const didRevert = handleRevertToolStyleToActivePreset('form-textfield');
      if (didRevert) {
        setPendingFormRecRun({ request });
      } else {
        void handleRunFormRecognition(request);
      }
    },
    [handleRevertToolStyleToActivePreset, handleRunFormRecognition]
  );

  useEffect(() => {
    if (!pendingFormRecRun) return;
    const { request } = pendingFormRecRun;
    setPendingFormRecRun(null);
    void handleRunFormRecognition(request);
  }, [pendingFormRecRun, handleRunFormRecognition]);

  const handleUpdatePreset = useCallback(
    (presetId: string, patch: Partial<FormatPreset>) => {
      if (getLockedPresetForTool(presetScopeTool)?.id === presetId) return;
      const bucket = getPresetTargetBucketTool(presetScopeTool);
      if (!bucket) return;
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

  const handleUpdateActivePresetFromCurrent = useCallback(
    (presetId: string) => {
      if (!presetScopeTool) return;
      if (getLockedPresetForTool(presetScopeTool)?.id === presetId) return;
      const bucket = getPresetTargetBucketTool(presetScopeTool);
      if (!bucket) return;
      const existing = activePresets.find((p) => p.id === presetId);
      if (!existing || existing.isLocked || !existing.saveMoreOptions) return;

      const cleanOverrideKeys = existing.overrideKeys.filter(
        (k) => !PRESET_TOP_LEVEL_COLOR_OPACITY_KEYS.has(k)
      );
      if (cleanOverrideKeys.length === 0) return;

      const curStyle = selectedAnnotations[0]?.style || activeStyle;
      const allowBorderForTool =
        presetScopeTool !== 'area-highlight' && presetScopeTool !== 'highlight';
      const isInkSelection =
        selectedAnnotations.length > 0 && selectedAnnotations.every((a) => a.type === 'ink');
      const allowFillForTool =
        !isInkSelection &&
        (presetScopeTool as string) !== 'ink' &&
        presetScopeTool !== 'line' &&
        presetScopeTool !== 'arrow' &&
        presetScopeTool !== 'distance' &&
        presetScopeTool !== 'stamp';
      const showTextColorForTool = isTextOrMarkColorCapable(presetScopeTool);
      const isHighlightForTool =
        presetScopeTool === 'highlight' || presetScopeTool === 'area-highlight';

      const nextBorder = allowBorderForTool
        ? curStyle.strokeColor || existing.borderColor
        : existing.borderColor;
      const nextBorderOp = allowBorderForTool
        ? curStyle.borderOpacity ?? (nextBorder === 'transparent' ? 0 : 1)
        : existing.borderOpacity;
      const nextFill = allowFillForTool
        ? curStyle.fillColor || existing.fillColor
        : existing.fillColor;
      const nextFillOp = allowFillForTool
        ? curStyle.fillOpacity ?? (nextFill === 'transparent' ? 0 : 1)
        : existing.fillOpacity;
      const nextTextColor = showTextColorForTool
        ? curStyle.textColor || existing.textColor || '#0F172A'
        : existing.textColor;
      const nextTextOp = showTextColorForTool
        ? curStyle.textOpacity ?? existing.textOpacity ?? 1
        : existing.textOpacity;
      const nextHighlightTextOp = isHighlightForTool
        ? curStyle.highlightTextOpacity ?? existing.highlightTextOpacity ?? 0
        : existing.highlightTextOpacity;

      const nextOverrideValues: Partial<AnnotationStyle> = {};
      cleanOverrideKeys.forEach((key) => {
        const val =
          key === 'autoShrink'
            ? curStyle.autoShrink ?? true
            : curStyle[key] ?? DEFAULT_STYLE[key];
        (nextOverrideValues as Record<string, unknown>)[key] = val;
      });

      const nextName = existing.isCustomName
        ? existing.name
        : generatePresetAutoName(
            nextBorder,
            nextFill,
            nextFillOp,
            showTextColorForTool ? nextTextColor : undefined
          );

      const patch: Partial<FormatPreset> = {
        name: nextName,
        borderColor: nextBorder,
        fillColor: nextFill,
        borderOpacity: nextBorderOp,
        fillOpacity: nextFillOp,
        ...(isHighlightForTool ? { highlightTextOpacity: nextHighlightTextOp } : {}),
        ...(showTextColorForTool ? { textColor: nextTextColor, textOpacity: nextTextOp } : {}),
        overrideKeys: cleanOverrideKeys,
        overrideValues: nextOverrideValues,
      };

      setToolPresets((prevMap) => {
        const list = prevMap[bucket] || DEFAULT_TOOL_PRESETS[bucket] || [];
        return {
          ...prevMap,
          [bucket]: list.map((p) => (p.id === presetId && !p.isLocked ? { ...p, ...patch } : p)),
        };
      });
      showToast(`Updated preset "${nextName}"`);
    },
    [presetScopeTool, activePresets, selectedAnnotations, activeStyle, showToast]
  );

  const handleAddPreset = useCallback(
    (newPreset: FormatPreset) => {
      const bucket = getPresetTargetBucketTool(presetScopeTool);
      if (!bucket) return;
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
      if (getLockedPresetForTool(presetScopeTool)?.id === presetId) return;
      const bucket = getPresetTargetBucketTool(presetScopeTool);
      if (!bucket) return;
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
      if (!hasActiveDoc || numPages === 0) {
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

  // Close right-click context menus on outside click, resize, Escape, or tab switch
  useEffect(() => {
    if (!contextMenu && !pageContextMenu && !linkContextMenu) return;
    const close = () => {
      setContextMenu(null);
      setPageContextMenu(null);
      setLinkContextMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [contextMenu, pageContextMenu, linkContextMenu]);

  useEffect(() => {
    setPageContextMenu(null);
    setLinkContextMenu(null);
    dismissPreviousViewSpotlight();
  }, [activeDocTabId, dismissPreviousViewSpotlight]);

  // Close link preview if its originating tab is closed (switching tabs merely hides it)
  useEffect(() => {
    if (!linkPreviewState) return;
    if (!docTabs.some((t) => t.id === linkPreviewState.tabId)) {
      setLinkPreviewState(null);
    }
  }, [docTabs, linkPreviewState]);

  const handleCanvasPageContextMenu = useCallback(
    (e: React.MouseEvent, pageNumber: number, normX: number, normY: number) => {
      const canShowPaste = !activeIsReadOnlyRef.current && Boolean(clipboard);
      if (!canShowPaste && !canGoBack) return;
      setContextMenu(null);
      setLinkContextMenu(null);
      const menuWidth = 240;
      const pasteHeight = canShowPaste && clipboard ? (clipboard.kind === 'annotation' ? 64 : 32) : 0;
      const backHeight = canGoBack ? 64 : 0;
      const dividerHeight = canShowPaste && canGoBack ? 9 : 0;
      const menuHeight = 36 + pasteHeight + dividerHeight + backHeight;
      const clampedX = Math.max(8, Math.min(window.innerWidth - menuWidth - 8, e.clientX));
      const clampedY = Math.max(8, Math.min(window.innerHeight - menuHeight - 8, e.clientY));
      setPageContextMenu({
        x: clampedX,
        y: clampedY,
        pageNumber,
        normX,
        normY,
      });
    },
    [canGoBack, clipboard]
  );

  const openReadOnlyCloneOfTab = useCallback(
    (sourceTabId: string, jumpOverride?: { pageNumber: number; targetYNorm?: number }) => {
      const sourceIdx = docTabsRef.current.findIndex((t) => t.id === sourceTabId);
      const sourceTab = sourceIdx >= 0 ? docTabsRef.current[sourceIdx] : undefined;
      if (!sourceTab || !isTabDocumentBacked(sourceTab)) {
        return;
      }

      const isSourceActive = sourceTab.id === activeDocTabIdRef.current;
      const rawSourceViewMode = isSourceActive ? viewModeRef.current : sourceTab.viewMode;
      const sourcePrevMode = isSourceActive
        ? previousViewModeRef.current ?? sourceTab.previousViewMode
        : sourceTab.previousViewMode;
      const effectiveMode =
        rawSourceViewMode === 'form'
          ? sourcePrevMode === 'blueprint'
            ? 'blueprint'
            : 'default'
          : rawSourceViewMode;
      const inheritedViewMode: 'default' | 'blueprint' =
        effectiveMode === 'blueprint' ||
        (effectiveMode === undefined && hasBlueprintPageDimensions(sourceTab.pageDimensions))
          ? 'blueprint'
          : 'default';

      const targetPage = Math.max(
        1,
        Math.floor(
          jumpOverride?.pageNumber ??
            (isSourceActive ? currentPageRef.current : sourceTab.currentPage || 1)
        )
      );
      const targetYNorm = jumpOverride?.targetYNorm;
      const insertAtTabIndex = sourceIdx >= 0 ? sourceIdx + 1 : undefined;
      const resolvedName =
        sourceTab.fileName || (isSourceActive ? fileNameRef.current : '') || 'document.pdf';
      const trimmedPath = sourceTab.filePath?.trim() || null;

      if (trimmedPath) {
        const desktop = getDesktopBridge();
        const lazyReadBytes = async (): Promise<Uint8Array> => {
          if (desktop?.readPdfFile) {
            try {
              const raw = await desktop.readPdfFile(trimmedPath);
              if (raw instanceof Uint8Array && raw.byteLength > 0) return raw;
              if (raw instanceof ArrayBuffer && raw.byteLength > 0) return new Uint8Array(raw);
              if (ArrayBuffer.isView(raw) && raw.byteLength > 0) {
                return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
              }
              if (
                raw &&
                typeof raw === 'object' &&
                'bytes' in raw &&
                raw.bytes &&
                raw.bytes.byteLength > 0
              ) {
                return raw.bytes;
              }
            } catch {
              // fall back below
            }
          }
          if (desktop?.readFileFromPath) {
            const loaded = await desktop.readFileFromPath(trimmedPath);
            if (loaded?.bytes && loaded.bytes.byteLength > 0) {
              return loaded.bytes;
            }
          }
          const fallbackBytes = (isSourceActive ? pdfBytesRef.current : null) ?? sourceTab.pdfBytes;
          if (fallbackBytes && fallbackBytes.byteLength > 0) {
            return new Uint8Array(fallbackBytes);
          }
          throw new Error('Could not read file bytes for Read-Only tab.');
        };

        void openIncomingPdfSources(
          [
            {
              name: resolvedName,
              filePath: trimmedPath,
              readBytes: lazyReadBytes,
              insertAtTabIndex,
              allowDuplicatePath: true,
              isReadOnly: true,
              isDuplicateReadOnlyClone: true,
              initialViewMode: inheritedViewMode,
              initialJumpTarget: { pageNumber: targetPage, targetYNorm },
            },
          ],
          { forceCurrentWindow: true }
        );
        return;
      }

      const sourceBytes = (isSourceActive ? pdfBytesRef.current : null) ?? sourceTab.pdfBytes ?? null;
      if (!sourceBytes || sourceBytes.byteLength === 0) {
        showToast('Unable to open Read-Only copy — document bytes are unavailable.');
        return;
      }
      const clonedBytes = new Uint8Array(sourceBytes.byteLength);
      clonedBytes.set(sourceBytes);
      void openIncomingPdfSources(
        [
          {
            name: resolvedName,
            bytes: clonedBytes,
            filePath: null,
            insertAtTabIndex,
            allowDuplicatePath: true,
            isReadOnly: true,
            isDuplicateReadOnlyClone: true,
            initialViewMode: inheritedViewMode,
            initialJumpTarget: { pageNumber: targetPage, targetYNorm },
          },
        ],
        { forceCurrentWindow: true }
      );
    },
    [isTabDocumentBacked, showToast]
  );

  const handleDuplicateTabReadOnly = useCallback(
    (sourceTabId: string) => {
      openReadOnlyCloneOfTab(sourceTabId);
    },
    [openReadOnlyCloneOfTab]
  );

  const handleOpenLinkInNewReadOnlyTab = useCallback(
    (targetPage: number, targetYNorm?: number) => {
      const activeId = activeDocTabIdRef.current;
      if (!activeId) return;
      openReadOnlyCloneOfTab(activeId, { pageNumber: targetPage, targetYNorm });
    },
    [openReadOnlyCloneOfTab]
  );

  const handleLinkContextMenu = useCallback(
    (e: React.MouseEvent, link: DesktopPageLink) => {
      setContextMenu(null);
      setPageContextMenu(null);
      const tabKey = activeDocTabIdRef.current || 'default';
      const sheetNumber = isGotoPageLink(link)
        ? getCachedBlueprintSheetMeta(tabKey, pdfDocRevisionRef.current)?.get(link.targetPage)
            ?.sheetNumber ?? null
        : null;
      const menuWidth = 256;
      const menuHeight = isUriPageLink(link) ? 112 : 186;
      const clampedX = Math.max(8, Math.min(window.innerWidth - menuWidth - 8, e.clientX));
      const clampedY = Math.max(8, Math.min(window.innerHeight - menuHeight - 8, e.clientY));
      setLinkContextMenu({
        x: clampedX,
        y: clampedY,
        link,
        sheetNumber,
      });
    },
    []
  );

  const handleCanvasAnnotationContextMenuWithClose = useCallback(
    (e: React.MouseEvent, annot: PdfAnnotation, overlappingStack?: PdfAnnotation[]) => {
      if (viewModeRef.current !== 'form' && isFormFieldType(annot.type)) {
        return;
      }
      setPageContextMenu(null);
      setLinkContextMenu(null);
      handleCanvasAnnotationContextMenu(e, annot, overlappingStack);
    },
    [handleCanvasAnnotationContextMenu]
  );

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
    hoveredTextPageRef.current = null;
    isHoveringPdfTextRef.current = false;
    setIsHandTextHoverActive(false);
    lastHandTargetRef.current = null;
  }, [activeDocTabId]);

  const prevActiveToolForHandTextRef = useRef<ToolId>(activeTool);
  const clearActivePdfTextLayerSelection = useCallback((): boolean => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return false;
    const nodeInTextLayer = (node: Node | null): boolean => {
      if (!node) return false;
      const el =
        node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
      return Boolean(el?.closest('.pdf-text-layer'));
    };
    let inTextLayer = nodeInTextLayer(sel.anchorNode) || nodeInTextLayer(sel.focusNode);
    if (!inTextLayer) {
      for (let i = 0; i < sel.rangeCount; i++) {
        const range = sel.getRangeAt(i);
        if (
          !range.collapsed &&
          (nodeInTextLayer(range.startContainer) || nodeInTextLayer(range.endContainer))
        ) {
          inTextLayer = true;
          break;
        }
      }
    }
    if (inTextLayer) {
      sel.removeAllRanges();
      return true;
    }
    return false;
  }, []);

  useEffect(() => {
    const prevTool = prevActiveToolForHandTextRef.current;
    prevActiveToolForHandTextRef.current = activeTool;
    if (prevTool === 'hand' && activeTool !== 'hand') {
      clearActivePdfTextLayerSelection();
    }
    if (activeTool !== 'hand') {
      hoveredTextPageRef.current = null;
      isHoveringPdfTextRef.current = false;
      setIsHandTextHoverActive(false);
      return;
    }
    const onPointerMove = (e: PointerEvent) => {
      const el = e.target as HTMLElement | null;
      const spanEl = el?.closest<HTMLElement>('.pdf-text-layer span[data-text-span]') ?? null;
      const layerEl = spanEl?.closest<HTMLElement>('.pdf-text-layer') ?? null;
      const isSettledReady = Boolean(
        spanEl &&
          layerEl &&
          !layerEl.classList.contains('disabled') &&
          !layerEl.classList.contains('annot-hover') &&
          (layerEl.getAttribute('data-hand-text-ready') === 'true' ||
            layerEl.classList.contains('hand-text-ready') ||
            layerEl.classList.contains('selecting'))
      );
      if (!spanEl && !el?.closest('.pdf-text-layer.selecting')) {
        if (isHoveringPdfTextRef.current) {
          hoveredTextPageRef.current = null;
          isHoveringPdfTextRef.current = false;
          setIsHandTextHoverActive(false);
        }
      } else if (isSettledReady && !isHoveringPdfTextRef.current) {
        isHoveringPdfTextRef.current = true;
        setIsHandTextHoverActive(true);
      }
    };
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      hoveredTextPageRef.current = null;
      isHoveringPdfTextRef.current = false;
      setIsHandTextHoverActive(false);
    };
  }, [activeTool, clearActivePdfTextLayerSelection]);

  const copyEntireDocumentText = useCallback(async () => {
    if (!hasActiveDocNow() || numPages <= 0) return;

    const docTabKey = activeDocTabId || 'default';
    const pageTexts: string[] = [];
    let doc: PDFDocumentProxy | null = pdfDocRef.current;

    for (let p = 1; p <= numPages; p++) {
      let pageData = getPageUniversalData(docTabKey, pdfDocRevision, p);
      if (!pageData || pageData.isTitleBlockOnly) {
        pageData =
          (await fetchPageUniversalDataViaDesktop(docTabKey, pdfDocRevision, p)) ?? undefined;
      }
      if (!pageData) {
        try {
          if (!doc || isPdfDocDestroyed(doc)) {
            doc = await ensurePdfJsDoc(docTabKey, 'copy-entire-document-text-fallback');
          }
          if (doc && !isPdfDocDestroyed(doc) && p >= 1 && p <= (doc.numPages || 0)) {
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
      dismissContextualTab();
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

  const [selectAllPillState, setSelectAllPillState] = useState<{
    scope: SelectAllScopeResult;
    activeStage: SelectAllStage;
    expectedIds: string[];
    modeAtTrigger: string;
  } | null>(null);

  useEffect(() => {
    if (!selectAllPillState) return;
    if (viewMode !== selectAllPillState.modeAtTrigger) {
      setSelectAllPillState(null);
      return;
    }
    const expected = selectAllPillState.expectedIds;
    if (selectedAnnotationIds.length !== expected.length) {
      setSelectAllPillState(null);
      return;
    }
    const expectedSet = new Set(expected);
    for (const id of selectedAnnotationIds) {
      if (!expectedSet.has(id)) {
        setSelectAllPillState(null);
        return;
      }
    }
  }, [selectedAnnotationIds, viewMode, selectAllPillState]);

  useEffect(() => {
    setSelectAllPillState(null);
  }, [activeDocTabId]);

  const runUnifiedSelectAll = useCallback((): boolean => {
    const mode = viewModeRef.current;
    const scope = resolveSelectAllScope({
      viewMode: mode,
      activeTool,
      annotations,
      currentPage,
    });
    if (!scope) {
      return false;
    }

    window.getSelection()?.removeAllRanges();

    if (
      mode !== 'form' &&
      activeTool === 'hand' &&
      scope.allInModeAllPagesIds.length === 0
    ) {
      selectAllTextOnCurrentPage();
      return true;
    }

    handleSelectAnnotations(scope.primaryIds);

    if (scope.allInModeAllPagesIds.length === 0) {
      setSelectAllPillState(null);
      showToast(`No ${scope.modePluralLabel} in document`);
      return true;
    }

    setSelectAllPillState({
      scope,
      activeStage: 'primary',
      expectedIds: scope.primaryIds,
      modeAtTrigger: mode,
    });
    return true;
  }, [
    activeTool,
    annotations,
    currentPage,
    handleSelectAnnotations,
    selectAllTextOnCurrentPage,
    showToast,
  ]);

  const nudgeAnnotationsByArrow = useCallback(
    (
      ids: string[],
      dirX: -1 | 0 | 1,
      dirY: -1 | 0 | 1,
      options?: { shiftKey?: boolean; repeat?: boolean }
    ) => {
      const isFormMode = viewModeRef.current === 'form';
      const movableIds = isFormMode
        ? formModeOtherMarkupsModeRef.current !== 'locked'
          ? ids
          : ids.filter((id) => {
              const target = annotationsRef.current.find((a) => a.id === id);
              return isFormFieldType(target?.type);
            })
        : ids.filter((id) => {
            const target = annotationsRef.current.find((a) => a.id === id);
            return target && !isFormFieldType(target.type);
          });
      if (movableIds.length === 0 || (dirX === 0 && dirY === 0)) return;
      const stepPt = options?.shiftKey ? nudgeStepPt * 5 : nudgeStepPt;
      const idSet = new Set(movableIds);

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

      if (options?.repeat) {
        setAnnotations(updater);
      } else {
        commitAnnotationsEdit(updater);
      }
    },
    [nudgeStepPt, pageDimensions, setAnnotations, commitAnnotationsEdit]
  );

  const handleNudgeSingleAnnotation = useCallback(
    (annotId: string, dirX: -1 | 0 | 1, dirY: -1 | 0 | 1, repeat: boolean) => {
      nudgeAnnotationsByArrow([annotId], dirX, dirY, { shiftKey: false, repeat });
    },
    [nudgeAnnotationsByArrow]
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
        if (applyToAllFormTextSourceId) {
          setApplyToAllFormTextSourceId(null);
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
        if (borderlessOversizeModalTool !== null) {
          setBorderlessOversizeModalTool(null);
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
        if (flatEditMissingGlyphRequest !== null) {
          setFlatEditMissingGlyphRequest(null);
          return;
        }
        if (flatEditMixedStyleConfirmOpen) {
          setFlatEditMixedStyleConfirmOpen(false);
          return;
        }
        if (flatEditModal !== null) {
          setFlatEditModal(null);
          return;
        }
        if (flatEditParagraphSessionRef.current !== null) {
          void handleCommitFlatEditParagraph({ exitToHand: true });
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

        const hadFocusedFillFormField = focusedFillFormFieldIdRef.current !== null;
        focusedFillFormFieldIdRef.current = null;
        setFocusedFillFormFieldId(null);
        setContextMenu(null);
        setSelectAllPillState(null);
        setSearchOpen(false);
        if (columnSelection !== null || columnSelectMode !== 'none') {
          setColumnSelection(null);
          setColumnSelectMode('none');
          clearActivePdfTextLayerSelection();
          dismissContextualTab();
          return;
        } else if (clearActivePdfTextLayerSelection()) {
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
        } else if (
          activeTool === 'stamp' ||
          lockedTool === 'stamp' ||
          activeTool === 'signature' ||
          lockedTool === 'signature'
        ) {
          setPendingTypewriterText(null);
          setLockedTool(null);
          setActiveTool('hand');
          setSelectedAnnotationIds([]);
          setActiveTab(getNonContextualFallbackTab());
        } else if (flatEditSelection && flatEditSelection.itemIds.length > 0) {
          setFlatEditSelection(null);
        } else if (selectedAnnotationIds.length > 0) {
          handleSelectAnnotations([]);
          if (lockedTool === null && activeTool !== 'flat-edit') {
            dismissContextualTab();
          }
        } else if (lockedTool !== null || activeTool !== 'hand') {
          if (lockedTool === 'typewriter' || activeTool === 'typewriter') {
            resetTypewriterToLockedPreset();
          }
          setPendingTypewriterText(null);
          setLockedTool(null);
          setActiveTool('hand');
          setActiveTab(getNonContextualFallbackTab());
        } else if (viewModeRef.current === 'form') {
          setActiveTab('forms');
        } else if (
          hadFocusedFillFormField &&
          selectedAnnotationIds.length === 0 &&
          lockedTool === null
        ) {
          dismissContextualTab();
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
        borderlessOversizeModalTool !== null ||
        presetModalOpen ||
        capListModalTool !== null ||
        savedTextModalOpen ||
        Boolean(formFieldPropsAnnotId) ||
        Boolean(passwordPromptState) ||
        Boolean(exportDiagnostic) ||
        Boolean(exportSanitizationNotice) ||
        blockedLinkModalUri !== null ||
        readOnlyDuplicateModalOpen ||
        printModalOpen ||
        insertionModalOpen ||
        flatEditModal !== null ||
        flatEditMissingGlyphRequest !== null ||
        flatEditMixedStyleConfirmOpen ||
        commandPaletteOpen;

      if (isMod && lowerKey === 'k' && !e.shiftKey) {
        e.preventDefault();
        setCommandPaletteInitialQuery('');
        setCommandPaletteOpen((v) => !v);
        return;
      }

      if (isMod && lowerKey === 'p' && !e.shiftKey) {
        if (printModalOpen) {
          e.preventDefault();
          return;
        }
        if (hasBlockingModal || !hasActiveDoc || !activeDocTabId || isBusy || Boolean(deskewJobsByTab[activeDocTabId])) {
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
        if (hasBlockingModal || !hasActiveDoc || !activeDocTabId || isBusy || Boolean(deskewJobsByTab[activeDocTabId])) {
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
        if (hasBlockingModal || !hasActiveDoc) {
          return;
        }
        e.preventDefault();
        setSearchOpen(true);
        setSearchFocusNonce((n) => n + 1);
        return;
      }

      if (isMod && (lowerKey === 'z' || (lowerKey === 'y' && !e.shiftKey))) {
        if (activeIsReadOnlyRef.current) return;
        if (isTextEditableElement(targetEl) || isTextEditableElement(activeEl)) {
          return;
        }
        if (
          isBusy ||
          hasBlockingModal ||
          !hasActiveDoc ||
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
        if (hasBlockingModal || !hasActiveDocNow()) {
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
        if (
          hasBlockingModal ||
          !hasActiveDoc ||
          Boolean(contextMenu) ||
          isSelectAllBlockedByFocusOrMenu(targetEl, activeEl)
        ) {
          return;
        }
        const handled = runUnifiedSelectAll();
        if (handled) {
          e.preventDefault();
        }
        return;
      }

      if (isMod && lowerKey === 'c' && !e.shiftKey) {
        if (columnSelection && columnSelection.columns.length > 0) {
          e.preventDefault();
          const grid = buildAlignedColumnGrid(columnSelection);
          void copyColumnSelectionToClipboard(grid, textSelectCopyFormat).then((res) => {
            if (res.ok) {
              showToast(
                textSelectCopyFormat === 'rich'
                  ? `Copied Rich Table (${res.rowCount} ${res.rowCount === 1 ? 'row' : 'rows'}${
                      res.colCount > 1 ? ` × ${res.colCount} cols` : ''
                    })`
                  : `Copied for Excel (${res.rowCount} ${res.rowCount === 1 ? 'row' : 'rows'}${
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
        if (activeIsReadOnlyRef.current) return;
        const handled = performCopyOrCut(true);
        if (handled) {
          e.preventDefault();
        }
      } else if (isMod && lowerKey === 'v' && !e.shiftKey) {
        if (activeIsReadOnlyRef.current) return;
        lastPasteKeyRef.current = {
          shift: false,
          ts: Date.now(),
          handled: false,
        };
        // Allow native 'paste' event to fire first so e.clipboardData carries external text/images;
        // if browser suppresses native paste on non-editable document, fall back to internal clipboard.
        window.setTimeout(() => {
          if (!lastPasteKeyRef.current.handled) {
            lastPasteKeyRef.current.handled = true;
            executeInternalClipboardPaste(false);
          }
        }, 45);
      } else if (
        (e.key === 'Delete' || e.key === 'Backspace') &&
        selectedAnnotationIds.length > 0
      ) {
        if (activeIsReadOnlyRef.current) return;
        const isFormMode = viewModeRef.current === 'form';
        const deletableIds = isFormMode
          ? formModeOtherMarkupsModeRef.current !== 'locked'
            ? selectedAnnotationIds
            : selectedAnnotationIds.filter((id) => {
                const target = annotationsRef.current.find((a) => a.id === id);
                return isFormFieldType(target?.type);
              })
          : selectedAnnotationIds.filter((id) => {
              const target = annotationsRef.current.find((a) => a.id === id);
              return target && !isFormFieldType(target.type);
            });
        if (deletableIds.length > 0) {
          e.preventDefault();
          handleDeleteAnnotations(deletableIds);
          if (lockedTool === null) dismissContextualTab();
          setContextMenu(null);
        }
      } else if (
        selectedAnnotationIds.length > 0 &&
        (e.key === 'ArrowUp' ||
          e.key === 'ArrowDown' ||
          e.key === 'ArrowLeft' ||
          e.key === 'ArrowRight')
      ) {
        if (activeIsReadOnlyRef.current) return;
        const isFormMode = viewModeRef.current === 'form';
        const movableIds = isFormMode
          ? formModeOtherMarkupsModeRef.current !== 'locked'
            ? selectedAnnotationIds
            : selectedAnnotationIds.filter((id) => {
                const target = annotationsRef.current.find((a) => a.id === id);
                return isFormFieldType(target?.type);
              })
          : selectedAnnotationIds.filter((id) => {
              const target = annotationsRef.current.find((a) => a.id === id);
              return target && !isFormFieldType(target.type);
            });
        if (movableIds.length > 0) {
          e.preventDefault();
          const dirX: -1 | 0 | 1 = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
          const dirY: -1 | 0 | 1 = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
          nudgeAnnotationsByArrow(movableIds, dirX, dirY, {
            shiftKey: e.shiftKey,
            repeat: e.repeat,
          });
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
    nudgeAnnotationsByArrow,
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
    resetTypewriterToLockedPreset,
    formFieldPropsAnnotId,
    adjustSnapModalState.open,
    borderlessOversizeModalTool,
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
    readOnlyDuplicateModalOpen,
    flatEditModal,
    flatEditMissingGlyphRequest,
    flatEditMixedStyleConfirmOpen,
    flatEditSelection,
    handleCommitFlatEditParagraph,
    commandPaletteOpen,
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
    contextMenu,
    runUnifiedSelectAll,
    selectAllTextOnCurrentPage,
    numPages,
    pdfDocRevision,
    textSelectCopyFormat,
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
      borderlessOversizeModalTool !== null ||
      presetModalOpen ||
      capListModalTool !== null ||
      savedTextModalOpen ||
      Boolean(formFieldPropsAnnotId) ||
      Boolean(passwordPromptState) ||
      Boolean(exportDiagnostic) ||
      Boolean(exportSanitizationNotice) ||
      blockedLinkModalUri !== null ||
      readOnlyDuplicateModalOpen ||
      printModalOpen ||
      insertionModalOpen;

    const canHandleMouseNav = (button: number): boolean => {
      if (hasBlockingModalNow || !hasActiveDocNow()) return false;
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
    borderlessOversizeModalTool,
    presetModalOpen,
    capListModalTool,
    savedTextModalOpen,
    formFieldPropsAnnotId,
    passwordPromptState,
    exportDiagnostic,
    exportSanitizationNotice,
    printModalOpen,
    insertionModalOpen,
    readOnlyDuplicateModalOpen,
    handlePreviousView,
    handleNextView,
  ]);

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

  pageQueueDelegatesRef.current = {
    isRenderingExactPrint,
    printSettingsByTabRef,
    setActivePrintSettings,
    resolveInitialPrintSettingsForTab,
    handleExtractPages,
    rotatePagesInternal,
    handleDeletePages,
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
      if (selectedAnnotations.length > 0) {
        if (performCopyOrCut(false)) {
          e.preventDefault();
        }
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
  }, [
    activeDocTabId,
    pdfDocRevision,
    performCopyOrCut,
    pushClipboardItem,
    selectedAnnotations,
    showToast,
    textSelectCopyFormat,
  ]);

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
      hasActiveDoc &&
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
    const hasPdfOpen = docTabs.length > 0 && hasActiveDoc;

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

  const isReadingModeActive = isReadingMode && hasActiveDoc;
  const isReadingSelectionRibbonVisible =
    isReadingModeActive && !activeIsReadOnly && selectedAnnotations.length > 0;
  const isReadingRibbonOverlayVisible =
    isReadingSelectionRibbonVisible ||
    (isReadingModeActive && activeIsReadOnly && showRibbonInReadOnly);
  const hasReadingHeaderHoldOpen = Boolean(
    tabModeMenu || tabContextMenu || commandPaletteOpen || closeConfirmModalOpen || tabDragVisual
  );
  const hasReadingHeaderHoldOpenRef = useRef<boolean>(hasReadingHeaderHoldOpen);
  hasReadingHeaderHoldOpenRef.current = hasReadingHeaderHoldOpen;

  const handleEnterReadingMode = useCallback(() => {
    if (!hasActiveDocNow()) return;
    const preservedScrollTop = viewportRef.current?.scrollTop ?? null;
    setIsReadingMode(true);
    setIsReadingHeaderRevealed(false);
    if (preservedScrollTop !== null) {
      window.requestAnimationFrame(() => {
        const vp = viewportRef.current;
        if (vp && Math.abs(vp.scrollTop - preservedScrollTop) > 1) {
          vp.scrollTop = preservedScrollTop;
        }
      });
    }
  }, [hasActiveDocNow]);

  const handleExitReadingMode = useCallback(() => {
    const preservedScrollTop = viewportRef.current?.scrollTop ?? null;
    setIsReadingMode(false);
    setIsReadingHeaderRevealed(false);
    if (preservedScrollTop !== null) {
      window.requestAnimationFrame(() => {
        const vp = viewportRef.current;
        if (vp && Math.abs(vp.scrollTop - preservedScrollTop) > 1) {
          vp.scrollTop = preservedScrollTop;
        }
      });
    }
  }, []);

  const handleToggleReadingMode = useCallback(() => {
    if (isReadingModeRef.current) {
      handleExitReadingMode();
    } else {
      handleEnterReadingMode();
    }
  }, [handleEnterReadingMode, handleExitReadingMode]);

  const activeHighlightColor =
    toolStyles.highlight?.fillColor && toolStyles.highlight.fillColor !== 'transparent'
      ? toolStyles.highlight.fillColor
      : INITIAL_TOOL_STYLES.highlight?.fillColor || '#FFF300';

  const handleSelectQuickHighlightColor = useCallback(
    (color: string) => {
      setToolStyles((prev) => {
        const base = prev.highlight || INITIAL_TOOL_STYLES.highlight || DEFAULT_STYLE;
        const next: ToolStyleMap = {
          ...prev,
          highlight: {
            ...base,
            fillColor: color,
          },
        };
        persistToolStylesForMode(next);
        return next;
      });
      handleSelectTool('highlight', false, { keepCurrentTab: true });
    },
    [handleSelectTool, persistToolStylesForMode]
  );

  // Full-window auto-hide header overlay controller in Reading Mode
  useEffect(() => {
    const clearHideTimer = () => {
      if (readingHeaderHideTimerRef.current !== null) {
        window.clearTimeout(readingHeaderHideTimerRef.current);
        readingHeaderHideTimerRef.current = null;
      }
    };

    if (!isReadingModeActive) {
      clearHideTimer();
      setIsReadingHeaderRevealed(false);
      return;
    }

    const revealHeaderNow = () => {
      clearHideTimer();
      setIsReadingHeaderRevealed(true);
    };

    const scheduleHeaderHide = () => {
      if (hasReadingHeaderHoldOpenRef.current || !document.hasFocus()) {
        clearHideTimer();
        return;
      }
      if (readingHeaderHideTimerRef.current !== null) return;
      readingHeaderHideTimerRef.current = window.setTimeout(() => {
        readingHeaderHideTimerRef.current = null;
        if (!hasReadingHeaderHoldOpenRef.current && document.hasFocus()) {
          setIsReadingHeaderRevealed(false);
        }
      }, 300);
    };

    const getHeaderHeight = () => {
      const h = readingHeaderRef.current?.getBoundingClientRect().height ?? 32;
      return h > 0 ? h : 32;
    };

    const handlePointerMove = (e: PointerEvent) => {
      readingLastPointerYRef.current = e.clientY;
      const target = e.target as Node | null;
      const headerHeight = getHeaderHeight();

      // 0ms immediate reveal at top edge
      if (e.clientY <= 8) {
        revealHeaderNow();
        return;
      }

      if (!isReadingHeaderRevealedRef.current) return;

      const overHeader =
        e.clientY <= headerHeight + 4 ||
        Boolean(target && readingHeaderRef.current?.contains(target));
      const overOverlayRibbon = Boolean(
        target && readingRibbonOverlayRef.current?.contains(target)
      );

      if (overHeader || overOverlayRibbon || hasReadingHeaderHoldOpenRef.current) {
        clearHideTimer();
        return;
      }

      if (e.clientY > headerHeight + 4 && document.hasFocus()) {
        scheduleHeaderHide();
      }
    };

    const handlePointerDown = (e: PointerEvent) => {
      readingLastPointerYRef.current = e.clientY;
      if (!isReadingHeaderRevealedRef.current) return;
      const target = e.target as Node | null;
      const headerHeight = getHeaderHeight();
      const overHeader =
        e.clientY <= headerHeight + 4 ||
        Boolean(target && readingHeaderRef.current?.contains(target));
      const overOverlayRibbon = Boolean(
        target && readingRibbonOverlayRef.current?.contains(target)
      );
      if (!overHeader && !overOverlayRibbon && !hasReadingHeaderHoldOpenRef.current) {
        scheduleHeaderHide();
      }
    };

    const handleMouseLeaveWindow = () => {
      revealHeaderNow();
    };

    const handleWindowBlur = () => {
      revealHeaderNow();
    };

    // If window is already unfocused or a header menu is open when entering Reading Mode, reveal immediately
    if (!document.hasFocus() || hasReadingHeaderHoldOpenRef.current) {
      revealHeaderNow();
    }

    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    window.addEventListener('pointerdown', handlePointerDown, true);
    document.documentElement.addEventListener('mouseleave', handleMouseLeaveWindow);
    window.addEventListener('blur', handleWindowBlur);

    return () => {
      clearHideTimer();
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerdown', handlePointerDown, true);
      document.documentElement.removeEventListener('mouseleave', handleMouseLeaveWindow);
      window.removeEventListener('blur', handleWindowBlur);
    };
  }, [isReadingModeActive]);

  // Keep Reading Mode header revealed while any header menu/popover is open, and schedule hide once closed
  useEffect(() => {
    if (!isReadingModeActive) return;
    if (hasReadingHeaderHoldOpen) {
      if (readingHeaderHideTimerRef.current !== null) {
        window.clearTimeout(readingHeaderHideTimerRef.current);
        readingHeaderHideTimerRef.current = null;
      }
      setIsReadingHeaderRevealed(true);
    } else if (isReadingHeaderRevealedRef.current && document.hasFocus()) {
      const headerHeight = readingHeaderRef.current?.getBoundingClientRect().height || 32;
      if (readingLastPointerYRef.current > headerHeight + 4) {
        if (readingHeaderHideTimerRef.current !== null) {
          window.clearTimeout(readingHeaderHideTimerRef.current);
        }
        readingHeaderHideTimerRef.current = window.setTimeout(() => {
          readingHeaderHideTimerRef.current = null;
          if (!hasReadingHeaderHoldOpenRef.current && document.hasFocus()) {
            setIsReadingHeaderRevealed(false);
          }
        }, 300);
      }
    }
  }, [isReadingModeActive, hasReadingHeaderHoldOpen]);

  const commandPaletteItems = useMemo<CommandItem[]>(() => {
    const hasDoc = Boolean(pdfBytes || numPages > 0);
    const docDisabledReason = !hasDoc ? 'Open a PDF' : undefined;
    const editDisabledReason = !hasDoc
      ? 'Open a PDF'
      : activeIsReadOnly
      ? 'Read-Only'
      : undefined;
    const toolEditDisabledReason = activeIsReadOnly ? 'Read-Only' : undefined;

    const requireDoc = (fn: () => void) => () => {
      if (!pdfBytes && numPages <= 0) {
        showToast('Open a PDF first to use this command.');
        return;
      }
      fn();
    };
    const requireEditableDoc = (fn: () => void) => () => {
      if (!pdfBytes && numPages <= 0) {
        showToast('Open a PDF first to use this command.');
        return;
      }
      if (activeIsReadOnlyRef.current) {
        showToast('Unavailable in Read-Only mode.');
        return;
      }
      fn();
    };
    const selectFormTool = (tool: ToolId) => () => {
      if (!pdfBytes && numPages <= 0) {
        showToast('Open a PDF first to add form fields.');
        return;
      }
      if (activeIsReadOnlyRef.current) {
        showToast('Unavailable in Read-Only mode.');
        return;
      }
      if (viewModeRef.current !== 'form') {
        handleEnterFormMode();
      }
      handleSelectTool(tool);
    };

    const ensureRibbonVisibleForLocate = () => {
      if (isReadingModeRef.current) {
        setIsReadingMode(false);
        setIsReadingHeaderRevealed(false);
      }
      if (activeIsReadOnly && !showRibbonInReadOnly) {
        const tid = activeDocTabIdRef.current;
        if (tid) {
          setShowRibbonInReadOnlyByTab((prev) => ({
            ...prev,
            [tid]: true,
          }));
        }
        showToast('Showing ribbon temporarily in Read-Only mode.');
      }
    };

    const locateRibbonTarget = (
      targetId: string,
      options?: { tab?: RibbonTab; label?: string; requireFormMode?: boolean }
    ) => () => {
      ensureRibbonVisibleForLocate();
      if (options?.requireFormMode) {
        if (hasDoc && !activeIsReadOnlyRef.current && viewModeRef.current !== 'form') {
          handleEnterFormMode();
          setActiveTab('forms');
        } else if (viewModeRef.current === 'form' && !activeIsReadOnlyRef.current) {
          setActiveTab('forms');
        } else {
          // If no doc or Read-Only, spotlight Create Forms on Home so user sees where Form Mode lives
          setActiveTab('home');
          spotlightUiTarget('ribbon-create-forms', {
            label: options?.label || 'Form Fields',
          });
          return;
        }
      } else {
        setActiveTab(options?.tab ?? 'home');
      }
      spotlightUiTarget(targetId, { label: options?.label });
    };

    const locateTopbarTarget = (targetId: string, label?: string) => () => {
      spotlightUiTarget(targetId, { label });
    };

    const openStampsModal = (
      scope: 'signature' | 'stamp',
      subView: 'list' | 'add-symbol' | 'add-text' | 'add-picture' = 'list',
      spotlightId?: string,
      label?: string
    ) => () => {
      setSignatureStampsInitialSubView(subView);
      setSignatureStampsModalScope(scope);
      if (spotlightId) {
        spotlightUiTarget(spotlightId, { label });
      }
    };

    const openPrintStudioAndSpotlight = (
      targetId: string,
      label: string,
      focusSection?: 'margins' | 'advanced' | 'presets' | 'custom-paper'
    ) =>
      requireDoc(() => {
        setPrintStudioFocusSection(focusSection ?? null);
        if (focusSection === 'advanced') {
          setPrintStudioAdvancedNonce((n) => n + 1);
        }
        void handlePrintPdf();
        spotlightUiTarget(targetId, { label });
      });

    const openEmailCompressAndSpotlight = (
      targetId: string,
      label: string,
      view?: 'step2' | 'all-settings'
    ) =>
      requireDoc(() => {
        if (view) {
          setEmailCompressViewRequest({ view, nonce: Date.now() });
        }
        handleRequestOpenEmailModal();
        spotlightUiTarget(targetId, { label });
      });

    const openExportIndividualAndSpotlight = (
      targetId: string,
      label: string,
      revealSection?:
        | 'per-group'
        | 'trade-naming'
        | 'base-name'
        | 'filler-words'
        | 'include-markups'
    ) =>
      requireDoc(() => {
        setExportIndividualModalState({ open: true });
        if (revealSection) {
          setExportIndividualRevealRequest({ section: revealSection, nonce: Date.now() });
        }
        spotlightUiTarget(targetId, { label });
      });

    const locateToolFormatTarget = (
      targetId: string,
      label: string,
      toolToActivate: ToolId,
      options?: { requireFormMode?: boolean }
    ) => () => {
      ensureRibbonVisibleForLocate();
      if (options?.requireFormMode) {
        if (hasDoc && !activeIsReadOnlyRef.current) {
          if (viewModeRef.current !== 'form') {
            handleEnterFormMode();
          }
          handleSelectTool(toolToActivate);
          setActiveTab('format');
          spotlightUiTarget(targetId, { label });
          return;
        }
        setActiveTab('home');
        spotlightUiTarget('ribbon-create-forms', { label });
        return;
      }
      if (!activeIsReadOnlyRef.current) {
        handleSelectTool(toolToActivate);
      }
      setActiveTab('format');
      spotlightUiTarget(targetId, { label });
    };

    const alignDisabledReason =
      editDisabledReason ?? (selectedAnnotationIds.length < 2 ? 'Select 2+ items' : undefined);
    const layerOrderDisabledReason =
      editDisabledReason ?? (selectedAnnotationIds.length < 1 ? 'Select an item' : undefined);
    const prevViewDisabledReason =
      docDisabledReason ?? (viewHistoryIndex <= 0 ? 'No previous view' : undefined);
    const nextViewDisabledReason =
      docDisabledReason ??
      (viewHistoryIndex >= viewHistory.length - 1 ? 'No next view' : undefined);

    const openSettingAndSpotlight = (entry: (typeof SETTINGS_SEARCH_CATALOG)[number]) => () => {
      openSettingsTab(entry.settingsTabId);
      if (entry.spotlightTargetId) {
        spotlightUiTarget(entry.spotlightTargetId, { label: entry.title });
      }
    };

    const items: CommandItem[] = [
      // --- Core File & Document Actions ---
      {
        id: 'action-open-pdf',
        title: 'Open PDF File',
        category: 'Action',
        location: 'File → Open',
        shortcut: 'Ctrl+O',
        popular: true,
        keywords: ['open', 'load', 'browse', 'import pdf', 'file', 'document'],
        run: () => void handleTriggerOpenFile(),
      },
      {
        id: 'action-new-blank-pdf',
        title: 'New Blank PDF',
        category: 'Action',
        location: 'File → New Blank Page',
        keywords: ['blank page', 'new page', 'create pdf', 'empty pdf', 'new document'],
        run: () => void handleCreateNewBlankDocument(),
      },
      {
        id: 'action-save-pdf',
        title: 'Save PDF',
        category: 'Action',
        location: 'Quick Access → Save',
        shortcut: 'Ctrl+S',
        popular: true,
        disabledReason: editDisabledReason,
        keywords: ['save', 'write', 'overwrite', 'keep changes', 'store'],
        locate: locateTopbarTarget('topbar-save', 'Save (Ctrl+S)'),
        run: requireEditableDoc(() => void handleSavePdf()),
      },
      {
        id: 'action-save-as-pdf',
        title: 'Save As PDF',
        category: 'Action',
        location: 'Quick Access → Save As',
        shortcut: 'Ctrl+Shift+S',
        disabledReason: docDisabledReason,
        keywords: ['save as', 'save copy', 'rename', 'duplicate file', 'export'],
        locate: locateTopbarTarget('topbar-save-as', 'Save As'),
        run: requireDoc(() => void handleSaveAsPdf()),
      },
      {
        id: 'action-export-pdf',
        title: 'Export PDF',
        category: 'Action',
        location: 'Quick Access → Export',
        disabledReason: docDisabledReason,
        keywords: ['export', 'download', 'hez project', 'save copy'],
        locate: locateTopbarTarget('topbar-save-as', 'Export / Save Copy'),
        run: requireDoc(() => void handleExportPdf()),
      },
      {
        id: 'action-print-pdf',
        title: 'Print PDF',
        category: 'Action',
        location: 'Quick Access → Print',
        shortcut: 'Ctrl+P',
        popular: true,
        disabledReason: docDisabledReason,
        keywords: ['print', 'printer', 'print studio', 'paper', 'hard copy', 'margins'],
        locate: locateTopbarTarget('topbar-print', 'Print (Ctrl+P)'),
        run: requireDoc(() => void handlePrintPdf()),
      },
      {
        id: 'action-email-compress',
        title: 'Email & Compress PDF',
        category: 'Action',
        location: 'Home → Page → Email PDF',
        popular: true,
        disabledReason: docDisabledReason,
        keywords: [
          'shrink',
          'smaller',
          'make smaller',
          'reduce size',
          'file size',
          'mb',
          'compress',
          'attach',
          'send',
          'email',
          'gmail',
          'outlook',
          'flatten',
          'optimize',
        ],
        locate: locateRibbonTarget('ribbon-email-compress', { label: 'Email PDF' }),
        run: requireDoc(() => handleRequestOpenEmailModal()),
      },
      {
        id: 'action-search-pdf',
        title: 'Search & Highlight in PDF',
        category: 'Action',
        location: 'Home → Comment → Search & Highlight',
        shortcut: 'Ctrl+F',
        popular: true,
        disabledReason: docDisabledReason,
        keywords: ['find', 'search text', 'search pdf', 'lookup', 'highlight all', 'matches'],
        locate: locateRibbonTarget('ribbon-search-highlight', { label: 'Search & Highlight' }),
        run: requireDoc(() => {
          setSearchOpen(true);
          setSearchFocusNonce((n) => n + 1);
        }),
      },
      {
        id: 'action-deskew-fix-scan',
        title: 'Deskew Page / Fix Scan',
        category: 'Action',
        location: 'Home → Comment → Fix Scan',
        popular: true,
        disabledReason: editDisabledReason,
        keywords: [
          'deskew',
          'straighten',
          'tilt',
          'crooked',
          'level',
          'rotate',
          'scan',
          'fix scan',
          'clean scan',
          'skew',
          'align page',
        ],
        locate: locateRibbonTarget('ribbon-fix-scan', { label: 'Fix Scan' }),
        run: requireEditableDoc(() => {
          setFixScanModalInitialMode('run');
          setFixScanModalOpen(true);
        }),
      },
      {
        id: 'action-run-ocr',
        title: 'Run OCR (Recognize Text)',
        category: 'Action',
        location: 'Home → Comment → Fix Scan / OCR',
        popular: true,
        disabledReason: editDisabledReason,
        keywords: [
          'ocr',
          'optical character recognition',
          'recognize text',
          'searchable pdf',
          'scan text',
          'extract text',
          'read scan',
        ],
        locate: locateRibbonTarget('ribbon-fix-scan', { label: 'Fix Scan / OCR' }),
        run: requireEditableDoc(() => setOcrOptionsModalOpen(true)),
      },

      // --- Print Studio, Email/Compress & Split Export Capabilities ---
      {
        id: 'print-custom-paper',
        title: 'Print Studio: Custom & Driver Paper Sizes',
        category: 'Action',
        location: 'Print Studio → Paper Size → Custom & Driver Sizes',
        disabledReason: docDisabledReason,
        keywords: [
          'custom paper',
          'driver paper size',
          'paper size',
          'arch d',
          'arch e',
          '24x36',
          '11x17',
          'tabloid',
          'letter',
          'legal',
          'ledger',
          'ansi',
          'iso',
          'print paper',
          'plotter size',
        ],
        locate: openPrintStudioAndSpotlight('print-custom-paper', 'Custom & Driver Paper Sizes', 'custom-paper'),
        run: openPrintStudioAndSpotlight('print-custom-paper', 'Custom & Driver Paper Sizes', 'custom-paper'),
      },
      {
        id: 'print-duplex',
        title: 'Print Studio: Duplex / Double-Sided Printing',
        category: 'Action',
        location: 'Print Studio → Copies & Duplex',
        disabledReason: docDisabledReason,
        keywords: [
          'duplex',
          'double sided',
          'two sided',
          'both sides',
          'flip long edge',
          'flip short edge',
          'simplex',
          'single sided',
          'front and back',
          'print both sides',
        ],
        locate: openPrintStudioAndSpotlight('print-duplex', 'Duplex / Double-Sided Printing'),
        run: openPrintStudioAndSpotlight('print-duplex', 'Duplex / Double-Sided Printing'),
      },
      {
        id: 'print-copies',
        title: 'Print Studio: Copies & Collate',
        category: 'Action',
        location: 'Print Studio → Copies',
        disabledReason: docDisabledReason,
        keywords: [
          'copies',
          'number of copies',
          'multiple copies',
          'collate',
          'print count',
          'quantity',
        ],
        locate: openPrintStudioAndSpotlight('print-copies', 'Print Copies'),
        run: openPrintStudioAndSpotlight('print-copies', 'Print Copies'),
      },
      {
        id: 'print-orientation',
        title: 'Print Studio: Orientation (Auto / Portrait / Landscape)',
        category: 'Action',
        location: 'Print Studio → Advanced → Orientation',
        disabledReason: docDisabledReason,
        keywords: [
          'orientation',
          'portrait',
          'landscape',
          'auto orientation',
          'vertical',
          'horizontal',
          'auto rotate print',
        ],
        locate: openPrintStudioAndSpotlight('print-orientation', 'Print Orientation', 'advanced'),
        run: openPrintStudioAndSpotlight('print-orientation', 'Print Orientation', 'advanced'),
      },
      {
        id: 'print-paper-tray',
        title: 'Print Studio: Paper Tray / Input Source',
        category: 'Action',
        location: 'Print Studio → Advanced → Paper Tray',
        disabledReason: docDisabledReason,
        keywords: [
          'paper tray',
          'tray',
          'paper source',
          'input bin',
          'manual feed',
          'bypass tray',
          'cassette',
          'drawer',
          'printer tray',
        ],
        locate: openPrintStudioAndSpotlight('print-paper-tray', 'Paper Tray', 'advanced'),
        run: openPrintStudioAndSpotlight('print-paper-tray', 'Paper Tray', 'advanced'),
      },
      {
        id: 'print-presets',
        title: 'Print Studio: Print Presets',
        category: 'Action',
        location: 'Print Studio → Presets',
        disabledReason: docDisabledReason,
        keywords: ['print preset', 'saved print settings', 'print profile', 'last used print'],
        locate: openPrintStudioAndSpotlight('print-presets', 'Print Presets', 'presets'),
        run: openPrintStudioAndSpotlight('print-presets', 'Print Presets', 'presets'),
      },
      {
        id: 'print-scale-fit',
        title: 'Print Studio: Print Scale & Fit (Original / Reduce / Expand)',
        category: 'Action',
        location: 'Print Studio → Scale',
        disabledReason: docDisabledReason,
        keywords: [
          'print scale',
          'fit to page',
          'reduce to fit',
          'expand to fill',
          'actual size print',
          '100% print',
          'consistent scale',
          'shrink to fit',
        ],
        locate: openPrintStudioAndSpotlight('print-scale', 'Print Scale & Fit'),
        run: openPrintStudioAndSpotlight('print-scale', 'Print Scale & Fit'),
      },
      {
        id: 'print-custom-scale-placement',
        title: 'Print Studio: Custom Scale % & Page Placement',
        category: 'Action',
        location: 'Print Studio → Scale & Page Placement',
        disabledReason: docDisabledReason,
        keywords: [
          'custom scale',
          'scale percentage',
          'page placement',
          'center on paper',
          'align print',
          'top left print',
          'position on page',
          'zoom print',
          'print alignment',
        ],
        locate: openPrintStudioAndSpotlight('print-page-placement', 'Custom Scale & Page Placement'),
        run: openPrintStudioAndSpotlight('print-page-placement', 'Custom Scale & Page Placement'),
      },
      {
        id: 'print-tile-poster',
        title: 'Print Studio: Tile Overlap (Poster Print)',
        category: 'Action',
        location: 'Print Studio → Advanced → Tile / Poster Print',
        disabledReason: docDisabledReason,
        keywords: [
          'tile',
          'tile overlap',
          'poster print',
          'poster',
          'tile scale',
          'split across sheets',
          'multi sheet print',
          'banner print',
          'cut marks',
          'overlap',
        ],
        locate: openPrintStudioAndSpotlight('print-tile-poster', 'Tile Overlap (Poster Print)', 'advanced'),
        run: openPrintStudioAndSpotlight('print-tile-poster', 'Tile Overlap (Poster Print)', 'advanced'),
      },
      {
        id: 'print-raster-dpi',
        title: 'Print Studio: Raster DPI (Print as Image)',
        category: 'Action',
        location: 'Print Studio → Advanced → Raster DPI',
        disabledReason: docDisabledReason,
        keywords: [
          'raster dpi',
          'print as image',
          'raster',
          'bitmap print',
          'dpi',
          '300 dpi',
          '600 dpi',
          '150 dpi',
          'print resolution',
          'image print',
        ],
        locate: openPrintStudioAndSpotlight('print-raster-dpi', 'Raster DPI (Print as Image)', 'advanced'),
        run: openPrintStudioAndSpotlight('print-raster-dpi', 'Raster DPI (Print as Image)', 'advanced'),
      },
      {
        id: 'print-fast-vs-exact',
        title: 'Print Studio: Print Fast (Vector) vs. Print Exactly As Shown',
        category: 'Action',
        location: 'Print Studio → Advanced → Print Mode',
        disabledReason: docDisabledReason,
        keywords: [
          'print fast',
          'print exactly as shown',
          'exact print',
          'vector vs raster',
          'wysiwyg print',
          'print quality',
          'print sanitization',
          'flattened print',
        ],
        locate: openPrintStudioAndSpotlight('print-raster-dpi', 'Print Fast vs. Print Exactly As Shown', 'advanced'),
        run: openPrintStudioAndSpotlight('print-raster-dpi', 'Print Fast vs. Print Exactly As Shown', 'advanced'),
      },
      {
        id: 'print-include-markups',
        title: 'Print Studio: Include Annotations & Markups (Print What)',
        category: 'Action',
        location: 'Print Studio → Print What',
        disabledReason: docDisabledReason,
        keywords: [
          'include annotations',
          'include markups',
          'print annotations',
          'print markups',
          'print comments',
          'document only',
          'hide markups when printing',
          'print what',
          'form fields print',
        ],
        locate: openPrintStudioAndSpotlight('print-what', 'Include Annotations & Markups'),
        run: openPrintStudioAndSpotlight('print-what', 'Include Annotations & Markups'),
      },
      {
        id: 'print-page-queues',
        title: 'Print Studio: Print Page Queues',
        category: 'Action',
        location: 'Print Studio → Print Range → Page Queue',
        disabledReason: docDisabledReason,
        keywords: ['print queue', 'print page queue', 'print selected sheets', 'queued sheets'],
        locate: openPrintStudioAndSpotlight('print-page-queue', 'Print Page Queue'),
        run: openPrintStudioAndSpotlight('print-page-queue', 'Print Page Queue'),
      },
      {
        id: 'print-margins',
        title: 'Print Studio: Print Margins & Printable Area',
        category: 'Action',
        location: 'Print Studio → Margins',
        disabledReason: docDisabledReason,
        keywords: ['print margin', 'printer margin', 'always show margins', 'printable bounds'],
        locate: openPrintStudioAndSpotlight('print-margins', 'Print Margins', 'margins'),
        run: openPrintStudioAndSpotlight('print-margins', 'Print Margins', 'margins'),
      },
      {
        id: 'compress-target-size',
        title: 'Email & Compress: Compression Level & Target File Size',
        category: 'Action',
        location: 'Email & Compress → All Settings → Compression',
        disabledReason: docDisabledReason,
        keywords: [
          'compression level',
          'basic compression',
          'strong compression',
          'target file size',
          'email limit',
          '25mb',
          'dpi',
          'compression specs',
          'quality',
          'shrink pdf',
        ],
        locate: openEmailCompressAndSpotlight(
          'email-compress-all-compression',
          'Compression Level & Target File Size',
          'all-settings'
        ),
        run: openEmailCompressAndSpotlight(
          'email-compress-all-compression',
          'Compression Level & Target File Size',
          'all-settings'
        ),
      },
      {
        id: 'compress-grayscale',
        title: 'Email & Compress: Convert Images to Grayscale / Keep Color',
        category: 'Action',
        location: 'Email & Compress → All Settings → Color Mode',
        disabledReason: docDisabledReason,
        keywords: [
          'grayscale',
          'convert images to grayscale',
          'keep color',
          'preserve color',
          'black and white',
          'b&w',
          'monochrome',
          'remove color',
          'dpi',
          'jpeg quality',
          'compress specs',
        ],
        locate: openEmailCompressAndSpotlight(
          'email-compress-all-grayscale',
          'Convert Images to Grayscale / Keep Color',
          'all-settings'
        ),
        run: openEmailCompressAndSpotlight(
          'email-compress-all-grayscale',
          'Convert Images to Grayscale / Keep Color',
          'all-settings'
        ),
      },
      {
        id: 'compress-filename-folder',
        title: 'Email & Compress: Attachment Filename & Save Folder',
        category: 'Action',
        location: 'Email & Compress → All Settings → Filename & Folder',
        disabledReason: docDisabledReason,
        keywords: [
          'attachment filename',
          'email filename',
          'save folder',
          'output folder',
          'destination folder',
          'compressed filename',
          'rename attachment',
          'where to save',
        ],
        locate: openEmailCompressAndSpotlight(
          'email-compress-all-filename',
          'Attachment Filename & Save Folder',
          'all-settings'
        ),
        run: openEmailCompressAndSpotlight(
          'email-compress-all-filename',
          'Attachment Filename & Save Folder',
          'all-settings'
        ),
      },

      // --- Page Operations ---
      {
        id: 'action-rotate-pages',
        title: 'Rotate Pages',
        category: 'Action',
        location: 'Ribbon → Rotate',
        disabledReason: editDisabledReason,
        keywords: ['rotate', 'turn', 'orientation', 'clockwise', '90 degrees', 'upside down', 'pages'],
        locate: locateRibbonTarget('ribbon-rotate', { label: 'Rotate Pages' }),
        run: requireEditableDoc(() => setRotateModalOpen(true)),
      },
      {
        id: 'action-insert-merge-pages',
        title: 'Insert / Merge Pages',
        category: 'Action',
        location: 'Home → Page → Insert',
        disabledReason: editDisabledReason,
        keywords: ['pages', 'combine', 'merge', 'insert', 'append', 'add pages', 'join pdf'],
        locate: locateRibbonTarget('ribbon-insert-pages', { label: 'Insert Pages' }),
        run: requireEditableDoc(() => setPageModalMode('insert')),
      },
      {
        id: 'action-delete-pages',
        title: 'Delete Pages',
        category: 'Action',
        location: 'Home → Page → Delete',
        disabledReason: editDisabledReason,
        destructive: true,
        keywords: ['pages', 'remove', 'delete', 'trim', 'drop pages', 'cut pages'],
        locate: locateRibbonTarget('ribbon-delete-pages', { label: 'Delete Pages' }),
        run: requireEditableDoc(() => setPageModalMode('delete')),
      },
      {
        id: 'action-extract-pages',
        title: 'Extract / Split Pages',
        category: 'Action',
        location: 'Home → Page → Extract',
        disabledReason: docDisabledReason,
        keywords: ['pages', 'split', 'separate', 'extract', 'subset', 'pull out pages'],
        locate: locateRibbonTarget('ribbon-extract-pages', { label: 'Extract Pages' }),
        run: requireDoc(() => setPageModalMode('extract')),
      },
      {
        id: 'action-export-individual-pdfs',
        title: 'Export Individual PDFs: Split Output Mode (Per Page or Per Group)',
        category: 'Action',
        location: 'Export Individual PDFs → Split Output Mode',
        disabledReason: docDisabledReason,
        keywords: [
          'split output mode',
          'split',
          'separate',
          'pages',
          'batch export',
          'folder',
          'individual',
          'one per page',
          'split by group',
          'custom range export',
        ],
        locate: openExportIndividualAndSpotlight('export-individual-mode', 'Split Output Mode'),
        run: openExportIndividualAndSpotlight('export-individual-mode', 'Split Output Mode'),
      },
      {
        id: 'action-export-individual-naming',
        title: 'Export Individual PDFs: Sheet-Number & Smart File Naming',
        category: 'Action',
        location: 'Export Individual PDFs → File Naming',
        disabledReason: docDisabledReason,
        keywords: [
          'sheet number naming',
          'blueprint sheet naming',
          'split pdf naming',
          'smart filename',
          'export sheets',
        ],
        locate: openExportIndividualAndSpotlight('export-individual-naming', 'Sheet-Number File Naming'),
        run: openExportIndividualAndSpotlight('export-individual-naming', 'Sheet-Number File Naming'),
      },
      {
        id: 'export-individual-group-trade',
        title: 'Split & Export: Group by Trade / Sheet Number',
        category: 'Action',
        location: 'Export Individual PDFs → File Naming → Trade / Sheet Number',
        disabledReason: docDisabledReason,
        keywords: [
          'group by trade',
          'trade',
          'discipline',
          'sheet number',
          'architectural',
          'structural',
          'mechanical',
          'electrical',
          'plumbing',
          'split by trade',
          'blueprint naming',
          'title block naming',
        ],
        locate: openExportIndividualAndSpotlight(
          'export-individual-trade-naming',
          'Group by Trade / Sheet Number',
          'trade-naming'
        ),
        run: openExportIndividualAndSpotlight(
          'export-individual-trade-naming',
          'Group by Trade / Sheet Number',
          'trade-naming'
        ),
      },
      {
        id: 'export-individual-grouped-ranges',
        title: 'Split & Export: Grouped Page Ranges',
        category: 'Action',
        location: 'Export Individual PDFs → Split Output Mode → Grouped Page Ranges',
        disabledReason: docDisabledReason,
        keywords: [
          'grouped page ranges',
          'page ranges',
          'one pdf per group',
          'split by range',
          'custom groups',
          'combine ranges',
          'subset groups',
        ],
        locate: openExportIndividualAndSpotlight(
          'export-individual-group-range',
          'Grouped Page Ranges',
          'per-group'
        ),
        run: openExportIndividualAndSpotlight(
          'export-individual-group-range',
          'Grouped Page Ranges',
          'per-group'
        ),
      },
      {
        id: 'export-individual-base-name',
        title: 'Split & Export: Base Filename Override',
        category: 'Action',
        location: 'Export Individual PDFs → File Naming → Base Filename',
        disabledReason: docDisabledReason,
        keywords: [
          'base filename',
          'filename override',
          'custom prefix',
          'output filename',
          'rename split pdfs',
          'base name',
        ],
        locate: openExportIndividualAndSpotlight(
          'export-individual-base-name',
          'Base Filename Override',
          'base-name'
        ),
        run: openExportIndividualAndSpotlight(
          'export-individual-base-name',
          'Base Filename Override',
          'base-name'
        ),
      },
      {
        id: 'export-individual-filler-words',
        title: 'Split & Export: Filler Words to Strip from Filenames',
        category: 'Action',
        location: 'Export Individual PDFs → File Naming → Filler Words',
        disabledReason: docDisabledReason,
        keywords: [
          'filler words',
          'strip words',
          'strip filler',
          'remove words',
          'ignore words',
          'clean filename',
          'sheet title cleanup',
        ],
        locate: openExportIndividualAndSpotlight(
          'export-individual-filler-words',
          'Filler Words to Strip',
          'filler-words'
        ),
        run: openExportIndividualAndSpotlight(
          'export-individual-filler-words',
          'Filler Words to Strip',
          'filler-words'
        ),
      },
      {
        id: 'export-individual-include-markups',
        title: 'Split & Export: Include Annotations & Markups',
        category: 'Action',
        location: 'Export Individual PDFs → Options → Include Markups',
        disabledReason: docDisabledReason,
        keywords: [
          'include markups',
          'include annotations',
          'export with comments',
          'split pdf markups',
          'flatten split',
        ],
        locate: openExportIndividualAndSpotlight(
          'export-individual-include-markups',
          'Include Markups in Split Export',
          'include-markups'
        ),
        run: openExportIndividualAndSpotlight(
          'export-individual-include-markups',
          'Include Markups in Split Export',
          'include-markups'
        ),
      },

      // --- Comment & Markup Tools ---
      {
        id: 'tool-hand',
        title: 'Hand / Pan Tool',
        category: 'Tool',
        location: 'Ribbon → Mode → Hand',
        keywords: ['hand', 'pan', 'scroll', 'move view', 'drag page', 'default cursor'],
        locate: locateRibbonTarget('ribbon-hand', { label: 'Hand Tool' }),
        run: () => handleSelectTool('hand'),
      },
      {
        id: 'tool-text-select',
        title: 'Select Text',
        category: 'Tool',
        location: 'Ribbon → Mode → Text',
        keywords: ['select text', 'copy text', 'cursor', 'i-beam', 'text selection', 'area select', 'columns'],
        locate: locateRibbonTarget('ribbon-text-select', { label: 'Select Text' }),
        run: () => handleSelectTool('text-select'),
      },
      {
        id: 'tool-annot-select',
        title: 'Select Annotations',
        category: 'Tool',
        location: 'Ribbon → Mode → Annot',
        keywords: ['select', 'pointer', 'move markup', 'edit annotation', 'marquee'],
        locate: locateRibbonTarget('ribbon-annot-select', { label: 'Select Annotations' }),
        run: () => handleSelectTool('annot-select'),
      },
      {
        id: 'tool-typewriter',
        title: 'Typewriter (Add Text)',
        category: 'Tool',
        location: 'Home → Comment → Typewriter',
        popular: true,
        disabledReason: toolEditDisabledReason,
        keywords: ['type', 'add text', 'write', 'text', 'typewriter', 'fill text'],
        locate: locateRibbonTarget('ribbon-typewriter', { label: 'Typewriter' }),
        run: () => {
          if (activeIsReadOnlyRef.current) return;
          handleSelectTool('typewriter');
        },
      },
      {
        id: 'tool-textbox',
        title: 'Text Box',
        category: 'Tool',
        location: 'Home → Comment → Textbox',
        disabledReason: toolEditDisabledReason,
        keywords: ['textbox', 'text box', 'bordered text', 'note box', 'box'],
        locate: locateRibbonTarget('ribbon-textbox', { label: 'Textbox' }),
        run: () => {
          if (activeIsReadOnlyRef.current) return;
          handleSelectTool('textbox');
        },
      },
      {
        id: 'tool-callout',
        title: 'Callout',
        category: 'Tool',
        location: 'Home → Comment → Callout',
        disabledReason: toolEditDisabledReason,
        keywords: ['callout', 'leader', 'arrow text', 'pointer note', 'label'],
        locate: locateRibbonTarget('ribbon-callout', { label: 'Callout' }),
        run: () => {
          if (activeIsReadOnlyRef.current) return;
          handleSelectTool('callout');
        },
      },
      {
        id: 'tool-text-highlight',
        title: 'Text Highlight',
        category: 'Tool',
        location: 'Home → Comment → Text Highlight',
        popular: true,
        disabledReason: toolEditDisabledReason,
        keywords: ['highlight', 'marker', 'yellow', 'highlighter', 'hl', 'mark text', 'text highlight'],
        locate: locateRibbonTarget('ribbon-text-highlight', { label: 'Text Highlight' }),
        run: () => {
          if (activeIsReadOnlyRef.current) return;
          handleSelectTool('highlight');
        },
      },
      {
        id: 'tool-area-highlight',
        title: 'Area Highlight',
        category: 'Tool',
        location: 'Home → Comment → Area Highlight',
        disabledReason: toolEditDisabledReason,
        keywords: ['area highlight', 'box highlight', 'marker', 'yellow', 'highlighter', 'hl', 'shade', 'region'],
        locate: locateRibbonTarget('ribbon-area-highlight', { label: 'Area Highlight' }),
        run: () => {
          if (activeIsReadOnlyRef.current) return;
          handleSelectTool('area-highlight');
        },
      },
      {
        id: 'tool-rect',
        title: 'Rectangle',
        category: 'Tool',
        location: 'Home → Comment → Rectangle',
        disabledReason: toolEditDisabledReason,
        keywords: ['rectangle', 'square', 'box', 'shape', 'draw box', 'frame'],
        locate: locateRibbonTarget('ribbon-rect', { label: 'Rectangle' }),
        run: () => {
          if (activeIsReadOnlyRef.current) return;
          handleSelectTool('rect');
        },
      },
      {
        id: 'tool-oval',
        title: 'Oval / Circle',
        category: 'Tool',
        location: 'Home → Comment → Oval',
        disabledReason: toolEditDisabledReason,
        keywords: ['circle', 'ellipse', 'oval', 'round', 'shape'],
        locate: locateRibbonTarget('ribbon-oval', { label: 'Oval' }),
        run: () => {
          if (activeIsReadOnlyRef.current) return;
          handleSelectTool('oval');
        },
      },
      {
        id: 'tool-line',
        title: 'Line',
        category: 'Tool',
        location: 'Home → Comment → Line',
        disabledReason: toolEditDisabledReason,
        keywords: ['line', 'straight line', 'draw line', 'strike', 'underline', 'rule'],
        locate: locateRibbonTarget('ribbon-line', { label: 'Line' }),
        run: () => {
          if (activeIsReadOnlyRef.current) return;
          handleSelectTool('line');
        },
      },
      {
        id: 'tool-arrow',
        title: 'Arrow',
        category: 'Tool',
        location: 'Home → Comment → Arrow',
        disabledReason: toolEditDisabledReason,
        keywords: ['arrow', 'pointer', 'direction', 'line arrow'],
        locate: locateRibbonTarget('ribbon-arrow', { label: 'Arrow' }),
        run: () => {
          if (activeIsReadOnlyRef.current) return;
          handleSelectTool('arrow');
        },
      },
      {
        id: 'tool-cloud',
        title: 'Cloud (Revision Cloud)',
        category: 'Tool',
        location: 'Home → Comment → Cloud',
        disabledReason: toolEditDisabledReason,
        keywords: ['cloud', 'revision cloud', 'callout cloud', 'shape', 'bubble'],
        locate: locateRibbonTarget('ribbon-cloud', { label: 'Cloud' }),
        run: () => {
          if (activeIsReadOnlyRef.current) return;
          handleSelectTool('cloud');
        },
      },
      {
        id: 'tool-checkmark',
        title: 'Checkmark / Tick Tool',
        category: 'Tool',
        location: 'Home → Comment → Stamps',
        disabledReason: toolEditDisabledReason,
        keywords: ['checkmark', 'check', 'tick', 'x mark', 'mark', 'symbol'],
        locate: locateRibbonTarget('ribbon-stamps', { label: 'Stamps & Checkmarks' }),
        run: () => {
          if (activeIsReadOnlyRef.current) return;
          handleSelectStamp(resolvedCheckmarkStampRef.current);
        },
      },
      {
        id: 'tool-distance',
        title: 'Measure Distance',
        category: 'Tool',
        location: 'Home → Comment → Measure',
        disabledReason: toolEditDisabledReason,
        keywords: ['measure', 'ruler', 'distance', 'length', 'scale', 'blueprint', 'dimensions', 'feet', 'inches'],
        locate: locateRibbonTarget('ribbon-measure', { label: 'Measure' }),
        run: () => {
          if (activeIsReadOnlyRef.current) return;
          handleSelectTool('distance');
        },
      },
      {
        id: 'tool-snapshot',
        title: 'Snapshot (Copy Region)',
        category: 'Tool',
        location: 'Home → Page → Snapshot',
        keywords: ['snapshot', 'screenshot', 'snip', 'crop copy', 'copy image', 'capture'],
        locate: locateRibbonTarget('ribbon-snapshot', { label: 'Snapshot' }),
        run: () => handleSelectTool('snapshot'),
      },
      {
        id: 'tool-flat-edit',
        title: 'Edit Flat PDF',
        category: 'Tool',
        location: 'Home → Edit Flat PDF',
        disabledReason: activeIsReadOnly
          ? 'Disabled in Read-Only mode'
          : viewMode === 'form'
          ? 'Exit Form Mode to edit flat PDF objects'
          : undefined,
        keywords: [
          'edit',
          'flat',
          'pdf',
          'native',
          'text',
          'image',
          'shape',
          'vector',
          'move',
          'resize',
          'delete',
          'modify',
        ],
        locate: locateRibbonTarget('ribbon-flat-edit', { label: 'Edit Flat PDF' }),
        run: () => {
          if (activeIsReadOnlyRef.current || viewModeRef.current === 'form') return;
          handleSelectTool('flat-edit');
        },
      },
      {
        id: 'action-signatures',
        title: 'Manage Signatures',
        category: 'Action',
        location: 'Home → Comment → Signatures',
        popular: true,
        keywords: ['sign', 'signature', 'initials', 'autograph', 'draw signature', 'esig'],
        locate: locateRibbonTarget('ribbon-signatures', { label: 'Signatures' }),
        run: openStampsModal('signature', 'list', 'signatures-list', 'Signatures'),
      },
      {
        id: 'action-stamps',
        title: 'Manage Stamps & Checkmarks',
        category: 'Action',
        location: 'Home → Comment → Stamps',
        keywords: ['stamp', 'checkmark', 'check', 'approved', 'x mark', 'symbol', 'custom stamp'],
        locate: locateRibbonTarget('ribbon-stamps', { label: 'Stamps' }),
        run: openStampsModal('stamp', 'list', 'stamps-list', 'Stamps'),
      },
      {
        id: 'setting-lock-stamps-default',
        title: 'Lock Stamps by Default (Place Multiple Times)',
        category: 'Setting',
        location: 'Stamps → Manage Stamps',
        keywords: [
          'lock stamps',
          'sticky stamp',
          'stamp lock default',
          'place multiple stamps',
          'keep stamp active',
          'stamps setting',
        ],
        locate: openStampsModal('stamp', 'list', 'stamps-lock-default', 'Lock stamps by default'),
        run: openStampsModal('stamp', 'list', 'stamps-lock-default', 'Lock stamps by default'),
      },
      {
        id: 'action-symbol-stamps',
        title: 'Search Symbol Stamps (Wingdings / Wingdings 2 / Webdings)',
        category: 'Action',
        location: 'Stamps → Add Stamp → Symbols',
        keywords: [
          'symbol stamp',
          'wingdings',
          'wingdings 2',
          'webdings',
          'icons',
          'glyph',
          'arrow symbol',
          'star',
          'check symbol',
        ],
        locate: openStampsModal('stamp', 'add-symbol', 'stamps-symbol-search', 'Symbol Search'),
        run: openStampsModal('stamp', 'add-symbol', 'stamps-symbol-search', 'Symbol Search'),
      },
      {
        id: 'action-custom-text-stamp',
        title: 'Create Custom Text Stamp',
        category: 'Action',
        location: 'Stamps → Add Stamp → Text',
        keywords: ['custom stamp', 'text stamp', 'approved stamp', 'paid stamp', 'received', 'new stamp'],
        locate: openStampsModal('stamp', 'add-text', 'stamps-text-tab', 'Custom Text Stamp'),
        run: openStampsModal('stamp', 'add-text', 'stamps-text-tab', 'Custom Text Stamp'),
      },
      {
        id: 'sig-picture-cleanup',
        title: 'Picture of Signature & Background Cleanup Sensitivity',
        category: 'Action',
        location: 'Signatures → Add Signature → Picture of Signature',
        keywords: [
          'picture of signature',
          'photo signature',
          'scan signature',
          'import signature',
          'cleanup sensitivity',
          'remove paper background',
          'transparent signature',
          'clean ink',
          'handwritten photo',
        ],
        locate: openStampsModal(
          'signature',
          'add-picture',
          'sig-picture-upload',
          'Picture of Signature & Cleanup Sensitivity'
        ),
        run: openStampsModal(
          'signature',
          'add-picture',
          'sig-picture-upload',
          'Picture of Signature & Cleanup Sensitivity'
        ),
      },
      {
        id: 'stamps-quick-templates',
        title: 'Stamp Quick Templates (Approved / Paid / Draft / Confidential)',
        category: 'Action',
        location: 'Stamps → Add Stamp → Text → Quick Templates',
        keywords: [
          'stamp templates',
          'quick templates',
          'approved',
          'paid',
          'received',
          'draft',
          'confidential',
          'void',
          'preset stamp',
          'ready made stamps',
        ],
        locate: openStampsModal(
          'stamp',
          'add-text',
          'stamps-quick-templates',
          'Stamp Quick Templates'
        ),
        run: openStampsModal(
          'stamp',
          'add-text',
          'stamps-quick-templates',
          'Stamp Quick Templates'
        ),
      },
      {
        id: 'action-saved-text',
        title: 'Saved Text & Quick Fill',
        category: 'Action',
        location: 'Home → Comment → Typewriter → Saved Text',
        keywords: ['saved text', 'autofill', 'quick fill', 'snippets', 'canned text', 'templates', 'date'],
        locate: locateRibbonTarget('ribbon-typewriter', { label: 'Typewriter / Saved Text' }),
        run: () => setSavedTextModalOpen(true),
      },
      {
        id: 'saved-text-date-rules',
        title: 'Saved Text: Date Rules (Days Offset & Date Format)',
        category: 'Action',
        location: 'Saved Text → Add Date / Date Rules',
        keywords: [
          'date rules',
          'days offset',
          'date format',
          'today date',
          'auto date',
          'static date',
          'saved date',
          'plus days',
          'minus days',
          'expiration date',
          'due date',
          'mm/dd/yyyy',
        ],
        locate: () => {
          setSavedTextModalOpen(true);
          spotlightUiTarget('saved-text-date-rules', { label: 'Saved Text Date Rules' });
        },
        run: () => {
          setSavedTextModalOpen(true);
          spotlightUiTarget('saved-text-date-rules', { label: 'Saved Text Date Rules' });
        },
      },
      {
        id: 'saved-text-export-import',
        title: 'Saved Text: Export / Import Saved Text (JSON)',
        category: 'Action',
        location: 'Saved Text → Import / Export (JSON)',
        keywords: [
          'export saved text',
          'import saved text',
          'json',
          'backup saved text',
          'share snippets',
          'transfer saved text',
          'backup autofill',
        ],
        locate: () => {
          setSavedTextModalOpen(true);
          spotlightUiTarget('saved-text-export-import', { label: 'Export / Import Saved Text (JSON)' });
        },
        run: () => {
          setSavedTextModalOpen(true);
          spotlightUiTarget('saved-text-export-import', { label: 'Export / Import Saved Text (JSON)' });
        },
      },
      {
        id: 'saved-text-allow-splitting',
        title: 'Saved Text: Split Units / Allow Splitting',
        category: 'Setting',
        location: 'Saved Text → Allow Splitting',
        keywords: [
          'split units',
          'allow splitting',
          'address units',
          'split chunks',
          'paste parts',
          'hover split',
          'separate city state zip',
        ],
        locate: () => {
          setSavedTextModalOpen(true);
          spotlightUiTarget('saved-text-allow-split', { label: 'Allow Splitting / Split Units' });
        },
        run: () => {
          setSavedTextModalOpen(true);
          spotlightUiTarget('saved-text-allow-split', { label: 'Allow Splitting / Split Units' });
        },
      },
      {
        id: 'action-clipboard',
        title: 'Clipboard & Paste History',
        category: 'Action',
        location: 'Home → Page → Clipboard',
        keywords: ['clipboard', 'paste', 'history', 'copied items', 'snapshots'],
        locate: locateRibbonTarget('ribbon-clipboard', { label: 'Clipboard' }),
        run: () => setClipboardModalOpen(true),
      },
      {
        id: 'action-snap-offsets',
        title: 'Snap Offsets',
        category: 'Setting',
        location: 'Tool Format → Snapping → Adjust Snap Offsets',
        popular: true,
        keywords: [
          'snap offsets',
          'align',
          'magnet',
          'baseline',
          'writing line',
          'padding',
          'gap',
          'border',
          'margin',
          'sig snap',
          'signature snap',
          'typewriter offset',
        ],
        locate: locateRibbonTarget('ribbon-snap', { tab: 'format', label: 'Snapping Options' }),
        run: () => setAdjustSnapModalState({ open: true, initialTool: 'typewriter' }),
      },
      {
        id: 'snap-offset-underscores',
        title: 'Snap Offsets: Text Underscores Offset %',
        category: 'Setting',
        location: 'Adjust Snap Offsets → 1. Text Underscores',
        keywords: [
          'text underscores',
          'underscore offset',
          'baseline offset',
          'underline snap',
          'typewriter underscore',
          'snap percent',
        ],
        locate: () => {
          setAdjustSnapModalState({ open: true, initialTool: 'typewriter' });
          spotlightUiTarget('snap-offset-underscores', { label: 'Text Underscores Offset %' });
        },
        run: () => {
          setAdjustSnapModalState({ open: true, initialTool: 'typewriter' });
          spotlightUiTarget('snap-offset-underscores', { label: 'Text Underscores Offset %' });
        },
      },
      {
        id: 'snap-offset-vectors',
        title: 'Snap Offsets: Vector Lines Offset %',
        category: 'Setting',
        location: 'Adjust Snap Offsets → 2. Vector Lines',
        keywords: [
          'vector lines',
          'vector offset',
          'drawn line snap',
          'line offset',
          'signature line snap',
          'snap percent',
        ],
        locate: () => {
          setAdjustSnapModalState({ open: true, initialTool: 'typewriter' });
          spotlightUiTarget('snap-offset-vectors', { label: 'Vector Lines Offset %' });
        },
        run: () => {
          setAdjustSnapModalState({ open: true, initialTool: 'typewriter' });
          spotlightUiTarget('snap-offset-vectors', { label: 'Vector Lines Offset %' });
        },
      },
      {
        id: 'snap-offset-tab-size',
        title: 'Snap Offsets: Smart Alignment Tab Size',
        category: 'Setting',
        location: 'Adjust Snap Offsets → 3. Smart Alignment Tab Size',
        keywords: [
          'tab size',
          'smart alignment',
          'tab stop',
          'indent',
          'tab indent',
          'inches',
          'left edge offset',
          'typewriter tab',
        ],
        locate: () => {
          setAdjustSnapModalState({ open: true, initialTool: 'typewriter' });
          spotlightUiTarget('snap-offset-tab-size', { label: 'Smart Alignment Tab Size' });
        },
        run: () => {
          setAdjustSnapModalState({ open: true, initialTool: 'typewriter' });
          spotlightUiTarget('snap-offset-tab-size', { label: 'Smart Alignment Tab Size' });
        },
      },
      {
        id: 'action-toggle-snap',
        title: globalSnapEnabled ? 'Disable Snapping (Turn Off Magnet)' : 'Enable Snapping (Turn On Magnet)',
        category: 'Setting',
        location: 'Tool Format → Snapping',
        keywords: ['snap', 'magnet', 'toggle snap', 'align', 'disable snap', 'enable snap'],
        locate: locateRibbonTarget('ribbon-snap', { tab: 'format', label: 'Snapping' }),
        run: () => handleToggleGlobalSnap(),
      },

      // --- Ribbon — Align, Layer Order, View History, Quick Tag, Links & Measure ---
      {
        id: 'ribbon-align-left',
        title: 'Align Left',
        category: 'Action',
        location: 'Arrange / Align → Align Left',
        disabledReason: alignDisabledReason,
        keywords: ['align left', 'left edge', 'line up left', 'horizontal align', 'arrange'],
        locate: locateRibbonTarget('ribbon-align-left', { tab: 'align', label: 'Align Left' }),
        run: requireEditableDoc(() => {
          if (selectedAnnotationIds.length < 2) {
            showToast('Select 2 or more items to align.');
            return;
          }
          handleAlignSelected('align-left');
        }),
      },
      {
        id: 'ribbon-align-right',
        title: 'Align Right',
        category: 'Action',
        location: 'Arrange / Align → Align Right',
        disabledReason: alignDisabledReason,
        keywords: ['align right', 'right edge', 'line up right', 'horizontal align', 'arrange'],
        locate: locateRibbonTarget('ribbon-align-right', { tab: 'align', label: 'Align Right' }),
        run: requireEditableDoc(() => {
          if (selectedAnnotationIds.length < 2) {
            showToast('Select 2 or more items to align.');
            return;
          }
          handleAlignSelected('align-right');
        }),
      },
      {
        id: 'ribbon-align-top',
        title: 'Align Top',
        category: 'Action',
        location: 'Arrange / Align → Align Top',
        disabledReason: alignDisabledReason,
        keywords: ['align top', 'top edge', 'line up top', 'vertical align', 'arrange'],
        locate: locateRibbonTarget('ribbon-align-top', { tab: 'align', label: 'Align Top' }),
        run: requireEditableDoc(() => {
          if (selectedAnnotationIds.length < 2) {
            showToast('Select 2 or more items to align.');
            return;
          }
          handleAlignSelected('align-top');
        }),
      },
      {
        id: 'ribbon-align-bottom',
        title: 'Align Bottom',
        category: 'Action',
        location: 'Arrange / Align → Align Bottom',
        disabledReason: alignDisabledReason,
        keywords: ['align bottom', 'bottom edge', 'line up bottom', 'vertical align', 'arrange'],
        locate: locateRibbonTarget('ribbon-align-bottom', { tab: 'align', label: 'Align Bottom' }),
        run: requireEditableDoc(() => {
          if (selectedAnnotationIds.length < 2) {
            showToast('Select 2 or more items to align.');
            return;
          }
          handleAlignSelected('align-bottom');
        }),
      },
      {
        id: 'ribbon-bring-to-front',
        title: 'Bring to Front (Layer Order)',
        category: 'Action',
        location: 'Arrange / Align → Layer Order → Bring to Front',
        disabledReason: layerOrderDisabledReason,
        keywords: [
          'bring to front',
          'move to front',
          'top layer',
          'z order',
          'layer order',
          'above',
          'foreground',
          'overlap',
        ],
        locate: locateRibbonTarget('ribbon-layer-front', { tab: 'align', label: 'Bring to Front' }),
        run: requireEditableDoc(() => {
          if (selectedAnnotationIds.length < 1) {
            showToast('Select an annotation to change layer order.');
            return;
          }
          handleReorderSelected('front');
        }),
      },
      {
        id: 'ribbon-send-to-bottom',
        title: 'Send to Bottom (Layer Order)',
        category: 'Action',
        location: 'Arrange / Align → Layer Order → Send to Bottom',
        disabledReason: layerOrderDisabledReason,
        keywords: [
          'send to bottom',
          'send to back',
          'move to back',
          'bottom layer',
          'z order',
          'layer order',
          'behind',
          'background',
        ],
        locate: locateRibbonTarget('ribbon-layer-bottom', { tab: 'align', label: 'Send to Bottom' }),
        run: requireEditableDoc(() => {
          if (selectedAnnotationIds.length < 1) {
            showToast('Select an annotation to change layer order.');
            return;
          }
          handleReorderSelected('back');
        }),
      },
      {
        id: 'ribbon-layer-order',
        title: 'Layer Order (Front / Forward / Backward / Bottom)',
        category: 'Action',
        location: 'Arrange / Align → Layer Order',
        disabledReason: layerOrderDisabledReason,
        keywords: [
          'layer order',
          'z index',
          'z order',
          'stacking order',
          'bring forward',
          'send backward',
          'arrange layers',
          'reorder',
        ],
        locate: locateRibbonTarget('ribbon-layer-order', { tab: 'align', label: 'Layer Order' }),
        run: locateRibbonTarget('ribbon-layer-order', { tab: 'align', label: 'Layer Order' }),
      },
      {
        id: 'setting-nudge-step',
        title: 'Arrow Key Nudge Step (Move Increment)',
        category: 'Setting',
        location: 'Arrange / Align → Nudge Step',
        keywords: [
          'nudge',
          'nudge step',
          'arrow key',
          'arrow keys',
          'move increment',
          'step size',
          'fine move',
          'micro adjust',
          'keyboard move',
          'pt',
        ],
        locate: locateRibbonTarget('ribbon-nudge-step', { tab: 'align', label: 'Arrow Key Nudge Step' }),
        run: locateRibbonTarget('ribbon-nudge-step', { tab: 'align', label: 'Arrow Key Nudge Step' }),
      },
      {
        id: 'setting-quick-tag-settings',
        title: 'Quick Tag Settings & Tag Font Size',
        category: 'Setting',
        location: 'Home → Quick Tag → Settings',
        keywords: [
          'quick tag',
          'tag settings',
          'tag font size',
          'header tag',
          'page tag',
          'tag color',
          'tag placement',
          'tag style',
          'stamp tag',
        ],
        locate: () => {
          const activeMode: MainRibbonMode = viewMode === 'blueprint' ? 'blueprint' : 'default';
          const hasQuickTag = resolveMainRibbonEntries(mainRibbonLayoutPrefs, activeMode, {
            showTagInput: generalSettings.showTagInput,
          }).some((e) => e.type === 'item' && e.id === 'quick-tag');
          if (hasQuickTag) {
            locateRibbonTarget('ribbon-quick-tag-settings', {
              tab: 'home',
              label: 'Quick Tag Settings & Font Size',
            })();
          } else {
            openSettingsTab('general');
            spotlightUiTarget('settings-show-tag-input', {
              label: 'Enable Quick Tag Input in Ribbon',
            });
          }
        },
        run: () => {
          const activeMode: MainRibbonMode = viewMode === 'blueprint' ? 'blueprint' : 'default';
          const hasQuickTag = resolveMainRibbonEntries(mainRibbonLayoutPrefs, activeMode, {
            showTagInput: generalSettings.showTagInput,
          }).some((e) => e.type === 'item' && e.id === 'quick-tag');
          if (hasQuickTag) {
            locateRibbonTarget('ribbon-quick-tag-settings', {
              tab: 'home',
              label: 'Quick Tag Settings & Font Size',
            })();
          } else {
            openSettingsTab('general');
            spotlightUiTarget('settings-show-tag-input', {
              label: 'Enable Quick Tag Input in Ribbon',
            });
          }
        },
      },
      {
        id: 'action-customize-main-ribbon',
        title: 'Customize Main Ribbon',
        category: 'View',
        location: 'Home Ribbon → Right-Click → Customize Ribbon...',
        popular: true,
        keywords: [
          'customize ribbon',
          'customize main ribbon',
          'home ribbon',
          'toolbar',
          'reorder buttons',
          'icon size',
          'add divider',
          'blueprint ribbon',
          'reset ribbon',
        ],
        locate: () => {
          openSettingsTab('general');
          spotlightUiTarget('settings-customize-ribbon', {
            label: 'Customize Main Ribbon (Home)',
          });
        },
        run: () => {
          handleOpenCustomizeRibbon(viewModeRef.current === 'blueprint' ? 'blueprint' : 'default');
        },
      },
      {
        id: 'setting-ribbon-link-controls',
        title: 'Ribbon Link Button Action & Independent Link Controls',
        category: 'Setting',
        location: 'Tool Format → Line Caps → Link Start / End',
        disabledReason: toolEditDisabledReason,
        keywords: [
          'link button',
          'link controls',
          'independent link',
          'unlink',
          'chain',
          'start end cap',
          'arrow cap link',
          'sync endpoints',
          'line cap link',
          'linked caps',
        ],
        locate: locateToolFormatTarget(
          'ribbon-line-cap-link',
          'Link Start / End Cap Controls',
          'arrow'
        ),
        run: locateToolFormatTarget(
          'ribbon-line-cap-link',
          'Link Start / End Cap Controls',
          'arrow'
        ),
      },
      {
        id: 'setting-measure-scale',
        title: 'Measurement Scale (Blueprint Scale Ratio)',
        category: 'Setting',
        location: 'Tool Format → Measure → Scale',
        disabledReason: toolEditDisabledReason,
        keywords: [
          'measurement scale',
          'measure scale',
          'blueprint scale',
          'drawing scale',
          'ratio',
          'calibrate scale',
          'feet per inch',
          'architectural scale',
          'engineering scale',
          '1/4 inch',
          '1/8 inch',
        ],
        locate: locateToolFormatTarget('ribbon-measure-scale', 'Measurement Scale', 'distance'),
        run: locateToolFormatTarget('ribbon-measure-scale', 'Measurement Scale', 'distance'),
      },
      {
        id: 'setting-measure-fraction-rounding',
        title: 'Measurement Fraction Rounding (Precision)',
        category: 'Setting',
        location: 'Tool Format → Measure → Rounding',
        disabledReason: toolEditDisabledReason,
        keywords: [
          'fraction rounding',
          'measure rounding',
          'rounding',
          '1/16',
          '1/8',
          '1/4',
          '1/32',
          'decimal places',
          'measurement precision',
          'ruler precision',
        ],
        locate: locateToolFormatTarget(
          'ribbon-measure-fraction',
          'Measurement Fraction Rounding',
          'distance'
        ),
        run: locateToolFormatTarget(
          'ribbon-measure-fraction',
          'Measurement Fraction Rounding',
          'distance'
        ),
      },
      {
        id: 'setting-measure-advanced',
        title: 'Measure Advanced Settings (Units, Labels & Display)',
        category: 'Setting',
        location: 'Tool Format → Measure → Advanced',
        disabledReason: toolEditDisabledReason,
        keywords: [
          'measure advanced',
          'measurement settings',
          'units',
          'feet',
          'inches',
          'meters',
          'mm',
          'cm',
          'dimension style',
          'measure label',
          'precision',
        ],
        locate: locateToolFormatTarget(
          'ribbon-measure-advanced',
          'Measure Advanced Settings',
          'distance'
        ),
        run: locateToolFormatTarget(
          'ribbon-measure-advanced',
          'Measure Advanced Settings',
          'distance'
        ),
      },

      // --- Form Mode & Interactive AcroForm Tools ---
      {
        id: 'form-enter-mode',
        title: viewMode === 'form' ? 'Back to Fill Form (Exit Form Mode)' : 'Enter Form Mode (Create / Edit Form)',
        category: 'Form',
        location: 'Home → Forms → Create Forms',
        popular: true,
        disabledReason: editDisabledReason,
        keywords: [
          'create form',
          'fillable',
          'acroform',
          'form mode',
          'edit form',
          'form designer',
          'fill form',
          'exit form mode',
        ],
        locate: locateRibbonTarget('ribbon-create-forms', { label: 'Create Forms' }),
        run: requireEditableDoc(() => {
          if (viewModeRef.current === 'form') {
            exitFormMode();
          } else {
            handleEnterFormMode();
          }
        }),
      },
      {
        id: 'form-auto-recognize',
        title: 'Auto Form Recognition (Detect Fields)',
        category: 'Form',
        location: 'Form Fields → Form Recog.',
        popular: true,
        disabledReason: editDisabledReason,
        keywords: [
          'create form',
          'fillable',
          'acroform',
          'detect fields',
          'auto rec',
          'auto form recognition',
          'recognize fields',
          'find fields',
          'checkbox',
          'radio',
          'signature field',
        ],
        locate: locateRibbonTarget('ribbon-form-recog', {
          requireFormMode: true,
          label: 'Form Recognition',
        }),
        run: requireEditableDoc(() => {
          if (viewModeRef.current !== 'form') {
            handleEnterFormMode();
          }
          void handleRunFormRecognitionWithPresetRevert();
        }),
      },
      {
        id: 'form-fix-fields',
        title: 'Fix Form Fields (Normalize Layout)',
        category: 'Form',
        location: 'Home / Form Fields → Fix Form',
        disabledReason: editDisabledReason,
        keywords: [
          'fix form',
          'repair form',
          'normalize fields',
          'clean form',
          'acroform',
          'fillable',
          'alignment',
          'field height',
        ],
        locate: locateRibbonTarget('ribbon-fix-form', { label: 'Fix Form' }),
        run: requireEditableDoc(() => {
          setShowFixFormModal(true);
          spotlightUiTarget('fix-form-modal', { label: 'Fix Form Layout' });
        }),
      },
      {
        id: 'form-save-for-others',
        title: 'Save Form for Others',
        category: 'Form',
        location: 'Form Fields → Save Form for Others',
        popular: true,
        disabledReason: editDisabledReason,
        keywords: [
          'save form',
          'fillable',
          'interactive',
          'acroform',
          'share form',
          'keep fields',
          'send form',
        ],
        locate: locateRibbonTarget('ribbon-form-save-others', {
          requireFormMode: true,
          label: 'Save Form for Others',
        }),
        run: requireEditableDoc(() => void handleSaveFormForOthers()),
      },
      {
        id: 'form-flatten-save',
        title: 'Flatten & Save As',
        category: 'Form',
        location: 'Form Fields → Flatten & Save As',
        disabledReason: editDisabledReason,
        destructive: true,
        keywords: [
          'flatten',
          'bake',
          'burn',
          'lock',
          'merge',
          'permanent',
          'read only',
          'finalize',
          'flatten form',
        ],
        locate: locateRibbonTarget('ribbon-form-flatten', {
          requireFormMode: true,
          label: 'Flatten & Save As',
        }),
        run: requireEditableDoc(() => handleExitAndFlattenForm()),
      },
      {
        id: 'form-reset-clear',
        title: 'Reset / Clear Form Fields',
        category: 'Form',
        location: 'Form Fields → Form Data → Reset Form',
        disabledReason: editDisabledReason,
        destructive: true,
        keywords: ['reset form', 'clear form', 'empty fields', 'wipe form', 'defaults'],
        locate: locateRibbonTarget('ribbon-form-reset', {
          requireFormMode: true,
          label: 'Reset Form',
        }),
        // Destructive action without confirmation dialog: locate & spotlight the ribbon button instead of clearing silently
        run: requireEditableDoc(() => {
          if (viewModeRef.current !== 'form') {
            handleEnterFormMode();
          }
          setActiveTab('forms');
          spotlightUiTarget('ribbon-form-reset', { label: 'Click Reset Form to clear fields' });
          showToast('Click "Reset Form" in the ribbon to confirm resetting all fields.');
        }),
      },
      {
        id: 'form-tool-textfield',
        title: 'Form Text Field',
        category: 'Form',
        location: 'Form Fields → Text Field',
        disabledReason: editDisabledReason,
        keywords: ['text field', 'form box', 'input box', 'fillable', 'acroform', 'field'],
        locate: locateRibbonTarget('ribbon-form-textfield', {
          requireFormMode: true,
          label: 'Form Text Field',
        }),
        run: selectFormTool('form-textfield'),
      },
      {
        id: 'form-tool-checkbox',
        title: 'Form Checkbox',
        category: 'Form',
        location: 'Form Fields → Checkbox',
        disabledReason: editDisabledReason,
        keywords: ['checkbox', 'check box', 'tick box', 'form box', 'acroform', 'fillable'],
        locate: locateRibbonTarget('ribbon-form-checkbox', {
          requireFormMode: true,
          label: 'Form Checkbox',
        }),
        run: selectFormTool('form-checkbox'),
      },
      {
        id: 'form-tool-radio',
        title: 'Form Radio Button',
        category: 'Form',
        location: 'Form Fields → Radio Button',
        disabledReason: editDisabledReason,
        keywords: ['radio', 'radio button', 'option', 'choice', 'acroform', 'fillable'],
        locate: locateRibbonTarget('ribbon-form-radio', {
          requireFormMode: true,
          label: 'Form Radio Button',
        }),
        run: selectFormTool('form-radio'),
      },
      {
        id: 'form-tool-dropdown',
        title: 'Form Dropdown',
        category: 'Form',
        location: 'Form Fields → Dropdown',
        disabledReason: editDisabledReason,
        keywords: ['dropdown', 'select', 'combo box', 'menu', 'list', 'acroform'],
        locate: locateRibbonTarget('ribbon-form-dropdown', {
          requireFormMode: true,
          label: 'Form Dropdown',
        }),
        run: selectFormTool('form-dropdown'),
      },
      {
        id: 'form-tool-listbox',
        title: 'Form Listbox',
        category: 'Form',
        location: 'Form Fields → Listbox',
        disabledReason: editDisabledReason,
        keywords: ['listbox', 'list box', 'multi select', 'acroform'],
        locate: locateRibbonTarget('ribbon-form-listbox', {
          requireFormMode: true,
          label: 'Form Listbox',
        }),
        run: selectFormTool('form-listbox'),
      },
      {
        id: 'form-tool-signature',
        title: 'Form Signature Field',
        category: 'Form',
        location: 'Form Fields → Signature Field',
        disabledReason: editDisabledReason,
        keywords: ['signature field', 'sign box', 'digital signature', 'acroform', 'fillable'],
        locate: locateRibbonTarget('ribbon-form-signature', {
          requireFormMode: true,
          label: 'Form Signature Field',
        }),
        run: selectFormTool('form-signature'),
      },
      {
        id: 'form-tool-button',
        title: 'Form Push Button',
        category: 'Form',
        location: 'Form Fields → Button',
        disabledReason: editDisabledReason,
        keywords: ['form button', 'push button', 'submit', 'reset button', 'acroform'],
        locate: locateRibbonTarget('ribbon-form-button', {
          requireFormMode: true,
          label: 'Form Push Button',
        }),
        run: selectFormTool('form-button'),
      },
      {
        id: 'form-tab-order',
        title: 'Form Tab Order (Set Field Sequence)',
        category: 'Form',
        location: 'Form Fields → Tab Order',
        disabledReason: editDisabledReason,
        keywords: [
          'tab order',
          'field order',
          'tabbing',
          'tab sequence',
          'focus order',
          'keyboard order',
          'row order',
          'column order',
        ],
        locate: locateRibbonTarget('ribbon-form-tab-order', {
          requireFormMode: true,
          label: 'Tab Order',
        }),
        run: requireEditableDoc(() => {
          if (viewModeRef.current !== 'form') {
            handleEnterFormMode();
          }
          handleToggleTabOrderTool();
          setActiveTab('format');
          spotlightUiTarget('ribbon-tab-numbers', { label: 'Tab Order & Numbers' });
        }),
      },
      {
        id: 'form-tab-numbers-visibility',
        title: showTabNumbers ? 'Hide Form Tab Numbers' : 'Show Form Tab Numbers',
        category: 'Form',
        location: 'Tool Format → Tab Order → Tab Numbers Visibility',
        disabledReason: editDisabledReason,
        keywords: [
          'tab numbers',
          'show tab numbers',
          'hide tab numbers',
          'tab badges',
          'tab order numbers',
          'always show tab numbers',
          'numbered fields',
        ],
        locate: () => {
          ensureRibbonVisibleForLocate();
          if (hasDoc && !activeIsReadOnlyRef.current) {
            if (viewModeRef.current !== 'form') {
              handleEnterFormMode();
            }
            if (!tabOrderToolActive) {
              handleToggleTabOrderTool();
            }
            setActiveTab('format');
            spotlightUiTarget('ribbon-tab-numbers', { label: 'Tab Numbers Visibility' });
          } else {
            setActiveTab('home');
            spotlightUiTarget('ribbon-create-forms', { label: 'Form Fields → Tab Numbers' });
          }
        },
        run: requireEditableDoc(() => {
          if (viewModeRef.current !== 'form') {
            handleEnterFormMode();
          }
          handleToggleShowTabNumbers();
        }),
      },
      {
        id: 'form-auto-calculation',
        title: 'Form Field Auto-Calculation (Sum / Product / Formula)',
        category: 'Form',
        location: 'Tool Format → Text Field → Auto-Calculation',
        disabledReason: editDisabledReason,
        keywords: [
          'auto calculation',
          'calculate',
          'formula',
          'sum',
          'average',
          'product',
          'min',
          'max',
          'computed field',
          'math',
          'subtotal',
          'total',
          'form calc',
        ],
        locate: locateToolFormatTarget(
          'ribbon-form-auto-calc',
          'Auto-Calculation',
          'form-textfield',
          { requireFormMode: true }
        ),
        run: locateToolFormatTarget(
          'ribbon-form-auto-calc',
          'Auto-Calculation',
          'form-textfield',
          { requireFormMode: true }
        ),
      },
      {
        id: 'form-character-limit',
        title: 'Form Field Character Limit (MaxLen / Comb)',
        category: 'Form',
        location: 'Tool Format → Text Field → Character Limit',
        disabledReason: editDisabledReason,
        keywords: [
          'character limit',
          'maxlen',
          'max length',
          'max characters',
          'comb',
          'comb of characters',
          'multiline',
          'scroll long text',
          'text field limit',
        ],
        locate: locateToolFormatTarget(
          'ribbon-form-text-options',
          'Character Limit (MaxLen)',
          'form-textfield',
          { requireFormMode: true }
        ),
        run: locateToolFormatTarget(
          'ribbon-form-text-options',
          'Character Limit (MaxLen)',
          'form-textfield',
          { requireFormMode: true }
        ),
      },
      {
        id: 'form-auto-grow',
        title: 'Auto Grow Text Box / Field (Expand Sides & Height)',
        category: 'Setting',
        location: 'Tool Format → Text → Auto Grow',
        disabledReason: toolEditDisabledReason,
        keywords: [
          'auto grow',
          'autogrow',
          'auto expand',
          'grow height',
          'grow sides',
          'expand text',
          'auto resize',
          'dynamic height',
        ],
        locate: locateToolFormatTarget(
          'ribbon-auto-grow',
          'Auto Grow',
          viewMode === 'form' ? 'form-textfield' : 'typewriter'
        ),
        run: locateToolFormatTarget(
          'ribbon-auto-grow',
          'Auto Grow',
          viewMode === 'form' ? 'form-textfield' : 'typewriter'
        ),
      },
      {
        id: 'form-mark-style',
        title: 'Form Checkbox / Radio Mark Style (Check / Cross / Circle)',
        category: 'Form',
        location: 'Tool Format → Checkbox / Radio → Mark Style',
        disabledReason: editDisabledReason,
        keywords: [
          'mark style',
          'check style',
          'checkbox symbol',
          'cross',
          'x mark',
          'circle',
          'dot',
          'square',
          'diamond',
          'star',
          'radio symbol',
        ],
        locate: locateToolFormatTarget(
          'ribbon-form-mark-style',
          'Mark Style',
          'form-checkbox',
          { requireFormMode: true }
        ),
        run: locateToolFormatTarget(
          'ribbon-form-mark-style',
          'Mark Style',
          'form-checkbox',
          { requireFormMode: true }
        ),
      },
      {
        id: 'form-radio-group',
        title: 'Form Radio Group (Group Name & New Group)',
        category: 'Form',
        location: 'Tool Format → Radio Button → Radio Group',
        disabledReason: editDisabledReason,
        keywords: [
          'radio group',
          'new radio group',
          'mutually exclusive',
          'option group',
          'radio name',
          'group radio buttons',
        ],
        locate: locateToolFormatTarget(
          'ribbon-form-radio-group',
          'Radio Group',
          'form-radio',
          { requireFormMode: true }
        ),
        run: locateToolFormatTarget(
          'ribbon-form-radio-group',
          'Radio Group',
          'form-radio',
          { requireFormMode: true }
        ),
      },
      {
        id: 'form-field-color',
        title: 'Form Field Highlight Color (Editor Field Tint)',
        category: 'Form',
        location: 'Form Fields → Field Color',
        disabledReason: editDisabledReason,
        keywords: [
          'field color',
          'form color',
          'highlight color',
          'field tint',
          'blue fields',
          'field shading',
          'form shading',
          'editor color',
        ],
        locate: locateRibbonTarget('ribbon-form-field-color', {
          requireFormMode: true,
          label: 'Field Color',
        }),
        run: locateRibbonTarget('ribbon-form-field-color', {
          requireFormMode: true,
          label: 'Field Color',
        }),
      },
      {
        id: 'form-double-click-behavior',
        title: 'Double-Click Behavior in Form Mode',
        category: 'Form',
        location: 'Form Fields → Double-Click Behavior',
        disabledReason: editDisabledReason,
        keywords: [
          'double click',
          'form double click',
          'single click',
          'edit trigger',
          'click behavior',
          'click to edit',
          'form mode click',
        ],
        locate: locateRibbonTarget('ribbon-form-double-click', {
          requireFormMode: true,
          label: 'Double-Click Behavior',
        }),
        run: locateRibbonTarget('ribbon-form-double-click', {
          requireFormMode: true,
          label: 'Double-Click Behavior',
        }),
      },
      {
        id: 'form-non-form-lock',
        title: 'Non-Form Annotations Lock (Freeze / Hide / Allow in Form Mode)',
        category: 'Form',
        location: 'Form Fields → Non-Form Markups',
        disabledReason: editDisabledReason,
        keywords: [
          'non form',
          'non-form annotations',
          'lock markups',
          'freeze markups',
          'hide markups',
          'other annotations',
          'ignore markups in form mode',
        ],
        locate: locateRibbonTarget('ribbon-form-non-form-lock', {
          requireFormMode: true,
          label: 'Non-Form Annotations Lock',
        }),
        run: locateRibbonTarget('ribbon-form-non-form-lock', {
          requireFormMode: true,
          label: 'Non-Form Annotations Lock',
        }),
      },
      {
        id: 'form-borderless-oversize',
        title: 'Borderless Checkbox / Radio Oversize Percentage',
        category: 'Form',
        location: 'Form Fields → Auto-Fit → Borderless Oversize %',
        keywords: [
          'borderless oversize',
          'oversize percentage',
          'checkbox oversize',
          'radio oversize',
          'auto fit checkbox',
          'printed box',
          'mark fill size',
          '75%',
        ],
        locate: () => {
          setBorderlessOversizeModalTool('form-checkbox');
          spotlightUiTarget('borderless-oversize-slider', { label: 'Borderless Oversize %' });
        },
        run: () => {
          setBorderlessOversizeModalTool('form-checkbox');
          spotlightUiTarget('borderless-oversize-slider', { label: 'Borderless Oversize %' });
        },
      },

      // --- Workspace Modes, Floating Widgets & Navigation ---
      {
        id: 'view-toggle-readonly',
        title: activeIsReadOnly ? 'Disable Read-Only Mode (Unlock Edits)' : 'Enable Read-Only Mode (Lock Edits)',
        category: 'View',
        location: 'Tab Menu → Read-Only',
        popular: true,
        disabledReason: docDisabledReason,
        keywords: [
          'read only',
          'readonly',
          'lock edits',
          'unlock edits',
          'view only',
          'hide ribbon',
          'protect tab',
        ],
        locate: locateTopbarTarget('topbar-active-tab', 'Click active tab for Read-Only'),
        run: requireDoc(() => handleToggleActiveTabReadOnly()),
      },
      {
        id: 'action-duplicate-tab-readonly',
        title: 'Duplicate Tab (Read-Only Reference Copy)',
        category: 'Action',
        location: 'Tab Right-Click → Duplicate Tab (Read-Only)',
        disabledReason: docDisabledReason,
        keywords: [
          'duplicate tab',
          'clone tab',
          'read only copy',
          'second tab',
          'side by side',
          'reference tab',
        ],
        locate: locateTopbarTarget('topbar-active-tab', 'Right-click tab to Duplicate'),
        run: requireDoc(() => {
          if (activeDocTabIdRef.current) {
            handleDuplicateTabReadOnly(activeDocTabIdRef.current);
          }
        }),
      },
      {
        id: 'view-toggle-ribbon-readonly',
        title: showRibbonInReadOnly ? 'Hide Ribbon (Read-Only Mode)' : 'Show Ribbon (Read-Only Mode)',
        category: 'View',
        location: 'Read-Only → Show / Hide Ribbon',
        disabledReason: !hasDoc
          ? 'Open a PDF'
          : !activeIsReadOnly
          ? 'Read-Only only'
          : undefined,
        keywords: ['show ribbon', 'hide ribbon', 'collapse ribbon', 'expand ribbon', 'toolbar', 'read only'],
        locate: activeIsReadOnly && showRibbonInReadOnly
          ? locateRibbonTarget('ribbon-hide-readonly', { label: 'Hide Ribbon' })
          : locateTopbarTarget('topbar-active-tab', 'Active Read-Only Tab'),
        run: requireDoc(() => {
          if (!activeIsReadOnlyRef.current) return;
          handleToggleShowRibbonInReadOnly();
        }),
      },
      {
        id: 'view-toggle-reading-mode',
        title: isReadingMode ? 'Pin Ribbon' : 'Unpin Ribbon',
        category: 'View',
        location: 'Ribbon Bottom-Right Seam → Unpin Ribbon',
        disabledReason: docDisabledReason,
        keywords: [
          'unpin ribbon',
          'pin ribbon',
          'toggle ribbon pin',
          'reading mode',
          'collapse ribbon',
          'hide tabs',
          'fullscreen',
          'distraction free',
          'book',
        ],
        locate: !isReadingMode
          ? locateRibbonTarget('ribbon-reading-mode', { label: 'Unpin ribbon' })
          : undefined,
        run: requireDoc(() => {
          handleToggleReadingMode();
        }),
      },
      {
        id: 'view-pages-panel',
        title: 'Toggle Pages Panel (Thumbnails & Disciplines)',
        category: 'View',
        location: 'Home → Page → Pages',
        disabledReason: docDisabledReason,
        keywords: ['pages', 'thumbnails', 'sidebar', 'reorder pages', 'disciplines', 'sheet index', 'overview'],
        locate: locateRibbonTarget('ribbon-pages-panel', { label: 'Pages Panel' }),
        run: requireDoc(() => {
          const ribbonBtn = document.querySelector<HTMLElement>(
            '[data-pages-panel-trigger-id="ribbon-pages-btn"]'
          );
          const ribbonRect = ribbonBtn?.getBoundingClientRect();
          const useSource: 'ribbon-pages-btn' | 'tabrow-pages-pill' =
            ribbonRect && ribbonRect.width > 0 && ribbonRect.height > 0
              ? 'ribbon-pages-btn'
              : 'tabrow-pages-pill';
          const rect = findPagesPanelTriggerRect(useSource);
          handleTogglePagesPanel(
            rect ? { left: rect.left, top: rect.bottom + 4 } : { left: 16, top: 120 },
            useSource
          );
        }),
      },
      {
        id: 'pages-link-adjacent-stack',
        title: 'Link Adjacent Pages into a Stack (Page Groups)',
        category: 'Action',
        location: 'Pages Panel → Stack / Link Adjacent Pages',
        disabledReason: editDisabledReason,
        keywords: [
          'link adjacent pages',
          'stack pages',
          'page stack',
          'group pages',
          'link pages',
          'combine stack',
          'unlink stack',
          'pin group',
          'pages panel',
        ],
        locate: requireEditableDoc(() => {
          if (!pagesPanelOpen) {
            const ribbonBtn = document.querySelector<HTMLElement>(
              '[data-pages-panel-trigger-id="ribbon-pages-btn"]'
            );
            const ribbonRect = ribbonBtn?.getBoundingClientRect();
            const useSource: 'ribbon-pages-btn' | 'tabrow-pages-pill' =
              ribbonRect && ribbonRect.width > 0 && ribbonRect.height > 0
                ? 'ribbon-pages-btn'
                : 'tabrow-pages-pill';
            const rect = findPagesPanelTriggerRect(useSource);
            handleTogglePagesPanel(
              rect ? { left: rect.left, top: rect.bottom + 4 } : { left: 16, top: 120 },
              useSource
            );
          }
          spotlightUiTarget('pages-panel-stack', { label: 'Link Adjacent Pages into a Stack' });
        }),
        run: requireEditableDoc(() => {
          if (!pagesPanelOpen) {
            const ribbonBtn = document.querySelector<HTMLElement>(
              '[data-pages-panel-trigger-id="ribbon-pages-btn"]'
            );
            const ribbonRect = ribbonBtn?.getBoundingClientRect();
            const useSource: 'ribbon-pages-btn' | 'tabrow-pages-pill' =
              ribbonRect && ribbonRect.width > 0 && ribbonRect.height > 0
                ? 'ribbon-pages-btn'
                : 'tabrow-pages-pill';
            const rect = findPagesPanelTriggerRect(useSource);
            handleTogglePagesPanel(
              rect ? { left: rect.left, top: rect.bottom + 4 } : { left: 16, top: 120 },
              useSource
            );
          }
          spotlightUiTarget('pages-panel-stack', { label: 'Link Adjacent Pages into a Stack' });
        }),
      },
      {
        id: 'view-page-queue',
        title: pageQueueModeActive ? 'Close Page Queue Widget' : 'Open Page Queue Widget',
        category: 'View',
        location: 'Home → Page → Queue',
        disabledReason: editDisabledReason,
        keywords: [
          'page queue',
          'queue widget',
          'sheet set',
          'collect pages',
          'count pages',
          'batch pages',
          'queue mode',
        ],
        locate: locateRibbonTarget('ribbon-page-queue', { label: 'Page Queue' }),
        run: requireEditableDoc(() => handleTogglePageQueueMode()),
      },
      {
        id: 'page-queue-hotkeys',
        title: 'Page Queue: Keyboard Hotkeys & Shortcuts',
        category: 'View',
        location: 'Page Queue Widget → Hotkeys',
        disabledReason: editDisabledReason,
        keywords: [
          'page queue hotkeys',
          'queue shortcuts',
          'queue keys',
          'hotkey',
          'quick queue',
          'keyboard queue',
          'add to queue shortcut',
        ],
        locate: requireEditableDoc(() => {
          if (!pageQueueModeActive) {
            handleTogglePageQueueMode();
          }
          spotlightUiTarget('page-queue-hotkeys-btn', { label: 'Page Queue Hotkeys' });
        }),
        run: requireEditableDoc(() => {
          if (!pageQueueModeActive) {
            handleTogglePageQueueMode();
          }
          spotlightUiTarget('page-queue-hotkeys-btn', { label: 'Page Queue Hotkeys' });
        }),
      },
      {
        id: 'page-queue-rotate-delete',
        title: 'Page Queue: Rotate / Delete Queued Pages',
        category: 'Action',
        location: 'Page Queue Widget → Rotate / Delete Queued',
        disabledReason: editDisabledReason,
        destructive: true,
        keywords: [
          'rotate queued',
          'delete queued',
          'queued pages',
          'batch rotate',
          'batch delete',
          'remove queued pages',
          'page queue actions',
        ],
        locate: requireEditableDoc(() => {
          if (!pageQueueModeActive) {
            handleTogglePageQueueMode();
          }
          spotlightUiTarget('page-queue-rotate', { label: 'Rotate / Delete Queued Pages' });
        }),
        run: requireEditableDoc(() => {
          if (!pageQueueModeActive) {
            handleTogglePageQueueMode();
          }
          spotlightUiTarget('page-queue-rotate', { label: 'Rotate / Delete Queued Pages' });
        }),
      },
      {
        id: 'view-revision-date-search',
        title: 'Revision Date Search (Blueprint Title Block)',
        category: 'View',
        location: 'Blueprint Mode → Pages → Revision Date',
        disabledReason: docDisabledReason,
        keywords: [
          'revision date',
          'rev date',
          'title block date',
          'blueprint revision',
          'sheet date',
          'compare dates',
        ],
        locate: locateRibbonTarget('ribbon-pages-panel', { label: 'Pages → Revision Dates' }),
        run: requireDoc(() => {
          if (viewModeRef.current !== 'blueprint') {
            handleSelectTabViewMode('blueprint');
          }
          handleOpenRevDateModal(currentPage);
        }),
      },
      {
        id: 'revdate-follow-and-scroll',
        title: 'Revision Date: Follow Current Page & Multi-Page Scroll',
        category: 'View',
        location: 'Revision Date Search → Settings',
        disabledReason: docDisabledReason,
        keywords: [
          'follow current page',
          'multi page scroll',
          'multipage scroll',
          'sync page',
          'revision date settings',
          'rev date scroll',
          'auto follow page',
          'continuous revision',
        ],
        locate: requireDoc(() => {
          if (viewModeRef.current !== 'blueprint') {
            handleSelectTabViewMode('blueprint');
          }
          handleOpenRevDateModal(currentPage);
          spotlightUiTarget('revdate-settings-btn', {
            label: 'Follow Current Page & Multi-Page Scroll',
          });
        }),
        run: requireDoc(() => {
          if (viewModeRef.current !== 'blueprint') {
            handleSelectTabViewMode('blueprint');
          }
          handleOpenRevDateModal(currentPage);
          spotlightUiTarget('revdate-settings-btn', {
            label: 'Follow Current Page & Multi-Page Scroll',
          });
        }),
      },
      {
        id: 'action-pdf-password',
        title: 'PDF Password (Open Password-Protected / Encrypted PDF)',
        category: 'Action',
        location: 'File → Open → Password Prompt',
        keywords: [
          'pdf password',
          'password protected',
          'encrypted pdf',
          'unlock pdf',
          'decrypt',
          'enter password',
          'locked pdf',
          'open encrypted',
        ],
        locate: locateTopbarTarget('topbar-active-tab', 'Open an encrypted PDF to enter its password'),
        run: () => {
          showToast('Open a password-protected PDF to unlock it with its password.');
          void handleTriggerOpenFile();
        },
      },
      {
        id: 'view-link-preview',
        title: 'Link Preview (Floating Page Preview Window)',
        category: 'View',
        location: 'Workspace → Link Preview',
        disabledReason: docDisabledReason,
        keywords: [
          'link preview',
          'floating preview',
          'callout preview',
          'detail preview',
          'peek page',
          'reference window',
        ],
        run: requireDoc(() => {
          const tid = activeDocTabIdRef.current;
          if (!tid) return;
          setLinkPreviewState({
            tabId: tid,
            targetPage: currentPage,
            launchNonce: Date.now(),
          });
        }),
      },
      {
        id: 'view-fit-width',
        title: 'Zoom: Fit Width',
        category: 'View',
        location: 'Ribbon → Zoom → Fit Width',
        disabledReason: docDisabledReason,
        keywords: ['zoom', 'fit width', 'fill width', 'scale'],
        locate: locateRibbonTarget('ribbon-zoom', { label: 'Zoom Controls' }),
        run: requireDoc(() => applyZoomMode('fit-width')),
      },
      {
        id: 'view-fit-page',
        title: 'Zoom: Fit Whole Page',
        category: 'View',
        location: 'Ribbon → Zoom → Fit Page',
        disabledReason: docDisabledReason,
        keywords: ['zoom', 'fit page', 'whole page', 'full page', 'scale'],
        locate: locateRibbonTarget('ribbon-zoom', { label: 'Zoom Controls' }),
        run: requireDoc(() => applyZoomMode('fit-page')),
      },
      {
        id: 'view-actual-size',
        title: 'Zoom: Actual Size (100%)',
        category: 'View',
        location: 'Ribbon → Zoom → 100%',
        disabledReason: docDisabledReason,
        keywords: ['zoom', '100%', 'actual size', 'reset zoom'],
        locate: locateRibbonTarget('ribbon-zoom', { label: 'Zoom Controls' }),
        run: requireDoc(() => applyZoomMode('actual')),
      },
      {
        id: 'view-zoom-in',
        title: 'Zoom In',
        category: 'View',
        location: 'Ribbon → Zoom In',
        disabledReason: docDisabledReason,
        keywords: ['zoom in', 'magnify', 'enlarge', 'bigger'],
        locate: locateRibbonTarget('ribbon-zoom', { label: 'Zoom In' }),
        run: requireDoc(() => handleZoomStep(1)),
      },
      {
        id: 'view-zoom-out',
        title: 'Zoom Out',
        category: 'View',
        location: 'Ribbon → Zoom Out',
        disabledReason: docDisabledReason,
        keywords: ['zoom out', 'shrink view', 'smaller view'],
        locate: locateRibbonTarget('ribbon-zoom', { label: 'Zoom Out' }),
        run: requireDoc(() => handleZoomStep(-1)),
      },
      {
        id: 'view-inspect-zoom',
        title: 'Inspect Zoom (Z) & 12pt Size Settings',
        category: 'View',
        location: 'Home → Zoom → Inspect Zoom (Z)',
        shortcut: 'Z',
        disabledReason: docDisabledReason,
        keywords: [
          'inspect zoom',
          'z zoom',
          '12pt size',
          '12pt',
          'quick zoom',
          'magnify',
          'readable size',
          'zoom preset',
          'toggle zoom',
        ],
        locate: locateRibbonTarget('ribbon-inspect-zoom', { label: 'Inspect Zoom (Z)' }),
        run: requireDoc(() => handleInspectZoom()),
      },
      {
        id: 'view-previous-view',
        title: 'Previous View (View History Back)',
        category: 'View',
        location: 'Home → View → Previous View',
        shortcut: 'Alt+←',
        disabledReason: prevViewDisabledReason,
        keywords: [
          'previous view',
          'back',
          'view history',
          'jump back',
          'last location',
          'go back',
          'navigation history',
        ],
        locate: locateRibbonTarget('ribbon-view-history', { label: 'Previous / Next View History' }),
        run: requireDoc(() => handlePreviousView()),
      },
      {
        id: 'view-next-view',
        title: 'Next View (View History Forward)',
        category: 'View',
        location: 'Home → View → Next View',
        shortcut: 'Alt+→',
        disabledReason: nextViewDisabledReason,
        keywords: [
          'next view',
          'forward',
          'view history',
          'jump forward',
          'redo view',
          'go forward',
          'navigation history',
        ],
        locate: locateRibbonTarget('ribbon-view-history', { label: 'Previous / Next View History' }),
        run: requireDoc(() => handleNextView()),
      },
      {
        id: 'view-toggle-blueprint',
        title: viewMode === 'blueprint' ? 'Toggle Blueprint Mode (Switch to Default)' : 'Toggle Blueprint Mode (Switch to Blueprint)',
        category: 'View',
        location: 'Tab Menu → View Mode',
        disabledReason: docDisabledReason,
        keywords: [
          'toggle blueprint',
          'blueprint mode',
          'cad',
          'plans',
          'drawings',
          'architectural',
          'engineering',
          'view mode',
        ],
        locate: locateTopbarTarget('topbar-active-tab', 'Click active tab for View Mode'),
        run: requireDoc(() =>
          handleSelectTabViewMode(viewModeRef.current === 'blueprint' ? 'default' : 'blueprint')
        ),
      },
      {
        id: 'view-mode-blueprint',
        title: 'Switch to Blueprint Mode',
        category: 'View',
        location: 'Tab → View Mode → Blueprint',
        disabledReason: docDisabledReason,
        keywords: ['blueprint', 'cad', 'plans', 'drawings', 'architectural', 'engineering', 'view mode'],
        locate: locateTopbarTarget('topbar-active-tab', 'Tab View Mode'),
        run: requireDoc(() => handleSelectTabViewMode('blueprint')),
      },
      {
        id: 'view-mode-default',
        title: 'Switch to Default Document Mode',
        category: 'View',
        location: 'Tab → View Mode → Default',
        disabledReason: docDisabledReason,
        keywords: ['default mode', 'standard mode', 'normal view', 'document mode'],
        locate: locateTopbarTarget('topbar-active-tab', 'Tab View Mode'),
        run: requireDoc(() => handleSelectTabViewMode('default')),
      },

      // --- Settings Tabs, Sections & Individual Controls ---
      ...SETTINGS_SEARCH_CATALOG.map((entry) => ({
        id: entry.id,
        title: entry.title,
        category: 'Setting' as const,
        location: entry.location,
        keywords: entry.keywords,
        settingsTabId: entry.settingsTabId,
        popular: entry.popular,
        locate: openSettingAndSpotlight(entry),
        run: openSettingAndSpotlight(entry),
      })),
    ];

    return items;
  }, [
    activeIsReadOnly,
    applyZoomMode,
    currentPage,
    exitFormMode,
    findPagesPanelTriggerRect,
    generalSettings.showTagInput,
    globalSnapEnabled,
    handleAlignSelected,
    handleCreateNewBlankDocument,
    handleDuplicateTabReadOnly,
    handleEnterFormMode,
    handleExitAndFlattenForm,
    handleExportPdf,
    handleInspectZoom,
    handleNextView,
    handleOpenCustomizeRibbon,
    handleOpenRevDateModal,
    handlePreviousView,
    handlePrintPdf,
    handleReorderSelected,
    handleRequestOpenEmailModal,
    handleRunFormRecognitionWithPresetRevert,
    handleSaveAsPdf,
    handleSaveFormForOthers,
    handleSavePdf,
    handleSelectTabViewMode,
    handleSelectTool,
    handleToggleActiveTabReadOnly,
    handleToggleGlobalSnap,
    handleTogglePageQueueMode,
    handleTogglePagesPanel,
    handleToggleReadingMode,
    handleToggleShowRibbonInReadOnly,
    handleToggleShowTabNumbers,
    handleToggleTabOrderTool,
    handleTriggerOpenFile,
    handleZoomStep,
    isReadingMode,
    mainRibbonLayoutPrefs,
    numPages,
    openSettingsTab,
    pageQueueModeActive,
    pagesPanelOpen,
    pdfBytes,
    selectedAnnotationIds.length,
    setActiveTab,
    setAdjustSnapModalState,
    setBorderlessOversizeModalTool,
    setClipboardModalOpen,
    setExportIndividualModalState,
    setFixScanModalOpen,
    setLinkPreviewState,
    setOcrOptionsModalOpen,
    setPageModalMode,
    setRotateModalOpen,
    setSavedTextModalOpen,
    setShowFixFormModal,
    setSignatureStampsModalScope,
    showRibbonInReadOnly,
    showTabNumbers,
    showToast,
    tabOrderToolActive,
    viewHistory.length,
    viewHistoryIndex,
    viewMode,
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
          if (effectiveInsertionMode && docTabs.length > 0 && hasActiveDoc) {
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
          effectiveInsertionMode && docTabs.length > 0 && hasActiveDoc
            ? resolveDropTargetAtPoint(dropX, dropY)
            : null;
        const fallbackZoneId = hoveredInsertZone;
        const fallbackTopRibbon = isTopRibbonDropHovered;
        clearAllDragHoverState();
        const files = e.dataTransfer.files;
        if (files && files.length > 0) {
          if (effectiveInsertionMode && docTabs.length > 0 && hasActiveDoc) {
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
      <div
        ref={isReadingModeActive ? readingHeaderRef : undefined}
        style={isReadingModeActive ? { zIndex: TOOLBAR_TIER_Z.HEADER + 20 } : undefined}
        className={
          isReadingModeActive
            ? `fixed top-0 left-0 right-0 transition-[transform,opacity] duration-100 ease-out ${
                isReadingHeaderRevealed
                  ? 'translate-y-0 opacity-100 pointer-events-auto shadow-md'
                  : '-translate-y-full opacity-0 pointer-events-none'
              }`
            : undefined
        }
      >
      <TopHeaderAndTabStrip
        docTabs={docTabs}
        activeDocTabId={activeDocTabId}
        viewMode={viewMode}
        dirtyTabIds={dirtyTabIds}
        openElsewherePaths={openElsewherePaths}
        generalSettings={generalSettings}
        isBusy={isBusy}
        saveUiState={saveUiState}
        isRenderingExactPrint={isRenderingExactPrint}
        deskewJobsByTab={deskewJobsByTab}
        pdfDoc={pdfDoc}
        pdfBytes={pdfBytes}
        hasActiveDoc={hasActiveDoc}
        annotations={annotations}
        undoStackForControls={undoStackForControls}
        redoStackForControls={redoStackForControls}
        handleUndoSteps={handleUndoSteps}
        handleRedoSteps={handleRedoSteps}
        handleSavePdf={handleSavePdf}
        handleSaveAsPdf={handleSaveAsPdf}
        handlePrintPdf={handlePrintPdf}
        handleExportPdf={handleExportPdf}
        handleOpenNewBlankWindow={handleOpenNewBlankWindow}
        handleCreateEmptyTab={handleCreateEmptyTab}
        handleSwitchDocTab={handleSwitchDocTab}
        handleCloseDocTab={handleCloseDocTab}
        handleCloseAllTabs={handleCloseAllTabs}
        handleCloseOtherTabs={handleCloseOtherTabs}
        handleCloseTabsToRight={handleCloseTabsToRight}
        handleSelectTabViewMode={handleSelectTabViewMode}
        activeIsReadOnly={activeIsReadOnly}
        activeIsDuplicateReadOnlyClone={activeIsDuplicateReadOnlyClone}
        editableSiblingTabIdForActive={editableSiblingTabIdForActive}
        handleToggleActiveTabReadOnly={handleToggleActiveTabReadOnly}
        handleSwitchToEditableSiblingTab={handleSwitchToEditableSiblingTab}
        handleDuplicateTabReadOnly={handleDuplicateTabReadOnly}
        quickAccessRef={quickAccessRef}
        handleTabPointerDown={handleTabPointerDown}
        tabStripContainerRef={tabStripContainerRef}
        tabElementRefs={tabElementRefs}
        suppressNextTabClickRef={suppressNextTabClickRef}
        suppressNextTabContextMenuRef={suppressNextTabContextMenuRef}
        tabDragVisual={tabDragVisual}
        tabModeMenu={tabModeMenu}
        setTabModeMenu={setTabModeMenu}
        tabContextMenu={tabContextMenu}
        setTabContextMenu={setTabContextMenu}
        reopenableClosedTabs={reopenableClosedTabs}
        handleReopenClosedTab={handleReopenClosedTab}
        closedWindowCount={closedWindowCount}
        openFileInputRef={openFileInputRef}
        insertFileInputRef={insertFileInputRef}
        pendingInsertPlacement={pendingInsertPlacement}
        handleOpenFiles={handleOpenFiles}
        handleInsertFilesAtPlacement={handleInsertFilesAtPlacement}
        closeConfirmModalOpen={closeConfirmModalOpen}
        pendingCloseAction={pendingCloseAction}
        closeConfirmSaving={closeConfirmSaving}
        handleConfirmCloseCancel={handleConfirmCloseCancel}
        handleConfirmCloseDontSave={handleConfirmCloseDontSave}
        handleConfirmCloseSaveAll={handleConfirmCloseSaveAll}
        tabDetachPreview={tabDetachPreview}
        activeCurrentPage={currentPage}
        getTabPreviewRevision={getTabPreviewRevision}
        getActiveViewportMetrics={getActiveViewportMetrics}
        getPreviewAspectRatio={getPreviewAspectRatio}
        onRequestTabHoverPreview={handleRequestTabHoverPreview}
      />
      </div>

      {/* 2. CUSTOM FOXIT RIBBON TOOLBAR (hidden in Read-Only Mode unless explicitly shown; floating overlay in Reading Mode on annotation selection) */}
      {(isReadingModeActive
        ? isReadingRibbonOverlayVisible
        : !activeIsReadOnly || showRibbonInReadOnly) && (
      <div
        ref={isReadingModeActive ? readingRibbonOverlayRef : undefined}
        style={
          isReadingModeActive
            ? {
                top: isReadingHeaderRevealed ? 32 : 0,
                zIndex: TOOLBAR_TIER_Z.RIBBON + 10,
              }
            : undefined
        }
        className={
          isReadingModeActive
            ? 'fixed left-0 right-0 shadow-lg border-b border-slate-300/90 transition-[top] duration-100 ease-out'
            : undefined
        }
      >
      <RibbonToolbar
        isReadOnly={activeIsReadOnly}
        onHideRibbon={activeIsReadOnly ? handleToggleShowRibbonInReadOnly : undefined}
        canEnterReadingMode={!isReadingModeActive && hasActiveDoc}
        onEnterReadingMode={handleEnterReadingMode}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        activeTool={activeTool}
        lockedTool={lockedTool}
        onSelectTool={handleSelectTool}
        onLockTool={handleLockTool}
        columnSelectMode={columnSelectMode}
        onSelectColumnMode={handleSelectColumnMode}
        hasActiveColumnSelection={Boolean(columnSelection)}
        textSelectIncludeTextAnnots={textSelectIncludeTextAnnots}
        onToggleTextSelectIncludeTextAnnots={handleToggleTextSelectIncludeTextAnnots}
        showNearTextAltHint={showNearTextAltHint}
        onToggleShowNearTextAltHint={handleToggleShowNearTextAltHint}
        textSelectCopyFormat={textSelectCopyFormat}
        onChangeTextSelectCopyFormat={handleChangeTextSelectCopyFormat}
        zoomMode={zoomMode}
        onZoomAction={applyZoomMode}
        onSetZoomScale={handleSetZoomScale}
        onRotateCurrent={handleRotateCurrent}
        onOpenRotateModal={() => {
          if (!hasActiveDoc) return;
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
          if (!hasActiveDoc) return;
          setPageModalMode('insert');
        }}
        onOpenDeleteModal={() => {
          if (!hasActiveDoc) return;
          setPageModalMode('delete');
        }}
        onOpenExtractModal={() => {
          if (!hasActiveDoc) return;
          setPageModalMode('extract');
        }}
        onOpenFixScanModal={() => {
          if (!hasActiveDoc) return;
          setFixScanModalInitialMode('run');
          setFixScanModalOpen(true);
        }}
        ocrRunning={Boolean(activeDocTabId && ocrJobsByTab[activeDocTabId])}
        deskewRunning={Boolean(activeDocTabId && deskewJobsByTab[activeDocTabId])}
        onToggleSearchBar={() => {
          if (!hasActiveDoc) return;
          setSearchOpen((v) => {
            const next = !v;
            if (next) setSearchFocusNonce((n) => n + 1);
            return next;
          });
        }}
        searchBarOpen={searchOpen}
        onRunFormRecognition={handleRunFormRecognitionWithPresetRevert}
        hasFormFields={hasFormFields}
        isFixFormApplied={Boolean(activeFixFormState?.applied)}
        onOpenFixFormModal={() => setShowFixFormModal(true)}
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
          setSignatureStampsModalScope('stamp');
        }}
        onOpenClipboardPopover={() => setClipboardModalOpen(true)}
        clipboard={clipboard}
        annotationCount={annotations.length}
        allAnnotations={annotations}
        selectedAnnotations={selectedAnnotations}
        focusedFillFormField={
          focusedFillFormFieldId
            ? annotations.find((a) => a.id === focusedFillFormFieldId) ?? null
            : null
        }
        onUpdateFormFieldAnnotation={handleFormFieldUpdate}
        onApplyFillFormFieldStyle={handleApplyFillFormFieldStyle}
        onOpenFormFieldPropertiesModal={(annotId) => setFormFieldPropsAnnotId(annotId)}
        onRequestApplyFormTextFormattingToAll={(annotId) => setApplyToAllFormTextSourceId(annotId)}
        activeStyle={activeStyle}
        onUpdateStyle={(patch, options) => handleUpdateStyle(patch, options)}
        toolCapLinkSettings={toolCapLinkSettings}
        onUpdateToolCapLinkSettings={handleUpdateToolCapLinkSettings}
        symbolAlignments={symbolAlignments}
        onUpdateCapAlignmentForCap={handleUpdateCapAlignmentForCap}
        onUpdateFieldName={(name) => {
          if (selectedAnnotationIds.length === 1) {
            handleFormFieldUpdate(selectedAnnotationIds[0], { fieldName: name });
          }
        }}
        onChangeTextCase={handleChangeTextCase}
        onToggleTextList={handleToggleTextList}
        presets={activePresets}
        activePresetId={displayedPresetId}
        onSelectPreset={handleSelectPreset}
        onUpdateActivePreset={handleUpdateActivePresetFromCurrent}
        onOpenPresetModal={(initialSection, initialPresetId) => {
          if (isSignatureFormatContext) return;
          setPresetModalInitialSection(initialSection);
          setPresetModalInitialPresetRequest(
            initialPresetId ? { id: initialPresetId, nonce: Date.now() } : undefined
          );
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
          if (lockedTool === null) dismissContextualTab();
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
        onZoomStep={handleZoomStep}
        nudgeStepPt={nudgeStepPt}
        onNudgeStepChange={handleNudgeStepChange}
        globalSnapEnabled={globalSnapEnabled}
        onToggleGlobalSnap={handleToggleGlobalSnap}
        toolSnapSettings={toolSnapSettings}
        onUpdateToolSnap={handleUpdateToolSnap}
        toolFormFieldDefaults={toolFormFieldDefaults}
        onUpdateToolFormFieldDefault={handleUpdateToolFormFieldDefault}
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
        onOpenCommandPalette={() => openCommandPalette('')}
        isBusy={isBusy || Boolean(activeDocTabId && deskewJobsByTab[activeDocTabId])}
        toolLineCapLists={toolLineCapLists}
        onOpenCapListModal={(tool) => setCapListModalTool(tool)}
        savedTextCount={savedTextEntries.filter((e) => !e.isDefaultPreset).length}
        savedTextWidgetOpen={savedTextWidget.open}
        onToggleSavedTextWidget={handleToggleSavedTextWidget}
        stamps={stamps}
        activeSignature={activeSignature}
        onSelectSignature={handleSelectSignature}
        activeStamp={activeStamp}
        onSelectStamp={handleSelectStamp}
        onToggleStampLock={handleToggleStampLock}
        lockStampsByDefault={lockStampsByDefault}
        checkmarkStampId={checkmarkStampId}
        resolvedCheckmarkStamp={resolvedCheckmarkStamp}
        onSelectCheckmarkStampId={handleSelectCheckmarkStampId}
        openSignatureDropdownNonce={openSignatureDropdownNonce}
        openStampDropdownNonce={openStampDropdownNonce}
        isBlueprintMode={viewMode === 'blueprint'}
        isFormMode={viewMode === 'form'}
        onEnterFormMode={handleEnterFormMode}
        onExitFormMode={exitFormMode}
        onSaveFormForOthers={() => void handleSaveFormForOthers()}
        onExitAndFlattenForm={handleExitAndFlattenForm}
        onSetFormDefaults={handleSetFormDefaults}
        onClearFormFields={handleClearFormFields}
        tempFormFieldColor={tempFormFieldColor}
        onChangeTempFormFieldColor={handleChangeTempFormFieldColor}
        formModeOtherMarkupsMode={formModeOtherMarkupsMode}
        onChangeFormModeOtherMarkupsMode={handleChangeFormModeOtherMarkupsMode}
        formModeEditTrigger={formModeEditTrigger}
        onChangeFormModeEditTrigger={handleChangeFormModeEditTrigger}
        activeRadioGroupName={activeRadioGroupName}
        onStartNewRadioGroup={handleStartNewRadioGroup}
        currentPageTabOrderMode={currentPageTabOrderMode}
        onChangeCurrentPageTabOrderMode={handleChangeCurrentPageTabOrderMode}
        onApplyTabOrderModeToAllPages={handleApplyTabOrderModeToAllPages}
        onApplyTabOrderToPages={handleApplyTabOrderToPages}
        tabOrderToolActive={tabOrderToolActive}
        onToggleTabOrderTool={handleToggleTabOrderTool}
        showTabNumbers={showTabNumbers}
        showTabNumbersAlways={Boolean(activeTabForTabOrder?.showTabNumbers)}
        onToggleShowTabNumbers={handleToggleShowTabNumbers}
        onSetShowTabNumbersAlways={handleSetShowTabNumbersAlways}
        onClearCurrentPageTabOrder={handleClearCurrentPageTabOrder}
        calculationOrder={activeTabForTabOrder?.calculationOrder}
        onChangeCalculationOrder={handleChangeCalculationOrder}
        onOpenAdjustSnapModal={handleOpenAdjustSnapModal}
        onOpenBorderlessOversizeModal={(tool) => setBorderlessOversizeModalTool(tool)}
        insertionMode={showManualInsertionGlow}
        onOpenInsertionModeModal={() => setInsertionModalOpen(true)}
        richTextRangeStyle={richTextRangeStyle}
        richTextMixedKeys={richTextMixedKeys}
        richTextResolvedRunStyles={richTextResolvedRunStyles}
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
        mainRibbonLayoutPrefs={mainRibbonLayoutPrefs}
        onOpenCustomizeRibbon={handleOpenCustomizeRibbon}
        onFutureButtonClick={() => showToast('Your future is bright')}
        onOpenEmailModal={handleRequestOpenEmailModal}
        printMarginSettings={printMarginSettings}
        onChangePrintMarginSettings={handleChangePrintMarginSettings}
        usePrintMarginsAsDefault={usePrintMarginsAsDefault}
        onToggleUsePrintMarginsAsDefault={handleToggleUsePrintMarginsAsDefault}
        activePrinterMarginInfo={activePrinterMarginInfo}
        onOpenPrintMarginSettings={handleOpenPrintMarginSettings}
        flatEditScope={flatEditScope}
        onChangeFlatEditScope={setFlatEditScope}
        flatEditFilters={flatEditFilters}
        onChangeFlatEditFilters={setFlatEditFilters}
        flatEditSelectedObjects={flatEditSelection?.objects ?? []}
        flatEditSelectionPageNumber={flatEditSelection?.pageNumber ?? null}
        flatEditSelectionPageHeightPt={flatEditSelectionPageHeightPt}
        flatEditCurrentPageWarning={flatEditCurrentPageMeta}
        onOpenFlatEditPageWarning={handleOpenFlatEditPageWarning}
        flatEditSystemFonts={flatEditSystemFonts}
        onEnsureFlatEditSystemFonts={ensureFlatEditSystemFonts}
        onLoadFlatEditFontFile={handleLoadFlatEditFontFile}
        onApplyFlatTextStyle={handleApplyFlatTextStyle}
        onOpenFlatJoinParagraphModal={handleTriggerJoinParagraph}
        flatEditInlineEditing={flatEditInlineEditing}
        flatEditParagraphSession={flatEditParagraphSession}
        onUpdateFlatParagraphLineHeight={handleUpdateFlatParagraphLineHeight}
        onCommitFlatParagraph={handleCommitFlatEditParagraph}
        flatEditAutoGrowRight={flatEditAutoGrowRight}
        flatEditAutoGrowDown={flatEditAutoGrowDown}
        onToggleFlatEditAutoGrowRight={() => setFlatEditAutoGrowRight((v) => !v)}
        onToggleFlatEditAutoGrowDown={() => setFlatEditAutoGrowDown((v) => !v)}
        onConvertFlatLinesToAnnotation={handleConvertFlatLinesToAnnotation}
        onApplyFlatPathStyle={handleApplyFlatPathStyle}
        onTransformSelectedFlatImages={handleTransformSelectedFlatImages}
        onReplaceSelectedFlatImage={handleReplaceSelectedFlatImage}
        onReorderSelectedFlatObjects={handleReorderSelectedFlatObjects}
        onDeleteSelectedFlatObjects={handleDeleteSelectedFlatObjects}
      />
      </div>
      )}

      <ReadOnlyToolPopdown
        isReadOnly={activeIsReadOnly}
        isReadingMode={isReadingModeActive}
        isReadingHeaderRevealed={isReadingHeaderRevealed}
        hasActiveDoc={hasActiveDoc}
        suppressed={showRibbonInReadOnly || isReadingSelectionRibbonVisible}
        activeTool={activeTool}
        columnSelectMode={columnSelectMode}
        onSelectTool={handleSelectTool}
        onSelectColumnMode={handleSelectColumnMode}
        textSelectCopyFormat={textSelectCopyFormat}
        onChangeTextSelectCopyFormat={handleChangeTextSelectCopyFormat}
        textSelectIncludeTextAnnots={textSelectIncludeTextAnnots}
        onToggleTextSelectIncludeTextAnnots={handleToggleTextSelectIncludeTextAnnots}
        showNearTextAltHint={showNearTextAltHint}
        onToggleShowNearTextAltHint={handleToggleShowNearTextAltHint}
        showRibbonInReadOnly={showRibbonInReadOnly}
        onToggleShowRibbonInReadOnly={handleToggleShowRibbonInReadOnly}
        onRequestTurnOffReadOnly={handleRequestTurnOffReadOnly}
        activeHighlightColor={activeHighlightColor}
        onSelectHighlightColor={handleSelectQuickHighlightColor}
        onExitReadingMode={handleExitReadingMode}
        quickAccessRef={quickAccessRef}
        viewportRef={viewportRef}
      />

      {generalSettings.permanentInsertionMode &&
        isDropZoneActive &&
        docTabs.length > 0 &&
        hasActiveDoc &&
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
        !(effectiveInsertionMode && docTabs.length > 0 && hasActiveDoc) &&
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
                  {docTabs.length > 0 && hasActiveDoc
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
          {showManualInsertionGlow && docTabs.length > 0 && hasActiveDoc && (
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
          {searchOpen && docTabs.length > 0 && (pdfDoc || numPages > 0) && (
            <SearchHighlightBar
              query={searchQuery}
              onQueryChange={setSearchQuery}
              matchCount={
                !isSearching && lastCompletedQueryRef.current === searchQuery
                  ? searchMatches.length
                  : 0
              }
              activeMatchIndex={activeMatchIdx}
              matches={
                !isSearching && lastCompletedQueryRef.current === searchQuery
                  ? searchMatches
                  : []
              }
              activeIndex={activeMatchIdx}
              isSearching={
                isSearching ||
                (searchQuery.trim().length > 0 && lastCompletedQueryRef.current !== searchQuery)
              }
              searchIndexProgress={searchIndexProgress}
              onQueueEnterJump={queueJumpOnSearchReady}
              focusNonce={searchFocusNonce}
              showScannedOcrPrompt={searchHasUnocrdScannedPage}
              ocrRunningForSearch={Boolean(activeDocTabId && ocrJobsByTab[activeDocTabId])}
              onRunOcrForSearch={handleRunQuickOcr}
              onRunOcrModeForSearch={(mode) => handleRunOcrSpeedMode(mode)}
              onPrev={() => {
                if (
                  isSearching ||
                  lastCompletedQueryRef.current !== searchQuery ||
                  Boolean(searchIndexProgress && !searchIndexProgress.done)
                ) {
                  queueJumpOnSearchReady();
                  return;
                }
                if (searchMatches.length === 0) {
                  return;
                }
                const nextIdx =
                  (activeMatchIdx - 1 + searchMatches.length) % searchMatches.length;
                setActiveMatchIdx(nextIdx);
                scrollToSearchMatch(searchMatches[nextIdx]);
              }}
              onNext={() => {
                if (
                  isSearching ||
                  lastCompletedQueryRef.current !== searchQuery ||
                  Boolean(searchIndexProgress && !searchIndexProgress.done)
                ) {
                  queueJumpOnSearchReady();
                  return;
                }
                if (searchMatches.length === 0) {
                  return;
                }
                const nextIdx = (activeMatchIdx + 1) % searchMatches.length;
                setActiveMatchIdx(nextIdx);
                scrollToSearchMatch(searchMatches[nextIdx]);
              }}
              onJumpToMatchIndex={(index) => {
                if (
                  isSearching ||
                  lastCompletedQueryRef.current !== searchQuery ||
                  index < 0 ||
                  index >= searchMatches.length
                ) {
                  return;
                }
                setActiveMatchIdx(index);
                scrollToSearchMatch(searchMatches[index]);
              }}
              onTogglePagesPanel={handleTogglePagesPanel}
              isPagesPanelOpen={pagesPanelOpen}
              isBlueprintMode={viewMode === 'blueprint'}
              activeTabId={activeDocTabId}
              docRevision={pdfDocRevision}
              onConvertMatchesToHighlights={handleConvertMatchesToHighlights}
              onSearchToolsAndSettings={(q) => {
                setSearchOpen(false);
                openCommandPalette(q);
              }}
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
                  <div className="flex flex-wrap items-center justify-center gap-3">
                    <button
                      type="button"
                      onClick={() => void handleTriggerOpenFile()}
                      disabled={isBusy}
                      className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold bg-blue-600 hover:bg-blue-700 text-white rounded-md shadow-sm transition-colors disabled:opacity-50 whitespace-nowrap cursor-pointer"
                    >
                      <FileUp className="w-4 h-4" />
                      <span>Import</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCreateNewBlankDocument()}
                      disabled={isBusy}
                      className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 hover:border-slate-400 rounded-md shadow-xs transition-colors disabled:opacity-50 whitespace-nowrap cursor-pointer"
                    >
                      <FilePlus2 className="w-4 h-4 text-slate-600" />
                      <span>New Blank Page</span>
                    </button>
                  </div>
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
              {(() => {
                const activeDocTab = activeDocTabId
                  ? docTabs.find((t) => t.id === activeDocTabId)
                  : undefined;
                if (!activeDocTab?.hasXfaForm || activeDocTab.xfaBannerDismissed) return null;
                return (
                  <div className="flex items-center justify-between gap-3 px-4 py-1.5 bg-amber-50 border-b border-amber-200 text-amber-900 text-xs shrink-0">
                    <div className="flex items-center gap-2 min-w-0">
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                      <span className="truncate">
                        This PDF uses Adobe XFA form technology &mdash; some dynamic fields or scripts may require Adobe Acrobat.
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setDocTabs((prev) =>
                          prev.map((t) =>
                            t.id === activeDocTab.id ? { ...t, xfaBannerDismissed: true } : t
                          )
                        );
                      }}
                      title="Dismiss XFA form notice"
                      aria-label="Dismiss XFA form notice"
                      className="p-0.5 rounded hover:bg-amber-200/60 text-amber-700 shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })()}
              {(() => {
                const activeDocTab = activeDocTabId
                  ? docTabs.find((t) => t.id === activeDocTabId)
                  : undefined;
                if (!activeDocTab?.hasCustomFormJs || activeDocTab.customJsBannerDismissed) {
                  return null;
                }
                return (
                  <div className="flex items-center justify-between gap-3 px-4 py-1.5 bg-sky-50 border-b border-sky-200 text-sky-900 text-xs shrink-0">
                    <div className="flex items-center gap-2 min-w-0">
                      <Info className="w-3.5 h-3.5 text-sky-600 shrink-0" />
                      <span className="truncate">
                        This PDF contains custom JavaScript actions &mdash; scripts are preserved verbatim on save, but custom scripts do not execute in HezPDF.
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setDocTabs((prev) =>
                          prev.map((t) =>
                            t.id === activeDocTab.id
                              ? { ...t, customJsBannerDismissed: true }
                              : t
                          )
                        );
                      }}
                      title="Dismiss custom JavaScript notice"
                      aria-label="Dismiss custom JavaScript notice"
                      className="p-0.5 rounded hover:bg-sky-200/60 text-sky-700 shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })()}
              {blankPageNotice &&
                viewMode !== 'blueprint' &&
                activeDocTabId === blankPageNotice.tabId &&
                currentPage === blankPageNotice.pageNumber && (
                  <div className="pointer-events-none absolute top-3 left-0 right-0 z-30 flex justify-center px-3">
                    <div
                      role="status"
                      aria-live="polite"
                      className="pointer-events-auto inline-flex items-center gap-2 pl-3 pr-1.5 py-1 rounded-full bg-slate-900/92 text-white text-xs shadow-lg border border-slate-700/80 select-none"
                    >
                      <span className="text-slate-200 font-medium">Blank page ·</span>
                      <button
                        type="button"
                        onClick={() => {
                          const nextPage = blankPageNotice.nextPageNumber;
                          dismissBlankPageNotice();
                          jumpToPage(nextPage, { historyLabel: 'Link Jump' });
                        }}
                        className="px-2 py-0.5 rounded-full bg-blue-600 hover:bg-blue-500 text-white font-semibold transition-colors cursor-pointer"
                      >
                        Next (Page {blankPageNotice.nextPageNumber}) →
                      </button>
                      <button
                        type="button"
                        onClick={handleUserDismissBlankPageNotice}
                        title="Dismiss blank page notice"
                        aria-label="Dismiss blank page notice"
                        className="p-0.5 rounded-full text-slate-300 hover:text-white hover:bg-slate-700/80 transition-colors cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              <div
                ref={viewportRef}
                data-pdf-viewport="true"
                tabIndex={-1}
                onScroll={() => {
                  if (viewportRef.current && viewportRef.current.scrollLeft !== 0) {
                    viewportRef.current.scrollLeft = 0;
                  }
                  handleViewportScroll();
                  if (viewModeRef.current !== 'blueprint' && numPagesRef.current > 1) {
                    scheduleBlankPageCheck(currentPageRef.current, numPagesRef.current, 250);
                  }
                  if (contextMenu) setContextMenu(null);
                  if (pageContextMenu) setPageContextMenu(null);
                  if (linkContextMenu) setLinkContextMenu(null);
                }}
                onPointerEnter={handleViewportPointerEnter}
                onPointerDown={handleViewportPointerDown}
                onPointerMove={handleViewportPointerMove}
                onPointerUp={handleViewportPointerUp}
                onPointerLeave={handleViewportPointerLeave}
                className="flex-1 overflow-x-hidden overflow-y-auto [overflow-anchor:none] outline-none cursor-default"
              >
              {hasActiveDoc ? (
                <div
                  style={{ transformOrigin: 'top left' }}
                  className={`w-full min-h-full flex flex-col items-center justify-start gap-6 ${
                    fitMode === 'fit-width' ? 'px-2 py-6' : 'px-12 py-6'
                  } ${
                    activeTool === 'hand'
                      ? isHandTextHoverActive
                        ? 'cursor-text'
                        : 'cursor-grab active:cursor-grabbing'
                      : ''
                  }`}
                >
                  {(() => {
                    const activeTabKey = activeDocTabId || 'default';
                    const vpClientW = viewportSize.width || viewportRef.current?.clientWidth || 0;
                    const compactSeamPadding = fitMode === 'fit-width';
                    const activeSeamPillId = pageSizePopover?.pillId ?? null;
                    const firstPageSizeIn =
                      pageSizePillPrefs.showFirstAndLast && numPages >= 1
                        ? pageDimensionToInches(pageDimensions[1])
                        : null;
                    const lastPageSizeIn =
                      numPages >= 1
                        ? pageDimensionToInches(pageDimensions[numPages] || pageDimensions[1])
                        : null;
                    const activeDomSel =
                      typeof window !== 'undefined' ? window.getSelection() : null;
                    const hasActiveDomSelection = Boolean(
                      activeDomSel && !activeDomSel.isCollapsed && activeDomSel.rangeCount > 0
                    );
                    const anchorEl =
                      hasActiveDomSelection && activeDomSel?.anchorNode
                        ? activeDomSel.anchorNode.nodeType === Node.ELEMENT_NODE
                          ? (activeDomSel.anchorNode as HTMLElement)
                          : activeDomSel.anchorNode.parentElement
                        : null;
                    const focusEl =
                      hasActiveDomSelection && activeDomSel?.focusNode
                        ? activeDomSel.focusNode.nodeType === Node.ELEMENT_NODE
                          ? (activeDomSel.focusNode as HTMLElement)
                          : activeDomSel.focusNode.parentElement
                        : null;
                    return (
                      <>
                        {firstPageSizeIn && (
                          <PageSizeSeamRow
                            key={`${activeTabKey}-seam-top`}
                            seamKey="top"
                            variant="top"
                            compactHorizontalPadding={compactSeamPadding}
                            position={pageSizePillPrefs.position}
                            bottomLabel={formatPageSizeLabel(firstPageSizeIn, pageSizePillPrefs)}
                            bottomPageNumber={1}
                            activePillId={activeSeamPillId}
                            onPillClick={handlePageSizePillClick}
                          />
                        )}
                        {Array.from({ length: numPages }, (_, i) => i + 1).map((pageNum) => {
                      const pageEl = pageRefs.current[pageNum];
                      const hasSelectionOnPage = Boolean(
                        hasActiveDomSelection &&
                          pageEl &&
                          ((anchorEl && pageEl.contains(anchorEl)) ||
                            (focusEl && pageEl.contains(focusEl)))
                      );
                      const isInVirtualWindow =
                        (pageNum >= virtualWindow.start && pageNum <= virtualWindow.end) ||
                        hasSelectionOnPage;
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
                      const curSizeIn = pageDimensionToInches(pageDimensions[pageNum]);
                      const nextSizeIn =
                        pageNum < numPages
                          ? pageDimensionToInches(pageDimensions[pageNum + 1])
                          : null;
                      const showBetweenSeam = Boolean(
                        curSizeIn && nextSizeIn && doPageSizesDiffer(curSizeIn, nextSizeIn)
                      );
                      return (
                        <React.Fragment key={`${activeDocTabId}-${pageNum}`}>
                        <div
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
                                isFormMode={viewMode === 'form'}
                                isReadOnly={activeIsReadOnly}
                                formModeOtherMarkupsMode={formModeOtherMarkupsMode}
                                onAutoUnlockOtherMarkupsForTool={maybeAutoUnlockNonFormMarkups}
                                formModeEditTrigger={formModeEditTrigger}
                                onOpenFormFieldPropertiesModal={(annotId) => setFormFieldPropsAnnotId(annotId)}
                                tempFormFieldColor={tempFormFieldColor}
                                activeRadioGroupName={activeRadioGroupName}
                                pageTabOrderMode={activeTabPageTabOrders?.[pageNum] ?? 'R'}
                                tabOrderToolActive={tabOrderToolActive}
                                showTabNumbers={showTabNumbers}
                                lastAssignedTabNumber={lastAssignedTabNumber}
                                onChangeLastAssignedTabNumber={setLastAssignedTabNumber}
                                onEnsureManualModeAndApplyTabOrder={handleEnsureManualModeAndApplyTabOrder}
                                onExecuteFormButtonAction={handleExecuteFormButtonAction}
                                onFillFormTabNavigate={handleFillFormTabNavigate}
                                focusedFillFormFieldId={focusedFillFormFieldId}
                                onChangeFocusedFillFormFieldId={handleChangeFocusedFillFormFieldId}
                                savedTextEntries={savedTextEntries}
                                recentFormValues={recentFormValues}
                                onRecordRecentFormValue={handleRecordRecentFormValue}
                                onAddTextToSavedText={handleAddTextToSavedText}
                                onOpenSavedTextModal={() => setSavedTextModalOpen(true)}
                                onPrimaryRenderComplete={handlePrimaryPageRenderComplete}
                                activeTool={activeTool}
                                activeStyle={activeStyle}
                                distanceScale={distanceScale}
                                measureSettings={measureSettings}
                                activeStamp={activeTool === 'signature' ? activeSignature : activeStamp}
                                savedSignatures={savedSignatures}
                                onOpenSignaturesModal={() => setSignatureStampsModalScope('signature')}
                                pendingTypewriterText={pendingTypewriterText}
                                onConsumePendingTypewriterText={handleConsumePendingTypewriterText}
                                focusTextareaRequest={focusTextareaRequest}
                                restoreRichTextFocusNonce={restoreRichTextFocusNonce}
                                onManualTextEdit={handleCanvasManualTextEdit}
                                onCommitStampSize={handleCommitStampSize}
                                pendingCursorPaste={pendingCursorPaste}
                                onPlaceCursorPaste={handlePlaceCursorPaste}
                                annotations={annotationsByPage[pageNum] ?? emptyAnnotationsRef.current}
                                allAnnotationsRef={annotationsRef}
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
                                showVectorLineDebugOverlay={showVectorLineDebugOverlay}
                                showLineEquivDebugOverlay={showLineEquivDebugOverlay}
                                onPageTriage={handlePageTriage}
                                onDetectedRasterLines={handleDetectedRasterLines}
                                globalSnapEnabled={globalSnapEnabled}
                                toolSnapSettings={toolSnapSettings}
                                toolFormFieldDefaults={toolFormFieldDefaults}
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
                                onRevertToolStyleToActivePreset={handleRevertToolStyleToActivePreset}
                                onUpdateAnnotation={handleUpdateAnnotation}
                                onBatchUpdateAnnotations={handleBatchUpdateAnnotations}
                                onNudgeAnnotation={handleNudgeSingleAnnotation}
                                onBeginAnnotationEdit={recordHistory}
                                onDeleteAnnotation={handleCanvasDeleteAnnotation}
                                onPageDimensions={handlePageDimensions}
                                onAnnotationContextMenu={handleCanvasAnnotationContextMenuWithClose}
                                hasClipboardContent={Boolean(clipboard)}
                                canGoBack={canGoBack}
                                onPageContextMenu={handleCanvasPageContextMenu}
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
                                showNearTextAltHint={showNearTextAltHint}
                                textSelectCopyFormat={textSelectCopyFormat}
                                onChangeTextSelectCopyFormat={handleChangeTextSelectCopyFormat}
                                overlapHoverPreview={
                                  contextMenu &&
                                  (contextMenu.pageNumber === pageNum ||
                                    overlapHoverPreview?.mode === 'replace')
                                    ? overlapHoverPreview
                                    : null
                                }
                                onHoveredAnnotChange={handleHoveredAnnotChange}
                                onHandTextHoverChange={handleHandTextHoverChange}
                                onHandInteractionTarget={handleHandInteractionTarget}
                                printMarginSettings={printMarginSettings}
                                effectivePrintMarginsIn={effectivePrintMarginsIn}
                                activePrinterMarginInfo={activePrinterMarginInfo}
                                onOpenPrintMarginSettings={handleOpenPrintMarginSettings}
                                onNavigatePdfLink={handleNavigatePdfLink}
                                onLinkContextMenu={handleLinkContextMenu}
                                flatEditScope={flatEditScope}
                                flatEditFilters={flatEditFilters}
                                flatEditSelectedItemIds={
                                  flatEditSelection?.pageNumber === pageNum
                                    ? flatEditSelection.itemIds
                                    : undefined
                                }
                                flatEditHasBlockingModal={Boolean(
                                  flatEditModal ||
                                    flatEditMissingGlyphRequest ||
                                    flatEditMixedStyleConfirmOpen ||
                                    commandPaletteOpen
                                )}
                                flatEditParagraphSession={flatEditParagraphSession}
                                onUpdateFlatEditParagraphText={handleUpdateFlatEditParagraphText}
                                onCommitFlatEditParagraph={handleCommitFlatEditParagraph}
                                flatEditAutoGrowRight={flatEditAutoGrowRight}
                                flatEditAutoGrowDown={flatEditAutoGrowDown}
                                flatEditJoinedParagraphs={activeTabFlatJoinedParagraphs}
                                onOpenPersistedFlatParagraph={handleOpenPersistedFlatParagraph}
                                flatEditCustomFontVersion={flatEditCustomFontVersion}
                                onSelectFlatEditItems={handleSelectFlatEditItems}
                                onCommitFlatEditMutation={commitFlatEditMutation}
                                onFlatEditInspectionLoaded={handleFlatEditInspectionLoaded}
                                onShowFlatEditModal={setFlatEditModal}
                                onFlatEditMissingGlyphsError={handleFlatEditMissingGlyphsError}
                                onExitFlatEditToHand={handleExitFlatEditToHand}
                                onFlatEditInlineEditingChange={setFlatEditInlineEditing}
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
                        {showBetweenSeam && curSizeIn && nextSizeIn && (
                          <PageSizeSeamRow
                            seamKey={`between-${pageNum}-${pageNum + 1}`}
                            variant="between"
                            compactHorizontalPadding={compactSeamPadding}
                            position={pageSizePillPrefs.position}
                            topLabel={formatPageSizeLabel(curSizeIn, pageSizePillPrefs)}
                            bottomLabel={formatPageSizeLabel(nextSizeIn, pageSizePillPrefs)}
                            topPageNumber={pageNum}
                            bottomPageNumber={pageNum + 1}
                            activePillId={activeSeamPillId}
                            onPillClick={handlePageSizePillClick}
                          />
                        )}
                        </React.Fragment>
                      );
                    })}
                        {lastPageSizeIn && (
                          <PageSizeSeamRow
                            key={`${activeTabKey}-seam-bottom`}
                            seamKey="bottom"
                            variant="bottom"
                            compactHorizontalPadding={compactSeamPadding}
                            position={pageSizePillPrefs.position}
                            topLabel={formatPageSizeLabel(lastPageSizeIn, pageSizePillPrefs)}
                            topPageNumber={numPages}
                            activePillId={activeSeamPillId}
                            onPillClick={handlePageSizePillClick}
                          />
                        )}
                      </>
                    );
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
                const vScrollbarW = Math.max(
                  0,
                  (viewportRef.current?.offsetWidth ?? vpClientW) - vpClientW
                );
                const hArrowBtnW = 15;
                const trackWidthPx = Math.max(40, vpClientW - hArrowBtnW * 2);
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
                const startArrowStepPan = (
                  e: React.PointerEvent<HTMLButtonElement>,
                  direction: -1 | 1
                ) => {
                  if (e.button !== 0) return;
                  e.stopPropagation();
                  e.preventDefault();
                  const btnEl = e.currentTarget;
                  btnEl.setAttribute('data-pressed', 'true');
                  const stepPx = Math.max(24, Math.min(80, Math.round(vpClientW * 0.08)));
                  const stepOnce = () => {
                    const currentRaw =
                      localPanByPageRef.current[currentPage] !== undefined
                        ? localPanByPageRef.current[currentPage]
                        : globalPanXRef.current;
                    const clampedCur = Math.max(
                      -activeMaxPanPx,
                      Math.min(activeMaxPanPx, currentRaw)
                    );
                    const nextPanX = Math.max(
                      -activeMaxPanPx,
                      Math.min(activeMaxPanPx, clampedCur + direction * stepPx)
                    );
                    applyScrollbarPan(nextPanX);
                  };
                  stepOnce();
                  let repeatInterval: number | null = null;
                  const repeatDelay = window.setTimeout(() => {
                    repeatInterval = window.setInterval(stepOnce, 50);
                  }, 350);
                  const stop = () => {
                    btnEl.removeAttribute('data-pressed');
                    window.clearTimeout(repeatDelay);
                    if (repeatInterval !== null) {
                      window.clearInterval(repeatInterval);
                      repeatInterval = null;
                    }
                    window.removeEventListener('pointerup', stop);
                    window.removeEventListener('pointercancel', stop);
                    window.removeEventListener('blur', stop);
                  };
                  window.addEventListener('pointerup', stop);
                  window.addEventListener('pointercancel', stop);
                  window.addEventListener('blur', stop);
                };
                return (
                  <div
                    data-pdf-hscrollbar-row="true"
                    className="shrink-0 h-[15px] flex select-none cursor-default"
                  >
                    <button
                      type="button"
                      tabIndex={-1}
                      aria-label="Scroll left"
                      data-pdf-hscrollbar-btn="true"
                      className="w-[15px] h-full shrink-0 flex items-center justify-center p-0 border-0 cursor-default"
                      onPointerDown={(e) => startArrowStepPan(e, -1)}
                    >
                      <svg
                        width="15"
                        height="15"
                        viewBox="0 0 15 15"
                        aria-hidden="true"
                        className="w-full h-full pointer-events-none"
                      >
                        <polygon points="5.25,7.5 9,3.75 9,11.25" fill="currentColor" />
                      </svg>
                    </button>
                    <div
                      data-pdf-hscrollbar-track="true"
                      className="relative flex-1 h-full py-[2px] cursor-default"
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
                        data-pdf-hscrollbar-thumb="true"
                        style={{
                          width: `${thumbWidthPx}px`,
                          transform: `translate3d(${thumbLeftPx}px, 0, 0)`,
                        }}
                        className="h-full cursor-default"
                        onPointerDown={(e) => {
                          if (e.button !== 0) return;
                          e.stopPropagation();
                          e.preventDefault();
                          const thumbEl = e.currentTarget;
                          const trackEl = thumbEl.parentElement;
                          thumbEl.setAttribute('data-dragging', 'true');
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
                            thumbEl.removeAttribute('data-dragging');
                            window.removeEventListener('pointermove', onMove);
                            window.removeEventListener('pointerup', onUp);
                            window.removeEventListener('pointercancel', onUp);
                          };
                          window.addEventListener('pointermove', onMove);
                          window.addEventListener('pointerup', onUp);
                          window.addEventListener('pointercancel', onUp);
                        }}
                      />
                    </div>
                    <button
                      type="button"
                      tabIndex={-1}
                      aria-label="Scroll right"
                      data-pdf-hscrollbar-btn="true"
                      className="w-[15px] h-full shrink-0 flex items-center justify-center p-0 border-0 cursor-default"
                      onPointerDown={(e) => startArrowStepPan(e, 1)}
                    >
                      <svg
                        width="15"
                        height="15"
                        viewBox="0 0 15 15"
                        aria-hidden="true"
                        className="w-full h-full pointer-events-none"
                      >
                        <polygon points="9.75,7.5 6,3.75 6,11.25" fill="currentColor" />
                      </svg>
                    </button>
                    {vScrollbarW > 0 && (
                      <div
                        data-pdf-hscrollbar-corner="true"
                        style={{ width: `${vScrollbarW}px` }}
                        className="shrink-0 h-full"
                      />
                    )}
                  </div>
                );
              })()}

              <PageSizePillPopover
                anchorRect={pageSizePopover?.anchorRect ?? null}
                prefs={pageSizePillPrefs}
                onChangePrefs={handleChangePageSizePillPrefs}
                onClose={handleClosePageSizePopover}
              />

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
            className="pointer-events-none fixed right-5 bottom-4 flex flex-col items-end gap-2"
          >
            {activeDocTabId &&
              (ocrJobsByTab[activeDocTabId] ||
                (autoScanCompletePillByTab[activeDocTabId] &&
                  hasRevertableAutoScanEditsForActiveTab)) && (() => {
                const activeOcrJob = ocrJobsByTab[activeDocTabId] ?? null;
                const isCompletedAutoScanPill = Boolean(
                  !activeOcrJob &&
                    autoScanCompletePillByTab[activeDocTabId] &&
                    hasRevertableAutoScanEditsForActiveTab
                );
                const canUndoAutoScanEdits = Boolean(
                  hasRevertableAutoScanEditsForActiveTab &&
                    (activeOcrJob?.fromAutoScan || isCompletedAutoScanPill)
                );
                return (
                  <OcrProgressCard
                    stacked={true}
                    job={activeOcrJob}
                    completedAutoScan={isCompletedAutoScanPill}
                    dragResetKey={`${activeDocTabId}:${floatingWindowResetNonce}`}
                    onCancel={() => cancelOcrJobForTab(activeDocTabId)}
                    onUndoScanEdits={
                      canUndoAutoScanEdits
                        ? () => {
                            setFixScanModalInitialMode('revert');
                            setFixScanModalOpen(true);
                          }
                        : undefined
                    }
                    onDismissCompleted={
                      isCompletedAutoScanPill
                        ? () => {
                            setAutoScanCompletePillByTab((prev) => {
                              if (!prev[activeDocTabId]) return prev;
                              const next = { ...prev };
                              delete next[activeDocTabId];
                              return next;
                            });
                          }
                        : undefined
                    }
                  />
                );
              })()}

            {activeDocTabId && deskewJobsByTab[activeDocTabId] && (
              <DeskewProgressCard
                stacked={true}
                job={deskewJobsByTab[activeDocTabId]}
                dragResetKey={`${activeDocTabId}:${floatingWindowResetNonce}`}
                onCancel={() => cancelDeskewJobForTab(activeDocTabId)}
                onShowFixScanButton={() => {
                  if (isReadingModeRef.current) {
                    setIsReadingMode(false);
                    setIsReadingHeaderRevealed(false);
                  }
                  if (activeIsReadOnly && !showRibbonInReadOnly) {
                    const tid = activeDocTabIdRef.current;
                    if (tid) {
                      setShowRibbonInReadOnlyByTab((prev) => ({
                        ...prev,
                        [tid]: true,
                      }));
                    }
                  }
                  setActiveTab('home');
                  spotlightUiTarget('ribbon-fix-scan', {
                    label: 'Fix Scan',
                    durationMs: 2500,
                  });
                }}
              />
            )}

            <BackgroundActivityPillHost
              activeTabId={activeDocTabId}
              hasDocument={Boolean(pdfDoc || numPages > 0)}
              sanitizeProgress={
                activeDocTabId ? bgSanitizeProgressByTab[activeDocTabId] ?? null : null
              }
              saveActivity={
                saveUiState.showPill
                  ? { active: true, fileName: saveUiState.fileName }
                  : null
              }
              structuralUndoStatus={
                structuralUndoStatus || rotationActivityStatus || pageOpActivityStatus
              }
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

          {/* Toast notification */}
          {toast && (
            <OverlayPortal id="app-toast">
              {() => (
                <div
                  style={{ zIndex: OVERLAY_TIER_Z.TOAST }}
                  className={`${
                    toastAction ? 'pointer-events-auto flex items-center gap-2.5' : 'pointer-events-none'
                  } fixed left-1/2 -translate-x-1/2 bottom-4 px-4 py-2 bg-slate-900 text-white text-xs font-medium rounded-md shadow-lg`}
                >
                  <span>{toast}</span>
                  {toastAction && (
                    <button
                      type="button"
                      onClick={() => {
                        const action = toastAction;
                        setToast(null);
                        setToastAction(null);
                        setToastDurationMs(null);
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
      {contextMenu && !(viewMode !== 'form' && isFormFieldType(contextMenu.annotType)) && (
        <OverlayPortal id="annotation-context-menu">
          {({ zIndex, bringToFront }) => (
            <AnnotationContextMenu
              contextMenu={contextMenu}
              zIndex={zIndex}
              bringToFront={bringToFront}
              activeIsReadOnly={activeIsReadOnly}
              viewMode={viewMode}
              selectedAnnotationIds={selectedAnnotationIds}
              selectedAnnotations={selectedAnnotations}
              onSelectAnnotations={handleSelectAnnotations}
              onCopy={() => performCopyOrCut(false)}
              onOpenProperties={(annotId) => setFormFieldPropsAnnotId(annotId)}
              onReorderSelected={handleReorderSelected}
              onDuplicateSelected={handleDuplicateSelected}
              onDeleteSelected={handleDeleteAnnotations}
              onHoverPreviewChange={setOverlapHoverPreview}
              onClose={() => {
                setOverlapHoverPreview(null);
                setContextMenu(null);
              }}
            />
          )}
        </OverlayPortal>
      )}

      {/* RIGHT-CLICK PAGE CONTEXT MENU (PASTE & NAVIGATION ACTIONS) */}
      {pageContextMenu && ((!activeIsReadOnly && Boolean(clipboard)) || canGoBack) && (
        <OverlayPortal id="page-context-menu">
          {({ zIndex, bringToFront }) => (
            <div
              onPointerDownCapture={bringToFront}
              onMouseDown={(e) => e.stopPropagation()}
              style={{ left: pageContextMenu.x, top: pageContextMenu.y, zIndex }}
              className="fixed w-60 bg-white border border-slate-200 rounded-md shadow-xl py-1 text-xs text-slate-800 select-none"
            >
              <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400 border-b border-slate-100">
                Page {pageContextMenu.pageNumber}
              </div>
              {!activeIsReadOnly && clipboard && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      pasteAtPoint(
                        pageContextMenu.pageNumber,
                        pageContextMenu.normX,
                        pageContextMenu.normY
                      );
                      setPageContextMenu(null);
                    }}
                    className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-blue-50 hover:text-blue-700 text-left font-medium"
                  >
                    <ClipboardPaste className="w-3.5 h-3.5 shrink-0" />
                    <span>Paste Here</span>
                  </button>
                  {clipboard.kind === 'annotation' && (
                    <button
                      type="button"
                      onClick={() => {
                        pasteInPlace(undefined, pageContextMenu.pageNumber);
                        setPageContextMenu(null);
                      }}
                      className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-blue-50 hover:text-blue-700 text-left font-medium"
                    >
                      <LocateFixed className="w-3.5 h-3.5 shrink-0" />
                      <span>Paste in Place</span>
                    </button>
                  )}
                </>
              )}
              {!activeIsReadOnly && clipboard && canGoBack && (
                <div className="my-1 border-t border-slate-100" />
              )}
              {canGoBack && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setPageContextMenu(null);
                      handlePreviousView();
                    }}
                    className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-blue-50 hover:text-blue-700 text-left font-medium"
                  >
                    <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">
                      {previousViewPage
                        ? `Previous View (Page ${previousViewPage})`
                        : 'Previous View'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPageContextMenu(null);
                      triggerPreviousViewSpotlight('manual', previousViewPage);
                    }}
                    className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-blue-50 hover:text-blue-700 text-left font-medium text-slate-600"
                  >
                    <HelpCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>Where&apos;s Previous View?</span>
                  </button>
                </>
              )}
            </div>
          )}
        </OverlayPortal>
      )}

      {/* RIGHT-CLICK PDF LINK CONTEXT MENU */}
      {linkContextMenu && (
        <OverlayPortal id="link-context-menu">
          {({ zIndex, bringToFront }) => {
            const { link } = linkContextMenu;
            const isUri = isUriPageLink(link);
            const uriValue = isUri ? link.uri : '';
            const uriAllowed = isUri ? isAllowedExternalUri(uriValue) : false;
            return (
              <div
                data-link-context-menu="true"
                onPointerDownCapture={bringToFront}
                onMouseDown={(e) => e.stopPropagation()}
                style={{ left: linkContextMenu.x, top: linkContextMenu.y, zIndex }}
                className="fixed w-64 bg-white border border-slate-200 rounded-md shadow-xl py-1 text-xs text-slate-800 select-none"
              >
                {isUri ? (
                  <>
                    <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400 border-b border-slate-100 truncate">
                      {uriAllowed
                        ? formatUriHoverLabel(uriValue)
                        : `Blocked Link (${getUriSchemeLabel(uriValue)})`}
                    </div>
                    {uriAllowed ? (
                      <button
                        type="button"
                        onClick={() => {
                          setLinkContextMenu(null);
                          handleOpenExternalUri(uriValue);
                        }}
                        className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-blue-50 hover:text-blue-700 text-left font-medium"
                      >
                        <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                        <span>Open link in browser</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setLinkContextMenu(null);
                          setBlockedLinkCopied(false);
                          setBlockedLinkModalUri(uriValue);
                        }}
                        className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-amber-50 hover:text-amber-800 text-left font-medium text-amber-700"
                      >
                        <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                        <span>Inspect blocked link…</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setLinkContextMenu(null);
                        if (navigator.clipboard?.writeText) {
                          void navigator.clipboard.writeText(uriValue).then(
                            () => showToast('Link address copied'),
                            () => showToast('Could not copy link address')
                          );
                        }
                      }}
                      className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-blue-50 hover:text-blue-700 text-left font-medium"
                    >
                      <Copy className="w-3.5 h-3.5 shrink-0" />
                      <span>Copy link address</span>
                    </button>
                  </>
                ) : isGotoPageLink(link) ? (
                  <>
                    <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400 border-b border-slate-100 truncate">
                      {linkContextMenu.sheetNumber
                        ? `Link · Page ${link.targetPage} (${linkContextMenu.sheetNumber})`
                        : `Link · Page ${link.targetPage}`}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const { targetPage, targetYNorm } = link;
                        setLinkContextMenu(null);
                        jumpToPage(targetPage, {
                          historyLabel: 'Link Jump',
                          targetYNorm,
                        });
                      }}
                      className="w-full px-3 py-1.5 flex items-center justify-between gap-2 hover:bg-blue-50 hover:text-blue-700 text-left font-medium"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <ArrowUpRight className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">
                          {linkContextMenu.sheetNumber
                            ? `Go to Page ${link.targetPage} (${linkContextMenu.sheetNumber})`
                            : `Go to Page ${link.targetPage}`}
                        </span>
                      </span>
                      <span className="text-[10px] font-normal text-slate-400 shrink-0">Click</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const { targetPage, targetYNorm } = link;
                        const { sheetNumber } = linkContextMenu;
                        setLinkContextMenu(null);
                        if (activeDocTabId) {
                          setLinkPreviewState({
                            tabId: activeDocTabId,
                            targetPage,
                            targetYNorm,
                            sheetLabel: sheetNumber ?? null,
                            launchNonce: Date.now(),
                          });
                        }
                      }}
                      className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-blue-50 hover:text-blue-700 text-left font-medium"
                    >
                      <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                      <span>Open in preview window</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const { targetPage, targetYNorm } = link;
                        setLinkContextMenu(null);
                        handleOpenLinkInNewReadOnlyTab(targetPage, targetYNorm);
                      }}
                      className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-blue-50 hover:text-blue-700 text-left font-medium"
                    >
                      <Lock className="w-3.5 h-3.5 shrink-0" />
                      <span>Open in new tab (Read-Only)</span>
                    </button>
                    <div className="my-1 border-t border-slate-100" />
                    <button
                      type="button"
                      onClick={() => {
                        setLinkContextMenu(null);
                        triggerPreviousViewSpotlight('manual', previousViewPage);
                      }}
                      className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-blue-50 hover:text-blue-700 text-left font-medium text-slate-600"
                    >
                      <HelpCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>Where&apos;s Previous View?</span>
                    </button>
                  </>
                ) : null}
              </div>
            );
          }}
        </OverlayPortal>
      )}

      {/* SAFE BLOCKED EXTERNAL LINK MODAL (strictly plain-text URI rendering) */}
      <OverlayPortal id="blocked-link-modal" open={blockedLinkModalUri !== null}>
        {({ zIndex, bringToFront }) =>
          blockedLinkModalUri !== null ? (
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="blocked-link-modal-title"
              onPointerDownCapture={bringToFront}
              onMouseDown={(e) => {
                if (e.target === e.currentTarget) {
                  setBlockedLinkModalUri(null);
                }
              }}
              style={{ zIndex }}
              className="fixed inset-0 bg-slate-900/50 backdrop-blur-[1px] flex items-center justify-center p-4"
            >
              <div
                onMouseDown={(e) => e.stopPropagation()}
                className="w-full max-w-md bg-white border border-slate-200 rounded-xl shadow-2xl overflow-hidden text-left"
              >
                <div className="px-4 py-3 bg-amber-50/90 border-b border-amber-200/80 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0" />
                    <h2
                      id="blocked-link-modal-title"
                      className="text-sm font-semibold text-slate-900 truncate"
                    >
                      Blocked Link ({getUriSchemeLabel(blockedLinkModalUri)})
                    </h2>
                  </div>
                  <button
                    type="button"
                    aria-label="Close blocked link dialog"
                    onClick={() => setBlockedLinkModalUri(null)}
                    className="p-1 rounded text-slate-500 hover:text-slate-800 hover:bg-amber-100/70 transition-colors"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <div className="p-4 space-y-3">
                  <p className="text-xs text-slate-700 leading-relaxed">
                    Non-web links (such as <code className="font-mono text-[11px] bg-slate-100 px-1 py-0.5 rounded">file:</code>,{' '}
                    <code className="font-mono text-[11px] bg-slate-100 px-1 py-0.5 rounded">javascript:</code>, or{' '}
                    <code className="font-mono text-[11px] bg-slate-100 px-1 py-0.5 rounded">data:</code>) are blocked
                    automatically because they can execute commands or access local files. Only{' '}
                    <code className="font-mono text-[11px] bg-slate-100 px-1 py-0.5 rounded">https://</code>,{' '}
                    <code className="font-mono text-[11px] bg-slate-100 px-1 py-0.5 rounded">http://</code>, and{' '}
                    <code className="font-mono text-[11px] bg-slate-100 px-1 py-0.5 rounded">mailto:</code> links can open directly.
                  </p>
                  <div className="space-y-1">
                    <label
                      htmlFor="blocked-link-raw-uri"
                      className="block text-[11px] font-semibold text-slate-600"
                    >
                      Raw link target (plain text, read-only)
                    </label>
                    <textarea
                      id="blocked-link-raw-uri"
                      readOnly
                      rows={3}
                      value={sanitizeUriForPlainTextDisplay(blockedLinkModalUri)}
                      className="w-full rounded-md border border-slate-200 bg-slate-50 px-2.5 py-2 font-mono text-[11px] text-slate-800 resize-none focus:outline-none focus:ring-2 focus:ring-blue-500/40 select-all"
                    />
                  </div>
                </div>
                <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-2">
                  <span className="text-[11px] text-emerald-700 font-medium inline-flex items-center gap-1 min-h-[16px]">
                    {blockedLinkCopied ? (
                      <>
                        <Check className="w-3.5 h-3.5 shrink-0" />
                        <span>Link copied</span>
                      </>
                    ) : null}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const safeText = sanitizeUriForPlainTextDisplay(blockedLinkModalUri);
                        if (navigator.clipboard?.writeText) {
                          void navigator.clipboard.writeText(safeText).then(
                            () => {
                              setBlockedLinkCopied(true);
                              window.setTimeout(() => setBlockedLinkCopied(false), 1800);
                            },
                            () => showToast('Could not copy link.')
                          );
                        }
                      }}
                      className="px-3 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-100 text-xs font-medium text-slate-700 inline-flex items-center gap-1.5 transition-colors"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copy link</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setBlockedLinkModalUri(null)}
                      className="px-3 py-1.5 rounded-md bg-slate-900 hover:bg-slate-800 text-xs font-semibold text-white transition-colors"
                    >
                      Close
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ) : null
        }
      </OverlayPortal>

      {/* READ-ONLY DUPLICATE-FILE GUARD MODAL */}
      <OverlayPortal id="readonly-duplicate-modal" open={readOnlyDuplicateModalOpen}>
        {({ zIndex, bringToFront }) =>
          readOnlyDuplicateModalOpen ? (
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="readonly-duplicate-modal-title"
              onPointerDownCapture={bringToFront}
              onMouseDown={(e) => {
                if (e.target === e.currentTarget) {
                  setReadOnlyDuplicateModalOpen(false);
                }
              }}
              style={{ zIndex }}
              className="fixed inset-0 bg-slate-900/50 backdrop-blur-[1px] flex items-center justify-center p-4"
            >
              <div
                onMouseDown={(e) => e.stopPropagation()}
                className="w-full max-w-md bg-white border border-slate-200 rounded-xl shadow-2xl overflow-hidden text-left"
              >
                <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Lock className="w-4 h-4 text-slate-700 shrink-0" />
                    <h2
                      id="readonly-duplicate-modal-title"
                      className="text-sm font-semibold text-slate-900 truncate"
                    >
                      Read-Only Locked for Duplicate Tab
                    </h2>
                  </div>
                  <button
                    type="button"
                    aria-label="Close Read-Only notice"
                    onClick={() => setReadOnlyDuplicateModalOpen(false)}
                    className="p-1 rounded text-slate-500 hover:text-slate-800 hover:bg-slate-200/70 transition-colors"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <div className="p-4 space-y-2">
                  <p className="text-xs text-slate-700 leading-relaxed">
                    Read-Only mode cannot be turned off while an editable copy of this same file is
                    open in another tab. Keeping duplicate tabs Read-Only prevents two tabs from
                    overwriting each other&apos;s changes.
                  </p>
                  <p className="text-xs text-slate-500 leading-relaxed">
                    Switch to the editable tab to make edits, or close the editable tab first if you
                    want to edit this tab instead.
                  </p>
                </div>
                <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setReadOnlyDuplicateModalOpen(false)}
                    className="px-3 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-100 text-xs font-medium text-slate-700 transition-colors"
                  >
                    Close
                  </button>
                  {editableSiblingTabIdForActive && (
                    <button
                      type="button"
                      onClick={handleSwitchToEditableSiblingTab}
                      className="px-3 py-1.5 rounded-md bg-blue-600 hover:bg-blue-700 text-xs font-semibold text-white transition-colors"
                    >
                      Switch to editable tab
                    </button>
                  )}
                </div>
              </div>
            </div>
          ) : null
        }
      </OverlayPortal>

      {/* Previous View "Where's Previous View?" Spotlight & Post-Link-Jump Micro-Hint */}
      {previousViewSpotlight && (
        <OverlayPortal id="previous-view-spotlight">
          {({ zIndex: spotZ }) => {
            const pad = 4;
            const ringLeft = previousViewSpotlight.rect.left - pad;
            const ringTop = previousViewSpotlight.rect.top - pad;
            const ringWidth = previousViewSpotlight.rect.width + pad * 2;
            const ringHeight = previousViewSpotlight.rect.height + pad * 2;
            const centerX =
              previousViewSpotlight.rect.left + previousViewSpotlight.rect.width / 2;
            const fallbackWidth = previousViewSpotlight.mode === 'manual' ? 216 : 124;
            const pillWidth = previousViewPillWidth > 0 ? previousViewPillWidth : fallbackWidth;
            const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
            const calloutLeft = Math.max(
              8,
              Math.min(Math.round(centerX - pillWidth / 2), Math.max(8, vw - pillWidth - 8))
            );
            const arrowOffsetX = Math.max(
              14,
              Math.min(pillWidth - 14, Math.round(centerX - calloutLeft))
            );
            const calloutTop = ringTop + ringHeight + 8;
            const isPostJump = previousViewSpotlight.mode === 'post-jump';

            return (
              <div
                style={{ zIndex: Math.max(spotZ, OVERLAY_TIER_Z.TOAST) }}
                className="fixed inset-0 pointer-events-none select-none"
              >
                {/* Pulsing Blue Spotlight Ring */}
                <div
                  style={{
                    left: ringLeft,
                    top: ringTop,
                    width: ringWidth,
                    height: ringHeight,
                  }}
                  className="fixed rounded-md ring-2 ring-blue-500 border-2 border-blue-600 shadow-[0_0_0_4px_rgba(37,99,235,0.28),0_0_18px_rgba(37,99,235,0.65)] animate-pulse"
                />

                {/* Floating Arrow Callout */}
                <div
                  ref={previousViewPillRef}
                  style={{
                    left: calloutLeft,
                    top: calloutTop,
                  }}
                  onClick={isPostJump ? dismissPreviousViewSpotlight : undefined}
                  onPointerEnter={
                    isPostJump
                      ? () => {
                          hasHoveredPillRef.current = true;
                        }
                      : undefined
                  }
                  className={`fixed w-max max-w-[240px] px-2.5 py-1.5 rounded-md bg-blue-600 text-white text-[11px] font-semibold shadow-xl border border-blue-400 flex items-center justify-center text-center leading-snug ${
                    isPostJump ? 'pointer-events-auto cursor-pointer' : ''
                  }`}
                >
                  <span
                    style={{ left: arrowOffsetX - 6 }}
                    className="absolute -top-1.5 w-3 h-3 rotate-45 bg-blue-600 border-l border-t border-blue-400"
                  />
                  {previousViewSpotlight.mode === 'manual' ? (
                    <span className="relative z-10">
                      {previousViewSpotlight.prevPage
                        ? `Click Previous View to return to Page ${previousViewSpotlight.prevPage}.`
                        : 'Click Previous View to go back.'}
                    </span>
                  ) : (
                    <span className="relative z-10 flex flex-col items-center gap-1">
                      <span>
                        {previousViewSpotlight.prevPage
                          ? `Back to Page ${previousViewSpotlight.prevPage}`
                          : 'Previous View'}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          try {
                            localStorage.setItem(HIDE_LINK_JUMP_BACK_HINT_STORAGE_KEY, '1');
                          } catch {
                            // ignore localStorage write errors
                          }
                          dismissPreviousViewSpotlight();
                        }}
                        className="pointer-events-auto text-[10px] font-medium text-blue-100 hover:text-white underline underline-offset-2 cursor-pointer transition-colors"
                      >
                        Don&apos;t show again
                      </button>
                    </span>
                  )}
                </div>
              </div>
            );
          }}
        </OverlayPortal>
      )}

      {/* MODALS */}
      {rotateModalOpen && (
        <RotatePagesModal
          key={`rotate-pages-${activeDocTabId || 'no-tab'}`}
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
          : cachedTabDoc?.numPages ??
            tab.numPages ??
            Math.max(0, Object.keys(tab.pageDimensions || {}).length);
        if ((!tabPdfBytes && !isTabDocumentBacked(tab)) || tabNumPages <= 0) return null;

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
            return Boolean(b) || isTabDocumentBacked(t);
          })
          .map((t) => {
            const tIsActive = t.id === activeDocTabId;
            const tBytes = (tIsActive ? pdfBytes : t.pdfBytes) ?? null;
            const tCachedDoc = tBytes ? pageRenderCache.getCachedTabPdfDoc(t.id, tBytes) : null;
            const tNumPages = tIsActive
              ? Math.max(1, numPages)
              : Math.max(
                  1,
                  tCachedDoc?.numPages ??
                    t.numPages ??
                    Object.keys(t.pageDimensions || {}).length
                );
            const tRevision = tIsActive ? pdfDocRevision : pageRenderCache.getTabRevision(t.id);
            return {
              id: t.id,
              fileName: (tIsActive ? fileName : t.fileName) || 'Document.pdf',
              filePath: t.filePath ?? null,
              pdfBytes: tBytes,
              fileSizeBytes:
                tBytes?.byteLength ??
                t.diskFileSizeBytes ??
                deferredDiskHydrationByTabRef.current[t.id]?.fileSizeBytes ??
                0,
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
            key={`email-compress-${tab.id}`}
            isVisible={isActive}
            activeTabId={tab.id}
            fileName={(isActive ? fileName : tab.fileName) || 'Document.pdf'}
            filePath={tabFilePath}
            sourcePdfBytes={tabPdfBytes}
            sourceFileSizeBytes={
              tabPdfBytes?.byteLength ??
              tab.diskFileSizeBytes ??
              deferredDiskHydrationByTabRef.current[tab.id]?.fileSizeBytes ??
              0
            }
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
            onEnsureTabBytesSynced={ensureTabBytesSyncedFromRust}
            pageCacheBudgetMb={effectiveRamBudgetMb}
            initialViewRequest={isActive ? emailCompressViewRequest : null}
            onClose={() => setEmailModalOpenForTab(tab.id, false)}
            onToast={showToast}
          />
        );
      })}

      {pageModalMode && (
        <PageActionModal
          key={`page-action-${activeDocTabId || 'no-tab'}-${pageModalMode}`}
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

      {exportIndividualModalState.open && hasActiveDoc && numPages > 0 && (
        <ExportIndividualPdfsModal
          key={`export-individual-${activeDocTabId || 'no-tab'}`}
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
          revealSectionRequest={exportIndividualRevealRequest}
          onJumpToPage={jumpToPage}
          onClose={() => setExportIndividualModalState({ open: false })}
          onExport={handleRunExportIndividualPdfs}
        />
      )}

      {insertionModalOpen && insertionMode && (
        <InsertionModeModal
          key={`insertion-mode-${activeDocTabId || 'no-tab'}`}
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
          key={`export-diagnostic-${activeUiTabKey}`}
          report={exportDiagnostic}
          onClose={() => setExportDiagnostic(null)}
        />
      )}

      {exportSanitizationNotice && (
        <ExportSanitizationModal
          key={`export-sanitization-${activeUiTabKey}`}
          summary={exportSanitizationNotice}
          onClose={() => setExportSanitizationNotice(null)}
        />
      )}

      <PrintStudioModal
        key={`print-studio-${activeDocTabId || 'no-tab'}`}
        open={printModalOpen && hasActiveDoc && numPages > 0}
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
        printMarginSettings={printMarginSettings}
        onChangePrintMarginSettings={handleChangePrintMarginSettings}
        usePrintMarginsAsDefault={usePrintMarginsAsDefault}
        onToggleUsePrintMarginsAsDefault={handleToggleUsePrintMarginsAsDefault}
        onActivePrinterMarginInfoChange={handleActivePrinterMarginInfoChange}
        openAdvancedNonce={printStudioAdvancedNonce}
        initialFocusSection={printStudioFocusSection}
        isPreparing={isRenderingExactPrint}
        isCancelling={isCancellingPrint}
        progress={printProgress}
        onCancelPrepare={handleCancelHtmlPrint}
        getMainViewportSnapshot={getMainViewportSnapshot}
        onPrint={(params) => void handleExecuteHtmlPrint(params)}
        onClose={() => {
          if (!isRenderingExactPrint) {
            setPrintModalOpen(false);
            setPrintStudioFocusSection(null);
          }
        }}
      />

      {signatureStampsModalScope && (
        <SignatureStampsModal
          key={`signature-stamps-${activeUiTabKey}-${signatureStampsModalScope}-${signatureStampsInitialSubView}`}
          scope={signatureStampsModalScope}
          initialSubView={signatureStampsInitialSubView}
          stamps={stamps}
          activeStampId={
            signatureStampsModalScope === 'signature'
              ? activeSignature?.id ?? null
              : activeStamp?.id ?? null
          }
          onChangeStamps={setStamps}
          onSelectAndArmStamp={(item) => {
            const isSig = item.kind === 'signature-image';
            let unlockedForStamp = false;
            if (isSig) {
              setActiveSignature(item);
              setActiveTool('signature');
              setLastCreationTool('signature');
              setLockedTool(null);
              unlockedForStamp = maybeAutoUnlockNonFormMarkups('signature');
            } else {
              setActiveStamp(item);
              setActiveTool('stamp');
              setLastCreationTool('stamp');
              setLockedTool(lockStampsByDefault ? 'stamp' : null);
              unlockedForStamp = maybeAutoUnlockNonFormMarkups('stamp');
            }
            setSelectedAnnotationIds([]);
            dismissContextualTab();
            setSignatureStampsInitialSubView('list');
            setSignatureStampsModalScope(null);
            if (!unlockedForStamp) {
              showToast(
                !isSig && lockStampsByDefault
                  ? `Click anywhere on a page to place "${item.label}" (locked for repeated placement · Esc to exit).`
                  : `Click anywhere on a page to place "${item.label}".`
              );
            }
          }}
          lockStampsByDefault={lockStampsByDefault}
          onChangeLockStampsByDefault={setLockStampsByDefault}
          onClose={() => {
            setSignatureStampsInitialSubView('list');
            setSignatureStampsModalScope(null);
          }}
        />
      )}

      {clipboardModalOpen && (
        <ClipboardModal
          key={`clipboard-${activeUiTabKey}`}
          clipboard={clipboard}
          history={clipboardHistory}
          onClose={() => setClipboardModalOpen(false)}
          onPasteAtCursor={pasteAtCursor}
          onPasteInPlace={pasteInPlace}
          onPasteInView={pasteInView}
          onClear={() => {
            setClipboard(null);
            if (clipboardHistory.length === 0) {
              setClipboardModalOpen(false);
            }
          }}
          onSelectHistoryItem={handleSelectClipboardHistoryItem}
          onRemoveHistoryItem={handleRemoveClipboardHistoryItem}
          onClearHistory={handleClearClipboardHistory}
        />
      )}

      {ocrOptionsModalOpen && activeDocTabId && (
        <OcrOptionsModal
          key={`ocr-options-${activeDocTabId}`}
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

      {fixScanModalOpen && activeDocTabId && hasActiveDoc && (() => {
        const tabHist = pageTransformHistoryByTabRef.current[activeDocTabId] || {};
        const rotatedPages = Object.entries(tabHist)
          .filter(([, entry]) => (((entry.coarseDeg + entry.manualDeg) % 360) + 360) % 360 !== 0)
          .map(([pStr]) => Number(pStr));
        const colorCleanedPages = Object.entries(tabHist)
          .filter(([, entry]) => Boolean(entry.isColorCleaned))
          .map(([pStr]) => Number(pStr));
        const activeTabForScan = docTabs.find((t) => t.id === activeDocTabId);
        return (
          <FixScanModal
            key={`fix-scan-${activeDocTabId}`}
            initialMode={fixScanModalInitialMode}
            currentPage={currentPage}
            numPages={numPages}
            ocrPageMeta={ocrPageMeta}
            deskewDiagnostics={deskewDiagnosticsByTab[activeDocTabId] || {}}
            rotatedPages={rotatedPages}
            colorCleanedPages={colorCleanedPages}
            hasOriginalBytes={Boolean(
              originalRawPdfBytes || activeTabForScan?.filePath?.trim()
            )}
            isBusy={isBusy || Boolean(deskewJobsByTab[activeDocTabId])}
            onClose={() => {
              setFixScanModalOpen(false);
              setFixScanModalInitialMode('run');
            }}
            onRunFixScan={handleRunFixScan}
            onRevertScanFix={handleRevertScanFix}
          />
        );
      })()}

      {snapSettingsOpen && (
        <SnapSettingsModal
          key={`snap-settings-${activeUiTabKey}`}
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
          onOpenCommandPaletteWithQuery={(q) => {
            setSnapSettingsOpen(false);
            openCommandPalette(q);
          }}
          onOpenCustomizeRibbon={() => {
            setSnapSettingsOpen(false);
            handleOpenCustomizeRibbon();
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
          showVectorLineDebugOverlay={showVectorLineDebugOverlay}
          onToggleVectorLineDebugOverlay={() => setShowVectorLineDebugOverlay((v) => !v)}
          showLineEquivDebugOverlay={showLineEquivDebugOverlay}
          onToggleLineEquivDebugOverlay={() => setShowLineEquivDebugOverlay((v) => !v)}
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
            if (!hasActiveDoc || !activeDocTabId) return;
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
          key={`format-preset-${activeUiTabKey}`}
          presets={activePresets}
          activePresetId={displayedPresetId}
          initialPresetRequest={presetModalInitialPresetRequest}
          hasSelection={selectedAnnotations.length > 0}
          activeTool={presetScopeTool}
          initialSection={presetModalInitialSection}
          allowBorder={presetScopeTool !== 'area-highlight' && presetScopeTool !== 'highlight'}
          allowFill={
            !(selectedAnnotations.length > 0 && selectedAnnotations.every((a) => a.type === 'ink')) &&
            (presetScopeTool as string | null) !== 'ink' &&
            presetScopeTool !== 'line' &&
            presetScopeTool !== 'arrow' &&
            presetScopeTool !== 'distance' &&
            presetScopeTool !== 'stamp'
          }
          allowTextColor={Boolean(presetScopeTool && isTextOrMarkColorCapable(presetScopeTool))}
          currentStyle={selectedAnnotations[0]?.style || activeStyle}
          onSelectPreset={handleSelectPreset}
          onUpdatePreset={handleUpdatePreset}
          onAddPreset={handleAddPreset}
          onDeletePreset={handleDeletePreset}
          onApplyColorsToCurrent={(patch) =>
            handleUpdateStyle(patch, { fromPreset: true, presetId: displayedPresetId ?? undefined })
          }
          onClose={() => {
            setPresetModalOpen(false);
            setPresetModalInitialSection(undefined);
            setPresetModalInitialPresetRequest(undefined);
          }}
        />
      )}

      {capListModalTool && (
        <LineCapListModal
          key={`line-cap-list-${activeUiTabKey}-${capListModalTool}`}
          initialTool={capListModalTool}
          toolLineCapLists={toolLineCapLists}
          onUpdateToolCapList={handleUpdateToolCapList}
          onClose={() => setCapListModalTool(null)}
        />
      )}

      {savedTextModalOpen && (
        <SavedTextListModal
          key={`saved-text-list-${activeUiTabKey}`}
          entries={savedTextEntries}
          onChangeEntries={setSavedTextEntries}
          onOpenAdjustSnap={() => handleOpenAdjustSnapModal('typewriter')}
          onClose={() => setSavedTextModalOpen(false)}
        />
      )}

      {adjustSnapModalState.open && (
        <AdjustSnapModal
          key={`adjust-snap-${activeUiTabKey}`}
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
              typewriterTabIndentIn: DEFAULT_SNAP_OFFSET_SETTINGS.typewriterTabIndentIn,
            })
          }
          onClose={() => setAdjustSnapModalState((prev) => ({ ...prev, open: false }))}
        />
      )}

      {borderlessOversizeModalTool !== null && (
        <BorderlessCheckboxOversizeModal
          initialTool={borderlessOversizeModalTool}
          toolSnapSettings={toolSnapSettings}
          onChangePct={(tool, pct) =>
            handleUpdateToolSnap(tool, { borderlessOversizePct: pct })
          }
          onClose={() => setBorderlessOversizeModalTool(null)}
        />
      )}

      {savedTextWidget.open && (
        <SavedTextFloatingWidget
          key={`saved-text-widget-${activeUiTabKey}`}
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
          onDockBack={() => {
            const next = resolveSavedTextAnchor();
            setSavedTextWidget((prev) => ({
              ...prev,
              isDetached: false,
              anchorX: next.left,
              anchorY: next.top,
            }));
          }}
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

      {customizeRibbonState.open && (
        <CustomizeRibbonModal
          initialMode={customizeRibbonState.mode}
          prefs={mainRibbonLayoutPrefs}
          showTagInput={generalSettings.showTagInput}
          onChangePrefs={handleUpdateMainRibbonLayoutPrefs}
          onResetMode={handleResetMainRibbonMode}
          onClose={() => setCustomizeRibbonState((prev) => ({ ...prev, open: false }))}
        />
      )}

      {pagesPanelOpen && hasActiveDoc && docTabs.length > 0 && (
        <PagesFloatingPanel
          key={`pages-panel-${activeDocTabId || 'no-tab'}`}
          open={pagesPanelOpen}
          pdfDoc={pdfDoc}
          isPdfDocReady={Boolean(
            (pdfDoc && pdfBytes && pdfDocForBytesRef.current === pdfBytes) ||
              (isDesktopPdfiumActive && numPages > 0)
          )}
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
              ...(typeof next.y === 'number' ? { y: next.y } : {}),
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
          onOpenRevDateModal={viewMode === 'blueprint' ? handleOpenRevDateModal : undefined}
          revDateLoadingPage={revDateLoadingPage}
          revDateActivePage={revDateModalState.open ? revDateModalState.targetPage : null}
        />
      )}

      {revDateModalState.open &&
        revDateModalState.targetPage !== null &&
        hasActiveDoc &&
        docTabs.length > 0 &&
        viewMode === 'blueprint' && (
          <RevisionDateModal
            key={`rev-date-modal-${activeDocTabId || 'no-tab'}`}
            state={revDateModalState}
            onUpdateState={setRevDateModalState}
            activeDocTabId={activeDocTabId}
            pdfDoc={pdfDoc}
            pdfDocRevision={pdfDocRevision}
            isDesktopPdfiumActive={isDesktopPdfiumActive}
            pageDimensions={pageDimensions}
            ocrBlocksByPage={ocrBlocksByPage}
            mainCurrentPage={currentPage}
            numPages={Math.max(1, numPages)}
            mainZoomScale={scale}
            inspectZoomSettings={inspectZoomSettings}
            onUpdateInspectZoomSettings={handleUpdateInspectZoomSettings}
            viewportRef={viewportRef}
            tabStripContainerRef={tabStripContainerRef}
            onLoadingPageChange={setRevDateLoadingPage}
            onMergePageOcrBlocks={handleMergeRevDateOcrBlocks}
          />
        )}

      {linkPreviewState &&
        activeDocTabId === linkPreviewState.tabId &&
        hasActiveDoc &&
        docTabs.length > 0 && (
          <LinkPreviewModal
            open={true}
            tabId={linkPreviewState.tabId}
            docKey={linkPreviewState.tabId}
            docRevision={pdfDocRevision}
            numPages={Math.max(1, numPages)}
            pageDimensions={pageDimensions}
            targetPage={linkPreviewState.targetPage}
            targetYNorm={linkPreviewState.targetYNorm}
            sheetLabel={
              linkPreviewState.sheetLabel ??
              getCachedBlueprintSheetMeta(linkPreviewState.tabId, pdfDocRevision)?.get(
                linkPreviewState.targetPage
              )?.sheetNumber ??
              null
            }
            launchNonce={linkPreviewState.launchNonce}
            viewMode={viewMode}
            inspectZoomSettings={inspectZoomSettings}
            viewportRef={viewportRef}
            tabStripContainerRef={tabStripContainerRef}
            onChangePage={(nextPage) => {
              const clamped = Math.max(
                1,
                Math.min(Math.max(1, numPagesRef.current || numPages), nextPage)
              );
              const nextSheet =
                getCachedBlueprintSheetMeta(linkPreviewState.tabId, pdfDocRevisionRef.current)?.get(
                  clamped
                )?.sheetNumber ?? null;
              setLinkPreviewState((prev) =>
                prev
                  ? {
                      ...prev,
                      targetPage: clamped,
                      targetYNorm: undefined,
                      sheetLabel: nextSheet,
                    }
                  : null
              );
            }}
            onJumpToPage={(pageNum, yNorm) => {
              jumpToPage(pageNum, {
                historyLabel: 'Link Jump',
                targetYNorm: yNorm,
              });
            }}
            onOpenExternalUri={handleOpenExternalUri}
            onClose={() => setLinkPreviewState(null)}
          />
        )}

      {pageQueueModeActive && hasActiveDoc && docTabs.length > 0 && (
        <PageQueueWidget
          key={`page-queue-${activeDocTabId || 'no-tab'}`}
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
              key={`form-field-props-${activeDocTabId || 'no-tab'}-${targetAnnot.id}`}
              annotation={targetAnnot}
              allAnnotations={annotations}
              pageDimensionsPt={pageDimensions[targetAnnot.pageNumber] || { width: 612, height: 792 }}
              numPages={numPages}
              calculationOrder={activeTabForTabOrder?.calculationOrder}
              onChangeCalculationOrder={handleChangeCalculationOrder}
              onSave={(patch) => handleFormFieldUpdate(targetAnnot.id, patch)}
              onClose={() => setFormFieldPropsAnnotId(null)}
            />
          );
        })()}

      {applyToAllFormTextSourceId && (
        <div
          className="fixed inset-0 flex items-center justify-center bg-slate-900/50 backdrop-blur-[1px] p-4"
          style={{ zIndex: OVERLAY_TIER_Z.TOAST - 10 }}
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              setApplyToAllFormTextSourceId(null);
            }
          }}
        >
          <div
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white shadow-2xl overflow-hidden"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2.5 px-5 py-3.5 bg-amber-50 border-b border-amber-200/80">
              <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
              <h3 className="text-sm font-semibold text-slate-900">
                Apply Text Formatting to All Form Fields?
              </h3>
            </div>
            <div className="px-5 py-4 space-y-2.5 text-xs text-slate-700 leading-relaxed">
              <p>
                The original maker of this form did not intend for this; use with caution. Are you
                sure you want to change all the fields on this form?
              </p>
            </div>
            <div className="flex items-center justify-end gap-2 px-5 py-3 bg-slate-50 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setApplyToAllFormTextSourceId(null)}
                className="px-3.5 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-100 text-xs font-medium text-slate-700 transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmApplyFormTextFormattingToAll}
                className="px-3.5 py-1.5 rounded-md bg-amber-600 hover:bg-amber-700 text-xs font-semibold text-white shadow-xs transition-colors cursor-pointer"
              >
                Apply to All Fields
              </button>
            </div>
          </div>
        </div>
      )}

      {showFixFormModal && (
        <FixFormModal
          open={showFixFormModal}
          numPages={Math.max(1, numPages)}
          currentPage={currentPage}
          fixFormState={activeFixFormState}
          isRunning={fixFormRunning}
          onRun={handleRunFixForm}
          onRestore={handleRestoreFixForm}
          onClose={() => {
            if (!fixFormRunning) setShowFixFormModal(false);
          }}
        />
      )}

      {formModeEmailWarningOpen && (
        <div
          className="fixed inset-0 flex items-center justify-center bg-slate-900/50 backdrop-blur-[1px] p-4"
          style={{ zIndex: OVERLAY_TIER_Z.TOAST - 10 }}
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              setFormModeEmailWarningOpen(false);
            }
          }}
        >
          <div
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white shadow-2xl overflow-hidden"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2.5 px-5 py-3.5 bg-amber-50 border-b border-amber-200/80">
              <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
              <h3 className="text-sm font-semibold text-slate-900">
                Form Fields Will Be Flattened for Email
              </h3>
            </div>
            <div className="px-5 py-4 space-y-2.5 text-xs text-slate-700 leading-relaxed">
              <p>
                PDFs prepared in <strong>Email &amp; Compress</strong> are always flattened so the
                recipient sees your exact layout and text without editable form boxes.
              </p>
              <p className="rounded-lg bg-indigo-50/80 border border-indigo-200/80 px-3 py-2 text-indigo-950">
                Need recipients to fill out this form themselves? Cancel and use{' '}
                <strong>Save Form for Others</strong> on the <strong>Form Fields</strong> tab to
                save an interactive, fillable PDF.
              </p>
            </div>
            <div className="flex items-center justify-end gap-2 px-5 py-3 bg-slate-50 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setFormModeEmailWarningOpen(false)}
                className="px-3.5 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-100 text-xs font-medium text-slate-700 transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  setFormModeEmailWarningOpen(false);
                  void handleOpenEmailModal();
                }}
                className="px-3.5 py-1.5 rounded-md bg-indigo-600 hover:bg-indigo-700 text-xs font-semibold text-white shadow-xs transition-colors cursor-pointer"
              >
                I Understand, Continue
              </button>
            </div>
          </div>
        </div>
      )}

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
      {selectAllPillState && (
        <SelectAllScopePill
          scope={selectAllPillState.scope}
          activeStage={selectAllPillState.activeStage}
          selectedCount={selectedAnnotationIds.length}
          zIndex={OVERLAY_TIER_Z.TOAST - 5}
          onExpand={(nextStage, nextIds) => {
            window.getSelection()?.removeAllRanges();
            handleSelectAnnotations(nextIds);
            setSelectAllPillState((prev) =>
              prev
                ? {
                    ...prev,
                    activeStage: nextStage,
                    expectedIds: nextIds,
                  }
                : null
            );
          }}
          onDismiss={() => setSelectAllPillState(null)}
        />
      )}
      {activeDocTabId &&
        Boolean(pageSetupOpenByTab[activeDocTabId]) &&
        hasActiveDoc &&
        (() => {
          const activeDim = pageDimensions[currentPage] || {
            pageNumber: currentPage,
            width: 612,
            height: 792,
            rotation: 0,
          };
          return (
            <BlankPageSetupPanel
              open={true}
              tabId={activeDocTabId}
              currentPage={currentPage}
              numPages={Math.max(1, numPages)}
              pageWidthPt={activeDim.width}
              pageHeightPt={activeDim.height}
              isBusy={isBusy}
              onResizePage={(pageNum, widthPt, heightPt) =>
                handleResizePage(pageNum, widthPt, heightPt)
              }
              onAddPage={async (widthPt, heightPt) => {
                const insertedPage = await handleInsertBlank('after', { widthPt, heightPt });
                if (insertedPage !== null) {
                  jumpToPage(insertedPage, {
                    totalPagesOverride: Math.max(numPages + 1, insertedPage),
                    historyLabel: `Page ${insertedPage}`,
                  });
                }
              }}
              onClose={() => {
                setPageSetupOpenByTab((prev) => ({ ...prev, [activeDocTabId]: false }));
              }}
            />
          );
        })()}
      <UiSnapSeamOverlay />
      <FlatPdfEditNoticeModal
        modal={flatEditModal}
        onClose={() => setFlatEditModal(null)}
        onOpenFixScan={
          !activeIsReadOnly
            ? () => {
                setFixScanModalOpen(true);
              }
            : undefined
        }
        onOpenFontReplacementForVariant={(payload) => {
          setFlatEditMissingGlyphRequest({
            pageNumber: payload.pageNumber,
            line: payload.line,
            newText: payload.line.text,
            mode: 'missing-font-variant',
            requestedVariantLabel: payload.requestedVariant,
            pendingStylePatch: {
              bold: payload.desiredBold ?? null,
              italic: payload.desiredItalic ?? null,
            },
          });
        }}
        onLoadCustomFontForVariant={(payload) => {
          void handleLoadFlatEditFontFile().then((loaded) => {
            if (loaded) {
              void handleApplyFlatTextStyle({
                fontId: loaded.id,
                bold: payload.desiredBold ?? null,
                italic: payload.desiredItalic ?? null,
              });
            }
          });
        }}
      />
      <MissingGlyphFontModal
        request={flatEditMissingGlyphRequest}
        docKey={activeDocTabId}
        systemFonts={flatEditSystemFonts}
        onEnsureSystemFonts={ensureFlatEditSystemFonts}
        onLoadCustomFontFile={handleLoadFlatEditFontFile}
        onCommitMutation={commitFlatEditMutation}
        onSharedFormError={() =>
          setFlatEditModal({ kind: 'shared-form', objectLabel: 'text line' })
        }
        onClose={() => setFlatEditMissingGlyphRequest(null)}
      />
      <JoinParagraphMixedStyleModal
        open={flatEditMixedStyleConfirmOpen}
        pageNumber={flatEditSelection?.pageNumber ?? currentPage}
        selectedLines={
          flatEditSelection
            ? flatEditSelection.objects
                .filter((o): o is Extract<FlatEditableItem, { kind: 'text' }> => o.kind === 'text')
                .map((o) => o.line)
            : []
        }
        onConfirmJoinNative={() => {
          if (!flatEditSelection) return;
          const lines = flatEditSelection.objects
            .filter((o): o is Extract<FlatEditableItem, { kind: 'text' }> => o.kind === 'text')
            .map((o) => o.line);
          startFlatInlineParagraphSession(flatEditSelection.pageNumber, lines);
        }}
        onConvertToRichTextbox={async (pageNumber, lines) => {
          await handleConvertFlatLinesToAnnotation('textbox', pageNumber, lines);
        }}
        onClose={() => setFlatEditMixedStyleConfirmOpen(false)}
      />
      <CommandPaletteModal
        open={commandPaletteOpen}
        items={commandPaletteItems}
        initialQuery={commandPaletteInitialQuery}
        recentCommandIds={recentCommandIds}
        hasActiveDoc={Boolean(pdfBytes || numPages > 0)}
        onExecuteCommand={handleExecuteCommand}
        onSearchInPdf={handleCrossLinkSearchInPdf}
        onClose={() => setCommandPaletteOpen(false)}
      />
      {nativeDialogOverlay &&
        createPortal(
          <div
            role="status"
            aria-live="polite"
            className="fixed inset-0 z-[9999] bg-slate-900/35 backdrop-blur-[2px] flex items-center justify-center select-none"
          >
            <div className="w-full max-w-sm mx-4 rounded-xl border border-slate-200/90 bg-white/95 shadow-2xl px-6 py-5 text-center">
              {nativeDialogOverlay.phase === 'writing' ? (
                <>
                  <Loader2 className="w-5 h-5 text-indigo-600 animate-spin mx-auto mb-2.5" />
                  <div className="text-sm font-semibold text-slate-900">Finishing save…</div>
                  <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                    Writing your PDF to disk.
                  </p>
                </>
              ) : (
                <>
                  <div className="text-sm font-semibold text-slate-900">
                    {nativeDialogOverlay.kind === 'save-as'
                      ? 'Save As window is open'
                      : nativeDialogOverlay.kind === 'open'
                      ? 'Open File window is open'
                      : 'Select Folder window is open'}
                  </div>
                  <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                    {nativeDialogOverlay.kind === 'save-as'
                      ? 'Choose where to save your PDF, or close the Save As window to return to HezPDF.'
                      : nativeDialogOverlay.kind === 'open'
                      ? 'Select a PDF to open, or close the Open window to return to HezPDF.'
                      : 'Choose a folder, or close the folder dialog to return to HezPDF.'}
                  </p>
                </>
              )}
            </div>
          </div>,
          document.body
        )}
      </div>
    </OverlayStackProvider>
  );
}
