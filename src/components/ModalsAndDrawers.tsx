import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  X,
  ArrowRight,
  RotateCw,
  RotateCcw,
  RefreshCw,
  FilePlus2,
  Trash2,
  FileOutput,
  Upload,
  Check,
  Copy,
  Download,
  Highlighter,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  ChevronsUp,
  ChevronsDown,
  ChevronUp,
  ChevronDown,
  Layers,
  Search,
  PenTool,
  Eraser,
  Eye,
  EyeOff,
  SlidersHorizontal,
  Bug,
  GripHorizontal,
  GripVertical,
  Crosshair,
  Pin,
  PinOff,
  AlertTriangle,
  Power,
  Lock,
  Calendar,
  ArrowUpDown,
  Plus,
  FileJson,
  ScanText,
  Loader2,
  FolderKanban,
  FileText,
  ExternalLink,
  Printer,
  Settings,
  Stamp,
  Gauge,
  Activity,
  FolderOutput,
  Minus,
  Minimize2,
  Paperclip,
  Cpu,
  HardDrive,
  Battery,
  Plug,
  Timer,
  ZoomIn,
  ZoomOut,
  Link2,
} from 'lucide-react';
import {
  AnnotationStyle,
  ClipboardPayload,
  DebugHighlightSelection,
  DeskewBatchSummary,
  DeskewJobState,
  DeskewRunDiagnostics,
  DistanceScale,
  ExportDiagnosticReport,
  ExportSanitizationSummary,
  FormBorderStyle,
  FormButtonActionType,
  FormCalculationRule,
  FormCheckMarkStyle,
  FormChoiceOption,
  FormFieldConfig,
  FormFormatRule,
  FormRawAaScripts,
  FormValidationRule,
  GeneralAppSettings,
  ImportedPageGroup,
  LineCapListConfig,
  LineCapStyle,
  MeasureSettings,
  MemoryBreakdownSnapshot,
  LineStyle,
  OcrJobState,
  OcrModelAssetStatus,
  OcrPageState,
  OcrResultBlock,
  OcrRunDiagnostics,
  OcrSpeedMode,
  PageDebugSnapshot,
  PageQueue,
  PageSnapTargets,
  PdfAnnotation,
  PerformanceDiagnosticsSnapshot,
  PredefinedStamp,
  SavedTextDateConfig,
  SavedTextDateFormat,
  SavedTextEntry,
  ScanColorMode,
  SearchMatch,
  SnapOffsetSettings,
  SnapProximitySettings,
  TextAlignment,
  TextVerticalAlign,
  ToolId,
  ToolLineCapListMap,
  ToolSnapSettingsMap,
  VectorLineSnapTarget,
} from '../types/pdf';
import {
  getDesktopBridge,
  type DesktopHardwareInfo,
  type DesktopRenderEngineStatus,
} from '../utils/desktopBridge';
import { ensurePdfJsDoc } from '../utils/pdfJsLazyLoader';
import { getOcrGeometryEngine } from '../utils/ocrEngine';
import { getOcrModelConfig, inspectOcrAssetCache } from '../utils/ocrModelConfig';
import { buildNormalizedOcrTextLayout } from '../utils/ocrTextLayout';
import { formatPageGroupRanges } from '../utils/pageGroups';
import { computeScaledDistanceLabel, parsePageRange } from '../utils/pdfOperations';
import { InlineEditableNumber } from './InlineEditableNumber';
import {
  SETTINGS_SEARCH_CATALOG,
  searchCommands,
  type CommandItem,
  type SettingsTabId,
} from '../utils/commandSearch';
import {
  type CompressPdfResult,
  type PdfAttachmentInspection,
  type PdfCompressionLevel,
  type PdfCompressionProgress,
  compressPdfDocument,
  inspectPdfAttachments,
} from '../utils/pdfCompression';
import {
  DEFAULT_SNAP_OFFSET_SETTINGS,
  DEFAULT_SNAP_PROXIMITY,
  MAX_LINE_SNAP_PAPER_PT,
  MAX_TEXT_EDGE_SNAP_PAPER_PT,
  MAX_TEXT_LINE_SNAP_PAPER_PT,
  SIGNATURE_REF_TEXT_HEIGHT_PT,
  extractPageDebugData,
  getFontDescentPt,
  resolveEffectiveSnapThresholdPt,
  resolveTypewriterTabIndentPt,
  solveSmartStampSnap,
  solveSmartTypewriterSnap,
} from '../utils/snapEngine';
import {
  DEFAULT_GENERAL_APP_SETTINGS,
  resolveOutputPdfFilename,
} from '../utils/settingsPersistence';
import {
  DEFAULT_UI_SNAP_SETTINGS,
  loadUiSnapSettings,
  saveUiSnapSettings,
  subscribeUiSnapSettings,
  type UiSnapSettings,
} from '../utils/uiSnapRegistry';
import { spotlightUiTarget } from '../utils/uiSpotlight';
import {
  AppUpdateState,
  checkAndStageUpdateSilently,
  getAppUpdateState,
  installStagedUpdateNow,
  isTauriRuntime,
  refreshCurrentAppVersion,
  resetTransientAppUpdateStatus,
  subscribeAppUpdateState,
} from '../utils/appUpdater';
import {
  buildFormFieldFlagPatch,
  getCategorizedFlagsForTypes,
  getFormFieldFlagChecked,
} from '../utils/formFieldFlags';
import {
  computeBoxHeightPtForAutoMaxFont,
  computeFormFieldFontSizePt,
  deriveAutoMaxFontSizePt,
  getEffectiveFieldBorderWidthPt,
  resizeSingleLineBoxAroundBaselinePt,
} from '../utils/formFieldFit';
import { FormFormatCalcControls } from './FormFormatCalcControls';
import {
  BLUEPRINT_CACHE_OTHER_KEY,
  DEFAULT_BLUEPRINT_CACHE_SORT_ORDER,
  getCachedBlueprintSheetMeta,
  getDisciplineTradeName,
} from '../utils/blueprintSheetIndex';
import { createDefaultLineCapListConfig, getLineCapListConfigForTool } from '../utils/lineCaps';
import {
  LINE_CAP_OPTIONS,
  STANDARD_PDF_FONT_COURIER,
  STANDARD_PDF_FONT_HELVETICA,
  STANDARD_PDF_FONT_TIMES,
  isFormFieldType,
  normalizeToStandardPdfFontFamily,
  resolveAnnotationCssFontFamily,
  toExcelSafeMappingName,
} from '../utils/styleCapabilities';
import {
  SAVED_TEXT_DATE_FORMAT_OPTIONS,
  exportSavedTextJson,
  formatSavedTextDate,
  getAddressUnits,
  getEffectiveDateConfig,
  getSavedTextDateBadge,
  getSavedTextDateRuleSummary,
  parseAndValidateSavedTextImport,
  resolveHoveredTokenRange,
  resolveSavedTextDateObject,
  resolveSavedTextEntryValue,
  sanitizeDateConfig,
  splitSavedTextTokens,
  stripEdgeCommas,
  toIsoDateInputValue,
} from '../utils/savedText';
import { MsPaintColorPicker } from './MsPaintColorPicker';
import { BASE_TIER_Z, OVERLAY_TIER_Z, OverlayPortal } from '../utils/uiStacking';
import {
  BOTTOM_VIEWPORT_MARGIN_PX,
  computeTopCenterModalPosition,
  getViewportAndRibbonBounds,
  registerUiSnapTarget,
} from '../utils/uiSnapRegistry';
import { useUiPanelSnap } from '../hooks/useUiPanelSnap';
import { useDraggableModalWindow } from '../hooks/useDraggableModalWindow';
import { ModalResizeHandles, useModalResize } from '../hooks/useModalResize';
import { UiSnapTouchSeams } from './UiSnapSeamOverlay';

interface ModalShellProps {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  maxWidth?: string;
  overlayId?: string;
}

function resolveModalShellDimensions(maxWidth: string): {
  widthClass: string;
  defaultWidth: number;
} {
  switch (maxWidth) {
    case 'max-w-sm':
      return { widthClass: 'w-[min(384px,calc(100vw-24px))]', defaultWidth: 384 };
    case 'max-w-md':
      return { widthClass: 'w-[min(448px,calc(100vw-24px))]', defaultWidth: 448 };
    case 'max-w-lg':
      return { widthClass: 'w-[min(512px,calc(100vw-24px))]', defaultWidth: 512 };
    case 'max-w-xl':
      return { widthClass: 'w-[min(576px,calc(100vw-24px))]', defaultWidth: 576 };
    case 'max-w-2xl':
      return { widthClass: 'w-[min(672px,calc(100vw-24px))]', defaultWidth: 672 };
    case 'max-w-3xl':
      return { widthClass: 'w-[min(768px,calc(100vw-24px))]', defaultWidth: 768 };
    case 'max-w-4xl':
      return { widthClass: 'w-[min(896px,calc(100vw-24px))]', defaultWidth: 896 };
    default:
      return { widthClass: `w-[calc(100vw-24px)] ${maxWidth}`, defaultWidth: 480 };
  }
}

const ModalShell: React.FC<ModalShellProps> = ({
  title,
  onClose,
  children,
  maxWidth = 'max-w-md',
  overlayId,
}) => {
  const reactId = useId();
  const snapId = overlayId || `modal-shell-${reactId}`;
  const { defaultWidth } = resolveModalShellDimensions(maxWidth);
  const isTopmostRef = useRef(true);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const {
    panelRef,
    touchingEdges,
    handleHeaderPointerDown,
    handleResizePointerDown,
    resetSize,
    panelPositionStyle,
  } = useDraggableModalWindow({
    id: snapId,
    open: true,
    defaultSize: { width: defaultWidth, height: 340 },
    persistAnchor: false,
  });

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const activeInside = Boolean(
        panelRef.current &&
          document.activeElement &&
          panelRef.current.contains(document.activeElement)
      );
      if (!isTopmostRef.current && !activeInside) return;
      e.preventDefault();
      e.stopPropagation();
      onCloseRef.current();
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [panelRef]);

  return (
    <OverlayPortal id={overlayId}>
      {({ zIndex, bringToFront, isTopmost }) => {
        isTopmostRef.current = isTopmost;
        return (
          <div
            ref={panelRef}
            role="dialog"
            aria-modal="false"
            data-overlay-floating="true"
            onPointerDownCapture={bringToFront}
            style={{ ...panelPositionStyle, zIndex }}
            className="fixed pointer-events-auto bg-white rounded-lg border border-slate-200/90 shadow-2xl ring-1 ring-slate-900/15 overflow-hidden flex flex-col"
          >
            <div
              onPointerDown={handleHeaderPointerDown}
              className="shrink-0 flex items-center justify-between px-4 py-3 border-b border-slate-200 bg-slate-50 cursor-grab active:cursor-grabbing select-none"
            >
              <div className="flex items-center gap-2 min-w-0">
                <GripHorizontal className="w-4 h-4 text-slate-400 shrink-0" />
                <h3 className="text-sm font-semibold text-slate-900 truncate">{title}</h3>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label={`Close ${title}`}
                className="p-1 text-slate-500 hover:text-slate-900 rounded hover:bg-slate-200/70 transition-colors shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 p-4 min-h-0 overflow-y-auto">{children}</div>
            <UiSnapTouchSeams touchingEdges={touchingEdges} />
            <ModalResizeHandles
              onResizePointerDown={handleResizePointerDown}
              onDoubleClickReset={resetSize}
              label={`Resize ${title}`}
            />
          </div>
        );
      }}
    </OverlayPortal>
  );
};

// =========================================================================
// 1. ROTATE PAGES MODAL
// =========================================================================
export const RotatePagesModal: React.FC<{
  currentPage: number;
  numPages: number;
  onClose: () => void;
  onApply: (angle: number, scope: 'current' | 'all' | 'custom', customRange: string) => void;
}> = ({ currentPage, numPages, onClose, onApply }) => {
  const [angle, setAngle] = useState<number>(180);
  const [scope, setScope] = useState<'current' | 'all' | 'custom'>('current');
  const [customRange, setCustomRange] = useState<string>(`${currentPage}`);
  const customRangeEditedRef = useRef<boolean>(false);

  useEffect(() => {
    if (!customRangeEditedRef.current) {
      setCustomRange(`${Math.min(Math.max(1, currentPage), Math.max(1, numPages))}`);
    }
  }, [currentPage, numPages]);

  return (
    <ModalShell title="Rotate Pages" onClose={onClose} overlayId="rotate-pages-modal">
      <div className="space-y-4">
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1.5">
            Rotation Direction
          </label>
          <div className="grid grid-cols-3 gap-2">
            {[
              { val: -90, label: '90° Left', icon: <RotateCcw className="w-4 h-4" /> },
              { val: 90, label: '90° Right', icon: <RotateCw className="w-4 h-4" /> },
              { val: 180, label: '180° Flip', icon: <RefreshCw className="w-4 h-4" /> },
            ].map((opt) => (
              <button
                key={opt.val}
                type="button"
                onClick={() => setAngle(opt.val)}
                className={`flex flex-col items-center gap-1 py-2.5 px-2 rounded-md border text-xs font-medium transition-colors ${
                  angle === opt.val
                    ? 'bg-blue-50 border-blue-500 text-blue-700'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                }`}
              >
                {opt.icon}
                <span>{opt.label}</span>
              </button>
            ))}
          </div>
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1.5">
            Page Range (Total: {numPages})
          </label>
          <div className="space-y-2 text-xs text-slate-700">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="radio"
                checked={scope === 'current'}
                onChange={() => setScope('current')}
                className="accent-blue-600"
              />
              <span>Current page (Page {currentPage})</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="radio"
                checked={scope === 'all'}
                onChange={() => setScope('all')}
                className="accent-blue-600"
              />
              <span>All pages (1–{numPages})</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="radio"
                checked={scope === 'custom'}
                onChange={() => setScope('custom')}
                className="accent-blue-600"
              />
              <span>Custom range:</span>
              <input
                type="text"
                value={customRange}
                onFocus={() => setScope('custom')}
                onChange={(e) => {
                  customRangeEditedRef.current = true;
                  setCustomRange(e.target.value);
                }}
                placeholder="e.g. 1, 2-3"
                className="flex-1 px-2 py-1 border border-slate-300 rounded font-mono text-xs focus:outline-none focus:border-blue-500"
              />
            </label>
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md whitespace-nowrap"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => onApply(angle, scope, customRange)}
            className="px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md whitespace-nowrap"
          >
            Apply Rotation
          </button>
        </div>
      </div>
    </ModalShell>
  );
};

// =========================================================================
// 2. PAGE OPERATIONS MODAL (Insert / Delete / Extract)
// =========================================================================
export const PageActionModal: React.FC<{
  mode: 'insert' | 'delete' | 'extract';
  currentPage: number;
  numPages: number;
  canOverwriteOriginal?: boolean;
  sourceFileName?: string;
  onClose: () => void;
  onInsertBlank: (position: 'before' | 'after') => void;
  onMergePdf: (file: File, position: 'before' | 'after') => void;
  onStartInsertionMode?: () => void;
  onDeletePages: (range: string) => void | Promise<void>;
  onExtractPages: (range: string, destination: 'new-tab' | 'export' | 'overwrite') => void | Promise<void>;
  onExtractPerPage?: (rangeStr: string) => void;
}> = ({
  mode,
  currentPage,
  numPages,
  canOverwriteOriginal = false,
  sourceFileName,
  onClose,
  onInsertBlank,
  onMergePdf,
  onStartInsertionMode,
  onDeletePages,
  onExtractPages,
  onExtractPerPage,
}) => {
  const [position, setPosition] = useState<'before' | 'after'>('after');
  const [range, setRange] = useState<string>(`${currentPage}`);
  const [activeAction, setActiveAction] = useState<'delete' | 'new-tab' | 'export' | 'overwrite' | null>(null);
  const rangeEditedRef = useRef<boolean>(false);
  const justFocusedRef = useRef<boolean>(false);
  const mountedRef = useRef<boolean>(true);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const isProcessing = activeAction !== null;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!rangeEditedRef.current) {
      setRange(`${Math.min(Math.max(1, currentPage), Math.max(1, numPages))}`);
    }
  }, [currentPage, numPages]);

  const handleConfirmDelete = async () => {
    if (isProcessing) return;
    setActiveAction('delete');
    try {
      await onDeletePages(range);
    } finally {
      if (mountedRef.current) {
        setActiveAction(null);
      }
    }
  };

  const handleConfirmExtract = async (destination: 'new-tab' | 'export' | 'overwrite') => {
    if (isProcessing) return;
    setActiveAction(destination);
    try {
      await onExtractPages(range, destination);
    } finally {
      if (mountedRef.current) {
        setActiveAction(null);
      }
    }
  };

  const parsedExtractPages = useMemo(
    () => (mode === 'extract' ? parsePageRange(range, numPages) : []),
    [mode, range, numPages]
  );
  const showOverwriteOriginal =
    mode === 'extract' &&
    Boolean(canOverwriteOriginal) &&
    parsedExtractPages.length >= 1 &&
    parsedExtractPages.length < numPages;

  const titles = {
    insert: 'Insert Pages',
    delete: 'Delete Pages',
    extract: 'Extract Pages',
  };

  return (
    <ModalShell
      title={titles[mode]}
      onClose={() => {
        if (!isProcessing) onClose();
      }}
      overlayId={`page-action-modal-${mode}`}
    >
      {mode === 'insert' && (
        <div className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              Insertion Point (Relative to Page {currentPage})
            </label>
            <div className="grid grid-cols-2 gap-2">
              {(['before', 'after'] as const).map((pos) => (
                <button
                  key={pos}
                  type="button"
                  onClick={() => setPosition(pos)}
                  className={`py-2 px-3 rounded-md border text-xs font-medium capitalize ${
                    position === pos
                      ? 'bg-blue-50 border-blue-500 text-blue-700'
                      : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {pos} Page {currentPage}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => onInsertBlank(position)}
              className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold"
            >
              <FilePlus2 className="w-4 h-4" />
              <span>Insert Blank Page</span>
            </button>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold"
            >
              <Upload className="w-4 h-4" />
              <span>From PDF File...</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/pdf"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onMergePdf(file, position);
              }}
            />
          </div>

          {onStartInsertionMode && (
            <div className="pt-3 border-t border-slate-200 space-y-2">
              <div className="p-3 rounded-lg bg-blue-50/80 border border-blue-200 space-y-2.5">
                <p className="text-[11px] text-slate-700 leading-relaxed">
                  <strong className="text-slate-900">Quick Batch Append:</strong> Activate Insertion
                  Mode to drag and drop PDF files directly onto the viewport to insert their pages
                  at the end of this document.
                </p>
                <button
                  type="button"
                  onClick={onStartInsertionMode}
                  className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-sm transition-colors"
                >
                  <FilePlus2 className="w-4 h-4" />
                  <span>Start Insertion Mode</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {(mode === 'delete' || mode === 'extract') && (
        <div className="space-y-4">
          <p className="text-xs text-slate-600 leading-relaxed">
            {mode === 'delete'
              ? `Specify which pages to remove from the ${numPages}-page document. At least 1 page must remain.`
              : `Specify which pages to extract from the ${numPages}-page document. All annotations and formatting on those pages are preserved.`}
          </p>
          <div className="space-y-2">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Page Range (e.g. 1 or 1-2, 3)
              </label>
              <input
                type="text"
                value={range}
                disabled={isProcessing}
                onFocus={(e) => {
                  justFocusedRef.current = true;
                  e.currentTarget.select();
                }}
                onMouseUp={(e) => {
                  if (justFocusedRef.current) {
                    e.preventDefault();
                    justFocusedRef.current = false;
                  }
                }}
                onBlur={() => {
                  justFocusedRef.current = false;
                }}
                onKeyDown={() => {
                  justFocusedRef.current = false;
                }}
                onChange={(e) => {
                  rangeEditedRef.current = true;
                  setRange(e.target.value);
                }}
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md focus:outline-none focus:border-blue-500 disabled:bg-slate-100 disabled:text-slate-500 disabled:cursor-not-allowed"
              />
            </div>
            <div className="flex items-center justify-between px-2.5 py-1.5 rounded-md bg-slate-100 border border-slate-200">
              <span className="text-xs font-semibold text-slate-900 tabular-nums">
                Current page: {currentPage} of {numPages}
              </span>
            </div>
          </div>

          {mode === 'delete' ? (
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={isProcessing}
                onClick={onClose}
                className="px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isProcessing}
                onClick={() => void handleConfirmDelete()}
                className="flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-white rounded-md bg-red-600 hover:bg-red-700 disabled:opacity-75 disabled:cursor-not-allowed"
              >
                {activeAction === 'delete' ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                    <span>Deleting...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete Pages</span>
                  </>
                )}
              </button>
            </div>
          ) : (
            <div className="space-y-2.5 pt-2 border-t border-slate-100">
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={() => void handleConfirmExtract('new-tab')}
                  className="flex items-center justify-center gap-1.5 py-2 px-3 text-xs font-semibold text-white rounded-md bg-blue-600 hover:bg-blue-700 shadow-sm transition-colors disabled:opacity-75 disabled:cursor-not-allowed"
                >
                  {activeAction === 'new-tab' ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                      <span>Extracting...</span>
                    </>
                  ) : (
                    <>
                      <FilePlus2 className="w-3.5 h-3.5 shrink-0" />
                      <span>Extract to New Tab</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={() => void handleConfirmExtract('export')}
                  className="flex items-center justify-center gap-1.5 py-2 px-3 text-xs font-semibold text-white rounded-md bg-blue-600 hover:bg-blue-700 shadow-sm transition-colors disabled:opacity-75 disabled:cursor-not-allowed"
                >
                  {activeAction === 'export' ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                      <span>Extracting...</span>
                    </>
                  ) : (
                    <>
                      <FileOutput className="w-3.5 h-3.5 shrink-0" />
                      <span>Export Pages</span>
                    </>
                  )}
                </button>
              </div>
              {onExtractPerPage && (
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={() => onExtractPerPage(range)}
                  className="w-full flex items-center justify-center gap-1.5 py-2 px-3 text-xs font-semibold text-slate-800 rounded-md border border-slate-300 bg-white hover:border-blue-400 hover:text-blue-700 hover:bg-blue-50/50 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <FolderOutput className="w-3.5 h-3.5 shrink-0" />
                  <span>Split / Batch Export...</span>
                </button>
              )}
              {showOverwriteOriginal && (
                <div className="pt-1.5 border-t border-slate-100 space-y-1">
                  <button
                    type="button"
                    disabled={isProcessing}
                    onClick={() => void handleConfirmExtract('overwrite')}
                    className="w-full flex items-center justify-center gap-1.5 py-1.5 px-3 text-xs font-semibold text-amber-900 rounded-md border border-amber-300 bg-amber-50/80 hover:bg-amber-100 hover:border-amber-400 transition-colors cursor-pointer disabled:opacity-75 disabled:cursor-not-allowed"
                  >
                    {activeAction === 'overwrite' ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 text-amber-700 animate-spin shrink-0" />
                        <span>Extracting...</span>
                      </>
                    ) : (
                      <>
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                        <span>Overwrite Original File</span>
                      </>
                    )}
                  </button>
                  <p className="text-[11px] text-amber-800/90 text-center leading-snug px-1">
                    Replaces {sourceFileName || 'original file'} on disk — unextracted pages will be
                    removed
                  </p>
                </div>
              )}
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={onClose}
                  className="px-3 py-1 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-md disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </ModalShell>
  );
};

// =========================================================================
// 3. FILL & SIGN MODAL (Draw / Type Signature + Predefined Stamps)
// =========================================================================
export const FillSignModal: React.FC<{
  stamps: PredefinedStamp[];
  onClose: () => void;
  onSaveAndSelectStamp: (stamp: PredefinedStamp) => void;
}> = ({ stamps, onClose, onSaveAndSelectStamp }) => {
  const [tab, setTab] = useState<'draw' | 'type' | 'stamps'>('draw');
  const [typedName, setTypedName] = useState('Alex Mercer');
  const [penColor, setPenColor] = useState('#0F172A');
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);

  const clearPad = () => {
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    ctx?.clearRect(0, 0, c.width, c.height);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const rect = c.getBoundingClientRect();
    drawingRef.current = true;
    ctx.strokeStyle = penColor;
    ctx.lineWidth = 2.6;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(e.clientX - rect.left, e.clientY - rect.top);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return;
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const rect = c.getBoundingClientRect();
    ctx.lineTo(e.clientX - rect.left, e.clientY - rect.top);
    ctx.stroke();
  };

  const handlePointerUp = () => {
    drawingRef.current = false;
  };

  const applyDrawnSignature = () => {
    const c = canvasRef.current;
    if (!c) return;
    const dataUrl = c.toDataURL('image/png');
    onSaveAndSelectStamp({
      id: `sig-${Date.now()}`,
      label: 'Custom Signature',
      kind: 'signature-image',
      imageDataUrl: dataUrl,
    });
  };

  const applyTypedSignature = () => {
    const off = document.createElement('canvas');
    off.width = 420;
    off.height = 120;
    const ctx = off.getContext('2d');
    if (ctx) {
      ctx.fillStyle = penColor;
      ctx.font = 'italic 44px Georgia, "Times New Roman", serif';
      ctx.textBaseline = 'middle';
      ctx.fillText(typedName.trim() || 'Signature', 18, 62);
    }
    onSaveAndSelectStamp({
      id: `sig-type-${Date.now()}`,
      label: typedName.trim() || 'Signature',
      kind: 'signature-image',
      imageDataUrl: off.toDataURL('image/png'),
    });
  };

  return (
    <ModalShell title="Fill & Sign — Signatures & Predefined Stamps" onClose={onClose} maxWidth="max-w-lg">
      <div className="space-y-4">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md">
          {[
            { id: 'draw', label: 'Draw Signature' },
            { id: 'type', label: 'Type Signature' },
            { id: 'stamps', label: 'Predefined Stamps' },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id as 'draw' | 'type' | 'stamps')}
              className={`flex-1 py-1.5 text-xs font-medium rounded transition-colors ${
                tab === t.id
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {tab === 'draw' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between text-xs">
              <div className="flex items-center gap-2">
                <span className="text-slate-500">Ink:</span>
                {['#0F172A', '#1D4ED8', '#DC2626'].map((col) => (
                  <button
                    key={col}
                    type="button"
                    onClick={() => setPenColor(col)}
                    className={`w-5 h-5 rounded-full border ${
                      penColor === col ? 'ring-2 ring-blue-500 ring-offset-1' : 'border-slate-300'
                    }`}
                    style={{ backgroundColor: col }}
                  />
                ))}
              </div>
              <button
                type="button"
                onClick={clearPad}
                className="flex items-center gap-1 text-slate-600 hover:text-slate-900"
              >
                <Eraser className="w-3.5 h-3.5" />
                <span>Clear Pad</span>
              </button>
            </div>
            <canvas
              ref={canvasRef}
              data-pdf-paper="true"
              width={460}
              height={150}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerLeave={handlePointerUp}
              className="w-full h-[150px] border border-dashed border-slate-300 rounded-md bg-slate-50/50 cursor-crosshair touch-none"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={applyDrawnSignature}
                className="flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md"
              >
                <PenTool className="w-3.5 h-3.5" />
                <span>Place Signature on Page</span>
              </button>
            </div>
          </div>
        )}

        {tab === 'type' && (
          <div className="space-y-3">
            <input
              type="text"
              value={typedName}
              onChange={(e) => setTypedName(e.target.value)}
              placeholder="Enter full name"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:border-blue-500"
            />
            <div
              data-pdf-paper="true"
              className="h-24 border border-slate-200 rounded-md bg-slate-50 flex items-center justify-center px-4 italic text-3xl font-serif"
              style={{ color: penColor }}
            >
              {typedName || 'Signature Preview'}
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={applyTypedSignature}
                className="flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md"
              >
                <Check className="w-3.5 h-3.5" />
                <span>Use Typed Signature</span>
              </button>
            </div>
          </div>
        )}

        {tab === 'stamps' && (
          <div className="grid grid-cols-2 gap-2.5">
            {stamps.map((s) => (
              <button
                key={s.id}
                type="button"
                data-pdf-paper="true"
                onClick={() => onSaveAndSelectStamp(s)}
                className="p-3 bg-white border border-slate-200 rounded-md hover:bg-blue-50 hover:border-blue-400 text-left transition-colors"
              >
                <div className="text-[11px] text-slate-500 mb-1">{s.label}</div>
                {s.imageDataUrl ? (
                  <img
                    data-pdf-paper="true"
                    src={s.imageDataUrl}
                    alt={s.label}
                    className="h-8 object-contain"
                  />
                ) : (
                  <div
                    data-pdf-paper="true"
                    className="inline-block px-2 py-0.5 bg-white border-2 rounded text-xs font-bold tracking-wider"
                    style={{ borderColor: s.color || '#DC2626', color: s.color || '#DC2626' }}
                  >
                    {s.text}
                  </div>
                )}
              </button>
            ))}
          </div>
        )}
      </div>
    </ModalShell>
  );
};

// =========================================================================
// 4. BACKGROUND OCR OPTIONS MODAL (> 5 pages) & NON-BLOCKING PROGRESS CARD
// =========================================================================
export const OcrOptionsModal: React.FC<{
  currentPage: number;
  numPages: number;
  defaultSpeedMode?: OcrSpeedMode;
  onClose: () => void;
  onStart: (pages: number[], speedMode: OcrSpeedMode) => void;
}> = ({ currentPage, numPages, defaultSpeedMode = 'accurate', onClose, onStart }) => {
  const [scope, setScope] = useState<'all' | 'current' | 'custom'>('all');
  const [customRange, setCustomRange] = useState<string>(`1-${Math.min(numPages, 5)}`);
  const [speedMode, setSpeedMode] = useState<OcrSpeedMode>(defaultSpeedMode);

  const resolvedPages = useMemo(() => {
    if (scope === 'current') return [currentPage];
    if (scope === 'all') return Array.from({ length: numPages }, (_, i) => i + 1);
    return Array.from(new Set(parsePageRange(customRange, numPages))).sort((a, b) => a - b);
  }, [scope, customRange, currentPage, numPages]);

  return (
    <ModalShell title="Recognize Text (OCR)" onClose={onClose} maxWidth="max-w-md" overlayId="ocr-options-modal">
      <div className="space-y-4">
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1.5">
            Pages to Recognize (Total: {numPages})
          </label>
          <div className="space-y-2 text-xs text-slate-700">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="radio"
                checked={scope === 'all'}
                onChange={() => setScope('all')}
                className="accent-blue-600"
              />
              <span>All pages (1–{numPages})</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="radio"
                checked={scope === 'current'}
                onChange={() => setScope('current')}
                className="accent-blue-600"
              />
              <span>Current page (Page {currentPage})</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="radio"
                checked={scope === 'custom'}
                onChange={() => setScope('custom')}
                className="accent-blue-600"
              />
              <span>Page range:</span>
              <input
                type="text"
                value={customRange}
                onFocus={() => setScope('custom')}
                onChange={(e) => setCustomRange(e.target.value)}
                placeholder="e.g. 1-5, 8"
                className="flex-1 px-2 py-1 border border-slate-300 rounded font-mono text-xs focus:outline-none focus:border-blue-500"
              />
            </label>
          </div>
          <p className="mt-1.5 text-[11px] text-slate-500">
            {resolvedPages.length} page{resolvedPages.length === 1 ? '' : 's'} selected
          </p>
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1.5">
            Recognition Speed Tier
          </label>
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                {
                  id: 'fast' as const,
                  title: 'Fast',
                  meta: '120 DPI · ~2–2.5s/pg',
                  hint: 'Tuned for rapid multi-page OCR with readable text and compact crops.',
                },
                {
                  id: 'accurate' as const,
                  title: 'Accurate',
                  meta: '240 DPI · crisp',
                  hint: 'Full-resolution detection and un-squeezed text crops for fine print.',
                },
              ]
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setSpeedMode(opt.id)}
                className={`p-2 rounded-md border text-left transition-colors ${
                  speedMode === opt.id
                    ? 'bg-blue-50 border-blue-500 text-blue-900'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                }`}
              >
                <div className="text-xs font-semibold leading-tight">{opt.title}</div>
                <div className="text-[10px] font-mono text-slate-500 mt-0.5">{opt.meta}</div>
                <div className="text-[10px] text-slate-500 mt-1 leading-snug">{opt.hint}</div>
              </button>
            ))}
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={resolvedPages.length === 0}
            onClick={() => onStart(resolvedPages, speedMode)}
            className="flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md disabled:opacity-40"
          >
            <ScanText className="w-3.5 h-3.5" />
            <span>Start OCR</span>
          </button>
        </div>
      </div>
    </ModalShell>
  );
};

export const FixScanModal: React.FC<{
  initialMode?: 'run' | 'revert';
  currentPage: number;
  numPages: number;
  ocrPageMeta: Record<number, OcrPageState>;
  deskewDiagnostics: Record<number, DeskewRunDiagnostics>;
  rotatedPages?: number[];
  colorCleanedPages?: number[];
  hasOriginalBytes: boolean;
  isBusy?: boolean;
  onClose: () => void;
  onRunFixScan: (params: {
    pages: number[];
    runOrientation: boolean;
    runDeskew: boolean;
    runColorClean: boolean;
    colorMode: ScanColorMode;
    runDetectLines: boolean;
    runOcr: boolean;
    ocrSpeedMode: OcrSpeedMode;
  }) => void;
  onRevertScanFix: (params: {
    pages: number[];
    revertRotation: boolean;
    revertDeskew: boolean;
    revertColorClean: boolean;
    revertOcr: boolean;
    revertDetectedLines: boolean;
  }) => void;
}> = ({
  initialMode = 'run',
  currentPage,
  numPages,
  ocrPageMeta,
  deskewDiagnostics,
  rotatedPages = [],
  colorCleanedPages = [],
  hasOriginalBytes,
  isBusy = false,
  onClose,
  onRunFixScan,
  onRevertScanFix,
}) => {
  const [activeMode, setActiveMode] = useState<'run' | 'revert'>(initialMode);
  useEffect(() => {
    setActiveMode(initialMode);
  }, [initialMode]);
  const [scope, setScope] = useState<'all' | 'current' | 'custom'>('all');
  const [customRange, setCustomRange] = useState<string>(`${currentPage}`);

  const [runOrientation, setRunOrientation] = useState<boolean>(true);
  const [runDeskew, setRunDeskew] = useState<boolean>(true);
  const [runColorClean, setRunColorClean] = useState<boolean>(true);
  const [colorMode, setColorMode] = useState<Exclude<ScanColorMode, 'none'>>('auto-clean');
  const [runDetectLines, setRunDetectLines] = useState<boolean>(false);
  const [runOcr, setRunOcr] = useState<boolean>(true);
  const [ocrSpeedMode, setOcrSpeedMode] = useState<OcrSpeedMode>('fast');

  const [revertRotation, setRevertRotation] = useState<boolean>(true);
  const [revertDeskew, setRevertDeskew] = useState<boolean>(true);
  const [revertColorClean, setRevertColorClean] = useState<boolean>(true);
  const [revertOcr, setRevertOcr] = useState<boolean>(true);
  const [revertDetectedLines, setRevertDetectedLines] = useState<boolean>(true);

  const resolvedPages = useMemo(() => {
    if (scope === 'current') return [currentPage];
    if (scope === 'all') return Array.from({ length: numPages }, (_, i) => i + 1);
    return Array.from(new Set(parsePageRange(customRange, numPages))).sort((a, b) => a - b);
  }, [scope, customRange, currentPage, numPages]);

  const rotatedSet = useMemo(() => new Set(rotatedPages), [rotatedPages]);
  const colorCleanedSet = useMemo(() => new Set(colorCleanedPages), [colorCleanedPages]);

  const statusSummary = useMemo(() => {
    let ocrCount = 0;
    let deskewCount = 0;
    let rotCount = 0;
    let colorCleanCount = 0;
    for (const p of resolvedPages) {
      if (ocrPageMeta[p]?.ocrCompleted) ocrCount++;
      const d = deskewDiagnostics[p];
      if (d && d.outcome === 'straightened' && !d.reverted) deskewCount++;
      if ((d && d.coarseRotationAppliedDeg !== 0 && !d.reverted) || rotatedSet.has(p)) {
        rotCount++;
      }
      if ((d && d.colorModeApplied && d.colorModeApplied !== 'none' && !d.reverted) || colorCleanedSet.has(p)) {
        colorCleanCount++;
      }
    }
    return { ocrCount, deskewCount, rotCount, colorCleanCount };
  }, [resolvedPages, ocrPageMeta, deskewDiagnostics, rotatedSet, colorCleanedSet]);

  const effectiveRunDetectLines = runDeskew || runDetectLines;
  const canRun =
    resolvedPages.length > 0 &&
    (runOrientation || runDeskew || runColorClean || runDetectLines || runOcr) &&
    !isBusy;
  const canRevert =
    resolvedPages.length > 0 &&
    (revertRotation || revertDeskew || revertColorClean || revertOcr || revertDetectedLines) &&
    (!(revertRotation || revertDeskew || revertColorClean) || hasOriginalBytes) &&
    !isBusy;

  return (
    <ModalShell title="Fix Scan" onClose={onClose} maxWidth="max-w-lg" overlayId="fix-scan-modal">
      <div className="space-y-4">
        <div className="space-y-4 pr-0.5">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md">
            <button
              type="button"
              onClick={() => setActiveMode('run')}
              className={`flex-1 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                activeMode === 'run'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Run Scan Fixes
            </button>
            <button
              type="button"
              onClick={() => setActiveMode('revert')}
              className={`flex-1 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                activeMode === 'revert'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Revert Changes
            </button>
          </div>

          <div className="space-y-2">
            <label className="block text-xs font-semibold text-slate-700">
              Target Pages
            </label>
            <div className="space-y-2 text-xs text-slate-700">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="radio"
                  checked={scope === 'all'}
                  onChange={() => setScope('all')}
                  className="accent-blue-600"
                />
                <span className="tabular-nums">All pages (1–{numPages})</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="radio"
                  checked={scope === 'current'}
                  onChange={() => setScope('current')}
                  className="accent-blue-600"
                />
                <span className="tabular-nums">Current page (Page {currentPage})</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="radio"
                  checked={scope === 'custom'}
                  onChange={() => setScope('custom')}
                  className="accent-blue-600"
                />
                <span className="shrink-0">Selected pages:</span>
                <input
                  type="text"
                  value={customRange}
                  onFocus={() => setScope('custom')}
                  onChange={(e) => setCustomRange(e.target.value)}
                  placeholder="e.g. 1, 3-5"
                  className="flex-1 px-2 py-1 border border-slate-300 rounded font-mono text-xs focus:outline-none focus:border-blue-500"
                />
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 tabular-nums">
              <span>
                {resolvedPages.length} page{resolvedPages.length === 1 ? '' : 's'} selected
              </span>
              <span aria-hidden="true">·</span>
              <span>{statusSummary.rotCount} rotated</span>
              <span aria-hidden="true">·</span>
              <span>{statusSummary.deskewCount} straightened</span>
              <span aria-hidden="true">·</span>
              <span>{statusSummary.colorCleanCount} cleaned</span>
              <span aria-hidden="true">·</span>
              <span>{statusSummary.ocrCount} OCR</span>
            </div>
          </div>

          {activeMode === 'run' ? (
            <div className="space-y-3 pt-2 border-t border-slate-100">
              <label className="block text-xs font-semibold text-slate-700">
                Steps to Run (Sequential)
              </label>
              <div className="space-y-2 text-xs text-slate-800">
                <label className="flex items-start gap-2.5 p-2 rounded-md border border-slate-200 hover:bg-slate-50 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={runOrientation}
                    onChange={(e) => setRunOrientation(e.target.checked)}
                    className="mt-0.5 accent-blue-600"
                  />
                  <div>
                    <div className="font-semibold text-slate-900">
                      Detect &amp; Fix Orientation (90° / 180° / 270°)
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Turns sideways or upside-down pages upright before skew or OCR.
                    </div>
                  </div>
                </label>

                <div className="p-2 rounded-md border border-slate-200 space-y-2">
                  <label className="flex items-start gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={runDeskew}
                      onChange={(e) => setRunDeskew(e.target.checked)}
                      className="mt-0.5 accent-blue-600"
                    />
                    <div>
                      <div className="font-semibold text-slate-900">Straighten Skew (Deskew)</div>
                      <div className="text-[11px] text-slate-500">
                        Levels tilted scans using detected lines with text-geometry fallback.
                      </div>
                    </div>
                  </label>

                  <label
                    className={`flex items-start gap-2.5 pt-2 border-t border-slate-100 pl-6 ${
                      runDeskew ? 'cursor-not-allowed opacity-75' : 'cursor-pointer'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={effectiveRunDetectLines}
                      disabled={runDeskew}
                      onChange={(e) => setRunDetectLines(e.target.checked)}
                      className="mt-0.5 accent-blue-600"
                    />
                    <div>
                      <div className="font-semibold text-slate-900">
                        Detect Lines (for snapping &amp; form fields)
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {runDeskew
                          ? 'Included automatically with Deskew'
                          : 'Detects horizontal and vertical raster lines without running deskew.'}
                      </div>
                    </div>
                  </label>
                </div>

                <div className="p-2 rounded-md border border-slate-200 space-y-2">
                  <label className="flex items-start gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={runColorClean}
                      onChange={(e) => setRunColorClean(e.target.checked)}
                      className="mt-0.5 accent-blue-600"
                    />
                    <div>
                      <div className="font-semibold text-slate-900">Color Cleanup</div>
                      <div className="text-[11px] text-slate-500">
                        Smoothly removes scanner tints and muddy text casts without harsh thresholds.
                      </div>
                    </div>
                  </label>
                  {runColorClean && (
                    <div className="space-y-1.5 pl-6">
                      {(
                        [
                          {
                            id: 'auto-clean' as const,
                            title: 'Auto-Clean (Default)',
                            desc: 'Removes mild scanner tints and neutralizes tinted black text while preserving photos and colored paper.',
                          },
                          {
                            id: 'whiten-background' as const,
                            title: 'Whiten Background (Keep Color Ink)',
                            desc: 'Turns colored or shaded paper pure white while keeping colored stamps, ink, and photos.',
                          },
                          {
                            id: 'grayscale' as const,
                            title: 'Convert to Grayscale (B&W Page)',
                            desc: 'Forces the entire page to clean black-and-white grayscale—best for monochrome text pages with heavy color bleed or uneven tint.',
                          },
                        ]
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setColorMode(opt.id)}
                          className={`w-full p-2 rounded border text-left transition-colors ${
                            colorMode === opt.id
                              ? 'bg-blue-50 border-blue-500 text-blue-900'
                              : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          <div className="text-xs font-semibold leading-tight">{opt.title}</div>
                          <div className="text-[10px] text-slate-500 mt-0.5 leading-snug">
                            {opt.desc}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="p-2 rounded-md border border-slate-200 space-y-2">
                  <label className="flex items-start gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={runOcr}
                      onChange={(e) => setRunOcr(e.target.checked)}
                      className="mt-0.5 accent-blue-600"
                    />
                    <div>
                      <div className="font-semibold text-slate-900">Recognize Text (OCR)</div>
                      <div className="text-[11px] text-slate-500">
                        Makes scanned text selectable and searchable in the background.
                      </div>
                    </div>
                  </label>
                  {runOcr && (
                    <div className="grid grid-cols-2 gap-2 pl-6">
                      {(
                        [
                          {
                            id: 'fast' as const,
                            title: 'Fast (120 DPI)',
                            desc: '~2–2.5s/page · readable multi-page scan',
                          },
                          {
                            id: 'accurate' as const,
                            title: 'Accurate (240 DPI)',
                            desc: 'Full resolution for dense or small text',
                          },
                        ]
                      ).map((tier) => (
                        <button
                          key={tier.id}
                          type="button"
                          onClick={() => setOcrSpeedMode(tier.id)}
                          className={`p-2 rounded border text-left transition-colors ${
                            ocrSpeedMode === tier.id
                              ? 'bg-blue-50 border-blue-500 text-blue-900'
                              : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          <div className="text-xs font-semibold leading-tight">{tier.title}</div>
                          <div className="text-[10px] text-slate-500 mt-0.5 leading-snug">
                            {tier.desc}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-3 pt-2 border-t border-slate-100">
              <label className="block text-xs font-semibold text-slate-700">
                Changes to Revert on Selected Pages
              </label>
              <div className="space-y-2 text-xs text-slate-800">
                <label className="flex items-start gap-2.5 p-2 rounded-md border border-slate-200 hover:bg-slate-50 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={revertRotation}
                    onChange={(e) => setRevertRotation(e.target.checked)}
                    className="mt-0.5 accent-blue-600"
                  />
                  <div>
                    <div className="font-semibold text-slate-900">Revert Rotation</div>
                    <div className="text-[11px] text-slate-500">
                      Restores auto-oriented or manually rotated pages back to original angle.
                    </div>
                  </div>
                </label>

                <label className="flex items-start gap-2.5 p-2 rounded-md border border-slate-200 hover:bg-slate-50 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={revertDeskew}
                    onChange={(e) => setRevertDeskew(e.target.checked)}
                    className="mt-0.5 accent-blue-600"
                  />
                  <div>
                    <div className="font-semibold text-slate-900">Revert Deskew</div>
                    <div className="text-[11px] text-slate-500">
                      Restores un-straightened page raster/vectors for selected pages.
                    </div>
                  </div>
                </label>

                <label className="flex items-start gap-2.5 p-2 rounded-md border border-slate-200 hover:bg-slate-50 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={revertColorClean}
                    onChange={(e) => setRevertColorClean(e.target.checked)}
                    className="mt-0.5 accent-blue-600"
                  />
                  <div>
                    <div className="font-semibold text-slate-900">Revert Color Clean</div>
                    <div className="text-[11px] text-slate-500">
                      Restores original scan colors and paper tint for selected pages.
                    </div>
                  </div>
                </label>

                <label className="flex items-start gap-2.5 p-2 rounded-md border border-slate-200 hover:bg-slate-50 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={revertOcr}
                    onChange={(e) => setRevertOcr(e.target.checked)}
                    className="mt-0.5 accent-blue-600"
                  />
                  <div>
                    <div className="font-semibold text-slate-900">Revert OCR Text</div>
                    <div className="text-[11px] text-slate-500">
                      Clears recognized OCR text layers and OCR metadata on selected pages.
                    </div>
                  </div>
                </label>

                <label className="flex items-start gap-2.5 p-2 rounded-md border border-slate-200 hover:bg-slate-50 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={revertDetectedLines}
                    onChange={(e) => setRevertDetectedLines(e.target.checked)}
                    className="mt-0.5 accent-blue-600"
                  />
                  <div>
                    <div className="font-semibold text-slate-900">Clear Detected Lines</div>
                    <div className="text-[11px] text-slate-500">
                      Clears cached raster lines detected on selected pages.
                    </div>
                  </div>
                </label>

                {(revertRotation || revertDeskew || revertColorClean) && !hasOriginalBytes && (
                  <p className="text-[11px] text-amber-700">
                    Original PDF snapshot is unavailable for restoring original page geometry or colors on this document.
                  </p>
                )}
                {(revertRotation || revertDeskew || revertColorClean) && !revertOcr && (
                  <p className="text-[11px] text-slate-500">
                    Note: Restoring original page snapshots also clears stale OCR and line overlays on those
                    pages so alignment stays accurate.
                  </p>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md whitespace-nowrap"
          >
            Cancel
          </button>
          {activeMode === 'run' ? (
            <button
              type="button"
              disabled={!canRun}
              onClick={() =>
                onRunFixScan({
                  pages: resolvedPages,
                  runOrientation,
                  runDeskew,
                  runColorClean,
                  colorMode: runColorClean ? colorMode : 'none',
                  runDetectLines: effectiveRunDetectLines,
                  runOcr,
                  ocrSpeedMode,
                })
              }
              className="flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md disabled:opacity-40 whitespace-nowrap"
            >
              <ScanText className="w-3.5 h-3.5" />
              <span>Run Selected Steps</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={!canRevert}
              onClick={() =>
                onRevertScanFix({
                  pages: resolvedPages,
                  revertRotation,
                  revertDeskew,
                  revertColorClean,
                  revertOcr,
                  revertDetectedLines,
                })
              }
              className="flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded-md disabled:opacity-40 whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Revert Selected Changes</span>
            </button>
          )}
        </div>
      </div>
    </ModalShell>
  );
};

const FLOATING_DRAG_EDGE_MARGIN_PX = 8;

function clampFloatingDragOffset(
  rect: DOMRect,
  currentOffset: { dx: number; dy: number },
  rawDx: number,
  rawDy: number
): { dx: number; dy: number } {
  if (typeof window === 'undefined') return { dx: rawDx, dy: rawDy };
  const baseLeft = rect.left - currentOffset.dx;
  const baseTop = rect.top - currentOffset.dy;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const minDx = FLOATING_DRAG_EDGE_MARGIN_PX - baseLeft;
  const maxDx = Math.max(minDx, vw - FLOATING_DRAG_EDGE_MARGIN_PX - rect.width - baseLeft);
  const minDy = FLOATING_DRAG_EDGE_MARGIN_PX - baseTop;
  const maxDy = Math.max(minDy, vh - FLOATING_DRAG_EDGE_MARGIN_PX - rect.height - baseTop);
  return {
    dx: Math.round(Math.min(maxDx, Math.max(minDx, rawDx))),
    dy: Math.round(Math.min(maxDy, Math.max(minDy, rawDy))),
  };
}

function useDraggableFloatingPosition(
  id: string,
  resetKey?: string | number,
  defaultSize = { width: 288, height: 140 }
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [dragPos, setDragPos] = useState<{ x: number; y: number } | null>(null);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  const {
    touchingEdges,
    flatCorners,
    beginDrag,
    applyDrag,
    endDrag,
  } = useUiPanelSnap({
    id,
    enabled: true,
    panelRef: containerRef,
    isModalWithBackdrop: false,
    persistAnchor: false,
    defaultSize,
    position: dragPos,
    onPositionChange: (pos) => {
      setDragPos(pos);
    },
  });

  useEffect(() => {
    dragCleanupRef.current?.();
    dragCleanupRef.current = null;
    setIsDragging(false);
    setDragPos(null);
  }, [resetKey]);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  const handleDragPointerDown = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('button, a, input, select, textarea, [data-no-drag="true"]')) {
        return;
      }
      const el = containerRef.current;
      if (!el) return;

      e.preventDefault();
      dragCleanupRef.current?.();

      const startX = e.clientX;
      const startY = e.clientY;
      const rect = el.getBoundingClientRect();
      const origLeft = rect.left;
      const origTop = rect.top;
      setIsDragging(true);
      beginDrag(origLeft, origTop);

      const onPointerMove = (moveEvent: PointerEvent) => {
        const rawX = origLeft + (moveEvent.clientX - startX);
        const rawY = origTop + (moveEvent.clientY - startY);
        const snapped = applyDrag(rawX, rawY, moveEvent.ctrlKey);
        setDragPos(snapped);
      };

      const stopDragging = () => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', stopDragging);
        window.removeEventListener('pointercancel', stopDragging);
        dragCleanupRef.current = null;
        endDrag();
        setIsDragging(false);
      };

      dragCleanupRef.current = stopDragging;
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', stopDragging);
      window.addEventListener('pointercancel', stopDragging);
    },
    [beginDrag, applyDrag, endDrag]
  );

  const seamShadows: string[] = [];
  if (touchingEdges.top) seamShadows.push('inset 0 1.5px 0 0 rgba(37, 99, 235, 0.6)');
  if (touchingEdges.bottom) seamShadows.push('inset 0 -1.5px 0 0 rgba(37, 99, 235, 0.6)');
  if (touchingEdges.left) seamShadows.push('inset 1.5px 0 0 0 rgba(37, 99, 235, 0.6)');
  if (touchingEdges.right) seamShadows.push('inset -1.5px 0 0 0 rgba(37, 99, 235, 0.6)');

  const dragStyle: React.CSSProperties = {
    zIndex: OVERLAY_TIER_Z.BASE - 5,
    ...(dragPos ? { left: dragPos.x, top: dragPos.y, right: 'auto', bottom: 'auto' } : {}),
    ...(flatCorners.tl ? { borderTopLeftRadius: 0 } : {}),
    ...(flatCorners.tr ? { borderTopRightRadius: 0 } : {}),
    ...(flatCorners.br ? { borderBottomRightRadius: 0 } : {}),
    ...(flatCorners.bl ? { borderBottomLeftRadius: 0 } : {}),
    ...(seamShadows.length > 0 ? { boxShadow: seamShadows.join(', ') } : {}),
  };

  return {
    containerRef,
    isDragging,
    hasMoved: dragPos !== null,
    handleDragPointerDown,
    dragStyle,
  };
}

export const OcrProgressCard: React.FC<{
  job: OcrJobState | null;
  completedAutoScan?: boolean;
  dragResetKey?: string | number;
  stacked?: boolean;
  onCancel: () => void;
  onUndoScanEdits?: () => void;
  onDismissCompleted?: () => void;
}> = ({
  job,
  completedAutoScan = false,
  dragResetKey,
  stacked = false,
  onCancel,
  onUndoScanEdits,
  onDismissCompleted,
}) => {
  const { containerRef, isDragging, hasMoved, handleDragPointerDown, dragStyle } =
    useDraggableFloatingPosition('ocr-progress-card', dragResetKey, { width: 288, height: 132 });

  if (!job) {
    if (!completedAutoScan) return null;
    return (
      <div
        ref={containerRef}
        style={dragStyle}
        className={`${
          hasMoved
            ? 'fixed pointer-events-auto'
            : stacked
            ? 'relative pointer-events-auto'
            : 'fixed bottom-4 right-5 pointer-events-auto'
        } bg-white border border-slate-300 shadow-xl rounded-lg px-2.5 py-1.5 flex items-center gap-2 text-[11px] text-slate-700 ${
          isDragging ? 'select-none ring-1 ring-blue-300' : ''
        }`}
      >
        <div
          onPointerDown={handleDragPointerDown}
          title="Drag window"
          className="flex items-center gap-1.5 cursor-grab active:cursor-grabbing select-none touch-none whitespace-nowrap"
        >
          <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
          <span className="font-semibold text-slate-900">Auto-Scan complete</span>
        </div>
        {onUndoScanEdits && (
          <>
            <span className="h-3.5 w-px bg-slate-200 shrink-0" aria-hidden="true" />
            <button
              type="button"
              onClick={onUndoScanEdits}
              title="Open Fix Scan Revert tab to undo automatic scan edits"
              className="px-1.5 py-0.5 rounded border border-slate-300 bg-slate-50 hover:bg-slate-100 text-[11px] font-medium text-slate-700 transition-colors shrink-0 whitespace-nowrap"
            >
              Undo Scan Edits
            </button>
          </>
        )}
        {onDismissCompleted && (
          <button
            type="button"
            onClick={onDismissCompleted}
            aria-label="Dismiss"
            title="Dismiss"
            className="p-0.5 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    );
  }

  const pct =
    job.totalCount > 0 ? Math.min(100, Math.round((job.completedCount / job.totalCount) * 100)) : 0;
  return (
    <div
      ref={containerRef}
      style={dragStyle}
      className={`${
        hasMoved
          ? 'fixed pointer-events-auto'
          : stacked
          ? 'relative pointer-events-auto'
          : 'fixed bottom-4 right-5 pointer-events-auto'
      } w-72 bg-white border border-slate-300 shadow-xl rounded-lg p-3 space-y-2 ${
        isDragging ? 'select-none ring-1 ring-blue-300' : ''
      }`}
    >
      <div
        onPointerDown={handleDragPointerDown}
        title="Drag window"
        className="flex items-center justify-between gap-2 cursor-grab active:cursor-grabbing select-none touch-none"
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <GripVertical className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <Loader2 className="w-3.5 h-3.5 text-blue-600 animate-spin shrink-0" />
          <span className="text-xs font-semibold text-slate-900 truncate">
            Recognizing Text
          </span>
        </div>
        <span className="text-[11px] font-mono tabular-nums text-slate-600 shrink-0">
          {job.completedCount} / {job.totalCount} pages
        </span>
      </div>

      <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
        <div
          className="h-full bg-blue-600 transition-all duration-200"
          style={{ width: `${pct}%` }}
        />
      </div>

      <div className="flex items-center justify-between gap-2 text-[11px] text-slate-600">
        <span className="truncate min-w-0">
          {job.status === 'cancelling'
            ? 'Cancelling...'
            : job.activePageNumber
            ? `Active: Page ${job.activePageNumber}`
            : 'Preparing...'}
        </span>
        <div className="flex items-center gap-1.5 shrink-0">
          {onUndoScanEdits && (
            <>
              <button
                type="button"
                onClick={onUndoScanEdits}
                title="Open Fix Scan Revert tab to undo automatic scan edits"
                className="px-1.5 py-0.5 rounded border border-slate-300 bg-slate-50 hover:bg-slate-100 text-[11px] font-medium text-slate-700 transition-colors shrink-0 whitespace-nowrap"
              >
                Undo Scan Edits
              </button>
              <span className="h-3.5 w-px bg-slate-200 shrink-0" aria-hidden="true" />
            </>
          )}
          <button
            type="button"
            disabled={job.status === 'cancelling'}
            onClick={onCancel}
            className="px-2 py-0.5 rounded border border-slate-300 bg-white hover:bg-slate-100 text-[11px] font-medium text-slate-700 disabled:opacity-40 shrink-0 whitespace-nowrap"
          >
            Cancel
          </button>
        </div>
      </div>

      <p className="text-[11px] text-slate-500 leading-tight">
        Detected text will highlight when done; edit the pdf while you wait.
      </p>
    </div>
  );
};

export const DeskewProgressCard: React.FC<{
  job: DeskewJobState;
  dragResetKey?: string | number;
  stacked?: boolean;
  onCancel: () => void;
  onShowFixScanButton?: () => void;
}> = ({ job, dragResetKey, stacked = false, onCancel, onShowFixScanButton }) => {
  const { containerRef, isDragging, hasMoved, handleDragPointerDown, dragStyle } =
    useDraggableFloatingPosition('deskew-progress-card', dragResetKey, { width: 288, height: 132 });
  const pct =
    job.totalCount > 0 ? Math.min(100, Math.round((job.completedCount / job.totalCount) * 100)) : 0;
  return (
    <div
      ref={containerRef}
      style={dragStyle}
      className={`${
        hasMoved
          ? 'fixed pointer-events-auto'
          : stacked
          ? 'relative pointer-events-auto'
          : 'fixed bottom-4 right-5 pointer-events-auto'
      } w-72 bg-white border border-slate-300 shadow-xl rounded-lg p-3 space-y-2 ${
        isDragging ? 'select-none ring-1 ring-blue-300' : ''
      }`}
    >
      <div
        onPointerDown={handleDragPointerDown}
        title="Drag window"
        className="flex items-center justify-between gap-2 cursor-grab active:cursor-grabbing select-none touch-none"
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <GripVertical className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <Loader2 className="w-3.5 h-3.5 text-blue-600 animate-spin shrink-0" />
          <span className="text-xs font-semibold text-slate-900 truncate">
            {job.mode === 'auto-rotate' ? 'Auto-Rotating Scans' : 'Straightening Scans'}
          </span>
        </div>
        <span className="text-[11px] font-mono tabular-nums text-slate-600 shrink-0">
          {job.completedCount} / {job.totalCount} pages
        </span>
      </div>

      <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
        <div
          className="h-full bg-blue-600 transition-all duration-200"
          style={{ width: `${pct}%` }}
        />
      </div>

      <div className="flex items-center justify-between gap-2 text-[11px] text-slate-600">
        <span className="truncate">
          {job.status === 'cancelling'
            ? 'Cancelling...'
            : job.activePageNumber
            ? `Active: Page ${job.activePageNumber}`
            : 'Preparing...'}
          {job.straightenedCount > 0 ? ` · ${job.straightenedCount} straightened` : ''}
        </span>
        <button
          type="button"
          disabled={job.status === 'cancelling'}
          onClick={onCancel}
          className="px-2 py-0.5 rounded border border-slate-300 bg-white hover:bg-slate-100 text-[11px] font-medium text-slate-700 disabled:opacity-40 shrink-0 whitespace-nowrap"
        >
          Cancel
        </button>
      </div>

      <p className="text-[11px] text-slate-500 leading-tight">
        You can revert scan edits anytime:{' '}
        <button
          type="button"
          data-scan-pill-link="true"
          onClick={(e) => {
            e.stopPropagation();
            onShowFixScanButton?.();
          }}
          className="inline p-0 m-0 border-0 bg-transparent align-baseline cursor-pointer underline underline-offset-2 font-medium text-blue-600 hover:text-blue-700 active:text-blue-800 transition-colors"
        >
          Show Fix Scan Button
        </button>
      </p>
    </div>
  );
};

// =========================================================================
// 5. SEARCH & HIGHLIGHT FLOATING BAR (Top-Right + Optional OCR Banner)
// =========================================================================
const SEARCH_HIGHLIGHT_BAR_SNAP_ID = 'search-highlight-bar';

export const SearchHighlightBar: React.FC<{
  query: string;
  onQueryChange: (q: string) => void;
  matchCount: number;
  activeMatchIndex: number;
  matches?: SearchMatch[];
  activeIndex?: number;
  isSearching?: boolean;
  searchIndexProgress?: {
    indexedPages: number;
    totalPages: number;
    done: boolean;
  } | null;
  onQueueEnterJump?: () => void;
  onPrev: () => void;
  onNext: () => void;
  onJumpToMatchIndex?: (index: number) => void;
  onTogglePagesPanel?: (anchorRect: { left: number; top: number }) => void;
  isPagesPanelOpen?: boolean;
  isBlueprintMode?: boolean;
  activeTabId?: string | null;
  docRevision?: number;
  onConvertMatchesToHighlights: () => void;
  onClose: () => void;
  focusNonce?: number;
  showScannedOcrPrompt?: boolean;
  onRunOcrForSearch?: () => void;
  onRunOcrModeForSearch?: (mode: OcrSpeedMode) => void;
  ocrRunningForSearch?: boolean;
  onSearchToolsAndSettings?: (query: string) => void;
}> = ({
  query,
  onQueryChange,
  matchCount,
  activeMatchIndex,
  matches = [],
  activeIndex,
  isSearching = false,
  searchIndexProgress = null,
  onQueueEnterJump,
  onPrev,
  onNext,
  onJumpToMatchIndex,
  onTogglePagesPanel,
  isPagesPanelOpen = false,
  isBlueprintMode = false,
  activeTabId = null,
  docRevision = 0,
  onConvertMatchesToHighlights,
  onClose,
  focusNonce = 0,
  showScannedOcrPrompt = false,
  onRunOcrForSearch,
  onRunOcrModeForSearch,
  ocrRunningForSearch = false,
  onSearchToolsAndSettings,
}) => {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const dropdownWrapRef = useRef<HTMLDivElement | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const latestDragPosRef = useRef<{ x: number; y: number } | null>(null);
  const [pagesDropdownOpen, setPagesDropdownOpen] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  const defaultTop = useMemo(
    () => Math.max(12, getViewportAndRibbonBounds().ribbonBottom + 12),
    []
  );

  const {
    renderedPos,
    setRenderedPos,
    touchingEdges,
    flatCorners,
    beginDrag,
    applyDrag,
    endDrag,
  } = useUiPanelSnap({
    id: SEARCH_HIGHLIGHT_BAR_SNAP_ID,
    enabled: true,
    panelRef,
    isModalWithBackdrop: false,
    persistAnchor: true,
    initialPlacement: 'persisted',
    defaultSize: { width: 520, height: 40 },
  });

  // Keep registry target synced on window resize while anchored by default CSS right-offset
  useEffect(() => {
    if (renderedPos !== null) return;
    const syncDefaultRect = () => {
      const el = panelRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        registerUiSnapTarget({
          id: SEARCH_HIGHLIGHT_BAR_SNAP_ID,
          isModalWithBackdrop: false,
          rect: { x: r.left, y: r.top, width: r.width, height: r.height },
        });
      }
    };
    window.addEventListener('resize', syncDefaultRect);
    return () => window.removeEventListener('resize', syncDefaultRect);
  }, [renderedPos]);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  const handleDragPointerDown = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (
        target?.closest(
          'input, textarea, select, button, a, [contenteditable="true"], [data-no-drag="true"]'
        )
      ) {
        return;
      }
      const el = panelRef.current;
      if (!el) return;

      e.preventDefault();
      dragCleanupRef.current?.();

      const startX = e.clientX;
      const startY = e.clientY;
      const rect = el.getBoundingClientRect();
      const origLeft = rect.left;
      const origTop = rect.top;
      latestDragPosRef.current = { x: origLeft, y: origTop };
      setIsDragging(true);
      beginDrag(origLeft, origTop);

      const onPointerMove = (moveEvent: PointerEvent) => {
        const rawX = origLeft + (moveEvent.clientX - startX);
        const rawY = origTop + (moveEvent.clientY - startY);
        const snapped = applyDrag(rawX, rawY, moveEvent.ctrlKey);
        latestDragPosRef.current = snapped;
        setRenderedPos(snapped);
      };

      const stopDragging = () => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', stopDragging);
        window.removeEventListener('pointercancel', stopDragging);
        dragCleanupRef.current = null;
        const committed = latestDragPosRef.current;
        latestDragPosRef.current = null;
        endDrag(committed ?? undefined);
        setIsDragging(false);
      };

      dragCleanupRef.current = stopDragging;
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', stopDragging);
      window.addEventListener('pointercancel', stopDragging);
    },
    [beginDrag, applyDrag, endDrag, setRenderedPos]
  );

  const effectiveActiveIndex = activeIndex ?? activeMatchIndex;
  const effectiveMatchCount = matches.length > 0 ? matches.length : matchCount;
  const hasActiveQuery = query.trim().length > 0;
  const isIndexingIncomplete = Boolean(
    searchIndexProgress && !searchIndexProgress.done && searchIndexProgress.totalPages > 0
  );
  const isSearchInFlight =
    hasActiveQuery &&
    (Boolean(isSearching) || Boolean(searchIndexProgress && !searchIndexProgress.done));
  const inFlightStatusLabel =
    isIndexingIncomplete && searchIndexProgress
      ? `Indexing ${searchIndexProgress.indexedPages}/${searchIndexProgress.totalPages}…`
      : 'Searching…';

  const [showSlowSearchPill, setShowSlowSearchPill] = useState(false);

  useEffect(() => {
    if (!isSearchInFlight) {
      setShowSlowSearchPill(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setShowSlowSearchPill(true);
    }, 250);
    return () => {
      window.clearTimeout(timer);
      setShowSlowSearchPill(false);
    };
  }, [isSearchInFlight]);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusNonce]);

  const matchingPages = useMemo(() => {
    if (matches.length === 0) return [];
    const byPage = new Map<
      number,
      { pageNumber: number; count: number; firstMatchIndex: number; lastMatchIndex: number }
    >();
    for (let i = 0; i < matches.length; i++) {
      const p = matches[i].pageNumber;
      const existing = byPage.get(p);
      if (existing) {
        existing.count += 1;
        existing.lastMatchIndex = i;
      } else {
        byPage.set(p, {
          pageNumber: p,
          count: 1,
          firstMatchIndex: i,
          lastMatchIndex: i,
        });
      }
    }
    return Array.from(byPage.values()).sort((a, b) => a.pageNumber - b.pageNumber);
  }, [matches]);

  const activeMatchPage =
    effectiveActiveIndex >= 0 && effectiveActiveIndex < matches.length
      ? matches[effectiveActiveIndex].pageNumber
      : null;

  // Auto-close matching pages dropdown when matches clear
  useEffect(() => {
    if (matchingPages.length === 0 && pagesDropdownOpen) {
      setPagesDropdownOpen(false);
    }
  }, [matchingPages.length, pagesDropdownOpen]);

  // Close matching pages dropdown on outside click or Escape
  useEffect(() => {
    if (!pagesDropdownOpen) return;
    const handleOutsideMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (target && dropdownWrapRef.current?.contains(target)) return;
      setPagesDropdownOpen(false);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setPagesDropdownOpen(false);
      }
    };
    window.addEventListener('mousedown', handleOutsideMouseDown);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('mousedown', handleOutsideMouseDown);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [pagesDropdownOpen]);

  const handlePrevMatchingPage = () => {
    if (matchingPages.length <= 1 || !onJumpToMatchIndex) return;
    const curIdx = matchingPages.findIndex((entry) => entry.pageNumber === activeMatchPage);
    const prevIdx = curIdx <= 0 ? matchingPages.length - 1 : curIdx - 1;
    onJumpToMatchIndex(matchingPages[prevIdx].firstMatchIndex);
  };

  const handleNextMatchingPage = () => {
    if (matchingPages.length <= 1 || !onJumpToMatchIndex) return;
    const curIdx = matchingPages.findIndex((entry) => entry.pageNumber === activeMatchPage);
    const nextIdx = curIdx < 0 || curIdx >= matchingPages.length - 1 ? 0 : curIdx + 1;
    onJumpToMatchIndex(matchingPages[nextIdx].firstMatchIndex);
  };

  const sheetMetaMap =
    pagesDropdownOpen && isBlueprintMode
      ? getCachedBlueprintSheetMeta(activeTabId || 'default', docRevision)
      : null;

  const showNoMatchesToolsBanner = Boolean(
    onSearchToolsAndSettings &&
      query.trim().length >= 2 &&
      effectiveMatchCount === 0 &&
      !isSearchInFlight
  );
  const hasSubBanner = showNoMatchesToolsBanner || Boolean(showScannedOcrPrompt);

  return (
    <OverlayPortal id={SEARCH_HIGHLIGHT_BAR_SNAP_ID} open={true}>
      {({ zIndex, bringToFront }) => (
        <div
          ref={panelRef}
          data-search-highlight-bar="true"
          data-overlay-floating="true"
          onPointerDownCapture={bringToFront}
          style={{
            zIndex,
            ...(renderedPos
              ? { left: renderedPos.x, top: renderedPos.y }
              : { top: defaultTop, right: 20 }),
          }}
          className="fixed flex flex-col items-end gap-1 pointer-events-auto"
        >
          <div
            onPointerDown={handleDragPointerDown}
            style={{
              ...(flatCorners.tl ? { borderTopLeftRadius: 0 } : {}),
              ...(flatCorners.tr ? { borderTopRightRadius: 0 } : {}),
              ...(!hasSubBanner && flatCorners.bl ? { borderBottomLeftRadius: 0 } : {}),
              ...(!hasSubBanner && flatCorners.br ? { borderBottomRightRadius: 0 } : {}),
            }}
            className={`relative flex items-center gap-1 bg-white border border-slate-300 shadow-lg rounded-md px-2.5 py-1.5 ${
              isDragging ? 'cursor-grabbing select-none' : 'cursor-grab'
            }`}
          >
            <UiSnapTouchSeams
              touchingEdges={{
                top: touchingEdges.top,
                right: touchingEdges.right,
                left: touchingEdges.left,
                bottom: touchingEdges.bottom && !hasSubBanner,
              }}
            />
            <span
              title="Drag to move search bar (hold Ctrl to bypass snapping)"
              aria-hidden="true"
              className="flex items-center -ml-1 pr-0.5 text-slate-400 hover:text-slate-600 shrink-0 select-none"
            >
              <GripVertical className="w-3.5 h-3.5" />
            </span>
            <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => onQueryChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (isSearchInFlight) {
                    if (onQueueEnterJump) {
                      onQueueEnterJump();
                    } else if (e.shiftKey) {
                      onPrev();
                    } else {
                      onNext();
                    }
                  } else if (e.shiftKey) {
                    onPrev();
                  } else {
                    onNext();
                  }
                } else if (e.key === 'Escape') {
                  if (pagesDropdownOpen) {
                    e.preventDefault();
                    setPagesDropdownOpen(false);
                  } else {
                    onClose();
                  }
                }
              }}
              placeholder="Search document text..."
              className="w-44 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none cursor-text"
            />

        {/* « < 3/42 > » match & page-skip controls */}
        <div className="flex items-center gap-0.5 pl-1 border-l border-slate-200">
          <button
            type="button"
            onClick={handlePrevMatchingPage}
            disabled={isSearchInFlight || matchingPages.length <= 1}
            title="Previous page with matches"
            aria-label="Previous page with matches"
            className="p-1 rounded text-slate-600 hover:bg-slate-100 disabled:opacity-30"
          >
            <ChevronsLeft className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onPrev}
            disabled={isSearchInFlight || effectiveMatchCount === 0}
            title="Previous match (Shift+Enter)"
            aria-label="Previous match"
            className="p-1 rounded text-slate-600 hover:bg-slate-100 disabled:opacity-30"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>

          {/* Clickable center counter with matching-pages dropdown (or inline spinner status) */}
          <div ref={dropdownWrapRef} className="relative">
            {isSearchInFlight ? (
              <div
                title={inFlightStatusLabel}
                aria-label={inFlightStatusLabel}
                aria-live="polite"
                className="flex items-center justify-center px-1.5 py-0.5 rounded text-[11px] font-mono tabular-nums min-w-[46px] text-slate-600 select-none"
              >
                <Loader2 className="w-3 h-3 animate-spin text-blue-600 shrink-0" />
              </div>
            ) : (
              <button
                type="button"
                disabled={effectiveMatchCount === 0}
                onClick={() => setPagesDropdownOpen((prev) => !prev)}
                title={
                  effectiveMatchCount > 0
                    ? 'Click to list matching pages'
                    : 'No matching pages'
                }
                aria-expanded={pagesDropdownOpen}
                className={`px-1.5 py-0.5 rounded text-[11px] font-mono tabular-nums min-w-[46px] text-center transition-colors disabled:opacity-50 disabled:cursor-default ${
                  pagesDropdownOpen
                    ? 'bg-amber-100 text-amber-900 font-semibold ring-1 ring-amber-300'
                    : effectiveMatchCount > 0
                    ? 'text-slate-700 hover:bg-slate-100 hover:text-slate-950 cursor-pointer'
                    : 'text-slate-400'
                }`}
              >
                {effectiveMatchCount > 0
                  ? `${effectiveActiveIndex + 1}/${effectiveMatchCount}`
                  : '0/0'}
              </button>
            )}

            {pagesDropdownOpen && matchingPages.length > 0 && (
              <div
                data-no-drag="true"
                className="absolute right-0 top-full mt-1.5 w-64 max-h-72 overflow-y-auto bg-white border border-slate-300 rounded-lg shadow-xl py-1 z-50 cursor-default"
              >
                <div className="px-2.5 py-1 border-b border-slate-100 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                  <span>Matching Pages</span>
                  <span className="tabular-nums text-amber-700">
                    {matchingPages.length}{' '}
                    {matchingPages.length === 1 ? 'page' : 'pages'}
                  </span>
                </div>
                <div className="py-0.5">
                  {matchingPages.map((entry) => {
                    const isActive = entry.pageNumber === activeMatchPage;
                    const meta = sheetMetaMap?.get(entry.pageNumber);
                    const sheetNumber = meta?.sheetNumber ?? null;
                    const description = meta?.description ?? null;

                    return (
                      <button
                        key={entry.pageNumber}
                        type="button"
                        onClick={() => {
                          onJumpToMatchIndex?.(entry.firstMatchIndex);
                          setPagesDropdownOpen(false);
                        }}
                        className={`w-full px-2.5 py-1.5 flex items-center justify-between gap-2 text-left transition-colors ${
                          isActive
                            ? 'bg-amber-100/90 text-slate-950'
                            : 'text-slate-700 hover:bg-amber-50/70'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              className={`text-xs truncate ${
                                isActive ? 'font-bold text-amber-950' : 'font-semibold text-slate-800'
                              }`}
                            >
                              {isBlueprintMode && sheetNumber
                                ? sheetNumber
                                : `Page ${entry.pageNumber}`}
                            </span>
                            {isBlueprintMode && sheetNumber && (
                              <span className="text-[10px] text-slate-400 tabular-nums shrink-0">
                                p.{entry.pageNumber}
                              </span>
                            )}
                          </div>
                          {isBlueprintMode && description && (
                            <div className="text-[10px] text-slate-500 truncate leading-tight mt-0.5">
                              {description}
                            </div>
                          )}
                        </div>
                        <span className="bg-amber-500 text-white text-[10px] font-bold px-1.5 py-0.5 rounded-full tabular-nums leading-none shrink-0">
                          {entry.count}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={onNext}
            disabled={isSearchInFlight || effectiveMatchCount === 0}
            title="Next match (Enter)"
            aria-label="Next match"
            className="p-1 rounded text-slate-600 hover:bg-slate-100 disabled:opacity-30"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={handleNextMatchingPage}
            disabled={isSearchInFlight || matchingPages.length <= 1}
            title="Next page with matches"
            aria-label="Next page with matches"
            className="p-1 rounded text-slate-600 hover:bg-slate-100 disabled:opacity-30"
          >
            <ChevronsRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Pages preview panel toggle button */}
        {onTogglePagesPanel && (
          <button
            type="button"
            data-pages-panel-search-trigger="true"
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              onTogglePagesPanel({ left: rect.left, top: rect.bottom + 6 });
            }}
            title="Open Pages preview panel"
            aria-pressed={isPagesPanelOpen}
            className={`flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border transition-colors whitespace-nowrap ${
              isPagesPanelOpen
                ? 'bg-blue-50 text-blue-700 border-blue-300'
                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100 hover:text-slate-950'
            }`}
          >
            <Layers className="w-3 h-3" />
            <span>Pages</span>
          </button>
        )}

        <button
          type="button"
          onClick={onConvertMatchesToHighlights}
          disabled={isSearchInFlight || effectiveMatchCount === 0}
          title="Convert all matches into persistent Highlight annotations"
          className="flex items-center gap-1 px-2 py-1 text-[11px] font-semibold bg-amber-100 hover:bg-amber-200 text-amber-900 rounded disabled:opacity-40 whitespace-nowrap"
        >
          <Highlighter className="w-3 h-3" />
          <span>Highlight All</span>
        </button>
        <button
          type="button"
          onClick={onClose}
          title="Close search (Esc)"
          aria-label="Close search"
          className="p-1 rounded text-slate-500 hover:bg-slate-100"
        >
          <X className="w-3.5 h-3.5" />
        </button>

        {/* 2 px bottom indexing progress bar */}
        {searchIndexProgress && searchIndexProgress.totalPages > 0 && (
          <div
            aria-hidden="true"
            className={`pointer-events-none absolute inset-x-0 bottom-0 h-[2px] overflow-hidden rounded-b-md transition-opacity duration-300 ${
              searchIndexProgress.done ? 'opacity-0' : 'opacity-100'
            }`}
          >
            <div
              className="h-full bg-blue-600 transition-[width] duration-150 ease-out"
              style={{
                width: `${Math.max(
                  0,
                  Math.min(
                    100,
                    (searchIndexProgress.indexedPages /
                      Math.max(1, searchIndexProgress.totalPages)) *
                      100
                  )
                )}%`,
              }}
            />
          </div>
        )}

        {/* Delayed out-of-flow status sub-pill underneath the right edge */}
        {isSearchInFlight && showSlowSearchPill && !pagesDropdownOpen && (
          <div
            aria-hidden="true"
            className="absolute top-full right-0 mt-1 pointer-events-none select-none z-40 flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-white border border-slate-200/90 shadow-md text-[11px] font-mono tabular-nums text-slate-600 whitespace-nowrap"
          >
            <Loader2 className="w-2.5 h-2.5 animate-spin text-blue-600 shrink-0" />
            <span>{inFlightStatusLabel}</span>
          </div>
        )}
      </div>

          {showNoMatchesToolsBanner && onSearchToolsAndSettings && (
            <button
              type="button"
              data-no-drag="true"
              onClick={() => onSearchToolsAndSettings(query.trim())}
              className="flex items-center gap-1.5 max-w-full bg-white/95 hover:bg-indigo-50 border border-slate-300 hover:border-indigo-300 shadow-md rounded-md px-2.5 py-1.5 text-[11px] text-slate-700 hover:text-indigo-800 transition-colors cursor-pointer"
            >
              <Search className="w-3 h-3 text-indigo-600 shrink-0" />
              <span className="truncate">
                No matches in PDF — Search HezPDF tools &amp; settings for{' '}
                <strong className="font-semibold">&ldquo;{query.trim()}&rdquo;</strong>
              </span>
              <ArrowRight className="w-3 h-3 text-indigo-600 shrink-0" />
            </button>
          )}

          {showScannedOcrPrompt && (
            <div
              data-no-drag="true"
              className="flex items-center justify-between gap-2 max-w-full bg-amber-50 border border-amber-300 shadow-md rounded-md px-2.5 py-1.5 text-[11px] text-amber-950"
            >
              <span>Run OCR to search scanned text</span>
              <div className="flex items-center gap-1.5 shrink-0">
                {onRunOcrModeForSearch && (
                  <button
                    type="button"
                    disabled={ocrRunningForSearch}
                    onClick={() => onRunOcrModeForSearch('fast')}
                    className="px-2 py-0.5 rounded border border-amber-300 bg-white hover:bg-amber-100 text-amber-950 font-medium disabled:opacity-50 whitespace-nowrap"
                  >
                    {ocrRunningForSearch ? 'Running...' : 'Fast OCR'}
                  </button>
                )}
                {(onRunOcrModeForSearch || onRunOcrForSearch) && (
                  <button
                    type="button"
                    disabled={ocrRunningForSearch}
                    onClick={() =>
                      onRunOcrModeForSearch ? onRunOcrModeForSearch('accurate') : onRunOcrForSearch?.()
                    }
                    className="flex items-center gap-1 px-2 py-0.5 rounded bg-blue-600 hover:bg-blue-700 text-white font-semibold disabled:opacity-50 whitespace-nowrap"
                  >
                    <ScanText className="w-3 h-3" />
                    <span>{ocrRunningForSearch ? 'Running...' : 'Run OCR'}</span>
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </OverlayPortal>
  );
};

// =========================================================================
// 6. CLIPBOARD & SNAPSHOT MODAL
// =========================================================================
export const ClipboardModal: React.FC<{
  clipboard: ClipboardPayload | null;
  history?: ClipboardPayload[];
  onClose: () => void;
  onPasteAtCursor: (item?: ClipboardPayload) => void;
  onPasteInPlace: (item?: ClipboardPayload) => void;
  onPasteInView: (item?: ClipboardPayload) => void;
  onClear: () => void;
  onSelectHistoryItem?: (item: ClipboardPayload) => void;
  onRemoveHistoryItem?: (item: ClipboardPayload) => void;
  onClearHistory?: () => void;
}> = ({
  clipboard,
  history = [],
  onClose,
  onPasteAtCursor,
  onPasteInPlace,
  onPasteInView,
  onClear,
  onSelectHistoryItem,
  onRemoveHistoryItem,
  onClearHistory,
}) => {
  const isSameClipItem = (a: ClipboardPayload | null, b: ClipboardPayload): boolean => {
    if (!a) return false;
    if (a.id && b.id) return a.id === b.id;
    return a.timestamp === b.timestamp && a.kind === b.kind && a.label === b.label;
  };

  return (
    <ModalShell title="Workspace Clipboard" onClose={onClose}>
      <div className="space-y-4">
        {!clipboard ? (
          <div className="py-5 text-center space-y-1.5 bg-slate-50/70 border border-slate-200 rounded-md px-3">
            <p className="text-xs font-medium text-slate-700">
              {history.length > 0 ? 'No active clipboard item selected' : 'Clipboard is empty'}
            </p>
            <p className="text-[11px] text-slate-500">
              {history.length > 0
                ? 'Select an item from History below to preview or paste it onto the page.'
                : 'Use Select Text, Snapshot, or Duplicate Annotation to copy content here.'}
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span className="font-medium text-slate-700 truncate pr-2">
                {clipboard.label}
                {clipboard.pdfWidth && clipboard.pdfHeight
                  ? ` (${Math.round(clipboard.pdfWidth)} × ${Math.round(clipboard.pdfHeight)} pt · 1:1)`
                  : ''}
              </span>
              <span className="font-mono text-[11px] shrink-0">
                {new Date(clipboard.timestamp).toLocaleTimeString()}
              </span>
            </div>

            {clipboard.kind === 'image' && clipboard.imageDataUrl && (
              <div
                data-pdf-paper="true"
                className="border border-slate-200 rounded-md p-2 bg-slate-50 flex justify-center max-h-52 overflow-hidden"
              >
                <img
                  data-pdf-paper="true"
                  src={clipboard.imageDataUrl}
                  alt="Captured snapshot"
                  className="max-h-48 object-contain"
                />
              </div>
            )}

            {clipboard.kind === 'text' && clipboard.text && (
              <div className="p-2.5 bg-slate-50 border border-slate-200 rounded text-xs text-slate-800 max-h-36 overflow-y-auto whitespace-pre-wrap">
                {clipboard.text}
              </div>
            )}

            {clipboard.kind === 'annotation' && (
              <div className="p-2.5 bg-slate-50 border border-slate-200 rounded text-xs text-slate-700 flex items-center gap-2">
                <Layers className="w-4 h-4 text-blue-600 shrink-0" />
                <span className="truncate">
                  {clipboard.annotations && clipboard.annotations.length > 1
                    ? `${clipboard.annotations.length} copied markups ready to paste`
                    : clipboard.annotation?.text
                    ? clipboard.annotation.text
                    : `${clipboard.label} ready to paste`}
                </span>
              </div>
            )}

            <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100 flex-wrap">
              <button
                type="button"
                onClick={onClear}
                className="px-2.5 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50 rounded-md"
              >
                Clear
              </button>
              <div className="flex items-center gap-1.5 flex-wrap justify-end">
                {clipboard.kind === 'image' && clipboard.imageDataUrl && (
                  <>
                    <a
                      href={clipboard.imageDataUrl}
                      download={`snapshot-${Date.now()}.png`}
                      className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium border border-slate-300 rounded-md text-slate-700 hover:bg-slate-50"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Save PNG</span>
                    </a>
                    <button
                      type="button"
                      onClick={() => onPasteAtCursor()}
                      className="px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md"
                    >
                      Paste at Cursor
                    </button>
                  </>
                )}
                {clipboard.kind === 'text' && (
                  <button
                    type="button"
                    onClick={() => onPasteAtCursor()}
                    className="px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md"
                  >
                    Paste as Typewriter
                  </button>
                )}
                {clipboard.kind === 'annotation' && (
                  <>
                    <button
                      type="button"
                      onClick={() => onPasteInView()}
                      title="Paste keeping horizontal position and centering vertically in view"
                      className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-300 rounded-md transition-colors"
                    >
                      Paste in View
                    </button>
                    <button
                      type="button"
                      onClick={() => onPasteInPlace()}
                      title="Paste at exact original coordinates on the current page"
                      className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-300 rounded-md transition-colors"
                    >
                      Paste in Place
                    </button>
                    <button
                      type="button"
                      onClick={() => onPasteAtCursor()}
                      title="Start live cursor preview and click anywhere on a page to place"
                      className="px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md transition-colors"
                    >
                      Paste at Cursor
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Scrollable Clipboard History (up to 15 recent items) */}
        {history.length > 0 && (
          <div className="pt-3 border-t border-slate-200 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                History ({history.length})
              </span>
              <span className="text-[10px] text-slate-400">Last 15 items</span>
            </div>

            <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-md bg-white">
              {history.map((item, idx) => {
                const isActive = isSameClipItem(clipboard, item);
                const textSnippet =
                  item.kind === 'text'
                    ? (item.text || '').replace(/\s+/g, ' ').trim()
                    : item.kind === 'annotation'
                    ? item.annotations && item.annotations.length > 1
                      ? `${item.annotations.length} markups`
                      : (item.annotation?.text || '').replace(/\s+/g, ' ').trim()
                    : item.pdfWidth && item.pdfHeight
                    ? `${Math.round(item.pdfWidth)} × ${Math.round(item.pdfHeight)} pt`
                    : '';

                return (
                  <div
                    key={item.id || `${item.timestamp}-${idx}`}
                    onClick={() => onSelectHistoryItem?.(item)}
                    className={`px-2.5 py-2 cursor-pointer transition-colors space-y-1.5 ${
                      isActive ? 'bg-blue-50/80' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      {/* Mini Thumbnail or Kind Icon */}
                      {item.kind === 'image' && item.imageDataUrl ? (
                        <div
                          data-pdf-paper="true"
                          className="w-9 h-9 rounded border border-slate-200 bg-white overflow-hidden flex items-center justify-center shrink-0"
                        >
                          <img
                            data-pdf-paper="true"
                            src={item.imageDataUrl}
                            alt={item.label}
                            className="max-w-full max-h-full object-contain"
                          />
                        </div>
                      ) : (
                        <div
                          className={`w-8 h-8 rounded border flex items-center justify-center shrink-0 ${
                            isActive
                              ? 'bg-blue-100/80 border-blue-200 text-blue-700'
                              : 'bg-slate-100 border-slate-200 text-slate-500'
                          }`}
                        >
                          {item.kind === 'text' ? (
                            <FileText className="w-4 h-4" />
                          ) : (
                            <Layers className="w-4 h-4" />
                          )}
                        </div>
                      )}

                      {/* Label, snippet, and timestamp */}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className={`text-xs font-medium truncate ${
                              isActive ? 'text-blue-900' : 'text-slate-800'
                            }`}
                          >
                            {item.label}
                          </span>
                          {isActive && (
                            <span className="px-1 py-px text-[9px] font-semibold uppercase rounded bg-blue-600 text-white shrink-0">
                              Active
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 text-[10px] text-slate-500 mt-0.5 min-w-0">
                          {textSnippet && <span className="truncate">{textSnippet}</span>}
                          <span className="font-mono text-slate-400 shrink-0 ml-auto">
                            {new Date(item.timestamp).toLocaleTimeString()}
                          </span>
                        </div>
                      </div>

                      {onRemoveHistoryItem && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onRemoveHistoryItem(item);
                          }}
                          title="Remove from clipboard history"
                          aria-label={`Remove ${item.label} from clipboard history`}
                          className="p-1 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded transition-colors shrink-0"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>

                    {/* Compact Paste Action Row */}
                    <div className="flex items-center gap-1.5 pl-10 flex-wrap">
                      {item.kind === 'annotation' && (
                        <>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onPasteAtCursor(item);
                            }}
                            className="px-2 py-0.5 text-[10px] font-semibold text-blue-700 bg-blue-50 hover:bg-blue-600 hover:text-white border border-blue-200 hover:border-blue-600 rounded transition-colors"
                          >
                            Paste at Cursor
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onPasteInPlace(item);
                            }}
                            className="px-2 py-0.5 text-[10px] font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 rounded transition-colors"
                          >
                            Paste in Place
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onPasteInView(item);
                            }}
                            className="px-2 py-0.5 text-[10px] font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 rounded transition-colors"
                          >
                            Paste in View
                          </button>
                        </>
                      )}
                      {item.kind === 'image' && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onPasteAtCursor(item);
                          }}
                          className="px-2 py-0.5 text-[10px] font-semibold text-blue-700 bg-blue-50 hover:bg-blue-600 hover:text-white border border-blue-200 hover:border-blue-600 rounded transition-colors"
                        >
                          Paste at Cursor
                        </button>
                      )}
                      {item.kind === 'text' && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onPasteAtCursor(item);
                          }}
                          className="px-2 py-0.5 text-[10px] font-semibold text-blue-700 bg-blue-50 hover:bg-blue-600 hover:text-white border border-blue-200 hover:border-blue-600 rounded transition-colors"
                        >
                          Paste as Typewriter
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {onClearHistory && (
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={onClearHistory}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-red-600 hover:bg-red-50 rounded transition-colors"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>Clear History</span>
                </button>
              </div>
            )}
          </div>
        )}

        {/* Compact Paste Placement Rules reference */}
        <div className="pt-2.5 border-t border-slate-200">
          <div className="bg-slate-50/80 border border-slate-200/80 rounded-md px-3 py-2 space-y-1">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Paste Placement Rules
            </div>
            <ul className="space-y-0.5 text-[11px] leading-snug text-slate-600">
              <li>
                <span className="font-semibold text-slate-700">Annotations (Ctrl+V):</span>{' '}
                Always shows a live cursor preview with snapping for single or multiple items — click anywhere on a page to place (hold Ctrl to bypass snap).
              </li>
              <li>
                <span className="font-semibold text-slate-700">External text / images:</span>{' '}
                Plain text opens Typewriter preview; images show cursor preview.
              </li>
              <li>
                <span className="font-semibold text-slate-700">Exact coordinates:</span>{' '}
                Use the Clipboard buttons or right-click any page for Paste Here and Paste in Place anytime.
              </li>
            </ul>
          </div>
        </div>
      </div>
    </ModalShell>
  );
};

// =========================================================================
// 7. GLOBAL SNAPPING PROXIMITY SETTINGS & INTERACTIVE DEBUG INSPECTOR
// =========================================================================
type DebugFilterMode =
  | 'all'
  | 'prose'
  | 'line-equivalent'
  | 'horz-lines'
  | 'vert-lines'
  | 'raster-line';

function formatByteSize(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

interface SettingsWindowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

type SettingsWindowResizeEdge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

let lastSnapSettingsWindowRect: { x: number; y: number; width: number; height: number } | null =
  null;

function computeDefaultSettingsWindowRect(): SettingsWindowRect {
  if (typeof window === 'undefined') {
    return { x: 24, y: 80, width: 700, height: 680 };
  }
  const { vw, vh, ribbonBottom } = getViewportAndRibbonBounds();
  const rawWidth = Math.min(720, Math.max(460, vw - 32));
  const width = Math.min(rawWidth, Math.max(320, vw - 16));
  const availableH = Math.max(240, vh - ribbonBottom - BOTTOM_VIEWPORT_MARGIN_PX);
  const pos = computeTopCenterModalPosition(width, availableH, true);
  return { x: pos.x, y: pos.y, width, height: availableH };
}

function clampSettingsWindowRect(rect: SettingsWindowRect): SettingsWindowRect {
  if (typeof window === 'undefined') return rect;
  const minW = Math.min(440, Math.max(300, window.innerWidth - 16));
  const maxW = Math.max(minW, window.innerWidth - 16);
  const minH = Math.min(320, Math.max(240, window.innerHeight - 16));
  const maxH = Math.max(minH, window.innerHeight - 16);
  const width = Math.max(minW, Math.min(maxW, Math.round(rect.width)));
  const height = Math.max(minH, Math.min(maxH, Math.round(rect.height)));
  const minVisibleX = Math.min(120, Math.round(width * 0.5), Math.max(48, window.innerWidth - 32));
  const minX = minVisibleX - width;
  const maxX = window.innerWidth - minVisibleX;
  const x = Math.max(minX, Math.min(maxX, Math.round(rect.x)));
  const minY = 0;
  const maxY = Math.max(0, window.innerHeight - height - BOTTOM_VIEWPORT_MARGIN_PX);
  const y = Math.max(minY, Math.min(maxY, Math.round(rect.y)));
  return { x, y, width, height };
}

export const SnapSettingsModal: React.FC<{
  proximity: SnapProximitySettings;
  onChange: (next: SnapProximitySettings) => void;
  onResetDefaults: () => void;
  onClose: () => void;
  pdfDoc?: PDFDocumentProxy | null;
  currentPage?: number;
  numPages?: number;
  activeTab?: 'general' | 'proximity' | 'groups' | 'inspector' | 'ocr' | 'performance';
  onTabChange: (
    tab: 'general' | 'proximity' | 'groups' | 'inspector' | 'ocr' | 'performance'
  ) => void;
  activeDebugHighlight: DebugHighlightSelection | null;
  onSelectDebugHighlight: (sel: DebugHighlightSelection | null) => void;
  detectedLinesByPage?: Record<number, VectorLineSnapTarget[]>;
  showRasterLineDebugOverlay?: boolean;
  onToggleRasterLineDebugOverlay?: () => void;
  showVectorLineDebugOverlay?: boolean;
  onToggleVectorLineDebugOverlay?: () => void;
  showLineEquivDebugOverlay?: boolean;
  onToggleLineEquivDebugOverlay?: () => void;
  ocrBlocks?: OcrResultBlock[];
  ocrPageMeta?: Record<number, OcrPageState>;
  ocrPageDiagnostics?: OcrRunDiagnostics | null;
  prevOcrPageDiagnostics?: OcrRunDiagnostics | null;
  lastOcrDiagnostics?: OcrRunDiagnostics | null;
  deskewPageDiagnostics?: DeskewRunDiagnostics | null;
  deskewDiagnosticsByPage?: Record<number, DeskewRunDiagnostics>;
  deskewBatchSummary?: DeskewBatchSummary | null;
  activeOcrJob?: OcrJobState | null;
  ocrSpaceGapMultiplier?: number;
  onChangeOcrSpaceGapMultiplier?: (next: number) => void;
  onRunPageOcr?: (mode: OcrSpeedMode) => void;
  importedPageGroups?: ImportedPageGroup[];
  onJumpToPage?: (page: number) => void;
  onTogglePinPageGroup?: (groupId: string) => void;
  onRotatePageGroup?: (groupId: string, deltaDeg: number) => void;
  onExtractPageGroup?: (groupId: string) => void;
  onDeletePageGroup?: (groupId: string) => void;
  generalSettings?: GeneralAppSettings;
  onChangeGeneralSettings?: (next: GeneralAppSettings) => void;
  onResetGeneralSettings?: () => void;
  sampleFileName?: string;
  getMemoryBreakdown?: () => MemoryBreakdownSnapshot;
  onResetGpuCrashCap?: () => void;
  activityMonitorManualOpen?: boolean;
  onToggleActivityMonitor?: () => void;
  hardwareInfo?: DesktopHardwareInfo | null;
  renderEngineStatus?: DesktopRenderEngineStatus | null;
  hasDesktopHardwareTelemetry?: boolean;
  computedAutoRamTargetMb?: number | null;
  getPerformanceDiagnostics?: () => PerformanceDiagnosticsSnapshot;
  onResetTileDiagnostics?: () => void;
  currentScale?: number;
  distanceScale?: DistanceScale;
  showUnsnappedCrosshairs?: boolean;
  onToggleUnsnappedCrosshairs?: () => void;
  initialTab?: SettingsTabId;
  onOpenCommandPaletteWithQuery?: (query: string) => void;
  onOpenCustomizeRibbon?: () => void;
}> = ({
  proximity,
  onChange,
  onResetDefaults,
  onClose,
  pdfDoc = null,
  currentPage = 1,
  numPages = 0,
  activeTab = 'general',
  onTabChange,
  activeDebugHighlight,
  onSelectDebugHighlight,
  detectedLinesByPage = {},
  showRasterLineDebugOverlay = false,
  onToggleRasterLineDebugOverlay,
  showVectorLineDebugOverlay = false,
  onToggleVectorLineDebugOverlay,
  showLineEquivDebugOverlay = false,
  onToggleLineEquivDebugOverlay,
  ocrBlocks = [],
  ocrPageMeta = {},
  ocrPageDiagnostics = null,
  prevOcrPageDiagnostics = null,
  lastOcrDiagnostics = null,
  deskewPageDiagnostics = null,
  deskewDiagnosticsByPage = {},
  deskewBatchSummary = null,
  activeOcrJob = null,
  ocrSpaceGapMultiplier = 0.75,
  onChangeOcrSpaceGapMultiplier,
  onRunPageOcr,
  importedPageGroups = [],
  onJumpToPage,
  onTogglePinPageGroup,
  onRotatePageGroup,
  onExtractPageGroup,
  onDeletePageGroup,
  generalSettings = DEFAULT_GENERAL_APP_SETTINGS,
  onChangeGeneralSettings,
  onResetGeneralSettings,
  sampleFileName = 'Document.pdf',
  getMemoryBreakdown,
  onResetGpuCrashCap,
  activityMonitorManualOpen = false,
  onToggleActivityMonitor,
  hardwareInfo = null,
  renderEngineStatus = null,
  hasDesktopHardwareTelemetry = false,
  computedAutoRamTargetMb = null,
  getPerformanceDiagnostics,
  onResetTileDiagnostics,
  currentScale = 1,
  distanceScale,
  showUnsnappedCrosshairs = true,
  onToggleUnsnappedCrosshairs,
  initialTab,
  onOpenCommandPaletteWithQuery,
  onOpenCustomizeRibbon,
}) => {
  const [settingsSearchQuery, setSettingsSearchQuery] = useState<string>('');
  const [settingsSearchOpen, setSettingsSearchOpen] = useState<boolean>(false);
  const [settingsSearchIdx, setSettingsSearchIdx] = useState<number>(0);
  const settingsSearchWrapRef = useRef<HTMLDivElement | null>(null);
  const settingsSearchInputRef = useRef<HTMLInputElement | null>(null);
  const appliedInitialTabRef = useRef<boolean>(false);

  useEffect(() => {
    if (initialTab && !appliedInitialTabRef.current) {
      appliedInitialTabRef.current = true;
      onTabChange(initialTab);
    }
  }, [initialTab, onTabChange]);

  const settingsSearchItems = useMemo<CommandItem[]>(
    () =>
      SETTINGS_SEARCH_CATALOG.map((entry) => ({
        id: entry.id,
        title: entry.title,
        category: 'Setting' as const,
        location: entry.location,
        keywords: entry.keywords,
        settingsTabId: entry.settingsTabId,
        popular: entry.popular,
        run: () => {
          onTabChange(entry.settingsTabId);
          if (entry.spotlightTargetId === 'settings-page-groups') {
            setPageGroupsBoxExpanded(true);
          } else if (entry.spotlightTargetId === 'settings-blueprint-sort-cache') {
            setSortCacheOrderBoxExpanded(true);
          }
          if (entry.spotlightTargetId) {
            spotlightUiTarget(entry.spotlightTargetId, { label: entry.title });
          }
        },
      })),
    [onTabChange]
  );

  const settingsSearchResults = useMemo(
    () =>
      searchCommands(settingsSearchItems, settingsSearchQuery, {
        category: 'Setting',
        limit: 12,
      }),
    [settingsSearchItems, settingsSearchQuery]
  );

  useEffect(() => {
    setSettingsSearchIdx(0);
  }, [settingsSearchQuery]);

  useEffect(() => {
    if (!settingsSearchOpen) return;
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (target && settingsSearchWrapRef.current?.contains(target)) return;
      setSettingsSearchOpen(false);
    };
    window.addEventListener('mousedown', handleOutside);
    return () => window.removeEventListener('mousedown', handleOutside);
  }, [settingsSearchOpen]);

  const [debugFilter, setDebugFilter] = useState<DebugFilterMode>('all');
  const [debugSearch, setDebugSearch] = useState<string>('');
  const [snapshot, setSnapshot] = useState<PageDebugSnapshot | null>(null);
  const [loadingDebug, setLoadingDebug] = useState<boolean>(false);
  const [copiedAllJson, setCopiedAllJson] = useState<boolean>(false);
  const [copiedTabJson, setCopiedTabJson] = useState<boolean>(false);

  // OCR Debug Tab state
  const [liveModelCache, setLiveModelCache] = useState<OcrModelAssetStatus[]>([]);
  const [loadingOcrCache, setLoadingOcrCache] = useState<boolean>(false);
  const [ocrSearch, setOcrSearch] = useState<string>('');
  const [ocrRawViewMode, setOcrRawViewMode] = useState<'table' | 'dump'>('table');
  const [copiedOcrDiagnostics, setCopiedOcrDiagnostics] = useState<boolean>(false);
  const [copiedOcrFullDiagnostics, setCopiedOcrFullDiagnostics] = useState<boolean>(false);
  const [copiedRawDump, setCopiedRawDump] = useState<boolean>(false);
  const [memoryBreakdown, setMemoryBreakdown] = useState<MemoryBreakdownSnapshot | null>(() =>
    getMemoryBreakdown ? getMemoryBreakdown() : null
  );
  const [perfDiagnostics, setPerfDiagnostics] = useState<PerformanceDiagnosticsSnapshot | null>(
    () => (getPerformanceDiagnostics ? getPerformanceDiagnostics() : null)
  );
  const [copiedPerformanceReport, setCopiedPerformanceReport] = useState<boolean>(false);
  const [isPerformanceDefaultTab, setIsPerformanceDefaultTab] = useState<boolean>(() => {
    try {
      return localStorage.getItem('hezpdf_settings_default_tab') === 'performance';
    } catch {
      return false;
    }
  });
  const [appUpdateState, setAppUpdateState] = useState<AppUpdateState>(() => getAppUpdateState());
  const [restartingForUpdate, setRestartingForUpdate] = useState<boolean>(false);
  const [pageGroupsBoxExpanded, setPageGroupsBoxExpanded] = useState<boolean>(false);
  const [sortCacheOrderBoxExpanded, setSortCacheOrderBoxExpanded] = useState<boolean>(false);

  const cacheSortScrollRef = useRef<HTMLDivElement | null>(null);
  const cacheSortRowRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const [cacheSortDragState, setCacheSortDragState] = useState<RowDragState | null>(null);
  const cacheSortDragStateRef = useRef<RowDragState | null>(null);
  cacheSortDragStateRef.current = cacheSortDragState;

  const [cacheSortContextMenu, setCacheSortContextMenu] = useState<{
    key: string;
    idx: number;
    x: number;
    y: number;
  } | null>(null);

  const [pagesButtonSpotlightRect, setPagesButtonSpotlightRect] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);

  const blueprintCacheSortOrder = useMemo(() => {
    const raw = generalSettings.blueprintCacheSortOrder;
    const validSet = new Set<string>(DEFAULT_BLUEPRINT_CACHE_SORT_ORDER);
    const seen = new Set<string>();
    const list: string[] = [];
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (typeof item !== 'string') continue;
        const norm = item.trim().toUpperCase();
        if (validSet.has(norm) && !seen.has(norm)) {
          seen.add(norm);
          list.push(norm);
        }
      }
    }
    for (const defKey of DEFAULT_BLUEPRINT_CACHE_SORT_ORDER) {
      if (!seen.has(defKey)) {
        seen.add(defKey);
        list.push(defKey);
      }
    }
    return list;
  }, [generalSettings.blueprintCacheSortOrder]);

  const blueprintCacheSortOrderRef = useRef<string[]>(blueprintCacheSortOrder);
  blueprintCacheSortOrderRef.current = blueprintCacheSortOrder;

  const handleMoveBlueprintCacheSortEntry = useCallback(
    (fromIdx: number, toIdx: number) => {
      if (
        fromIdx < 0 ||
        toIdx < 0 ||
        fromIdx >= blueprintCacheSortOrder.length ||
        toIdx >= blueprintCacheSortOrder.length ||
        fromIdx === toIdx
      ) {
        return;
      }
      const nextOrder = [...blueprintCacheSortOrder];
      const [moved] = nextOrder.splice(fromIdx, 1);
      nextOrder.splice(toIdx, 0, moved);
      onChangeGeneralSettings?.({
        ...generalSettings,
        blueprintCacheSortEnabled: true,
        blueprintCacheSortOrder: nextOrder,
      });
    },
    [blueprintCacheSortOrder, generalSettings, onChangeGeneralSettings]
  );

  const handleMoveBlueprintCacheSortEntryRef = useRef(handleMoveBlueprintCacheSortEntry);
  handleMoveBlueprintCacheSortEntryRef.current = handleMoveBlueprintCacheSortEntry;

  const handleMoveBlueprintCacheSortRelativeToOther = useCallback(
    (key: string, placement: 'above' | 'below') => {
      if (key === BLUEPRINT_CACHE_OTHER_KEY) return;
      const fromIdx = blueprintCacheSortOrder.indexOf(key);
      if (fromIdx < 0) return;
      const nextOrder = [...blueprintCacheSortOrder];
      nextOrder.splice(fromIdx, 1);
      const otherIdx = nextOrder.indexOf(BLUEPRINT_CACHE_OTHER_KEY);
      if (otherIdx < 0) return;
      const insertIdx = placement === 'above' ? otherIdx : otherIdx + 1;
      nextOrder.splice(insertIdx, 0, key);
      const changed = nextOrder.some((k, i) => k !== blueprintCacheSortOrder[i]);
      if (!changed && generalSettings.blueprintCacheSortEnabled) return;
      onChangeGeneralSettings?.({
        ...generalSettings,
        blueprintCacheSortEnabled: true,
        blueprintCacheSortOrder: nextOrder,
      });
    },
    [blueprintCacheSortOrder, generalSettings, onChangeGeneralSettings]
  );

  // Pointer-based drag reordering for Sort Cache Order rows
  useEffect(() => {
    if (!cacheSortDragState) return;

    let rafId = 0;

    const computeDropGap = (clientY: number): number => {
      const list = blueprintCacheSortOrderRef.current;
      for (let i = 0; i < list.length; i++) {
        const el = cacheSortRowRefs.current[list[i]];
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
      const ds = cacheSortDragStateRef.current;
      const container = cacheSortScrollRef.current;
      if (!ds || !container) return;
      const cRect = container.getBoundingClientRect();
      const edgeZone = 38;
      let delta = 0;
      if (ds.pointerY < cRect.top + edgeZone) {
        delta = -Math.max(3, Math.round(((cRect.top + edgeZone - ds.pointerY) / edgeZone) * 10));
      } else if (ds.pointerY > cRect.bottom - edgeZone) {
        delta = Math.max(
          3,
          Math.round(((ds.pointerY - (cRect.bottom - edgeZone)) / edgeZone) * 10)
        );
      }
      if (delta !== 0) {
        container.scrollTop += delta;
        const nextGap = computeDropGap(ds.pointerY);
        setCacheSortDragState((prev) => (prev ? { ...prev, dropGapIdx: nextGap } : null));
      }
      rafId = window.requestAnimationFrame(tickAutoScroll);
    };

    rafId = window.requestAnimationFrame(tickAutoScroll);

    const handlePointerMove = (e: PointerEvent) => {
      const nextGap = computeDropGap(e.clientY);
      setCacheSortDragState((prev) =>
        prev
          ? {
              ...prev,
              pointerX: e.clientX,
              pointerY: e.clientY,
              dropGapIdx: nextGap,
            }
          : null
      );
    };

    const handlePointerUp = () => {
      const ds = cacheSortDragStateRef.current;
      setCacheSortDragState(null);
      if (!ds) return;
      const targetIdx = ds.dropGapIdx > ds.fromIdx ? ds.dropGapIdx - 1 : ds.dropGapIdx;
      if (targetIdx !== ds.fromIdx) {
        handleMoveBlueprintCacheSortEntryRef.current(ds.fromIdx, targetIdx);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setCacheSortDragState(null);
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
  }, [Boolean(cacheSortDragState)]);

  const startCacheSortRowDrag = (
    e: React.PointerEvent<HTMLElement>,
    idx: number,
    key: string
  ) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    setCacheSortContextMenu(null);
    const rowEl = cacheSortRowRefs.current[key];
    const rect = rowEl?.getBoundingClientRect();
    setCacheSortDragState({
      fromIdx: idx,
      entryId: key,
      pointerX: e.clientX,
      pointerY: e.clientY,
      rowOffsetX: rect ? e.clientX - rect.left : 20,
      rowOffsetY: rect ? e.clientY - rect.top : 16,
      rowWidth: rect ? rect.width : 360,
      dropGapIdx: idx,
    });
  };

  // Close Sort Cache Order context menu on outside click, Escape, or scroll
  useEffect(() => {
    if (!cacheSortContextMenu) return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-cache-sort-context-menu="true"]')) return;
      setCacheSortContextMenu(null);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setCacheSortContextMenu(null);
      }
    };
    const handleScroll = () => setCacheSortContextMenu(null);
    window.addEventListener('pointerdown', handlePointerDown, { capture: true });
    window.addEventListener('keydown', handleKeyDown, { capture: true });
    window.addEventListener('scroll', handleScroll, { capture: true });
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, { capture: true });
      window.removeEventListener('keydown', handleKeyDown, { capture: true });
      window.removeEventListener('scroll', handleScroll, { capture: true });
    };
  }, [Boolean(cacheSortContextMenu)]);

  // Persistent "Show me where" spotlight on [data-pages-button-target="true"] (no timeout)
  useEffect(() => {
    if (!pagesButtonSpotlightRect) return;
    const targetEl = document.querySelector<HTMLElement>('[data-pages-button-target="true"]');
    if (!targetEl) {
      setPagesButtonSpotlightRect(null);
      return;
    }

    const updateRect = () => {
      const el = document.querySelector<HTMLElement>('[data-pages-button-target="true"]');
      if (!el) {
        setPagesButtonSpotlightRect(null);
        return;
      }
      const r = el.getBoundingClientRect();
      setPagesButtonSpotlightRect({
        left: r.left,
        top: r.top,
        width: r.width,
        height: r.height,
      });
    };

    const handleTargetClickCapture = (e: MouseEvent) => {
      const clicked = e.target as HTMLElement | null;
      if (clicked?.closest('input')) {
        return;
      }
      setPagesButtonSpotlightRect(null);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPagesButtonSpotlightRect(null);
      }
    };

    targetEl.addEventListener('click', handleTargetClickCapture, { capture: true });
    window.addEventListener('resize', updateRect);
    window.addEventListener('scroll', updateRect, { capture: true });
    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => {
      targetEl.removeEventListener('click', handleTargetClickCapture, { capture: true });
      window.removeEventListener('resize', updateRect);
      window.removeEventListener('scroll', updateRect, { capture: true });
      window.removeEventListener('keydown', handleKeyDown, { capture: true });
    };
  }, [Boolean(pagesButtonSpotlightRect)]);

  useEffect(() => {
    setAppUpdateState(getAppUpdateState());
    const unsubscribe = subscribeAppUpdateState((nextState) => {
      setAppUpdateState(nextState);
    });
    return () => {
      unsubscribe();
      resetTransientAppUpdateStatus();
    };
  }, []);

  useEffect(() => {
    if (activeTab === 'general' && isTauriRuntime()) {
      void refreshCurrentAppVersion();
    }
  }, [activeTab]);

  useEffect(() => {
    if (activeTab !== 'performance') return;
    const refresh = () => {
      if (getMemoryBreakdown) {
        setMemoryBreakdown(getMemoryBreakdown());
      }
      if (getPerformanceDiagnostics) {
        setPerfDiagnostics(getPerformanceDiagnostics());
      }
    };
    refresh();
    const id = window.setInterval(refresh, 1200);
    return () => window.clearInterval(id);
  }, [
    activeTab,
    getMemoryBreakdown,
    getPerformanceDiagnostics,
    generalSettings.pageCacheBudgetMb,
    generalSettings.ramBudgetMode,
    computedAutoRamTargetMb,
  ]);

  // Unified floating window geometry (session-only; resets on full reload)
  const settingsWindowRef = useRef<HTMLDivElement | null>(null);
  const [windowRect, setWindowRect] = useState<SettingsWindowRect>(() =>
    computeDefaultSettingsWindowRect()
  );
  const dragRef = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);
  const rowRefs = useRef<Record<string, HTMLTableRowElement | null>>({});

  const settingsCommitAnchorBridgeRef = useRef<
    ((overrideRect?: { x: number; y: number; width?: number; height?: number }) => void) | undefined
  >(undefined);

  const {
    isBottomDocked: settingsBottomDocked,
    handleResizePointerDown: handleSettingsResizePointerDown,
    resetSize: resetSettingsSize,
    modalSizeStyle: settingsModalSizeStyle,
  } = useModalResize({
    id: 'snap-settings-modal',
    panelRef: settingsWindowRef,
    open: true,
    position: { x: windowRect.x, y: windowRect.y },
    setPosition: (pos) =>
      setWindowRect((prev) =>
        prev.x === pos.x && prev.y === pos.y ? prev : { ...prev, x: pos.x, y: pos.y }
      ),
    defaultSize: { width: windowRect.width, height: 680 },
    initialAutoHeight: false,
    minWidth: 440,
    minHeight: 320,
    commitCurrentAnchor: (overrideRect) => settingsCommitAnchorBridgeRef.current?.(overrideRect),
    onResize: (next) => {
      setWindowRect({
        x: next.x,
        y: next.y,
        width: next.width,
        height: next.height,
      });
    },
  });

  const {
    touchingEdges: settingsTouchingEdges,
    flatCorners: settingsFlatCorners,
    beginDrag: beginSettingsDrag,
    applyDrag: applySettingsDrag,
    endDrag: endSettingsDrag,
    commitCurrentAnchor: commitSettingsAnchor,
  } = useUiPanelSnap({
    id: 'snap-settings-modal',
    enabled: true,
    panelRef: settingsWindowRef,
    isModalWithBackdrop: false,
    persistAnchor: false,
    initialPlacement: 'top-center',
    isBottomDocked: settingsBottomDocked,
    defaultSize: { width: windowRect.width, height: windowRect.height },
    position: { x: windowRect.x, y: windowRect.y },
    onPositionChange: (pos) => {
      setWindowRect((prev) =>
        prev.x === pos.x && prev.y === pos.y
          ? prev
          : { ...prev, x: pos.x, y: pos.y }
      );
    },
  });

  settingsCommitAnchorBridgeRef.current = commitSettingsAnchor;

  useEffect(() => {
    lastSnapSettingsWindowRect = windowRect;
  }, [windowRect]);

  const inspectPageNumber = activeDebugHighlight?.pageNumber ?? currentPage;
  const pageRasterLines = detectedLinesByPage[inspectPageNumber] || [];

  const hasDocLoaded = Boolean(pdfDoc || numPages > 0);

  const loadDebugSnapshot = useCallback(async () => {
    if (!hasDocLoaded) {
      setSnapshot(null);
      return;
    }
    setLoadingDebug(true);
    try {
      const doc = pdfDoc ?? (await ensurePdfJsDoc(undefined, 'debug-inspector-snapshot'));
      if (!doc) {
        setSnapshot(null);
        return;
      }
      const safePage = Math.max(1, Math.min(doc.numPages, inspectPageNumber));
      const page = await doc.getPage(safePage);
      const data = await extractPageDebugData(page, detectedLinesByPage[safePage] || []);
      setSnapshot(data);
    } catch {
      setSnapshot(null);
    } finally {
      setLoadingDebug(false);
    }
  }, [hasDocLoaded, pdfDoc, inspectPageNumber, detectedLinesByPage]);

  const refreshOcrCacheStatus = useCallback(async () => {
    setLoadingOcrCache(true);
    try {
      const assets = await inspectOcrAssetCache();
      setLiveModelCache(assets);
    } catch {
      setLiveModelCache([]);
    } finally {
      setLoadingOcrCache(false);
    }
  }, []);

  useEffect(() => {
    if (activeTab === 'inspector') {
      loadDebugSnapshot();
    } else if (activeTab === 'ocr') {
      void refreshOcrCacheStatus();
    }
  }, [activeTab, loadDebugSnapshot, refreshOcrCacheStatus]);

  // When a debug element is picked on the canvas, ensure its row is visible and scroll into view
  useEffect(() => {
    if (activeTab !== 'inspector' || !activeDebugHighlight || !snapshot) return;
    if (snapshot.pageNumber !== activeDebugHighlight.pageNumber) return;

    const rowKey = `${activeDebugHighlight.kind}-${activeDebugHighlight.index}`;
    const existingEl = rowRefs.current[rowKey];
    if (existingEl) {
      existingEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      return;
    }

    // If hidden by current filter/search, reset filter & search so it appears on next frame
    if (debugFilter !== 'all' || debugSearch.trim() !== '') {
      setDebugFilter('all');
      setDebugSearch('');
    }
  }, [activeTab, activeDebugHighlight, snapshot, debugFilter, debugSearch]);

  useEffect(() => {
    if (activeTab !== 'inspector' || !activeDebugHighlight || !snapshot) return;
    if (snapshot.pageNumber !== activeDebugHighlight.pageNumber) return;
    const rowKey = `${activeDebugHighlight.kind}-${activeDebugHighlight.index}`;
    const raf = requestAnimationFrame(() => {
      rowRefs.current[rowKey]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
    return () => cancelAnimationFrame(raf);
  }, [activeTab, activeDebugHighlight, snapshot, debugFilter, debugSearch]);

  const handleHeaderPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button, input, [data-settings-search]')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const rect = settingsWindowRef.current?.getBoundingClientRect();
    const origX = rect ? rect.left : windowRect.x;
    const origY = rect ? rect.top : windowRect.y;
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX,
      origY,
    };
    beginSettingsDrag(origX, origY);
  };

  const handleHeaderPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const rawX = d.origX + (e.clientX - d.startX);
    const rawY = d.origY + (e.clientY - d.startY);
    const snapped = applySettingsDrag(rawX, rawY, e.ctrlKey);
    setWindowRect((prev) => ({
      ...prev,
      x: snapped.x,
      y: snapped.y,
    }));
  };

  const handleHeaderPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    endSettingsDrag();
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if capture was already released
    }
  };

  const handleHeaderDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    resetSettingsSize();
    const nextRect = computeDefaultSettingsWindowRect();
    setWindowRect(nextRect);
    commitSettingsAnchor(nextRect);
  };

  type InchReachKey = 'textBandReachPt' | 'lineExtensionReachPt';
  type PxRadiusKey = 'textLineRadiusPx' | 'textEdgeRadiusPx' | 'lineSnapRadiusPx';

  const formatInchesDraft = (pt: number): string =>
    Number((pt / 72).toFixed(3)).toString();
  const formatPxDraft = (px: number): string =>
    Number(px.toFixed(2)).toString();

  const [reachDrafts, setReachDrafts] = useState<Record<InchReachKey, string>>(() => ({
    textBandReachPt: formatInchesDraft(proximity.textBandReachPt),
    lineExtensionReachPt: formatInchesDraft(proximity.lineExtensionReachPt),
  }));
  const [pxDrafts, setPxDrafts] = useState<Record<PxRadiusKey, string>>(() => ({
    textLineRadiusPx: formatPxDraft(proximity.textLineRadiusPx),
    textEdgeRadiusPx: formatPxDraft(proximity.textEdgeRadiusPx),
    lineSnapRadiusPx: formatPxDraft(proximity.lineSnapRadiusPx),
  }));
  const [uiSnapSettings, setUiSnapSettings] = useState<UiSnapSettings>(() => loadUiSnapSettings());
  useEffect(() => {
    return subscribeUiSnapSettings((next) => setUiSnapSettings(next));
  }, []);
  const focusedProximityKeyRef = useRef<keyof SnapProximitySettings | null>(null);

  useEffect(() => {
    setReachDrafts((prev) => {
      const nextTextBand =
        focusedProximityKeyRef.current === 'textBandReachPt'
          ? prev.textBandReachPt
          : formatInchesDraft(proximity.textBandReachPt);
      const nextLineExt =
        focusedProximityKeyRef.current === 'lineExtensionReachPt'
          ? prev.lineExtensionReachPt
          : formatInchesDraft(proximity.lineExtensionReachPt);
      if (nextTextBand === prev.textBandReachPt && nextLineExt === prev.lineExtensionReachPt) {
        return prev;
      }
      return { textBandReachPt: nextTextBand, lineExtensionReachPt: nextLineExt };
    });
    setPxDrafts((prev) => {
      const nextTextLine =
        focusedProximityKeyRef.current === 'textLineRadiusPx'
          ? prev.textLineRadiusPx
          : formatPxDraft(proximity.textLineRadiusPx);
      const nextTextEdge =
        focusedProximityKeyRef.current === 'textEdgeRadiusPx'
          ? prev.textEdgeRadiusPx
          : formatPxDraft(proximity.textEdgeRadiusPx);
      const nextLineSnap =
        focusedProximityKeyRef.current === 'lineSnapRadiusPx'
          ? prev.lineSnapRadiusPx
          : formatPxDraft(proximity.lineSnapRadiusPx);
      if (
        nextTextLine === prev.textLineRadiusPx &&
        nextTextEdge === prev.textEdgeRadiusPx &&
        nextLineSnap === prev.lineSnapRadiusPx
      ) {
        return prev;
      }
      return {
        textLineRadiusPx: nextTextLine,
        textEdgeRadiusPx: nextTextEdge,
        lineSnapRadiusPx: nextLineSnap,
      };
    });
  }, [
    proximity.textBandReachPt,
    proximity.lineExtensionReachPt,
    proximity.textLineRadiusPx,
    proximity.textEdgeRadiusPx,
    proximity.lineSnapRadiusPx,
  ]);

  const fields: Array<{
    key: PxRadiusKey | InchReachKey;
    label: string;
    unit: 'px' | 'in';
    min: number;
    max: number;
    maxPaperPt?: number;
    description: string;
  }> = [
    {
      key: 'textLineRadiusPx',
      label: 'Text Line Snap Trigger Radius',
      unit: 'px',
      min: 1,
      max: 60,
      maxPaperPt: MAX_TEXT_LINE_SNAP_PAPER_PT,
      description:
        'How close your cursor must get to lock onto a text baseline, bottom of text, or top of text.',
    },
    {
      key: 'textEdgeRadiusPx',
      label: 'Text Edge Proximity Threshold',
      unit: 'px',
      min: 1,
      max: 60,
      maxPaperPt: MAX_TEXT_EDGE_SNAP_PAPER_PT,
      description:
        'How close your cursor must get to line up with the left or right edge of a word or text block.',
    },
    {
      key: 'lineSnapRadiusPx',
      label: 'Vector & Table Line Snap Distance',
      unit: 'px',
      min: 1,
      max: 60,
      maxPaperPt: MAX_LINE_SNAP_PAPER_PT,
      description:
        'How close your cursor must get to lock onto walls, blueprint lines, table borders, and form lines.',
    },
    {
      key: 'textBandReachPt',
      label: 'Text Alignment Guide Horizontal Reach',
      unit: 'in',
      min: 0,
      max: 4,
      description:
        'How far to the left or right of a line of text its horizontal guide stays active on the page.',
    },
    {
      key: 'lineExtensionReachPt',
      label: 'Line Extension Alignment Reach',
      unit: 'in',
      min: 0,
      max: 4,
      description:
        'How far past the end of a wall or drawn line its alignment guide extends so you can line up nearby markups.',
    },
  ];

  const handleFieldChange = (
    key: keyof SnapProximitySettings,
    rawVal: string,
    min: number,
    max: number,
    unit: 'px' | 'in'
  ) => {
    if (unit === 'in') {
      const inchKey = key as InchReachKey;
      setReachDrafts((prev) => ({ ...prev, [inchKey]: rawVal }));
      const parsed = parseFloat(rawVal);
      if (Number.isFinite(parsed) && parsed >= min && parsed <= max) {
        onChange({ ...proximity, [inchKey]: Math.round(parsed * 72 * 100) / 100 });
      }
      return;
    }
    const pxKey = key as PxRadiusKey;
    setPxDrafts((prev) => ({ ...prev, [pxKey]: rawVal }));
    const parsed = parseFloat(rawVal);
    if (Number.isFinite(parsed) && parsed >= min && parsed <= max) {
      onChange({ ...proximity, [pxKey]: parsed });
    }
  };

  const commitFieldDraft = (
    key: keyof SnapProximitySettings,
    min: number,
    max: number,
    unit: 'px' | 'in'
  ) => {
    if (unit === 'in') {
      const inchKey = key as InchReachKey;
      const parsed = parseFloat(reachDrafts[inchKey]);
      if (!Number.isFinite(parsed)) {
        setReachDrafts((prev) => ({
          ...prev,
          [inchKey]: formatInchesDraft(proximity[inchKey]),
        }));
        return;
      }
      const clamped = Math.max(min, Math.min(max, parsed));
      const storedPt = Math.round(clamped * 72 * 100) / 100;
      onChange({ ...proximity, [inchKey]: storedPt });
      setReachDrafts((prev) => ({
        ...prev,
        [inchKey]: formatInchesDraft(storedPt),
      }));
      return;
    }
    const pxKey = key as PxRadiusKey;
    const parsed = parseFloat(pxDrafts[pxKey]);
    if (!Number.isFinite(parsed)) {
      setPxDrafts((prev) => ({
        ...prev,
        [pxKey]: formatPxDraft(proximity[pxKey]),
      }));
      return;
    }
    const clamped = Math.max(min, Math.min(max, parsed));
    onChange({ ...proximity, [pxKey]: clamped });
    setPxDrafts((prev) => ({
      ...prev,
      [pxKey]: formatPxDraft(clamped),
    }));
  };

  const isScaledBlueprint = Boolean(
    distanceScale &&
      !(
        distanceScale.paperUnit === distanceScale.realUnit &&
        Math.abs(distanceScale.paperValue - distanceScale.realValue) < 1e-6
      )
  );

  const debugCounts = useMemo(() => {
    if (!snapshot) {
      return {
        prose: 0,
        lineEquiv: 0,
        horz: 0,
        vert: 0,
        raster: 0,
        vectorLines: 0,
        lineEquivLines: 0,
        totalText: 0,
      };
    }
    const prose = snapshot.textItems.filter((t) => t.classification === 'prose').length;
    const lineEquiv = snapshot.textItems.filter((t) => t.classification === 'line-equivalent').length;
    const horz = snapshot.vectorLines.filter((vl) => vl.orientation === 'h').length;
    const vert = snapshot.vectorLines.filter((vl) => vl.orientation === 'v').length;
    const raster = snapshot.vectorLines.filter((vl) => vl.origin === 'raster-line').length;
    const vectorLines = snapshot.vectorLines.filter(
      (vl) =>
        (vl.orientation === 'h' || vl.orientation === 'v') &&
        (vl.origin === 'vector' || !vl.origin)
    ).length;
    const lineEquivLines = snapshot.vectorLines.filter(
      (vl) => vl.origin === 'line-equiv-text'
    ).length;
    return {
      prose,
      lineEquiv,
      horz,
      vert,
      raster,
      vectorLines,
      lineEquivLines,
      totalText: snapshot.textItems.length,
    };
  }, [snapshot]);

  const filteredTextItems = useMemo(() => {
    if (!snapshot) return [];
    if (
      debugFilter === 'horz-lines' ||
      debugFilter === 'vert-lines' ||
      debugFilter === 'raster-line'
    ) {
      return [];
    }
    const q = debugSearch.trim().toLowerCase();
    return snapshot.textItems.filter((t) => {
      if (debugFilter === 'prose' && t.classification !== 'prose') return false;
      if (debugFilter === 'line-equivalent' && t.classification !== 'line-equivalent') return false;
      if (!q) return true;
      return (
        t.str.toLowerCase().includes(q) ||
        t.fontName.toLowerCase().includes(q) ||
        t.classification.includes(q) ||
        `${t.xMinPt.toFixed(1)} ${t.yMinPt.toFixed(1)} ${t.xMaxPt.toFixed(1)} ${t.yMaxPt.toFixed(1)}`.includes(q)
      );
    });
  }, [snapshot, debugFilter, debugSearch]);

  const filteredVectorLines = useMemo(() => {
    if (!snapshot) return [];
    if (debugFilter === 'prose') return [];
    const q = debugSearch.trim().toLowerCase();
    if (debugFilter === 'horz-lines' || debugFilter === 'vert-lines') {
      const targetOrientation = debugFilter === 'horz-lines' ? 'h' : 'v';
      return snapshot.vectorLines
        .filter((vl) => {
          if (vl.orientation !== targetOrientation) return false;
          if (!q) return true;
          const thickStr =
            typeof vl.thicknessPt === 'number' && Number.isFinite(vl.thicknessPt)
              ? vl.thicknessPt.toFixed(2)
              : '';
          return (
            vl.origin.includes(q) ||
            vl.orientation.includes(q) ||
            `${vl.posPt.toFixed(1)} ${vl.startPt.toFixed(1)} ${vl.endPt.toFixed(1)} ${vl.lengthPt.toFixed(1)} ${thickStr}`.includes(
              q
            )
          );
        })
        .sort((a, b) => a.posPt - b.posPt || a.startPt - b.startPt);
    }
    if (debugFilter === 'line-equivalent') {
      return snapshot.vectorLines.filter(
        (vl) =>
          vl.origin === 'line-equiv-text' &&
          (!q ||
            vl.origin.includes(q) ||
            `${vl.posPt.toFixed(1)} ${vl.startPt.toFixed(1)} ${vl.endPt.toFixed(1)}`.includes(q))
      );
    }
    if (debugFilter === 'raster-line') {
      return snapshot.vectorLines.filter(
        (vl) =>
          vl.origin === 'raster-line' &&
          (!q ||
            vl.origin.includes(q) ||
            vl.orientation.includes(q) ||
            `${vl.posPt.toFixed(1)} ${vl.startPt.toFixed(1)} ${vl.endPt.toFixed(1)}`.includes(q))
      );
    }
    return snapshot.vectorLines.filter((vl) => {
      if (!q) return true;
      return (
        vl.origin.includes(q) ||
        vl.orientation.includes(q) ||
        `${vl.posPt.toFixed(1)} ${vl.startPt.toFixed(1)} ${vl.endPt.toFixed(1)}`.includes(q)
      );
    });
  }, [snapshot, debugFilter, debugSearch]);

  const pageOcrBlocks = useMemo(
    () => ocrBlocks.filter((b) => b.pageNumber === currentPage),
    [ocrBlocks, currentPage]
  );

  const pageOcrConfidenceStats = useMemo(() => {
    if (pageOcrBlocks.length === 0) {
      return { avg: null as number | null, min: null as number | null, max: null as number | null, withSpaces: 0 };
    }
    let sum = 0;
    let min = Infinity;
    let max = -Infinity;
    let withSpaces = 0;
    for (const b of pageOcrBlocks) {
      const c = typeof b.confidence === 'number' && Number.isFinite(b.confidence) ? b.confidence : 0;
      sum += c;
      if (c < min) min = c;
      if (c > max) max = c;
      if (b.text.includes(' ')) withSpaces++;
    }
    return {
      avg: sum / pageOcrBlocks.length,
      min,
      max,
      withSpaces,
    };
  }, [pageOcrBlocks]);

  const filteredPageOcrBlocks = useMemo(() => {
    const q = ocrSearch.trim().toLowerCase();
    if (!q) return pageOcrBlocks;
    return pageOcrBlocks.filter(
      (b) =>
        b.text.toLowerCase().includes(q) ||
        String(b.lineIndex ?? '').includes(q) ||
        b.id.toLowerCase().includes(q)
    );
  }, [pageOcrBlocks, ocrSearch]);

  const rawOcrTextDump = useMemo(() => {
    if (filteredPageOcrBlocks.length === 0) return '';
    let prevLine: number | undefined;
    const parts: string[] = [];
    for (const b of filteredPageOcrBlocks) {
      if (parts.length > 0) {
        if (
          typeof b.lineIndex === 'number' &&
          typeof prevLine === 'number' &&
          b.lineIndex !== prevLine
        ) {
          parts.push('\n');
        } else {
          parts.push(' | ');
        }
      }
      parts.push(b.text);
      prevLine = b.lineIndex;
    }
    return parts.join('');
  }, [filteredPageOcrBlocks]);

  const effectiveOcrDiag = ocrPageDiagnostics ?? lastOcrDiagnostics;
  const ocrModelConfig = useMemo(() => getOcrModelConfig(), []);
  const ocrEngineRuntime = useMemo(() => getOcrGeometryEngine().runtimeId, []);

  const pageParagraphLayoutStats = useMemo(() => {
    if (pageOcrBlocks.length === 0) return null;
    const pageW =
      effectiveOcrDiag && effectiveOcrDiag.pageNumber === currentPage
        ? effectiveOcrDiag.pageWidthPt
        : 612;
    const pageH =
      effectiveOcrDiag && effectiveOcrDiag.pageNumber === currentPage
        ? effectiveOcrDiag.pageHeightPt
        : 792;
    const { layoutStats } = buildNormalizedOcrTextLayout({
      blocks: pageOcrBlocks,
      pageNumber: currentPage,
      pageWidthPt: pageW,
      pageHeightPt: pageH,
      nativeTextSpans: [],
      measureTextWidthPt: (text, fontSizePt) => text.length * fontSizePt * 0.52,
    });
    return layoutStats ?? null;
  }, [pageOcrBlocks, currentPage, effectiveOcrDiag]);

  const mergedModelAssets = useMemo<OcrModelAssetStatus[]>(() => {
    const workerAssets = effectiveOcrDiag?.modelAssets || [];
    const liveMap = new Map(liveModelCache.map((a) => [a.asset, a]));
    const workerMap = new Map(workerAssets.map((a) => [a.asset, a]));
    return (['det', 'rec', 'dict'] as const).map((assetKey) => {
      const w = workerMap.get(assetKey);
      const l = liveMap.get(assetKey);
      const urls =
        assetKey === 'det'
          ? ocrModelConfig.detUrls
          : assetKey === 'rec'
          ? ocrModelConfig.recUrls
          : ocrModelConfig.dictUrls;
      return {
        asset: assetKey,
        urls: w?.urls || l?.urls || [...urls],
        source: w?.source && w.source !== 'unknown' ? w.source : l?.source || 'unknown',
        cachedInIndexedDb: l ? l.cachedInIndexedDb : Boolean(w?.cachedInIndexedDb),
        byteLength: w?.byteLength ?? l?.byteLength ?? null,
        resolvedUrl: w?.resolvedUrl,
        updatedAt: w?.updatedAt ?? l?.updatedAt ?? null,
      };
    });
  }, [effectiveOcrDiag, liveModelCache, ocrModelConfig]);

  const handleCopyOcrDiagnostics = (mode: 'compact' | 'full') => {
    const stripModelAssets = (diag: OcrRunDiagnostics | null) => {
      if (!diag) return null;
      const { modelAssets: _omitAssets, ...rest } = diag;
      return rest;
    };

    const summarizeDiag = (diag: OcrRunDiagnostics | null) => {
      if (!diag) return null;
      return {
        pageNumber: diag.pageNumber,
        requestedMode: diag.requestedMode,
        effectiveDpi: diag.effectiveDpi,
        renderedPx: `${diag.renderedWidthPx}x${diag.renderedHeightPx}`,
        detMaxSide: diag.detMaxSide,
        recMaxW: diag.recMaxW,
        recBatchSize: diag.recBatchSize ?? null,
        recBatchCount: diag.recBatchCount ?? null,
        sessionCacheHit: diag.sessionCacheHit ?? null,
        modelLoadMs: diag.modelLoadMs,
        modelAssetReadMs: diag.modelAssetReadMs ?? null,
        modelSessionCreateMs: diag.modelSessionCreateMs ?? null,
        detMs: diag.detMs,
        recMs: diag.recMs,
        totalMs: diag.totalMs,
        rawBoxCount: diag.rawBoxCount,
        skippedNoiseBoxesCount: diag.skippedNoiseBoxesCount ?? 0,
        cappedBoxesCount: diag.cappedBoxesCount ?? 0,
        recognizedBlockCount: diag.recognizedBlockCount,
        blocksWithSpacesCount: diag.blocksWithSpacesCount,
        spaceGapMultiplier: diag.spaceGapMultiplier,
        spaceEffectiveRatioThreshold: diag.spaceEffectiveRatioThreshold,
        spaceOverSplitMergedCount: diag.spaceOverSplitMergedCount,
        cacheHit: diag.cacheHit,
      };
    };

    const activeDiag = effectiveOcrDiag;
    const isFull = mode === 'full';
    const sortedDeskewPages = Object.values(deskewDiagnosticsByPage).sort(
      (a, b) => a.pageNumber - b.pageNumber
    );
    const sumPageMs = sortedDeskewPages.reduce((s, d) => s + d.totalMs, 0);
    const deskewSummary =
      sortedDeskewPages.length > 0
        ? {
            summary: {
              totalPagesTargeted:
                deskewBatchSummary?.totalPagesTargeted ?? sortedDeskewPages.length,
              totalPagesEvaluated: sortedDeskewPages.length,
              straightenedCount: sortedDeskewPages.filter((d) => d.outcome === 'straightened')
                .length,
              skippedDeadbandCount: sortedDeskewPages.filter(
                (d) => d.outcome === 'skipped-deadband'
              ).length,
              autoRotatedOnlyCount: sortedDeskewPages.filter(
                (d) => d.outcome === 'auto-rotated-only'
              ).length,
              revertedCount: sortedDeskewPages.filter((d) => d.outcome === 'reverted' || d.reverted)
                .length,
              keptCount: deskewBatchSummary?.keptCount ?? 0,
              wallTotalMs: deskewBatchSummary?.wallTotalMs ?? sumPageMs,
              sumPageMs,
              cancelled: deskewBatchSummary?.cancelled ?? false,
              keepAllWhenDoneApplied: deskewBatchSummary?.keepAllWhenDoneApplied ?? false,
            },
            pages: sortedDeskewPages.map((d) => ({
              p: d.pageNumber,
              outcome: d.outcome,
              src: d.source,
              detDeg: d.detectedAngleDeg,
              appDeg: d.appliedAngleDeg,
              preL: d.preLineAngleDeg,
              preT: d.preTextAngleDeg,
              postL: d.postLineAngleDeg,
              postT: d.postTextAngleDeg,
              loadMs: d.pageLoadMs,
              renderMs: d.renderMs,
              lineMs: d.lineDetectMs,
              textMs: d.textSkewMs,
              fallbackMs: d.fallbackDetectMs,
              strMs: d.straightenMs,
              verMs: d.verifyMs,
              unaccMs: d.unaccountedMs,
              ms: d.totalMs,
            })),
          }
        : null;

    const payload = {
      capturedAt: new Date().toISOString(),
      currentPage,
      ocrPageMeta: ocrPageMeta[currentPage] ?? null,
      deskew: deskewPageDiagnostics
        ? {
            pageNumber: deskewPageDiagnostics.pageNumber,
            detectedAngleDeg: deskewPageDiagnostics.detectedAngleDeg,
            rawDetectedAngleDeg: deskewPageDiagnostics.rawDetectedAngleDeg,
            medianLineAngleDeg: deskewPageDiagnostics.medianLineAngleDeg,
            appliedAngleDeg: deskewPageDiagnostics.appliedAngleDeg,
            preLineAngleDeg: deskewPageDiagnostics.preLineAngleDeg,
            preTextAngleDeg: deskewPageDiagnostics.preTextAngleDeg,
            postLineAngleDeg: deskewPageDiagnostics.postLineAngleDeg,
            postTextAngleDeg: deskewPageDiagnostics.postTextAngleDeg,
            coarseRotationAppliedDeg: deskewPageDiagnostics.coarseRotationAppliedDeg,
            source: deskewPageDiagnostics.source,
            outcome: deskewPageDiagnostics.outcome,
            reverted: deskewPageDiagnostics.reverted,
            classification: deskewPageDiagnostics.classification,
            confidence: deskewPageDiagnostics.confidence,
            lineCountUsed: deskewPageDiagnostics.lineCountUsed,
            boxCountUsed: deskewPageDiagnostics.boxCountUsed,
            pageLoadMs: deskewPageDiagnostics.pageLoadMs,
            coarseOrientMs: deskewPageDiagnostics.coarseOrientMs,
            renderMs: deskewPageDiagnostics.renderMs,
            lineDetectMs: deskewPageDiagnostics.lineDetectMs,
            lineRenderMs: deskewPageDiagnostics.lineRenderMs,
            lineWorkerMs: deskewPageDiagnostics.lineWorkerMs,
            fallbackDetectMs: deskewPageDiagnostics.fallbackDetectMs,
            textSkewMs: deskewPageDiagnostics.textSkewMs,
            textSkewRenderMs: deskewPageDiagnostics.textSkewRenderMs,
            textSkewDetMs: deskewPageDiagnostics.textSkewDetMs,
            straightenMs: deskewPageDiagnostics.straightenMs,
            straightenRenderMs: deskewPageDiagnostics.straightenRenderMs,
            straightenCanvasMs: deskewPageDiagnostics.straightenCanvasMs,
            straightenPdfMs: deskewPageDiagnostics.straightenPdfMs,
            verifyMs: deskewPageDiagnostics.verifyMs,
            verifyPreTextMs: deskewPageDiagnostics.verifyPreTextMs,
            verifyPostLineMs: deskewPageDiagnostics.verifyPostLineMs,
            verifyPostTextMs: deskewPageDiagnostics.verifyPostTextMs,
            unaccountedMs: deskewPageDiagnostics.unaccountedMs,
            totalMs: deskewPageDiagnostics.totalMs,
          }
        : null,
      deskewAllPages: deskewSummary,
      engineRuntimeId: ocrEngineRuntime,
      assetVersion: ocrModelConfig.assetVersion,
      wasmBaseUrl: ocrModelConfig.wasmBaseUrl,
      modelAssets: mergedModelAssets.map((a) =>
        isFull
          ? a
          : {
              asset: a.asset,
              source: a.source,
              cachedInIndexedDb: a.cachedInIndexedDb,
              byteLength: a.byteLength,
              resolvedUrl: a.resolvedUrl ?? a.urls[0] ?? null,
            }
      ),
      spaceGapTuning: {
        activeSettingMultiplier: ocrSpaceGapMultiplier,
        lastRunMultiplier: activeDiag?.spaceGapMultiplier ?? null,
        baseRatioThreshold: activeDiag?.spaceBaseRatioThreshold ?? 0.45,
        effectiveRatioThreshold:
          activeDiag?.spaceEffectiveRatioThreshold ??
          Number((0.45 * ocrSpaceGapMultiplier).toFixed(3)),
        estimatedCharWidthPx: activeDiag?.spaceEstimatedCharWidthPx ?? null,
        avgGlyphHeightPx: activeDiag?.spaceAvgGlyphHeightPx ?? null,
        overSplitMergedCount: activeDiag?.spaceOverSplitMergedCount ?? null,
        blocksWithSpacesCount:
          activeDiag?.blocksWithSpacesCount ?? pageOcrConfidenceStats.withSpaces,
      },
      activePageDiagnostics: stripModelAssets(activeDiag),
      previousPageDiagnostics: isFull
        ? stripModelAssets(prevOcrPageDiagnostics)
        : summarizeDiag(prevOcrPageDiagnostics),
      pageBlockStats: {
        totalBlocks: pageOcrBlocks.length,
        blocksWithSpaces: pageOcrConfidenceStats.withSpaces,
        confidenceAvg: pageOcrConfidenceStats.avg,
        confidenceMin: pageOcrConfidenceStats.min,
        confidenceMax: pageOcrConfidenceStats.max,
      },
      paragraphLayout: pageParagraphLayoutStats,
      rawOcrBlocks: pageOcrBlocks.map((b, idx) =>
        isFull
          ? {
              index: idx,
              id: b.id,
              lineIndex: b.lineIndex ?? null,
              confidence: b.confidence,
              box: { x: b.x, y: b.y, width: b.width, height: b.height },
              source: b.source ?? null,
              rawText: b.text,
            }
          : {
              index: idx,
              lineIndex: b.lineIndex ?? null,
              confidence: b.confidence,
              rawText: b.text,
            }
      ),
    };
    navigator.clipboard?.writeText(JSON.stringify(payload, null, 2)).catch(() => {});
    if (isFull) {
      setCopiedOcrFullDiagnostics(true);
      setTimeout(() => setCopiedOcrFullDiagnostics(false), 1800);
    } else {
      setCopiedOcrDiagnostics(true);
      setTimeout(() => setCopiedOcrDiagnostics(false), 1800);
    }
  };

  const windowTitle =
    activeTab === 'general'
      ? 'General Settings'
      : activeTab === 'groups'
      ? 'Pages Settings'
      : activeTab === 'ocr'
      ? `OCR Diagnostics — Page ${currentPage}`
      : activeTab === 'inspector'
      ? `Debug Inspector — Page ${snapshot?.pageNumber ?? inspectPageNumber}`
      : activeTab === 'performance'
      ? 'Performance & Memory'
      : 'Document & Snapping Settings';

  const tabSwitcher = (
    <div className="grid grid-cols-6 gap-1 p-1 bg-slate-100 rounded-md">
      <button
        type="button"
        onClick={() => onTabChange('general')}
        className={`flex items-center justify-center gap-1.5 py-1.5 px-2 text-xs font-medium rounded transition-colors ${
          activeTab === 'general'
            ? 'bg-white text-slate-900 shadow-xs'
            : 'text-slate-600 hover:text-slate-900'
        }`}
      >
        <Settings className="w-3.5 h-3.5 shrink-0" />
        <span className="truncate">General</span>
      </button>
      <button
        type="button"
        onClick={() => onTabChange('proximity')}
        className={`flex items-center justify-center gap-1.5 py-1.5 px-2 text-xs font-medium rounded transition-colors ${
          activeTab === 'proximity'
            ? 'bg-white text-slate-900 shadow-xs'
            : 'text-slate-600 hover:text-slate-900'
        }`}
      >
        <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
        <span className="truncate">Snapping</span>
      </button>
      <button
        type="button"
        onClick={() => onTabChange('groups')}
        className={`flex items-center justify-center gap-1.5 py-1.5 px-2 text-xs font-medium rounded transition-colors ${
          activeTab === 'groups'
            ? 'bg-white text-slate-900 shadow-xs'
            : 'text-slate-600 hover:text-slate-900'
        }`}
      >
        <FolderKanban className="w-3.5 h-3.5 shrink-0" />
        <span className="truncate">Pages</span>
      </button>
      <button
        type="button"
        onClick={() => onTabChange('inspector')}
        className={`flex items-center justify-center gap-1.5 py-1.5 px-2 text-xs font-medium rounded transition-colors ${
          activeTab === 'inspector'
            ? 'bg-white text-slate-900 shadow-xs'
            : 'text-slate-600 hover:text-slate-900'
        }`}
      >
        <Bug className="w-3.5 h-3.5 shrink-0" />
        <span className="truncate">Inspector (P{inspectPageNumber})</span>
      </button>
      <button
        type="button"
        onClick={() => onTabChange('ocr')}
        className={`flex items-center justify-center gap-1.5 py-1.5 px-2 text-xs font-medium rounded transition-colors ${
          activeTab === 'ocr'
            ? 'bg-white text-slate-900 shadow-xs'
            : 'text-slate-600 hover:text-slate-900'
        }`}
      >
        <ScanText className="w-3.5 h-3.5 shrink-0" />
        <span className="truncate">OCR (P{currentPage})</span>
      </button>
      <button
        type="button"
        onClick={() => onTabChange('performance')}
        className={`flex items-center justify-center gap-1.5 py-1.5 px-2 text-xs font-medium rounded transition-colors ${
          activeTab === 'performance'
            ? 'bg-white text-slate-900 shadow-xs'
            : 'text-slate-600 hover:text-slate-900'
        }`}
      >
        <Gauge className="w-3.5 h-3.5 shrink-0" />
        <span className="truncate">Performance</span>
      </button>
    </div>
  );

  const tabBodyContent = (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
      {activeTab === 'general' ? (
        <div
          data-search-target="settings-general-panel"
          className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-4"
        >
          {/* Section 0: Appearance */}
          <section className="space-y-2">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 px-0.5">
              Appearance
            </div>
            <div className="p-3 rounded-md border border-slate-200 bg-slate-50/70 divide-y divide-slate-200/80">
              <div
                data-search-target="settings-appearance"
                className="pb-3 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-slate-900">Theme</div>
                  <div className="text-[11px] text-slate-500 leading-snug mt-0.5">
                    Choose light, dark, or match your system appearance across all windows.
                  </div>
                </div>
                <div
                  role="radiogroup"
                  aria-label="Theme"
                  className="inline-flex items-center p-0.5 rounded-md bg-slate-200/80 border border-slate-300/70 shrink-0"
                >
                  {(
                    [
                      { id: 'light', label: 'Light' },
                      { id: 'dark', label: 'Dark' },
                      { id: 'system', label: 'System' },
                    ] as const
                  ).map((opt) => {
                    const currentMode = generalSettings.themeMode ?? 'system';
                    const isSelected = currentMode === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        onClick={() =>
                          onChangeGeneralSettings?.({
                            ...generalSettings,
                            themeMode: opt.id,
                          })
                        }
                        className={`px-2.5 py-1 text-[11px] font-semibold rounded transition-colors cursor-pointer ${
                          isSelected
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div data-search-target="settings-reveal-text-selection" className="pt-3">
                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={Boolean(generalSettings.revealTextLayerOnSelection)}
                    onChange={(e) =>
                      onChangeGeneralSettings?.({
                        ...generalSettings,
                        revealTextLayerOnSelection: e.target.checked,
                      })
                    }
                    className="mt-0.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900">
                      Reveal text layer on selection
                    </div>
                    <div className="text-[11px] text-slate-500 leading-snug mt-0.5">
                      Show white overlay text while selecting PDF text (useful for verifying text
                      and OCR alignment).
                    </div>
                  </div>
                </label>
              </div>
            </div>
          </section>

          {/* Section 1: Startup & Closing */}
          <section className="space-y-2 pt-1 border-t border-slate-200/70">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 px-0.5 pt-1">
              Startup &amp; Closing
            </div>
            <div className="p-3 rounded-md border border-slate-200 bg-slate-50/70 divide-y divide-slate-200/80">
              <div data-search-target="settings-restore-tabs" className="pb-3">
                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={generalSettings.restoreTabsOnStartup !== false}
                    onChange={(e) =>
                      onChangeGeneralSettings?.({
                        ...generalSettings,
                        restoreTabsOnStartup: e.target.checked,
                      })
                    }
                    className="mt-0.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900">
                      Restore open tabs on startup
                    </div>
                    <div className="text-[11px] text-slate-500 leading-snug mt-0.5">
                      Reopens your last window&apos;s tabs and unsaved edits next time you launch
                      HezPDF. When turned off, closing the last window opens blank next time.
                    </div>
                  </div>
                </label>
              </div>

              <div data-search-target="settings-confirm-close" className="pt-3">
                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={generalSettings.confirmCloseUnsavedTabs !== false}
                    onChange={(e) =>
                      onChangeGeneralSettings?.({
                        ...generalSettings,
                        confirmCloseUnsavedTabs: e.target.checked,
                      })
                    }
                    className="mt-0.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900">
                      Ask to save before closing unsaved tabs
                    </div>
                    <div className="text-[11px] text-slate-500 leading-snug mt-0.5">
                      Show a Save / Don&apos;t Save prompt when closing a tab or window with unsaved
                      changes. Turning this off discards unsaved edits immediately.
                    </div>
                  </div>
                </label>
              </div>
            </div>
          </section>

          {/* Section 2: Windows & Drag-and-Drop */}
          <section className="space-y-2 pt-1 border-t border-slate-200/70">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 px-0.5 pt-1">
              Windows &amp; Drag-and-Drop
            </div>
            <div className="p-3 rounded-md border border-slate-200 bg-slate-50/70 divide-y divide-slate-200/80">
              <div data-search-target="settings-open-new-window" className="pb-3 space-y-2.5">
                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={Boolean(generalSettings.openPdfsInNewWindow)}
                    onChange={(e) =>
                      onChangeGeneralSettings?.({
                        ...generalSettings,
                        openPdfsInNewWindow: e.target.checked,
                      })
                    }
                    className="mt-0.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900">
                      Open PDFs in new windows (disable tabs)
                    </div>
                    <div className="text-[11px] text-slate-500 leading-snug mt-0.5">
                      Opens each PDF in its own window instead of adding a tab.
                    </div>
                  </div>
                </label>

                <label
                  aria-disabled={!generalSettings.openPdfsInNewWindow}
                  className={`pl-6 flex items-start gap-2.5 select-none ${
                    generalSettings.openPdfsInNewWindow
                      ? 'cursor-pointer'
                      : 'opacity-50 cursor-not-allowed'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={Boolean(generalSettings.openDraggedImportedInNewWindow)}
                    disabled={!generalSettings.openPdfsInNewWindow}
                    onChange={(e) => {
                      if (!generalSettings.openPdfsInNewWindow) return;
                      onChangeGeneralSettings?.({
                        ...generalSettings,
                        openDraggedImportedInNewWindow: e.target.checked,
                      });
                    }}
                    className="mt-0.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500 disabled:cursor-not-allowed"
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-800">
                      Even if dragged or imported
                    </div>
                  </div>
                </label>
              </div>

              <div data-search-target="settings-permanent-insertion" className="py-3">
                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={Boolean(generalSettings.permanentInsertionMode)}
                    onChange={(e) =>
                      onChangeGeneralSettings?.({
                        ...generalSettings,
                        permanentInsertionMode: e.target.checked,
                      })
                    }
                    className="mt-0.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900">
                      Permanent insertion mode
                    </div>
                    <div className="text-[11px] text-slate-500 leading-snug mt-0.5">
                      Keeps PDF drop-to-insert active without the glowing border. If turned off, you
                      can still toggle insertion mode anytime from the Insert menu.
                    </div>
                  </div>
                </label>
              </div>

              <div data-search-target="settings-tab-width-filename" className="py-3">
                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={Boolean(generalSettings.tabWidthByFilename)}
                    onChange={(e) =>
                      onChangeGeneralSettings?.({
                        ...generalSettings,
                        tabWidthByFilename: e.target.checked,
                      })
                    }
                    className="mt-0.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900">
                      Size tabs to filename
                    </div>
                    <div className="text-[11px] text-slate-500 leading-snug mt-0.5">
                      Off: Chrome-style equal-width tabs. On: fit tabs to filename within min/max
                      bounds.
                    </div>
                  </div>
                </label>
              </div>

              <div data-search-target="settings-show-tag-input" className="py-3">
                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={generalSettings.showTagInput}
                    onChange={(e) =>
                      onChangeGeneralSettings?.({
                        ...generalSettings,
                        showTagInput: e.target.checked,
                      })
                    }
                    className="mt-0.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900">
                      Show Quick Tag input in Home ribbon
                    </div>
                    <div className="text-[11px] text-slate-500 leading-snug mt-0.5">
                      Places the Quick Tag box in the Home ribbon. Turn off to remove it from the
                      ribbon layout.
                    </div>
                  </div>
                </label>
              </div>

              <div
                data-search-target="settings-customize-ribbon"
                className="pt-3 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-slate-900">
                    Customize Main Ribbon (Home)
                  </div>
                  <div className="text-[11px] text-slate-500 leading-snug mt-0.5">
                    Add, remove, reorder, or resize buttons and dividers for Default and Blueprint
                    modes. You can also right-click the Home ribbon background.
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenCustomizeRibbon?.()}
                  className="shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-slate-300 bg-white text-xs font-medium text-slate-800 hover:bg-slate-100 transition-colors"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5 text-blue-600" />
                  <span>Customize Ribbon...</span>
                </button>
              </div>
            </div>
          </section>

          {/* Section 3: Saving & Exporting */}
          <section className="space-y-2 pt-1 border-t border-slate-200/70">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 px-0.5 pt-1">
              Saving &amp; Exporting
            </div>
            <div className="p-3 rounded-md border border-slate-200 bg-slate-50/70 divide-y divide-slate-200/80">
              <div data-search-target="settings-show-export-btn" className="pb-3">
                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={generalSettings.showExportButton}
                    onChange={(e) =>
                      onChangeGeneralSettings?.({
                        ...generalSettings,
                        showExportButton: e.target.checked,
                      })
                    }
                    className="mt-0.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900">
                      Show &quot;Export PDF&quot; button
                    </div>
                    <div className="text-[11px] text-slate-500 leading-snug mt-0.5">
                      Shows the right-side Export PDF button in the top bar alongside Save and Save
                      As.
                    </div>
                  </div>
                </label>
              </div>

              <div data-search-target="settings-save-as-template" className="py-3 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="hez-general-saveas-template"
                    className="text-xs font-medium text-slate-700"
                  >
                    Save As filename template
                  </label>
                  <span
                    title="Resolved filename preview"
                    className="px-2 py-0.5 rounded bg-white border border-slate-200 text-[11px] font-mono text-slate-700 truncate max-w-[240px]"
                  >
                    {resolveOutputPdfFilename(
                      generalSettings.saveAsFilenameTemplate,
                      sampleFileName || 'Document.pdf',
                      '{name}'
                    )}
                  </span>
                </div>
                <input
                  id="hez-general-saveas-template"
                  type="text"
                  value={generalSettings.saveAsFilenameTemplate}
                  onChange={(e) =>
                    onChangeGeneralSettings?.({
                      ...generalSettings,
                      saveAsFilenameTemplate: e.target.value,
                    })
                  }
                  placeholder="{name}"
                  className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded text-slate-900 focus:outline-none focus:border-blue-500"
                />
              </div>

              <div data-search-target="settings-export-template" className="pt-3 space-y-2">
                <div className="space-y-1.5">
                  <div
                    className={`flex items-center justify-between gap-2 ${
                      generalSettings.showExportButton ? '' : 'opacity-55'
                    }`}
                  >
                    <label
                      htmlFor="hez-general-export-template"
                      className="text-xs font-medium text-slate-700"
                    >
                      Export filename template
                    </label>
                    <span
                      title="Resolved filename preview"
                      className="px-2 py-0.5 rounded bg-white border border-slate-200 text-[11px] font-mono text-slate-700 truncate max-w-[240px]"
                    >
                      {resolveOutputPdfFilename(
                        generalSettings.exportFilenameTemplate,
                        sampleFileName || 'Document.pdf',
                        '{name}_edited'
                      )}
                    </span>
                  </div>
                  <input
                    id="hez-general-export-template"
                    type="text"
                    disabled={!generalSettings.showExportButton}
                    value={generalSettings.exportFilenameTemplate}
                    onChange={(e) =>
                      onChangeGeneralSettings?.({
                        ...generalSettings,
                        exportFilenameTemplate: e.target.value,
                      })
                    }
                    placeholder="{name}_edited"
                    className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded text-slate-900 focus:outline-none focus:border-blue-500 disabled:bg-slate-100 disabled:text-slate-400 disabled:border-slate-200 disabled:cursor-not-allowed"
                  />
                  {!generalSettings.showExportButton && (
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500">
                      <span>The Export PDF button is currently hidden.</span>
                      <button
                        type="button"
                        onClick={() =>
                          onChangeGeneralSettings?.({
                            ...generalSettings,
                            showExportButton: true,
                          })
                        }
                        className="font-medium text-blue-600 hover:text-blue-700 hover:underline cursor-pointer"
                      >
                        Turn on Export PDF button
                      </button>
                    </div>
                  )}
                </div>

                <p className="text-[11px] text-slate-500 leading-snug">
                  Use <span className="font-mono text-slate-700">{'{name}'}</span> for the original
                  file name and <span className="font-mono text-slate-700">{'{date}'}</span> for
                  today&apos;s date (<span className="font-mono text-slate-700">.pdf</span> is added
                  automatically).
                </p>
              </div>
            </div>
          </section>

          {/* Section 4: Updates */}
          <section className="space-y-2 pt-1 border-t border-slate-200/70">
            <div className="flex items-center justify-between gap-2 px-0.5 pt-1">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Updates
              </div>
              {appUpdateState.currentVersion && (
                <span className="text-[11px] font-mono text-slate-500">
                  v{appUpdateState.currentVersion}
                </span>
              )}
            </div>
            <div data-search-target="settings-updates" className="p-3 rounded-md border border-slate-200 bg-slate-50/70 divide-y divide-slate-200/80">
              <div className="pb-3">
                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={generalSettings.autoInstallUpdatesSilently !== false}
                    onChange={(e) =>
                      onChangeGeneralSettings?.({
                        ...generalSettings,
                        autoInstallUpdatesSilently: e.target.checked,
                      })
                    }
                    className="mt-0.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900">
                      Check &amp; install updates silently on exit
                    </div>
                    <div className="text-[11px] text-slate-500 leading-snug mt-0.5">
                      Checks for updates in the background and installs them automatically after the
                      last HezPDF window closes, with no popups or startup checks.
                    </div>
                  </div>
                </label>
              </div>

              <div className="pt-3 space-y-2.5">
                {appUpdateState.status === 'ready' ? (
                  <div className="space-y-2.5">
                    <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-blue-50 border border-blue-200 text-[11px] font-medium text-blue-800 leading-snug">
                      <span>
                        Update v{appUpdateState.pendingVersion || 'latest'} pending restart —
                        installs automatically when you close HezPDF
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={restartingForUpdate}
                        onClick={() => {
                          setRestartingForUpdate(true);
                          void installStagedUpdateNow().finally(() => {
                            setRestartingForUpdate(false);
                          });
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 disabled:cursor-not-allowed rounded-md transition-colors cursor-pointer"
                      >
                        {restartingForUpdate ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="w-3.5 h-3.5" />
                        )}
                        <span>
                          {restartingForUpdate ? 'Restarting...' : 'Restart & Update Now'}
                        </span>
                      </button>

                      <button
                        type="button"
                        disabled={restartingForUpdate || Boolean(appUpdateState.isRechecking)}
                        onClick={() => {
                          void checkAndStageUpdateSilently({ manual: true, force: true });
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 disabled:opacity-60 disabled:cursor-not-allowed rounded-md transition-colors cursor-pointer"
                      >
                        {appUpdateState.isRechecking ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
                            <span>Checking...</span>
                          </>
                        ) : (
                          <>
                            <RefreshCw className="w-3.5 h-3.5 text-slate-500" />
                            <span>Check again</span>
                          </>
                        )}
                      </button>
                    </div>
                    {appUpdateState.recheckMessage && (
                      <div className="text-[11px] text-slate-600">
                        {appUpdateState.recheckMessage}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      disabled={
                        appUpdateState.status === 'checking' ||
                        appUpdateState.status === 'downloading'
                      }
                      onClick={() => {
                        void checkAndStageUpdateSilently({ manual: true });
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 disabled:opacity-60 disabled:cursor-not-allowed rounded-md transition-colors"
                    >
                      {appUpdateState.status === 'checking' ||
                      appUpdateState.status === 'downloading' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
                      ) : (
                        <RefreshCw className="w-3.5 h-3.5 text-slate-500" />
                      )}
                      <span>Check for Updates</span>
                    </button>

                    {appUpdateState.status === 'checking' && (
                      <span className="text-[11px] text-slate-500">Checking...</span>
                    )}
                    {appUpdateState.status === 'downloading' && (
                      <span className="text-[11px] text-blue-700">
                        Downloading in background...
                      </span>
                    )}
                    {appUpdateState.status === 'up-to-date' && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700">
                        <Check className="w-3.5 h-3.5" />
                        <span>You&apos;re up to date</span>
                      </span>
                    )}
                    {appUpdateState.status === 'error' && (
                      <span className="text-[11px] text-slate-500">
                        Unable to check for updates right now
                      </span>
                    )}
                    {!appUpdateState.isTauri && appUpdateState.status === 'idle' && (
                      <span className="text-[11px] text-slate-400">
                        Desktop app updates only
                      </span>
                    )}
                  </div>
                )}
              </div>
            </div>
          </section>
        </div>
      ) : activeTab === 'performance' ? (
        <div
          data-search-target="settings-performance-panel"
          className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-3.5"
        >
          {(() => {
            const canUseAutoRam = Boolean(hasDesktopHardwareTelemetry || hardwareInfo);
            const ramMode: 'auto' | 'manual' =
              generalSettings.ramBudgetMode ?? (canUseAutoRam ? 'auto' : 'manual');
            const isAutoRam = ramMode === 'auto' && canUseAutoRam;
            const manualTargetMb = Math.max(
              256,
              Math.min(3072, Math.round(generalSettings.pageCacheBudgetMb || 1024))
            );
            const targetMb =
              isAutoRam && computedAutoRamTargetMb !== null
                ? computedAutoRamTargetMb
                : manualTargetMb;
            const formatTargetLabel = (mb: number) =>
              mb >= 1024
                ? `${(mb / 1024).toFixed(mb % 1024 === 0 ? 1 : 2).replace(/\.00$/, '.0')} GB`
                : `${mb} MB`;
            const toMb = (bytes: number) => Math.max(0, Math.round(bytes / (1024 * 1024)));
            const toMbExact = (bytes: number) => {
              const mb = Math.max(0, bytes / (1024 * 1024));
              return mb >= 10 ? `${Math.round(mb)} MB` : mb >= 0.1 ? `${mb.toFixed(1)} MB` : '0 MB';
            };
            const formatBytesCompact = (bytes: number) => {
              const safe = Math.max(0, Number.isFinite(bytes) ? bytes : 0);
              const gib = safe / (1024 * 1024 * 1024);
              if (gib >= 10) return `${gib.toFixed(1)} GB`;
              if (gib >= 1) return `${gib.toFixed(2)} GB`;
              const mib = safe / (1024 * 1024);
              if (mib >= 1) return `${Math.round(mib)} MB`;
              const kib = safe / 1024;
              return kib >= 1 ? `${Math.round(kib)} KB` : `${Math.round(safe)} B`;
            };

            const mb = memoryBreakdown;
            const totalTargetBytes = mb
              ? Math.max(1, mb.targetTotalRamBytes)
              : targetMb * 1024 * 1024;
            const totalEstBytes = mb ? mb.estimatedTotalRamBytes : 0;
            const docsBytes = mb ? mb.buckets.documentsAndEngineBytes : 0;
            const l2Bytes = mb ? mb.buckets.l2PreviewsBytes : 0;
            const warmBytes = mb ? mb.buckets.warmZoomTilesBytes : 0;
            const textSnapBytes = mb ? mb.buckets.textAndSnapBytes : 0;

            const denomBytes = Math.max(totalTargetBytes, totalEstBytes, 1);
            const docsPct = Math.min(100, (docsBytes / denomBytes) * 100);
            const l2Pct = Math.min(100 - docsPct, (l2Bytes / denomBytes) * 100);
            const warmPct = Math.min(100 - docsPct - l2Pct, (warmBytes / denomBytes) * 100);
            const textSnapPct = Math.min(
              100 - docsPct - l2Pct - warmPct,
              (textSnapBytes / denomBytes) * 100
            );

            const gpu = mb?.gpu;
            const gpuUsedMb = gpu ? toMb(gpu.usedBytes) : 0;
            const gpuCapMb = gpu ? toMb(gpu.capBytes) : 96;
            const gpuBarPct =
              gpu && gpu.capBytes > 0
                ? Math.min(100, Math.round((gpu.usedBytes / gpu.capBytes) * 100))
                : 0;
            const gpuCutPct =
              gpu && gpu.baseCapBytes > 0 && gpu.capBytes < gpu.baseCapBytes
                ? Math.round((1 - gpu.capBytes / gpu.baseCapBytes) * 100)
                : 0;

            const hw = hardwareInfo;
            const hwVramBudget = hw
              ? hw.vramBudgetBytes ||
                (hw.isIntegratedGpu ? hw.sharedSystemMemoryBytes : hw.dedicatedVramBytes)
              : 0;
            const hwVramPct =
              hw && hwVramBudget > 0
                ? Math.min(100, Math.round((hw.vramUsageBytes / hwVramBudget) * 100))
                : 0;
            const hwGpuBadge = hw
              ? hw.isSoftwareRenderer
                ? {
                    label: 'Software',
                    cls: 'bg-amber-50 text-amber-800 border-amber-200',
                  }
                : hw.isIntegratedGpu
                ? {
                    label: 'Integrated',
                    cls: 'bg-sky-50 text-sky-700 border-sky-200',
                  }
                : {
                    label: 'Discrete',
                    cls: 'bg-emerald-50 text-emerald-700 border-emerald-200',
                  }
              : null;

            const isDesktopBridgeActive = Boolean(getDesktopBridge());
            const renderEngineBlock = renderEngineStatus ? (
              renderEngineStatus.pdfiumAvailable ? (
                <div
                  data-search-target="settings-render-engine"
                  className="pt-2 border-t border-slate-100 space-y-1 text-[11px] tabular-nums"
                >
                  <div className="flex items-center justify-between gap-2 min-w-0">
                    <span className="text-slate-500 shrink-0">Render Engine</span>
                    <span className="font-mono font-medium text-emerald-700 truncate">
                      C++ PDFium · {Math.max(1, renderEngineStatus.foregroundWorkers || 1)} FG +{' '}
                      {Math.max(0, renderEngineStatus.backgroundWorkers || 0)} BG workers
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[10px] text-slate-500">
                    <span>Rust Render Cache</span>
                    <span className="font-mono text-slate-700">
                      {toMbExact(renderEngineStatus.rustCacheBytes)}
                      {typeof renderEngineStatus.rustCacheMaxBytes === 'number' &&
                      renderEngineStatus.rustCacheMaxBytes > 0
                        ? ` / ${toMb(renderEngineStatus.rustCacheMaxBytes)} MB`
                        : ''}{' '}
                      · {renderEngineStatus.rustCacheEntries}{' '}
                      {renderEngineStatus.rustCacheEntries === 1 ? 'entry' : 'entries'}
                    </span>
                  </div>
                </div>
              ) : isDesktopBridgeActive ? (
                <div
                  role="alert"
                  data-search-target="settings-render-engine"
                  className="pt-2 border-t border-slate-100"
                >
                  <div className="flex items-start gap-2 px-2.5 py-2 rounded-md border border-amber-300 bg-amber-50 text-amber-950">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                    <div className="min-w-0 space-y-0.5">
                      <p className="text-[11px] font-medium leading-snug">
                        C++ PDFium engine not detected (
                        <code className="font-mono text-[10px] px-1 py-0.2 rounded bg-amber-100/90 text-amber-950">
                          pdfium.dll
                        </code>{' '}
                        missing) — using slower browser PDF.js rendering.
                      </p>
                      {renderEngineStatus.pdfiumError && (
                        <p
                          className="text-[10px] text-amber-800/80 font-mono break-words"
                          title={renderEngineStatus.pdfiumError}
                        >
                          {renderEngineStatus.pdfiumError}
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              ) : null
            ) : null;

            const formatCpuLabel = (info: DesktopHardwareInfo) => {
              const physicalCores =
                typeof info.physicalCores === 'number' && info.physicalCores > 0
                  ? info.physicalCores
                  : typeof info.cpuPhysicalCores === 'number' && info.cpuPhysicalCores > 0
                  ? info.cpuPhysicalCores
                  : 0;
              const performanceCores =
                typeof info.performanceCores === 'number' && info.performanceCores > 0
                  ? info.performanceCores
                  : typeof info.cpuPerformanceCores === 'number' && info.cpuPerformanceCores > 0
                  ? info.cpuPerformanceCores
                  : 0;
              const logicalThreads = info.cpuLogicalCores;
              if (physicalCores > 0) {
                if (performanceCores > 0 && performanceCores < physicalCores) {
                  return `${physicalCores} cores (${performanceCores}P / ${
                    physicalCores - performanceCores
                  }E) · ${logicalThreads} threads`;
                }
                return `${physicalCores} cores / ${logicalThreads} threads`;
              }
              return `${logicalThreads} threads`;
            };

            const handleCopyPerformanceSnapshot = async () => {
              const liveMb = getMemoryBreakdown ? getMemoryBreakdown() : mb;
              const liveDiag = getPerformanceDiagnostics
                ? getPerformanceDiagnostics()
                : perfDiagnostics;
              if (liveMb) setMemoryBreakdown(liveMb);
              if (liveDiag) setPerfDiagnostics(liveDiag);

              const lines: string[] = [];
              lines.push('System Hardware (Live)');
              if (hw && hwGpuBadge) {
                lines.push(`GPU: ${hw.gpuName || 'Unknown GPU'} (${hwGpuBadge.label})`);
                if (hw.vramUsageBytes === 0 && hw.vramBudgetBytes > 0) {
                  lines.push(`VRAM Budget: ${formatBytesCompact(hw.vramBudgetBytes)}`);
                } else {
                  lines.push(
                    `Live VRAM: ${formatBytesCompact(hw.vramUsageBytes)} / ${formatBytesCompact(
                      hwVramBudget
                    )}`
                  );
                }
                lines.push(
                  `System RAM: ${formatBytesCompact(hw.availRamBytes)} / ${formatBytesCompact(
                    hw.totalRamBytes
                  )}`
                );
                lines.push(`CPU: ${formatCpuLabel(hw)}`);
                const powerText = !hw.onBattery
                  ? 'Plugged in'
                  : hw.batteryPct !== null && Number.isFinite(hw.batteryPct)
                  ? `Battery ${Math.round(hw.batteryPct)}%`
                  : 'On Battery';
                lines.push(`Power: ${powerText}`);
                lines.push(`%TEMP% Free: ${formatBytesCompact(hw.tempFreeBytes)}`);
              }
              if (renderEngineStatus) {
                if (renderEngineStatus.pdfiumAvailable) {
                  lines.push(
                    `Render Engine: C++ PDFium · ${Math.max(
                      1,
                      renderEngineStatus.foregroundWorkers || 1
                    )} FG + ${Math.max(0, renderEngineStatus.backgroundWorkers || 0)} BG workers`
                  );
                  const rustMaxStr =
                    typeof renderEngineStatus.rustCacheMaxBytes === 'number' &&
                    renderEngineStatus.rustCacheMaxBytes > 0
                      ? ` / ${toMb(renderEngineStatus.rustCacheMaxBytes)} MB`
                      : '';
                  lines.push(
                    `Rust Render Cache: ${toMbExact(
                      renderEngineStatus.rustCacheBytes
                    )}${rustMaxStr} · ${renderEngineStatus.rustCacheEntries} ${
                      renderEngineStatus.rustCacheEntries === 1 ? 'entry' : 'entries'
                    }`
                  );
                } else {
                  lines.push(
                    `Render Engine: Browser PDF.js fallback${
                      renderEngineStatus.pdfiumError
                        ? ` (${renderEngineStatus.pdfiumError})`
                        : ''
                    }`
                  );
                }
              }
              lines.push(
                `Total Tab RAM Target: ${formatTargetLabel(targetMb)} (${
                  isAutoRam ? 'Auto' : 'Manual'
                })`
              );

              if (liveMb) {
                const liveTargetBytes = Math.max(1, liveMb.targetTotalRamBytes);
                const liveEstBytes = liveMb.estimatedTotalRamBytes;
                const liveDocsBytes = liveMb.buckets.documentsAndEngineBytes;
                const liveL2Bytes = liveMb.buckets.l2PreviewsBytes;
                const liveWarmBytes = liveMb.buckets.warmZoomTilesBytes;
                const liveTextSnapBytes = liveMb.buckets.textAndSnapBytes;
                const liveGpu = liveMb.gpu;

                lines.push('');
                lines.push('Memory & GPU Breakdown');
                lines.push(`Documents & PDF Engine: ${toMbExact(liveDocsBytes)}`);
                lines.push(
                  `Page Previews (L2 Cache): ${toMbExact(liveL2Bytes)}${
                    liveMb.buckets.l2SpilledCount > 0
                      ? ` · ${liveMb.buckets.l2SpilledCount} on disk`
                      : ''
                  }`
                );
                lines.push(
                  `Warm Zoom Tiles (CPU Cache): ${toMbExact(liveWarmBytes)}${
                    liveMb.buckets.warmZoomTilesCount > 0
                      ? ` · ${liveMb.buckets.warmZoomTilesCount} tiles`
                      : ''
                  }${
                    liveMb.buckets.warmZoomTilesSpilledCount > 0
                      ? ` · ${liveMb.buckets.warmZoomTilesSpilledCount} on disk`
                      : ''
                  }`
                );
                lines.push(
                  `Text, Search & Snap Data: ${toMbExact(liveTextSnapBytes)}${
                    liveMb.buckets.snapSpilledPages > 0
                      ? ` · ${liveMb.buckets.snapSpilledPages} on disk`
                      : ''
                  }`
                );
                lines.push(
                  `Total Estimated Tab RAM: ${toMb(liveEstBytes)} MB / ${toMb(liveTargetBytes)} MB`
                );

                if (liveGpu) {
                  lines.push(
                    `GPU / VRAM Pool: ${
                      liveGpu.mode === 'tauri-auto' ? 'Tauri Auto' : 'Browser Cap'
                    } · L2 Preview: ${liveGpu.l2MaxDimensionPx}px · ${toMb(
                      liveGpu.usedBytes
                    )} MB / ${toMb(liveGpu.capBytes)} MB`
                  );
                  lines.push(
                    `Display: ${toMbExact(liveGpu.displayAndScratchBytes)} · Zoom Tiles: ${toMbExact(
                      liveGpu.activeZoomTilesBytes
                    )} · L1 Bitmaps: ${toMbExact(liveGpu.l1BitmapsBytes)}`
                  );
                }
              }

              const fmtMs = (v: number | null | undefined) =>
                typeof v === 'number' && Number.isFinite(v) ? `${Math.round(v)} ms` : '—';
              const fmtFileMb = (bytes: number) => {
                const mbVal = bytes / (1024 * 1024);
                return mbVal >= 1
                  ? `${mbVal.toFixed(1)} MB`
                  : `${Math.max(1, Math.round(bytes / 1024))} KB`;
              };
              const lastOpen = liveDiag?.lastOpenedPdf ?? null;
              const tiles = liveDiag?.tiles ?? {
                gpuTileHits: 0,
                warmTileRecoveries: 0,
                tileRenders: 0,
                tileEvictions: 0,
                avgTileRenderMs: 0,
              };
              const renderers = liveDiag?.renderers ?? {
                pdfiumRenders: 0,
                pdfJsFallbacks: 0,
              };

              lines.push('');
              lines.push('Live Diagnostics');
              if (lastOpen) {
                lines.push(
                  `Last Opened PDF: ${lastOpen.fileName} (${fmtFileMb(lastOpen.fileSizeBytes)} · ${
                    lastOpen.pageCount
                  } ${lastOpen.pageCount === 1 ? 'pg' : 'pgs'}) · Total ${fmtMs(lastOpen.totalMs)}`
                );
                const hezSuffix =
                  typeof lastOpen.hezRestored === 'boolean'
                    ? ` ${lastOpen.hezRestored ? '(Restored)' : '(None)'}`
                    : '';
                lines.push(
                  `Disk Read: ${fmtMs(lastOpen.diskReadMs)} · HEZ Inspect: ${fmtMs(
                    lastOpen.hezInspectMs
                  )}${hezSuffix} · PDF.js Load: ${fmtMs(lastOpen.pdfJsLoadMs)} · 1st Paint: ${fmtMs(
                    lastOpen.firstPagePaintMs
                  )}`
                );
              } else {
                lines.push('Last Opened PDF: No PDF opened yet');
              }
              lines.push(
                `Zoom & Pan Tiles: PDFium: ${renderers.pdfiumRenders} · PDF.js: ${
                  renderers.pdfJsFallbacks
                } | Avg render: ${
                  tiles.tileRenders > 0 ? `${tiles.avgTileRenderMs.toFixed(1)} ms` : '—'
                }`
              );
              lines.push(
                `GPU Hits: ${tiles.gpuTileHits} · Warm Recov.: ${tiles.warmTileRecoveries} · Renders: ${tiles.tileRenders} · Evictions: ${tiles.tileEvictions}`
              );

              try {
                await navigator.clipboard.writeText(lines.join('\n'));
                setCopiedPerformanceReport(true);
                window.setTimeout(() => setCopiedPerformanceReport(false), 1500);
              } catch {
                // ignore clipboard failure
              }
            };

            return (
              <div className="space-y-3.5">
                <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md border border-slate-200 bg-slate-50/80">
                  <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-700 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={isPerformanceDefaultTab}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setIsPerformanceDefaultTab(checked);
                        try {
                          if (checked) {
                            localStorage.setItem('hezpdf_settings_default_tab', 'performance');
                          } else {
                            localStorage.removeItem('hezpdf_settings_default_tab');
                          }
                        } catch {
                          // ignore storage failure
                        }
                      }}
                      className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
                    />
                    <span>Make this the default tab</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => void handleCopyPerformanceSnapshot()}
                    title="Copy all live hardware, memory, and rendering diagnostics as plain text"
                    className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] font-medium transition-colors cursor-pointer shrink-0 ${
                      copiedPerformanceReport
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100 hover:text-slate-900'
                    }`}
                  >
                    {copiedPerformanceReport ? (
                      <>
                        <Check className="w-3 h-3 text-emerald-600 shrink-0" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3 text-slate-500 shrink-0" />
                        <span>Copy</span>
                      </>
                    )}
                  </button>
                </div>

                {hw && hwGpuBadge ? (
                  <div className="p-3 rounded-md border border-slate-200 bg-white space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <Cpu className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                        <span className="text-xs font-semibold text-slate-900">
                          System Hardware (Live)
                        </span>
                      </div>
                      <span className="inline-flex items-center gap-1 text-[10px] font-medium text-emerald-700 shrink-0">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                        DXGI / OS
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="text-[11px] font-medium text-slate-800 truncate"
                        title={hw.gpuName}
                      >
                        {hw.gpuName || 'Unknown GPU'}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded border text-[10px] font-medium shrink-0 ${hwGpuBadge.cls}`}
                      >
                        {hwGpuBadge.label}
                      </span>
                    </div>

                    {hw.vramUsageBytes === 0 && hw.vramBudgetBytes > 0 ? (
                      <div className="flex items-center justify-between gap-2 text-[11px] tabular-nums">
                        <span className="text-slate-500">VRAM Budget</span>
                        <span className="font-mono text-slate-800">
                          {formatBytesCompact(hw.vramBudgetBytes)}
                        </span>
                      </div>
                    ) : (
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2 text-[11px] tabular-nums">
                          <span className="text-slate-500">Live VRAM</span>
                          <span className="font-mono text-slate-800">
                            {formatBytesCompact(hw.vramUsageBytes)} /{' '}
                            {formatBytesCompact(hwVramBudget)}
                          </span>
                        </div>
                        <div className="w-full h-1.5 rounded-full bg-slate-100 overflow-hidden">
                          <div
                            className={`h-full transition-all duration-300 ${
                              hwVramPct >= 88 ? 'bg-amber-500' : 'bg-blue-500'
                            }`}
                            style={{ width: `${hwVramPct}%` }}
                          />
                        </div>
                      </div>
                    )}

                    <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 pt-1 border-t border-slate-100 text-[11px] tabular-nums">
                      <div className="flex items-center justify-between gap-1.5 min-w-0">
                        <span className="text-slate-500 shrink-0">System RAM</span>
                        <span className="font-mono text-slate-800 truncate">
                          {formatBytesCompact(hw.availRamBytes)} /{' '}
                          {formatBytesCompact(hw.totalRamBytes)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-1.5 min-w-0">
                        <span className="text-slate-500 shrink-0">CPU</span>
                        <span className="font-mono text-slate-800 truncate">
                          {(() => {
                            const physicalCores =
                              typeof hw.physicalCores === 'number' && hw.physicalCores > 0
                                ? hw.physicalCores
                                : typeof hw.cpuPhysicalCores === 'number' && hw.cpuPhysicalCores > 0
                                ? hw.cpuPhysicalCores
                                : 0;
                            const performanceCores =
                              typeof hw.performanceCores === 'number' && hw.performanceCores > 0
                                ? hw.performanceCores
                                : typeof hw.cpuPerformanceCores === 'number' &&
                                  hw.cpuPerformanceCores > 0
                                ? hw.cpuPerformanceCores
                                : 0;
                            const logicalThreads = hw.cpuLogicalCores;
                            if (physicalCores > 0) {
                              if (performanceCores > 0 && performanceCores < physicalCores) {
                                return `${physicalCores} cores (${performanceCores}P / ${
                                  physicalCores - performanceCores
                                }E) · ${logicalThreads} threads`;
                              }
                              return `${physicalCores} cores / ${logicalThreads} threads`;
                            }
                            return `${logicalThreads} threads`;
                          })()}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-1.5 min-w-0">
                        <span className="inline-flex items-center gap-1 text-slate-500 shrink-0">
                          {hw.onBattery ? (
                            <Battery className="w-3 h-3 text-amber-600" />
                          ) : (
                            <Plug className="w-3 h-3 text-emerald-600" />
                          )}
                          <span>Power</span>
                        </span>
                        <span className="font-mono text-slate-800 truncate">
                          {!hw.onBattery
                            ? 'Plugged in'
                            : hw.batteryPct !== null && Number.isFinite(hw.batteryPct)
                            ? `Battery ${Math.round(hw.batteryPct)}%`
                            : 'On Battery'}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-1.5 min-w-0">
                        <span className="inline-flex items-center gap-1 text-slate-500 shrink-0">
                          <HardDrive className="w-3 h-3 text-slate-400" />
                          <span>%TEMP% Free</span>
                        </span>
                        <span className="font-mono text-slate-800 truncate">
                          {formatBytesCompact(hw.tempFreeBytes)}
                        </span>
                      </div>
                    </div>

                    {renderEngineBlock}
                  </div>
                ) : renderEngineBlock ? (
                  <div className="p-3 rounded-md border border-slate-200 bg-white space-y-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <Cpu className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                      <span className="text-xs font-semibold text-slate-900">
                        System Hardware (Live)
                      </span>
                    </div>
                    {renderEngineBlock}
                  </div>
                ) : null}

                <div className="p-3 rounded-md border border-slate-200 bg-slate-50/70 space-y-3">
                  {/* Single User Control: Total Tab RAM Target + Auto/Manual toggle */}
                  <div data-search-target="settings-ram-budget" className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <label
                          htmlFor="hez-general-ram-target"
                          className="text-xs font-semibold text-slate-900 truncate"
                        >
                          Total Tab RAM Target
                        </label>
                        <div
                          role="group"
                          aria-label="RAM Target Mode"
                          className="inline-flex rounded border border-slate-200 bg-white p-0.5 text-[10px] font-medium shrink-0"
                        >
                          <button
                            type="button"
                            disabled={!canUseAutoRam}
                            title={
                              canUseAutoRam
                                ? 'Automatically size tab RAM from live available system memory'
                                : 'Auto RAM sizing requires the desktop app'
                            }
                            onClick={() => {
                              onChangeGeneralSettings?.({
                                ...generalSettings,
                                ramBudgetMode: 'auto',
                              });
                            }}
                            className={`px-1.5 py-0.5 rounded-xs transition-colors ${
                              !canUseAutoRam
                                ? 'text-slate-300 cursor-not-allowed'
                                : isAutoRam
                                ? 'bg-blue-600 text-white cursor-pointer'
                                : 'text-slate-600 hover:text-slate-900 cursor-pointer'
                            }`}
                          >
                            Auto
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onChangeGeneralSettings?.({
                                ...generalSettings,
                                ramBudgetMode: 'manual',
                                pageCacheBudgetMb:
                                  isAutoRam && computedAutoRamTargetMb !== null
                                    ? Math.max(
                                        256,
                                        Math.min(
                                          3072,
                                          Math.round(computedAutoRamTargetMb / 128) * 128
                                        )
                                      )
                                    : manualTargetMb,
                              });
                            }}
                            className={`px-1.5 py-0.5 rounded-xs transition-colors cursor-pointer ${
                              !isAutoRam
                                ? 'bg-slate-800 text-white'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            Manual
                          </button>
                        </div>
                      </div>
                      {isAutoRam ? (
                        <span className="text-xs font-mono font-semibold tabular-nums text-blue-700 shrink-0">
                          {formatTargetLabel(targetMb)}
                          <span className="ml-1 text-[10px] font-sans font-medium text-slate-500">
                            (Auto)
                          </span>
                        </span>
                      ) : (
                        <InlineEditableNumber
                          value={targetMb}
                          min={256}
                          max={3072}
                          decimals={0}
                          formatDisplay={formatTargetLabel}
                          ariaLabel="Total Tab RAM Target (MB)"
                          title="Click to type RAM target in MB (256–3072)"
                          onChange={(nextMb) => {
                            onChangeGeneralSettings?.({
                              ...generalSettings,
                              ramBudgetMode: 'manual',
                              pageCacheBudgetMb: nextMb,
                            });
                          }}
                          className="text-xs font-mono font-semibold tabular-nums text-blue-700 shrink-0 w-16 text-right"
                        />
                      )}
                    </div>
                    <p className="text-[11px] text-slate-500 leading-snug">
                      {isAutoRam
                        ? hw
                          ? `Auto-sized from available RAM (${
                              hw.isIntegratedGpu ? '25% iGPU' : '35% discrete GPU'
                            }, clamped 512 MB–3 GB). Overflow spills to disk automatically.`
                          : 'Auto-sizing from live desktop system RAM. Overflow spills to disk automatically.'
                        : 'HezPDF automatically budgets caches and spills overflow to disk to stay within your target.'}
                    </p>
                    <div className="pt-1 space-y-1">
                      <input
                        id="hez-general-ram-target"
                        type="range"
                        min={256}
                        max={3072}
                        step={128}
                        disabled={isAutoRam}
                        value={targetMb}
                        onChange={(e) => {
                          const nextMb = Math.max(
                            256,
                            Math.min(3072, Number(e.target.value) || 1024)
                          );
                          onChangeGeneralSettings?.({
                            ...generalSettings,
                            ramBudgetMode: 'manual',
                            pageCacheBudgetMb: nextMb,
                          });
                        }}
                        className={`w-full h-1.5 bg-slate-200 rounded-lg appearance-none accent-blue-600 ${
                          isAutoRam ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
                        }`}
                      />
                      {(() => {
                        const ramMin = 256;
                        const ramMax = 3072;
                        const ramTicks = [
                          { value: 256, label: '256 MB' },
                          { value: 1024, label: '1 GB' },
                          { value: 2048, label: '2 GB' },
                          { value: 3072, label: '3 GB' },
                        ];
                        return (
                          <div className="relative h-4 text-[10px] font-mono tabular-nums text-slate-500 select-none">
                            {ramTicks.map((tick) => {
                              const pct = ((tick.value - ramMin) / (ramMax - ramMin)) * 100;
                              const isFirst = tick.value === ramMin;
                              const isLast = tick.value === ramMax;
                              return (
                                <span
                                  key={tick.value}
                                  className={`absolute top-0 whitespace-nowrap ${
                                    isFirst ? 'left-0' : isLast ? 'right-0' : '-translate-x-1/2'
                                  }`}
                                  style={
                                    isFirst || isLast
                                      ? undefined
                                      : { left: `calc(${pct}% + ${8 - (pct / 100) * 16}px)` }
                                  }
                                >
                                  {tick.label}
                                </span>
                              );
                            })}
                          </div>
                        );
                      })()}
                    </div>
                  </div>

                  {/* Read-Only Memory & GPU Breakdown */}
                  {mb && (
                  <div
                    data-search-target="settings-memory-gpu-breakdown"
                    className="p-2.5 rounded-md border border-slate-200 bg-white space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-slate-800">
                        Memory &amp; GPU Breakdown
                      </span>
                      <span className="text-[10px] text-slate-400">Read-only · Auto-managed</span>
                    </div>

                    {/* Stacked RAM bar */}
                    <div className="space-y-1">
                      <div className="w-full h-2 rounded-full bg-slate-100 overflow-hidden flex">
                        <div
                          className="h-full bg-slate-500 transition-all duration-200"
                          style={{ width: `${docsPct}%` }}
                          title={`Documents & PDF Engine: ${toMbExact(docsBytes)}`}
                        />
                        <div
                          className="h-full bg-blue-500 transition-all duration-200"
                          style={{ width: `${l2Pct}%` }}
                          title={`Page Previews (L2): ${toMbExact(l2Bytes)}`}
                        />
                        <div
                          className="h-full bg-indigo-500 transition-all duration-200"
                          style={{ width: `${warmPct}%` }}
                          title={`Warm Zoom Tiles: ${toMbExact(warmBytes)}`}
                        />
                        <div
                          className="h-full bg-emerald-500 transition-all duration-200"
                          style={{ width: `${textSnapPct}%` }}
                          title={`Text, Search & Snap Data: ${toMbExact(textSnapBytes)}`}
                        />
                      </div>
                      {mb.overBudgetWarning && (
                        <div className="px-2 py-1 rounded bg-amber-50 border border-amber-200 text-[10px] text-amber-800 leading-snug">
                          Open PDF files currently exceed your RAM target. Caches are spilling to
                          disk automatically.
                        </div>
                      )}
                    </div>

                    {/* 5 Read-only RAM rows */}
                    <div className="space-y-1 text-[11px] tabular-nums">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="w-2 h-2 rounded-xs bg-slate-500 shrink-0" />
                          <span className="text-slate-600 truncate">Documents &amp; PDF Engine</span>
                        </div>
                        <span className="font-mono text-slate-800 shrink-0">
                          {toMbExact(docsBytes)}
                        </span>
                      </div>

                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="w-2 h-2 rounded-xs bg-blue-500 shrink-0" />
                          <span className="text-slate-600 truncate">Page Previews (L2 Cache)</span>
                        </div>
                        <span className="font-mono text-slate-800 shrink-0">
                          {toMbExact(l2Bytes)}
                          {mb.buckets.l2SpilledCount > 0 && (
                            <span className="text-slate-400">
                              {' '}
                              · {mb.buckets.l2SpilledCount} on disk
                            </span>
                          )}
                        </span>
                      </div>

                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="w-2 h-2 rounded-xs bg-indigo-500 shrink-0" />
                          <span className="text-slate-600 truncate">
                            Warm Zoom Tiles (CPU Cache)
                          </span>
                        </div>
                        <span className="font-mono text-slate-800 shrink-0">
                          {toMbExact(warmBytes)}
                          {mb.buckets.warmZoomTilesCount > 0 && (
                            <span className="text-slate-400">
                              {' '}
                              · {mb.buckets.warmZoomTilesCount} tiles
                            </span>
                          )}
                          {mb.buckets.warmZoomTilesSpilledCount > 0 && (
                            <span className="text-slate-400">
                              {' '}
                              · {mb.buckets.warmZoomTilesSpilledCount} on disk
                            </span>
                          )}
                        </span>
                      </div>

                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="w-2 h-2 rounded-xs bg-emerald-500 shrink-0" />
                          <span className="text-slate-600 truncate">
                            Text, Search &amp; Snap Data
                          </span>
                        </div>
                        <span className="font-mono text-slate-800 shrink-0">
                          {toMbExact(textSnapBytes)}
                          {mb.buckets.snapSpilledPages > 0 && (
                            <span className="text-slate-400">
                              {' '}
                              · {mb.buckets.snapSpilledPages} on disk
                            </span>
                          )}
                        </span>
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-1 mt-1 border-t border-slate-100 font-medium">
                        <span className="text-slate-800">Total Estimated Tab RAM</span>
                        <span
                          className={`font-mono shrink-0 ${
                            mb.overBudgetWarning ? 'text-amber-700' : 'text-slate-900'
                          }`}
                        >
                          {toMb(totalEstBytes)} MB / {toMb(totalTargetBytes)} MB
                        </span>
                      </div>
                    </div>

                    {/* GPU / VRAM Pool Sub-Section */}
                    {gpu && (
                      <div
                        data-search-target="settings-gpu-vram-pool"
                        className="pt-2 border-t border-slate-200 space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="text-[11px] font-semibold text-slate-800">
                              GPU / VRAM Pool
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-[10px] font-medium text-slate-600 shrink-0">
                              {gpu.mode === 'tauri-auto' ? 'Tauri Auto' : 'Browser Cap'}
                            </span>
                          </div>
                          <span className="text-[10px] font-mono tabular-nums text-slate-500 shrink-0">
                            L2 Preview: {gpu.l2MaxDimensionPx}px
                          </span>
                        </div>

                        <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums">
                          <div className="flex-1 h-1.5 rounded-full bg-slate-100 overflow-hidden">
                            <div
                              className={`h-full transition-all duration-200 ${
                                gpu.crashCutActive
                                  ? 'bg-amber-500'
                                  : gpuBarPct >= 88
                                  ? 'bg-amber-500'
                                  : 'bg-sky-500'
                              }`}
                              style={{ width: `${gpuBarPct}%` }}
                            />
                          </div>
                          <span className="text-slate-700 shrink-0">
                            {gpuUsedMb} MB / {gpuCapMb} MB
                          </span>
                        </div>

                        <div className="grid grid-cols-3 gap-1.5 text-[10px] text-slate-500 tabular-nums">
                          <div className="truncate">
                            Display{' '}
                            <span className="font-mono text-slate-700">
                              {toMbExact(gpu.displayAndScratchBytes)}
                            </span>
                          </div>
                          <div className="truncate text-center">
                            Zoom Tiles{' '}
                            <span className="font-mono text-slate-700">
                              {toMbExact(gpu.activeZoomTilesBytes)}
                            </span>
                          </div>
                          <div className="truncate text-right">
                            L1 Bitmaps{' '}
                            <span className="font-mono text-slate-700">
                              {toMbExact(gpu.l1BitmapsBytes)}
                            </span>
                          </div>
                        </div>

                        {gpu.crashCutActive && (
                          <div className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-amber-50 border border-amber-200 text-[10px] text-amber-800">
                            <span>
                              Reduced -{gpuCutPct || 25}% after GPU reset ({gpuCapMb} MB cap)
                            </span>
                            {onResetGpuCrashCap && (
                              <button
                                type="button"
                                onClick={() => {
                                  onResetGpuCrashCap();
                                  if (getMemoryBreakdown) {
                                    setMemoryBreakdown(getMemoryBreakdown());
                                  }
                                }}
                                className="px-1.5 py-0.5 rounded bg-white border border-amber-300 text-amber-900 font-medium hover:bg-amber-100 transition-colors cursor-pointer shrink-0"
                              >
                                Reset Cap
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
                </div>
              </div>
            );
          })()}

          {/* Activity Monitor Reopen / Hide Control */}
          <div className="p-3 rounded-md border border-slate-200 bg-slate-50/70 flex items-center justify-between gap-3">
            <div className="min-w-0 space-y-0.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                <Activity className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                <span>Activity Monitor</span>
              </div>
              <p className="text-[11px] text-slate-500 leading-snug">
                Reopen the floating caching and indexing progress monitor after it auto-hides.
              </p>
            </div>
            <button
              type="button"
              disabled={!hasDocLoaded || !onToggleActivityMonitor}
              onClick={() => onToggleActivityMonitor?.()}
              title={
                !hasDocLoaded
                  ? 'Open a PDF document to view the Activity Monitor'
                  : activityMonitorManualOpen
                  ? 'Hide the floating Activity Monitor'
                  : 'Show the floating Activity Monitor'
              }
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium border transition-colors shrink-0 ${
                !hasDocLoaded || !onToggleActivityMonitor
                  ? 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed'
                  : activityMonitorManualOpen
                  ? 'bg-slate-800 text-white border-slate-800 hover:bg-slate-700 cursor-pointer'
                  : 'bg-white text-slate-800 border-slate-300 hover:border-blue-400 hover:text-blue-700 hover:bg-blue-50/40 cursor-pointer'
              }`}
            >
              <Activity className="w-3.5 h-3.5 shrink-0" />
              <span>
                {activityMonitorManualOpen ? 'Hide Activity Monitor' : 'Show Activity Monitor'}
              </span>
            </button>
          </div>

          {/* Live Import & Zoom/Pan Tile Timing Diagnostics */}
          <div
            data-search-target="settings-live-diagnostics"
            className="p-3 rounded-md border border-slate-200 bg-white space-y-2.5"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <Timer className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                <span className="text-xs font-semibold text-slate-900">Live Diagnostics</span>
              </div>
              {onResetTileDiagnostics && (
                <button
                  type="button"
                  onClick={() => {
                    onResetTileDiagnostics();
                    if (getPerformanceDiagnostics) {
                      setPerfDiagnostics(getPerformanceDiagnostics());
                    }
                  }}
                  className="px-1.5 py-0.5 rounded border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[10px] font-medium text-slate-600 hover:text-slate-900 transition-colors cursor-pointer shrink-0"
                >
                  Reset Tile Counters
                </button>
              )}
            </div>

            {(() => {
              const lastOpen = perfDiagnostics?.lastOpenedPdf ?? null;
              const tiles = perfDiagnostics?.tiles ?? {
                gpuTileHits: 0,
                warmTileRecoveries: 0,
                tileRenders: 0,
                tileEvictions: 0,
                avgTileRenderMs: 0,
              };
              const renderers = perfDiagnostics?.renderers ?? {
                pdfiumRenders: 0,
                pdfJsFallbacks: 0,
              };
              const fmtMs = (v: number | null | undefined) =>
                typeof v === 'number' && Number.isFinite(v) ? `${Math.round(v)} ms` : '—';
              const fmtFileMb = (bytes: number) => {
                const mbVal = bytes / (1024 * 1024);
                return mbVal >= 1 ? `${mbVal.toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
              };
              return (
                <div className="space-y-2.5">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-slate-700">
                        Last Opened PDF
                      </span>
                      {lastOpen ? (
                        <span className="text-[10px] font-mono font-semibold tabular-nums text-blue-700 shrink-0">
                          Total {fmtMs(lastOpen.totalMs)}
                        </span>
                      ) : (
                        <span className="text-[10px] text-slate-400">No PDF opened yet</span>
                      )}
                    </div>
                    {lastOpen ? (
                      <>
                        <div className="flex items-center justify-between gap-2 text-[10px] text-slate-500">
                          <span className="truncate font-medium text-slate-700" title={lastOpen.fileName}>
                            {lastOpen.fileName}
                          </span>
                          <span className="font-mono tabular-nums shrink-0">
                            {fmtFileMb(lastOpen.fileSizeBytes)} · {lastOpen.pageCount}{' '}
                            {lastOpen.pageCount === 1 ? 'pg' : 'pgs'}
                          </span>
                        </div>
                        <div className="grid grid-cols-4 gap-1.5 pt-0.5">
                          <div className="px-2 py-1 rounded bg-slate-50 border border-slate-100">
                            <div className="text-[9px] text-slate-500 truncate">Disk Read</div>
                            <div className="text-[11px] font-mono font-semibold tabular-nums text-slate-800">
                              {fmtMs(lastOpen.diskReadMs)}
                            </div>
                          </div>
                          <div className="px-2 py-1 rounded bg-slate-50 border border-slate-100">
                            <div className="text-[9px] text-slate-500 truncate">HEZ Inspect</div>
                            <div className="text-[11px] font-mono font-semibold tabular-nums text-slate-800 truncate">
                              {fmtMs(lastOpen.hezInspectMs)}
                              {typeof lastOpen.hezRestored === 'boolean' && (
                                <span
                                  className={`ml-1 font-sans text-[9px] font-medium ${
                                    lastOpen.hezRestored ? 'text-emerald-700' : 'text-slate-400'
                                  }`}
                                >
                                  {lastOpen.hezRestored ? '(Restored)' : '(None)'}
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="px-2 py-1 rounded bg-slate-50 border border-slate-100">
                            <div className="text-[9px] text-slate-500 truncate">PDF.js Load</div>
                            <div className="text-[11px] font-mono font-semibold tabular-nums text-slate-800">
                              {fmtMs(lastOpen.pdfJsLoadMs)}
                            </div>
                          </div>
                          <div className="px-2 py-1 rounded bg-slate-50 border border-slate-100">
                            <div className="text-[9px] text-slate-500 truncate">1st Paint</div>
                            <div className="text-[11px] font-mono font-semibold tabular-nums text-slate-800">
                              {fmtMs(lastOpen.firstPagePaintMs)}
                            </div>
                          </div>
                        </div>
                      </>
                    ) : (
                      <p className="text-[10px] text-slate-400">
                        Open a PDF to measure disk read, HEZ inspect, PDF.js load, and first-page paint.
                      </p>
                    )}
                  </div>

                  <div className="pt-2 border-t border-slate-100 space-y-1.5">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-[11px] font-semibold text-slate-700">
                        Zoom &amp; Pan Tiles
                      </span>
                      <div className="flex items-center gap-2 text-[10px] font-mono tabular-nums text-slate-500">
                        <span>
                          PDFium:{' '}
                          <span className="font-semibold text-slate-800">
                            {renderers.pdfiumRenders}
                          </span>
                          {' · '}
                          PDF.js:{' '}
                          <span
                            className={`font-semibold ${
                              renderers.pdfJsFallbacks > 0 ? 'text-amber-700' : 'text-slate-800'
                            }`}
                          >
                            {renderers.pdfJsFallbacks}
                          </span>
                        </span>
                        <span className="text-slate-300" aria-hidden="true">
                          |
                        </span>
                        <span>
                          Avg render:{' '}
                          <span className="font-semibold text-slate-800">
                            {tiles.tileRenders > 0 ? `${tiles.avgTileRenderMs.toFixed(1)} ms` : '—'}
                          </span>
                        </span>
                      </div>
                    </div>
                    <div className="grid grid-cols-4 gap-1.5">
                      <div className="px-2 py-1 rounded bg-slate-50 border border-slate-100">
                        <div className="text-[9px] text-slate-500 truncate">GPU Hits</div>
                        <div className="text-[11px] font-mono font-semibold tabular-nums text-slate-800">
                          {tiles.gpuTileHits}
                        </div>
                      </div>
                      <div className="px-2 py-1 rounded bg-slate-50 border border-slate-100">
                        <div className="text-[9px] text-slate-500 truncate">Warm Recov.</div>
                        <div className="text-[11px] font-mono font-semibold tabular-nums text-slate-800">
                          {tiles.warmTileRecoveries}
                        </div>
                      </div>
                      <div className="px-2 py-1 rounded bg-slate-50 border border-slate-100">
                        <div className="text-[9px] text-slate-500 truncate">Renders</div>
                        <div className="text-[11px] font-mono font-semibold tabular-nums text-slate-800">
                          {tiles.tileRenders}
                        </div>
                      </div>
                      <div className="px-2 py-1 rounded bg-slate-50 border border-slate-100">
                        <div className="text-[9px] text-slate-500 truncate">Evictions</div>
                        <div className="text-[11px] font-mono font-semibold tabular-nums text-slate-800">
                          {tiles.tileEvictions}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
      ) : activeTab === 'groups' ? (
        <div
          ref={cacheSortScrollRef}
          className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-3"
        >
          {/* Collapsible Box 1: Page Groups */}
          <div
            data-search-target="settings-page-groups"
            className="rounded-md border border-slate-200 bg-white overflow-hidden"
          >
            <button
              type="button"
              onClick={() => setPageGroupsBoxExpanded((prev) => !prev)}
              className="w-full flex items-center justify-between gap-2 px-3 py-2 bg-slate-50 hover:bg-slate-100/80 transition-colors text-left select-none"
            >
              <div className="flex items-center gap-2 min-w-0">
                {pageGroupsBoxExpanded ? (
                  <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
                ) : (
                  <ChevronRight className="w-4 h-4 text-slate-500 shrink-0" />
                )}
                <FolderKanban className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                <span className="text-xs font-semibold text-slate-900 truncate tabular-nums">
                  Page Groups ({importedPageGroups.length})
                </span>
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500 shrink-0">
                {numPages} {numPages === 1 ? 'pg' : 'pgs'}
              </div>
            </button>

            {pageGroupsBoxExpanded && (
              <div className="p-3 border-t border-slate-200 space-y-2.5">
                <div className="flex items-start justify-between gap-3 p-2.5 rounded-md bg-slate-50 border border-slate-200 text-xs text-slate-700">
                  <div className="flex items-start gap-2 min-w-0">
                    <FolderKanban className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
                    <p className="leading-snug">
                      Every file opened or inserted via Insertion Mode is tracked as a page group so
                      you can inspect page ranges, pin batches against deletion, rotate, extract, or
                      remove them cleanly.
                    </p>
                  </div>
                  <div className="text-[11px] font-mono tabular-nums text-slate-500 shrink-0">
                    {numPages} {numPages === 1 ? 'pg' : 'pgs'}
                  </div>
                </div>

                {importedPageGroups.length === 0 ? (
                  <div className="flex items-center justify-center p-6 text-center text-xs text-slate-500 border border-dashed border-slate-200 rounded-md bg-slate-50/60">
                    Open a PDF document to inspect and manage its imported page groups.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {importedPageGroups.map((group) => {
                      const rangeLabel = formatPageGroupRanges(group.pageNumbers);
                      const isSplit =
                        group.pageNumbers.length > 0 &&
                        group.endPage - group.startPage + 1 !== group.pageNumbers.length;
                      const canDelete =
                        !group.isPinned && numPages - group.pageCount >= 1 && group.pageCount > 0;
                      const deleteTitle = group.isPinned
                        ? 'Unpin this group before deleting'
                        : numPages - group.pageCount < 1
                        ? 'Cannot delete the only remaining pages in the document'
                        : `Delete ${group.pageCount} page(s) in "${group.fileName}"`;

                      return (
                        <div
                          key={group.id}
                          className={`p-2.5 rounded-md border transition-colors ${
                            group.isPinned
                              ? 'border-amber-300 bg-amber-50/40'
                              : 'border-slate-200 bg-white'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <FileText className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                                <span
                                  className="text-xs font-semibold text-slate-900 truncate"
                                  title={group.fileName}
                                >
                                  {group.fileName}
                                </span>
                              </div>
                              <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-slate-500 tabular-nums">
                                <span>
                                  {group.isBaseDocument ? 'Base Document' : 'Inserted Batch'}
                                </span>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono text-slate-700">
                                  pp. {rangeLabel} ({group.pageCount}{' '}
                                  {group.pageCount === 1 ? 'pg' : 'pgs'})
                                </span>
                                {isSplit && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="text-blue-700 font-medium">Split range</span>
                                  </>
                                )}
                                <span aria-hidden="true">·</span>
                                <span>
                                  {new Date(group.insertedAt).toLocaleTimeString([], {
                                    hour: '2-digit',
                                    minute: '2-digit',
                                  })}
                                </span>
                              </div>
                            </div>

                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={() => onJumpToPage?.(group.startPage)}
                                title={`Jump to Page ${group.startPage}`}
                                className="px-2 py-1 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded transition-colors tabular-nums"
                              >
                                p. {group.startPage}
                              </button>
                              <button
                                type="button"
                                onClick={() => onTogglePinPageGroup?.(group.id)}
                                title={
                                  group.isPinned
                                    ? 'Unpin group'
                                    : 'Pin group to protect from deletion'
                                }
                                className={`p-1.5 rounded border transition-colors ${
                                  group.isPinned
                                    ? 'border-amber-300 bg-amber-100 text-amber-800 hover:bg-amber-200'
                                    : 'border-slate-200 bg-white text-slate-500 hover:text-slate-800 hover:bg-slate-50'
                                }`}
                              >
                                {group.isPinned ? (
                                  <PinOff className="w-3.5 h-3.5" />
                                ) : (
                                  <Pin className="w-3.5 h-3.5" />
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => onRotatePageGroup?.(group.id, 90)}
                                title={`Rotate all ${group.pageCount} page(s) 90° clockwise`}
                                className="p-1.5 rounded border border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-50 transition-colors"
                              >
                                <RotateCw className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => onExtractPageGroup?.(group.id)}
                                title={`Extract group into a new document tab`}
                                className="p-1.5 rounded border border-slate-200 bg-white text-slate-600 hover:text-blue-700 hover:bg-blue-50 transition-colors"
                              >
                                <ExternalLink className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={!canDelete}
                                onClick={() => onDeletePageGroup?.(group.id)}
                                title={deleteTitle}
                                className="p-1.5 rounded border border-slate-200 bg-white text-red-600 hover:bg-red-50 disabled:opacity-35 disabled:hover:bg-white transition-colors"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Collapsible Box 2: Sort Cache Order */}
          <div
            data-search-target="settings-blueprint-sort-cache"
            className="rounded-md border border-slate-200 bg-white overflow-hidden"
          >
            <button
              type="button"
              onClick={() => setSortCacheOrderBoxExpanded((prev) => !prev)}
              className="w-full flex items-center justify-between gap-2 px-3 py-2 bg-slate-50 hover:bg-slate-100/80 transition-colors text-left select-none"
            >
              <div className="flex items-center gap-2 min-w-0">
                {sortCacheOrderBoxExpanded ? (
                  <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
                ) : (
                  <ChevronRight className="w-4 h-4 text-slate-500 shrink-0" />
                )}
                <ArrowUpDown className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                <span className="text-xs font-semibold text-slate-900 truncate">
                  Sort Cache Order
                </span>
              </div>
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] font-semibold tracking-wide shrink-0 ${
                  generalSettings.blueprintCacheSortEnabled
                    ? 'bg-blue-100 text-blue-800 border border-blue-200'
                    : 'bg-slate-200/70 text-slate-600'
                }`}
              >
                {generalSettings.blueprintCacheSortEnabled ? 'Custom' : 'Default'}
              </span>
            </button>

            {sortCacheOrderBoxExpanded && (
              <div className="p-3 border-t border-slate-200 space-y-2.5">
                <p className="text-xs text-slate-600 leading-relaxed">
                  Open the Pages panel by clicking the{' '}
                  <span className="font-semibold text-slate-800">Pages / total pages</span> button{' '}
                  <button
                    type="button"
                    onClick={() => {
                      const targetEl = document.querySelector<HTMLElement>(
                        '[data-pages-button-target="true"]'
                      );
                      if (!targetEl) return;
                      const r = targetEl.getBoundingClientRect();
                      setPagesButtonSpotlightRect({
                        left: r.left,
                        top: r.top,
                        width: r.width,
                        height: r.height,
                      });
                      // If the Settings window overlaps the Pages button or its callout area, nudge it out of the way
                      const padX = 20;
                      const padTop = 12;
                      const padBottom = 56;
                      const spotLeft = r.left - padX;
                      const spotRight = r.right + padX;
                      const spotTop = r.top - padTop;
                      const spotBottom = r.bottom + padBottom;
                      setWindowRect((prev) => {
                        const overlapsH =
                          prev.x < spotRight && prev.x + prev.width > spotLeft;
                        const overlapsV =
                          prev.y < spotBottom && prev.y + prev.height > spotTop;
                        if (!overlapsH || !overlapsV) return prev;
                        const nudgedY = Math.max(
                          8,
                          Math.min(
                            window.innerHeight - prev.height - 8,
                            Math.ceil(spotBottom + 8)
                          )
                        );
                        const next = clampSettingsWindowRect({
                          ...prev,
                          y: nudgedY,
                        });
                        lastSnapSettingsWindowRect = next;
                        return next;
                      });
                    }}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 mx-0.5 rounded bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 text-[11px] font-semibold transition-colors align-baseline cursor-pointer"
                  >
                    <Crosshair className="w-3 h-3 shrink-0" />
                    <span>Show me where</span>
                  </button>{' '}
                  — then click any trade letter (<code className="font-mono text-slate-800">P</code>
                  , <code className="font-mono text-slate-800">M</code>,{' '}
                  <code className="font-mono text-slate-800">A</code>,{' '}
                  <code className="font-mono text-slate-800">E</code>, etc.) to jump straight to
                  that section. Sort the list below so the sections you jump to most preload first.
                  Put <span className="font-semibold text-slate-800">Other</span> above trades you
                  rarely check so unlisted trades and untitled sheets preload ahead of them. Your
                  current page (±2) always preloads first.
                </p>

                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <label className="flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={Boolean(generalSettings.blueprintCacheSortEnabled)}
                      onChange={(e) => {
                        onChangeGeneralSettings?.({
                          ...generalSettings,
                          blueprintCacheSortEnabled: e.target.checked,
                          blueprintCacheSortOrder,
                        });
                      }}
                      className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
                    />
                    <span className="text-xs font-medium text-slate-800">
                      Use custom blueprint cache order
                    </span>
                  </label>

                  <button
                    type="button"
                    onClick={() => {
                      onChangeGeneralSettings?.({
                        ...generalSettings,
                        blueprintCacheSortEnabled: false,
                        blueprintCacheSortOrder: [...DEFAULT_BLUEPRINT_CACHE_SORT_ORDER],
                      });
                    }}
                    className="flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 rounded transition-colors shrink-0"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Reset Order</span>
                  </button>
                </div>

                {(() => {
                  const showCacheSortDropLineAt = (gapIdx: number) =>
                    Boolean(
                      cacheSortDragState &&
                        cacheSortDragState.dropGapIdx === gapIdx &&
                        gapIdx !== cacheSortDragState.fromIdx &&
                        gapIdx !== cacheSortDragState.fromIdx + 1
                    );

                  const renderCacheSortDropIndicator = () => (
                    <div className="relative h-1 my-0.5 flex items-center pointer-events-none px-1">
                      <span className="w-2 h-2 rounded-full bg-blue-600 border border-white shadow shrink-0" />
                      <div className="flex-1 h-[2.5px] bg-blue-600 rounded-full shadow-[0_0_6px_rgba(37,99,235,0.55)]" />
                      <span className="w-2 h-2 rounded-full bg-blue-600 border border-white shadow shrink-0" />
                    </div>
                  );

                  return (
                    <div className="border border-slate-200 rounded-md divide-y divide-slate-100 bg-slate-50/40 overflow-hidden">
                      {showCacheSortDropLineAt(0) && renderCacheSortDropIndicator()}
                      {blueprintCacheSortOrder.map((key, idx) => {
                        const isOther = key === BLUEPRINT_CACHE_OTHER_KEY;
                        const badgeLabel = isOther ? 'Other' : key;
                        const tradeLabel = isOther
                          ? 'Other / Unlisted Trades & Untitled'
                          : getDisciplineTradeName(key);
                        const isBeingDragged = cacheSortDragState?.fromIdx === idx;

                        return (
                          <React.Fragment key={key}>
                            <div
                              ref={(el) => {
                                cacheSortRowRefs.current[key] = el;
                              }}
                              onPointerDown={(e) => startCacheSortRowDrag(e, idx, key)}
                              onContextMenu={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                const menuW = 196;
                                const menuH = isOther ? 156 : 228;
                                const x = Math.max(
                                  8,
                                  Math.min(e.clientX, window.innerWidth - menuW - 8)
                                );
                                const y = Math.max(
                                  8,
                                  Math.min(e.clientY, window.innerHeight - menuH - 8)
                                );
                                setCacheSortContextMenu({ key, idx, x, y });
                              }}
                              title="Drag to reorder · Right-click for quick move options"
                              className={`flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs transition-colors select-none cursor-grab active:cursor-grabbing ${
                                isBeingDragged
                                  ? 'opacity-40 bg-blue-50/60'
                                  : isOther
                                  ? 'bg-amber-50/40 hover:bg-amber-50/70'
                                  : 'bg-white hover:bg-slate-50'
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <span
                                  onPointerDown={(e) => startCacheSortRowDrag(e, idx, key)}
                                  className="text-slate-400 hover:text-slate-700 cursor-grab active:cursor-grabbing shrink-0 touch-none"
                                >
                                  <GripVertical className="w-3.5 h-3.5" />
                                </span>
                                <span className="w-5 text-[11px] font-mono tabular-nums text-slate-400 text-right shrink-0">
                                  {idx + 1}.
                                </span>
                                <span
                                  className={`inline-flex items-center justify-center min-w-[28px] px-1.5 py-0.5 rounded text-[11px] font-mono font-semibold shrink-0 ${
                                    isOther
                                      ? 'bg-amber-100/90 text-amber-900 border border-amber-300/80'
                                      : 'bg-slate-100 text-slate-800 border border-slate-200'
                                  }`}
                                >
                                  {badgeLabel}
                                </span>
                                <span
                                  className={`truncate ${
                                    isOther ? 'font-medium text-amber-950' : 'text-slate-700'
                                  }`}
                                >
                                  {tradeLabel}
                                </span>
                              </div>

                              <div
                                onPointerDown={(e) => e.stopPropagation()}
                                className="flex items-center gap-0.5 shrink-0 cursor-default"
                              >
                                <button
                                  type="button"
                                  disabled={idx === 0}
                                  onClick={() => handleMoveBlueprintCacheSortEntry(idx, 0)}
                                  title="Move to top"
                                  className="p-1 rounded text-slate-500 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-30 disabled:hover:bg-transparent transition-colors"
                                >
                                  <ChevronsUp className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  disabled={idx === 0}
                                  onClick={() => handleMoveBlueprintCacheSortEntry(idx, idx - 1)}
                                  title="Move up"
                                  className="p-1 rounded text-slate-500 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-30 disabled:hover:bg-transparent transition-colors"
                                >
                                  <ChevronUp className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  disabled={idx === blueprintCacheSortOrder.length - 1}
                                  onClick={() => handleMoveBlueprintCacheSortEntry(idx, idx + 1)}
                                  title="Move down"
                                  className="p-1 rounded text-slate-500 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-30 disabled:hover:bg-transparent transition-colors"
                                >
                                  <ChevronDown className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  disabled={idx === blueprintCacheSortOrder.length - 1}
                                  onClick={() =>
                                    handleMoveBlueprintCacheSortEntry(
                                      idx,
                                      blueprintCacheSortOrder.length - 1
                                    )
                                  }
                                  title="Move to bottom"
                                  className="p-1 rounded text-slate-500 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-30 disabled:hover:bg-transparent transition-colors"
                                >
                                  <ChevronsDown className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                            {showCacheSortDropLineAt(idx + 1) && renderCacheSortDropIndicator()}
                          </React.Fragment>
                        );
                      })}
                    </div>
                  );
                })()}
              </div>
            )}
          </div>
        </div>
      ) : activeTab === 'proximity' ? (
        <div
          data-search-target="settings-proximity-panel"
          className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-3"
        >
          <div className="flex items-start gap-2.5 p-2.5 rounded-md bg-cyan-50/70 border border-cyan-200/80 text-xs text-cyan-950">
            <SlidersHorizontal className="w-4 h-4 text-cyan-700 shrink-0 mt-0.5" />
            <p className="leading-snug">
              Screen (<span className="font-mono">px</span>) snap radii stay comfortable as you zoom
              and cap automatically on paper when zoomed way out. Reach distances are measured in
              inches (<span className="font-mono">in</span>) on the PDF page. Changes save automatically.
            </p>
          </div>

          {/* Unsnapped Crosshair Toggle + Visual Guide Legend */}
          <div
            data-search-target="settings-unsnapped-crosshairs"
            className="p-2.5 rounded-md border border-slate-200 bg-white space-y-2"
          >
            <label className="flex items-start gap-2.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={showUnsnappedCrosshairs}
                onChange={() => onToggleUnsnappedCrosshairs?.()}
                className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
              />
              <div className="min-w-0">
                <div className="text-xs font-semibold text-slate-900">
                  Show alignment crosshairs when unsnapped
                </div>
                <div className="text-[11px] text-slate-500 leading-snug mt-0.5">
                  Displays faint horizontal and vertical alignment guides through your cursor while
                  drawing or measuring so you can line up with nearby walls and edges before snapping.
                </div>
              </div>
            </label>

            <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 pt-2 border-t border-slate-100 text-[11px] text-slate-600">
              <div className="flex items-center gap-2">
                <svg width="28" height="10" className="shrink-0 overflow-visible" aria-hidden="true">
                  <line
                    x1="0"
                    y1="5"
                    x2="28"
                    y2="5"
                    stroke="#94A3B8"
                    strokeWidth="1.25"
                    strokeDasharray="4 3"
                    opacity="0.75"
                  />
                </svg>
                <span>Unsnapped guide</span>
              </div>
              <div className="flex items-center gap-2">
                <svg width="28" height="10" className="shrink-0 overflow-visible" aria-hidden="true">
                  <line
                    x1="0"
                    y1="5"
                    x2="28"
                    y2="5"
                    stroke="#2563EB"
                    strokeWidth="1.75"
                    opacity="0.95"
                  />
                  <circle
                    cx="14"
                    cy="5"
                    r="3"
                    fill="#2563EB"
                    stroke="#FFFFFF"
                    strokeWidth="1"
                  />
                </svg>
                <span className="font-medium text-blue-700">Snapped lock</span>
              </div>
            </div>
          </div>

          {/* Print Margins Snap Toggle */}
          <div
            data-search-target="settings-snap-print-margins"
            className="p-2.5 rounded-md border border-amber-200/90 bg-amber-50/40"
          >
            <label className="flex items-start gap-2.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={proximity.snapToPrintMargins !== false}
                onChange={(e) =>
                  onChange({
                    ...proximity,
                    snapToPrintMargins: e.target.checked,
                  })
                }
                className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-amber-600 focus:ring-amber-500 accent-amber-600 cursor-pointer"
              />
              <div className="min-w-0">
                <div className="text-xs font-semibold text-slate-900">
                  Print Margins
                </div>
                <div className="text-[11px] text-slate-600 leading-snug mt-0.5">
                  Snap objects (Text Boxes, Typewriter, Shapes, Stamps, Signatures, and Images) to
                  the active printable page margin guides. Independent of Text Box Auto-Grow
                  clamping; hold <span className="font-mono text-[10px] px-1 py-0.2 bg-white border border-slate-200 rounded">Ctrl</span> to temporarily bypass.
                </div>
              </div>
            </label>
          </div>

          <div data-search-target="settings-snap-distances" className="space-y-2.5">
            {fields.map((f) => {
              const isInch = f.unit === 'in';
              const displayValue = isInch
                ? reachDrafts[f.key as InchReachKey]
                : pxDrafts[f.key as PxRadiusKey];
              const effectivePt =
                !isInch && f.maxPaperPt !== undefined
                  ? resolveEffectiveSnapThresholdPt(proximity[f.key], currentScale, f.maxPaperPt)
                  : null;
              const realScaledReadout =
                effectivePt !== null && isScaledBlueprint && distanceScale
                  ? computeScaledDistanceLabel(0, 0, effectivePt, 0, distanceScale)
                  : null;

              return (
                <div
                  key={f.key}
                  className="flex items-center justify-between gap-4 p-2.5 rounded-md border border-slate-200 bg-slate-50/60"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900">{f.label}</div>
                    <div className="text-[11px] text-slate-500 leading-snug mt-0.5">
                      {f.description}
                    </div>
                    {effectivePt !== null ? (
                      <div className="text-[11px] text-blue-700/90 font-mono tabular-nums mt-1">
                        At {Math.round(currentScale * 100)}% zoom:{' '}
                        {(effectivePt / 72).toFixed(2)}&quot; on paper
                        {realScaledReadout ? ` · ≈ ${realScaledReadout}` : ''}
                      </div>
                    ) : (
                      <div className="text-[11px] text-slate-400 font-mono tabular-nums mt-1">
                        ({Number(proximity[f.key].toFixed(2))} pt on page)
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <input
                      type="number"
                      min={f.min}
                      max={f.max}
                      step="any"
                      aria-label={f.label}
                      value={displayValue}
                      onFocus={() => {
                        focusedProximityKeyRef.current = f.key;
                      }}
                      onChange={(e) =>
                        handleFieldChange(f.key, e.target.value, f.min, f.max, f.unit)
                      }
                      onBlur={() => {
                        focusedProximityKeyRef.current = null;
                        commitFieldDraft(f.key, f.min, f.max, f.unit);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          commitFieldDraft(f.key, f.min, f.max, f.unit);
                          e.currentTarget.blur();
                        }
                      }}
                      className="w-20 px-2 py-1 text-xs font-mono tabular-nums bg-white border border-slate-300 rounded text-slate-900 focus:outline-none focus:border-blue-500 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                    />
                    <span className="text-[11px] font-mono text-slate-500 w-5">{f.unit}</span>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Floating Panels & Modals Subsection */}
          <div data-search-target="settings-ui-panel-snapping" className="pt-1 space-y-2">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 px-0.5">
              Floating Panels &amp; Modals
            </div>
            <div className="p-2.5 rounded-md border border-slate-200 bg-white space-y-2.5">
              <label className="flex items-start gap-2.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={uiSnapSettings.uiSnapEnabled}
                  onChange={(e) => {
                    const updated = saveUiSnapSettings({ uiSnapEnabled: e.target.checked });
                    setUiSnapSettings(updated);
                  }}
                  className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
                />
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-slate-900">
                    Snap Floating Panels &amp; Modals
                  </div>
                  <div className="text-[11px] text-slate-500 leading-snug mt-0.5">
                    Magnetically snap floating panels, pills, and windows flush at 0 px against
                    each other, viewport edges, and the bottom of the top ribbon. Hold{' '}
                    <span className="font-mono font-medium text-slate-700">Ctrl</span> while
                    dragging to bypass snapping, or push past the snap edge to overlap deliberately.
                  </div>
                </div>
              </label>

              <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-slate-900">
                    UI Snap Distance (px)
                  </div>
                  <div className="text-[11px] text-slate-500 leading-snug mt-0.5">
                    Trigger distance in screen pixels (4–24 px) for magnetic edge-to-edge panel
                    snapping.
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <input
                    type="range"
                    min={4}
                    max={24}
                    step={1}
                    disabled={!uiSnapSettings.uiSnapEnabled}
                    aria-label="UI Snap Distance (px)"
                    value={uiSnapSettings.uiSnapRadiusPx}
                    onChange={(e) => {
                      const updated = saveUiSnapSettings({
                        uiSnapRadiusPx: Number(e.target.value),
                      });
                      setUiSnapSettings(updated);
                    }}
                    className="w-28 accent-blue-600 cursor-pointer disabled:opacity-45"
                  />
                  <InlineEditableNumber
                    value={uiSnapSettings.uiSnapRadiusPx}
                    min={4}
                    max={24}
                    decimals={0}
                    suffix=" px"
                    disabled={!uiSnapSettings.uiSnapEnabled}
                    ariaLabel="UI Snap Distance (px)"
                    onChange={(nextPx) => {
                      const updated = saveUiSnapSettings({ uiSnapRadiusPx: nextPx });
                      setUiSnapSettings(updated);
                    }}
                    className="w-11 text-right text-xs font-mono font-semibold tabular-nums text-slate-800"
                  />
                </div>
              </div>
            </div>
          </div>

        </div>
      ) : activeTab === 'inspector' ? (
        <div
          data-search-target="settings-inspector-panel"
          className="flex-1 min-h-0 flex flex-col px-4 py-3 gap-2.5 overflow-hidden"
        >
          {/* Interactive Hint / Selected Highlight Banner */}
          <div className="shrink-0 flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md bg-cyan-50/80 border border-cyan-200 text-[11px] text-cyan-950">
            <div className="flex items-center gap-2 min-w-0">
              <Crosshair className="w-3.5 h-3.5 text-cyan-700 shrink-0" />
              {activeDebugHighlight ? (
                <span className="truncate font-mono tabular-nums">
                  <strong className="font-sans text-cyan-900">
                    P{activeDebugHighlight.pageNumber} #{activeDebugHighlight.index}
                  </strong>{' '}
                  [{activeDebugHighlight.xMinPt.toFixed(1)}, {activeDebugHighlight.yMinPt.toFixed(1)},{' '}
                  {activeDebugHighlight.xMaxPt.toFixed(1)}, {activeDebugHighlight.yMaxPt.toFixed(1)}]
                </span>
              ) : (
                <span className="truncate">
                  Click any row to highlight on canvas, or click any element directly on the PDF page.
                </span>
              )}
            </div>
            {activeDebugHighlight && (
              <button
                type="button"
                onClick={() => onSelectDebugHighlight(null)}
                className="px-1.5 py-0.5 text-[10px] font-semibold text-cyan-800 hover:bg-cyan-100 rounded shrink-0"
              >
                Clear
              </button>
            )}
          </div>

          {/* Inspector Summary Metrics */}
          <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 rounded-md bg-slate-50 border border-slate-200 text-[11px]">
            <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums text-slate-700">
              <span>
                Page:{' '}
                <strong className="text-slate-900">
                  {snapshot
                    ? `${snapshot.pageWidthPt.toFixed(0)} × ${snapshot.pageHeightPt.toFixed(0)} pt`
                    : '—'}
                </strong>
              </span>
              <span>
                Prose: <strong className="text-blue-700">{debugCounts.prose}</strong>
              </span>
              <span>
                Line-Equiv: <strong className="text-amber-700">{debugCounts.lineEquiv}</strong>
              </span>
              <span>
                Horz: <strong className="text-fuchsia-600">{debugCounts.horz}</strong>
              </span>
              <span>
                Vert: <strong className="text-fuchsia-600">{debugCounts.vert}</strong>
              </span>
              <span>
                Raster: <strong className="text-emerald-700">{debugCounts.raster}</strong>
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {onToggleRasterLineDebugOverlay && (
                <label className="flex items-center gap-1.5 text-[11px] text-slate-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={showRasterLineDebugOverlay}
                    onChange={onToggleRasterLineDebugOverlay}
                    className="accent-emerald-600"
                  />
                  <span>Overlay raster lines ({pageRasterLines.length})</span>
                </label>
              )}
              {onToggleVectorLineDebugOverlay && (
                <label className="flex items-center gap-1.5 text-[11px] text-slate-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={showVectorLineDebugOverlay}
                    onChange={onToggleVectorLineDebugOverlay}
                    className="accent-fuchsia-600"
                  />
                  <span>Overlay vector lines ({debugCounts.vectorLines})</span>
                </label>
              )}
              {onToggleLineEquivDebugOverlay && (
                <label className="flex items-center gap-1.5 text-[11px] text-slate-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={showLineEquivDebugOverlay}
                    onChange={onToggleLineEquivDebugOverlay}
                    className="accent-amber-600"
                  />
                  <span>Overlay line equivalents ({debugCounts.lineEquivLines})</span>
                </label>
              )}
              <button
                type="button"
                onClick={loadDebugSnapshot}
                disabled={loadingDebug || !hasDocLoaded}
                className="flex items-center gap-1 px-2 py-0.5 rounded border border-slate-300 bg-white hover:bg-slate-100 text-[11px] font-medium text-slate-700 disabled:opacity-40"
              >
                <RefreshCw className={`w-3 h-3 ${loadingDebug ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>
          </div>

          {/* Filter & Search Controls */}
          <div className="shrink-0 flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex flex-wrap items-center rounded-md border border-slate-200 bg-slate-100 p-0.5 text-[11px]">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'prose', label: `Prose (${debugCounts.prose})` },
                  { id: 'line-equivalent', label: `Line-Equiv (${debugCounts.lineEquiv})` },
                  { id: 'horz-lines', label: `Horz Lines (${debugCounts.horz})` },
                  { id: 'vert-lines', label: `Vert Lines (${debugCounts.vert})` },
                  { id: 'raster-line', label: `Raster (${debugCounts.raster})` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    onSelectDebugHighlight(null);
                    setDebugFilter(tab.id);
                  }}
                  className={`px-2 py-1 rounded font-medium whitespace-nowrap transition-colors ${
                    debugFilter === tab.id
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="relative flex-1 min-w-[160px] max-w-[220px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={debugSearch}
                onChange={(e) => setDebugSearch(e.target.value)}
                placeholder="Filter text, font, or pt..."
                className="w-full pl-8 pr-2.5 py-1 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-500"
              />
            </div>
          </div>

          {/* Parsed Elements List */}
          {!hasDocLoaded ? (
            <div className="flex-1 min-h-0 flex items-center justify-center p-6 text-center text-xs text-slate-500 border border-slate-200 rounded-md bg-slate-50/50">
              Load a PDF document to inspect raw text and vector elements.
            </div>
          ) : loadingDebug ? (
            <div className="flex-1 min-h-0 flex items-center justify-center p-6 text-center text-xs text-slate-500 border border-slate-200 rounded-md bg-slate-50/50">
              Extracting page {inspectPageNumber} text items & path operators...
            </div>
          ) : (
            <div className="flex-1 min-h-0 overflow-auto border border-slate-200 rounded-md divide-y divide-slate-200 bg-white">
              {filteredTextItems.length > 0 && (
                <div>
                  <div
                    style={{ zIndex: OVERLAY_TIER_Z.LOCAL_STICKY }}
                    className="sticky top-0 px-3 py-1.5 bg-slate-100 border-b border-slate-200 text-[10px] font-semibold uppercase tracking-wide text-slate-600 flex items-center justify-between"
                  >
                    <span>Segmented Text Items ({filteredTextItems.length})</span>
                    <span className="font-mono">PDF pt (top-left origin)</span>
                  </div>
                  <table className="w-full text-left border-collapse text-[11px]">
                    <thead className="bg-slate-50 text-[10px] text-slate-500 border-b border-slate-200">
                      <tr>
                        <th className="py-1.5 px-2 font-medium w-9">#</th>
                        <th className="py-1.5 px-1.5 font-medium w-22">Class</th>
                        <th className="py-1.5 px-1.5 font-medium">Text</th>
                        <th className="py-1.5 px-1.5 font-medium">BBox [x1, y1, x2, y2]</th>
                        <th className="py-1.5 px-1.5 font-medium text-right w-14">Base Y</th>
                        <th className="py-1.5 px-2 font-medium text-right w-14">Size</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredTextItems.map((item) => {
                        const isSelected =
                          activeDebugHighlight?.kind === 'text' &&
                          activeDebugHighlight.pageNumber === snapshot?.pageNumber &&
                          activeDebugHighlight.index === item.index;
                        return (
                          <tr
                            key={`ti-${item.index}`}
                            ref={(el) => {
                              rowRefs.current[`text-${item.index}`] = el;
                            }}
                            onClick={() => {
                              if (!snapshot) return;
                              onSelectDebugHighlight({
                                pageNumber: snapshot.pageNumber,
                                kind: 'text',
                                index: item.index,
                                xMinPt: item.xMinPt,
                                yMinPt: item.yMinPt,
                                xMaxPt: item.xMaxPt,
                                yMaxPt: item.yMaxPt,
                                label: `#${item.index} ${
                                  item.classification === 'line-equivalent' ? 'Line-Equiv' : 'Prose'
                                }: ${item.str}`,
                                classification: item.classification,
                              });
                            }}
                            className={`cursor-pointer transition-colors ${
                              isSelected
                                ? 'bg-cyan-100/80 ring-1 ring-inset ring-cyan-500'
                                : 'hover:bg-slate-50/90'
                            }`}
                          >
                            <td className="py-1.5 px-2 font-mono tabular-nums text-slate-400">
                              {item.index}
                            </td>
                            <td className="py-1.5 px-1.5">
                              <span
                                className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-medium ${
                                  item.classification === 'line-equivalent'
                                    ? 'bg-amber-100 text-amber-800 border border-amber-200'
                                    : 'bg-blue-50 text-blue-700 border border-blue-200/80'
                                }`}
                              >
                                {item.classification === 'line-equivalent' ? 'Line-Equiv' : 'Prose'}
                              </span>
                            </td>
                            <td
                              className="py-1.5 px-1.5 font-mono text-slate-900 max-w-[155px] truncate"
                              title={item.str}
                            >
                              {JSON.stringify(item.str)}
                            </td>
                            <td className="py-1.5 px-1.5 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                              [{item.xMinPt.toFixed(1)}, {item.yMinPt.toFixed(1)},{' '}
                              {item.xMaxPt.toFixed(1)}, {item.yMaxPt.toFixed(1)}]
                            </td>
                            <td className="py-1.5 px-1.5 font-mono tabular-nums text-slate-600 text-right">
                              {item.baselineYPt.toFixed(1)}
                            </td>
                            <td className="py-1.5 px-2 font-mono tabular-nums text-slate-700 text-right">
                              {item.fontSizePt.toFixed(1)}pt
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {filteredVectorLines.length > 0 && (
                <div>
                  <div
                    style={{ zIndex: OVERLAY_TIER_Z.LOCAL_STICKY }}
                    className="sticky top-0 px-3 py-1.5 bg-slate-100 border-b border-slate-200 text-[10px] font-semibold uppercase tracking-wide text-slate-600 flex items-center justify-between"
                  >
                    <span>
                      {debugFilter === 'horz-lines'
                        ? `Horizontal Lines (${filteredVectorLines.length})`
                        : debugFilter === 'vert-lines'
                        ? `Vertical Lines (${filteredVectorLines.length})`
                        : `Extracted Line & Grid Targets (${filteredVectorLines.length})`}
                    </span>
                    <span className="font-mono">
                      {debugFilter === 'horz-lines'
                        ? 'Sorted Top → Bottom (pt)'
                        : debugFilter === 'vert-lines'
                        ? 'Sorted Left → Right (pt)'
                        : 'Snapping Engine Routes'}
                    </span>
                  </div>
                  {(() => {
                    const isAxisSpecificTab =
                      debugFilter === 'horz-lines' || debugFilter === 'vert-lines';
                    return (
                      <table className="w-full text-left border-collapse text-[11px]">
                        <thead className="bg-slate-50 text-[10px] text-slate-500 border-b border-slate-200">
                          <tr>
                            <th className="py-1.5 px-2 font-medium w-9">#</th>
                            {!isAxisSpecificTab && (
                              <th className="py-1.5 px-1.5 font-medium w-10">Axis</th>
                            )}
                            <th className="py-1.5 px-1.5 font-medium">
                              {debugFilter === 'horz-lines'
                                ? 'Y-Pos'
                                : debugFilter === 'vert-lines'
                                ? 'X-Pos'
                                : 'Pos'}
                            </th>
                            <th className="py-1.5 px-1.5 font-medium">
                              {debugFilter === 'horz-lines'
                                ? 'X-Start'
                                : debugFilter === 'vert-lines'
                                ? 'Y-Start'
                                : 'Start'}
                            </th>
                            <th className="py-1.5 px-1.5 font-medium">
                              {debugFilter === 'horz-lines'
                                ? 'X-End'
                                : debugFilter === 'vert-lines'
                                ? 'Y-End'
                                : 'End'}
                            </th>
                            <th className="py-1.5 px-1.5 font-medium text-right">Length</th>
                            <th className="py-1.5 px-1.5 font-medium text-right">Thickness</th>
                            <th className="py-1.5 px-2 font-medium w-24">Origin</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {filteredVectorLines.map((vl) => {
                            const isSelected =
                              activeDebugHighlight?.kind === 'line' &&
                              activeDebugHighlight.pageNumber === snapshot?.pageNumber &&
                              activeDebugHighlight.index === vl.index;
                            const thicknessLabel =
                              typeof vl.thicknessPt === 'number' && Number.isFinite(vl.thicknessPt)
                                ? `${vl.thicknessPt.toFixed(2)} pt`
                                : '—';
                            return (
                              <tr
                                key={`vl-${vl.index}`}
                                ref={(el) => {
                                  rowRefs.current[`line-${vl.index}`] = el;
                                }}
                                onClick={() => {
                                  if (!snapshot) return;
                                  onSelectDebugHighlight({
                                    pageNumber: snapshot.pageNumber,
                                    kind: 'line',
                                    index: vl.index,
                                    xMinPt: vl.orientation === 'h' ? vl.startPt : vl.posPt,
                                    yMinPt: vl.orientation === 'h' ? vl.posPt : vl.startPt,
                                    xMaxPt: vl.orientation === 'h' ? vl.endPt : vl.posPt,
                                    yMaxPt: vl.orientation === 'h' ? vl.posPt : vl.endPt,
                                    label: `#${vl.index} ${vl.orientation.toUpperCase()} (${vl.origin}) @ ${vl.posPt.toFixed(1)}pt`,
                                    classification: vl.origin,
                                  });
                                }}
                                className={`cursor-pointer transition-colors ${
                                  isSelected
                                    ? 'bg-cyan-100/80 ring-1 ring-inset ring-cyan-500'
                                    : 'hover:bg-slate-50/90'
                                }`}
                              >
                                <td className="py-1.5 px-2 font-mono tabular-nums text-slate-400">
                                  {vl.index}
                                </td>
                                {!isAxisSpecificTab && (
                                  <td className="py-1.5 px-1.5 font-mono font-semibold text-slate-800 uppercase">
                                    {vl.orientation === 'h' ? 'H' : 'V'}
                                  </td>
                                )}
                                <td className="py-1.5 px-1.5 font-mono tabular-nums text-slate-800 font-medium whitespace-nowrap">
                                  {!isAxisSpecificTab
                                    ? `${vl.orientation === 'h' ? 'y=' : 'x='}${vl.posPt.toFixed(1)} pt`
                                    : `${vl.posPt.toFixed(1)} pt`}
                                </td>
                                <td className="py-1.5 px-1.5 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                                  {vl.startPt.toFixed(1)} pt
                                </td>
                                <td className="py-1.5 px-1.5 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                                  {vl.endPt.toFixed(1)} pt
                                </td>
                                <td className="py-1.5 px-1.5 font-mono tabular-nums text-slate-700 text-right whitespace-nowrap">
                                  {vl.lengthPt.toFixed(1)} pt
                                </td>
                                <td className="py-1.5 px-1.5 font-mono tabular-nums text-slate-600 text-right whitespace-nowrap">
                                  {thicknessLabel}
                                </td>
                                <td className="py-1.5 px-2 whitespace-nowrap">
                                  <span
                                    className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-medium ${
                                      vl.origin === 'line-equiv-text'
                                        ? 'bg-amber-100 text-amber-800 border border-amber-200'
                                        : vl.origin === 'text-grid'
                                        ? 'bg-purple-50 text-purple-700 border border-purple-200'
                                        : vl.origin === 'raster-line'
                                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                        : 'bg-cyan-50 text-cyan-800 border border-cyan-200'
                                    }`}
                                  >
                                    {vl.origin === 'line-equiv-text'
                                      ? 'Line-Equiv'
                                      : vl.origin === 'text-grid'
                                      ? 'Text Grid'
                                      : vl.origin === 'raster-line'
                                      ? 'Raster Line'
                                      : 'PDF Vector'}
                                  </span>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    );
                  })()}
                </div>
              )}

              {filteredTextItems.length === 0 && filteredVectorLines.length === 0 && (
                <div className="py-10 text-center text-xs text-slate-500">
                  No matching text items or line targets found on Page {inspectPageNumber}.
                </div>
              )}
            </div>
          )}

        </div>
      ) : (
        <div
          data-search-target="settings-ocr-diagnostics"
          className="flex-1 min-h-0 flex flex-col px-4 py-3 gap-2.5 overflow-hidden"
        >
          {/* Page OCR Status & Quick Mode Test Bar */}
          <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 rounded-md bg-slate-50 border border-slate-200 text-[11px]">
            <div className="flex flex-wrap items-center gap-2 text-slate-700">
              <span className="font-semibold text-slate-900">Page {currentPage}</span>
              <span className="font-mono">
                {ocrPageMeta[currentPage]?.ocrCompleted
                  ? `Completed (${ocrPageMeta[currentPage]?.ocrSpeedMode ?? 'unknown'})`
                  : 'Not OCR-indexed in metadata'}
              </span>
              {activeOcrJob && (
                <span className="inline-flex items-center gap-1 text-blue-700 font-medium">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  <span>
                    Running ({activeOcrJob.completedCount}/{activeOcrJob.totalCount})
                  </span>
                </span>
              )}
            </div>
            {onRunPageOcr && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={!hasDocLoaded || Boolean(activeOcrJob)}
                  onClick={() => onRunPageOcr('fast')}
                  className="px-2 py-0.5 rounded border border-slate-300 bg-white hover:bg-slate-100 text-[11px] font-medium text-slate-700 disabled:opacity-40 whitespace-nowrap"
                >
                  Run Fast (120 DPI)
                </button>
                <button
                  type="button"
                  disabled={!hasDocLoaded || Boolean(activeOcrJob)}
                  onClick={() => onRunPageOcr('accurate')}
                  className="px-2 py-0.5 rounded border border-blue-300 bg-blue-50 hover:bg-blue-100 text-[11px] font-medium text-blue-800 disabled:opacity-40 whitespace-nowrap"
                >
                  Run Accurate (240 DPI)
                </button>
              </div>
            )}
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto space-y-2.5 pr-0.5">
            {/* Word-Spacing Threshold & Tuning */}
            <div
              data-search-target="settings-ocr-word-spacing"
              className="rounded-md border border-slate-200 bg-white overflow-hidden"
            >
              <div className="px-3 py-1.5 bg-slate-100 border-b border-slate-200 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wide text-slate-600">
                <span>Word-Spacing Threshold &amp; Tuning</span>
                <span className="font-mono normal-case text-slate-700">
                  blocksWithSpaces: <strong>{pageOcrConfidenceStats.withSpaces}</strong> /{' '}
                  {pageOcrBlocks.length}
                </span>
              </div>
              <div className="p-2.5 space-y-2 text-[11px]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 flex-1 min-w-[230px]">
                    <span className="text-slate-700 font-medium shrink-0">
                      Gap Multiplier
                    </span>
                    <input
                      type="range"
                      min={0.5}
                      max={1.8}
                      step={0.05}
                      aria-label="OCR Space Gap Threshold Multiplier"
                      value={ocrSpaceGapMultiplier}
                      onChange={(e) =>
                        onChangeOcrSpaceGapMultiplier?.(parseFloat(e.target.value))
                      }
                      className="flex-1 accent-blue-600 cursor-pointer"
                    />
                    <input
                      type="number"
                      min={0.5}
                      max={1.8}
                      step={0.05}
                      aria-label="OCR Space Gap Threshold Multiplier Value"
                      value={ocrSpaceGapMultiplier}
                      onChange={(e) => {
                        const v = parseFloat(e.target.value);
                        if (!Number.isNaN(v)) {
                          onChangeOcrSpaceGapMultiplier?.(v);
                        }
                      }}
                      className="w-16 px-1.5 py-0.5 text-[11px] font-mono tabular-nums bg-white border border-slate-300 rounded text-slate-900 focus:outline-none focus:border-blue-500"
                    />
                    <span className="font-mono text-[10px] text-slate-500">×</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => onChangeOcrSpaceGapMultiplier?.(0.75)}
                    disabled={Math.abs(ocrSpaceGapMultiplier - 0.75) < 0.001}
                    className="px-2 py-0.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-[10px] font-medium text-slate-700 disabled:opacity-40"
                  >
                    Reset (0.75×)
                  </button>
                </div>

                <div className="grid grid-cols-4 gap-1.5 font-mono text-[10px]">
                  <div className="px-2 py-1 rounded bg-slate-50 border border-slate-200">
                    <div className="font-sans text-[9px] text-slate-500">Active Ratio</div>
                    <div className="font-semibold text-slate-900">
                      {(
                        (effectiveOcrDiag?.spaceBaseRatioThreshold ?? 0.45) *
                        ocrSpaceGapMultiplier
                      ).toFixed(3)}{' '}
                      <span className="font-normal text-slate-500">
                        (base {(effectiveOcrDiag?.spaceBaseRatioThreshold ?? 0.45).toFixed(2)})
                      </span>
                    </div>
                  </div>
                  <div className="px-2 py-1 rounded bg-slate-50 border border-slate-200">
                    <div className="font-sans text-[9px] text-slate-500">Est CharW / GlyphH</div>
                    <div className="font-semibold text-slate-900">
                      {effectiveOcrDiag?.spaceEstimatedCharWidthPx != null
                        ? `${effectiveOcrDiag.spaceEstimatedCharWidthPx}px`
                        : '—'}{' '}
                      /{' '}
                      {effectiveOcrDiag?.spaceAvgGlyphHeightPx != null
                        ? `${effectiveOcrDiag.spaceAvgGlyphHeightPx}px`
                        : '—'}
                    </div>
                  </div>
                  <div className="px-2 py-1 rounded bg-slate-50 border border-slate-200">
                    <div className="font-sans text-[9px] text-slate-500">Over-Splits Merged</div>
                    <div className="font-semibold text-slate-900">
                      {effectiveOcrDiag?.spaceOverSplitMergedCount ?? '—'}
                    </div>
                  </div>
                  <div className="px-2 py-1 rounded bg-slate-50 border border-slate-200">
                    <div className="font-sans text-[9px] text-slate-500">Last Run w/ Spaces</div>
                    <div className="font-semibold text-slate-900">
                      {effectiveOcrDiag
                        ? `${effectiveOcrDiag.blocksWithSpacesCount}/${effectiveOcrDiag.recognizedBlockCount}`
                        : '—'}
                    </div>
                  </div>
                </div>

                <p className="text-[10px] text-slate-500 leading-snug">
                  Lower multiplier inserts spaces on tighter gaps; higher prevents loose-kerning splits.
                  Threshold scales by <span className="font-mono">0.55×glyphH + 0.45×estCharW</span> and
                  re-decodes cached page crops live (or click Run Fast / Run Accurate).
                </p>
              </div>
            </div>

            {/* 1. Speed Mode & Render Metrics */}
            <div className="rounded-md border border-slate-200 bg-white overflow-hidden">
              <div className="px-3 py-1.5 bg-slate-100 border-b border-slate-200 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wide text-slate-600">
                <span>1. Speed Mode & Render Metrics</span>
                <span className="font-mono normal-case text-slate-500">
                  {ocrPageDiagnostics
                    ? `Page ${ocrPageDiagnostics.pageNumber} last run`
                    : lastOcrDiagnostics
                    ? `Showing last run (Page ${lastOcrDiagnostics.pageNumber})`
                    : 'No OCR run in this session yet'}
                </span>
              </div>
              {effectiveOcrDiag ? (
                <div className="p-2.5 space-y-2 text-[11px]">
                  <div className="grid grid-cols-3 gap-2">
                    <div className="p-2 rounded bg-slate-50 border border-slate-200">
                      <div className="text-[10px] text-slate-500">Requested Mode</div>
                      <div className="font-mono font-semibold text-slate-900 mt-0.5">
                        {effectiveOcrDiag.requestedMode === 'fast' ? 'fast' : 'accurate'}
                      </div>
                      <div className="text-[10px] font-mono text-slate-500 mt-0.5">
                        key: {effectiveOcrDiag.requestedMode} · cache:{' '}
                        {effectiveOcrDiag.cacheHit ? 'hit' : 'fresh'}
                      </div>
                    </div>
                    <div className="p-2 rounded bg-slate-50 border border-slate-200">
                      <div className="text-[10px] text-slate-500">Effective Render DPI</div>
                      <div className="font-mono font-semibold text-slate-900 mt-0.5">
                        {effectiveOcrDiag.effectiveDpi} DPI{' '}
                        <span className="font-normal text-slate-500">
                          (target {effectiveOcrDiag.targetDpi})
                        </span>
                      </div>
                      <div className="text-[10px] font-mono text-slate-500 mt-0.5">
                        scale {effectiveOcrDiag.renderScale}× · cap {effectiveOcrDiag.maxDimPxCap}px
                      </div>
                    </div>
                    <div className="p-2 rounded bg-slate-50 border border-slate-200">
                      <div className="text-[10px] text-slate-500">Rendered Page Pixels</div>
                      <div className="font-mono font-semibold text-slate-900 mt-0.5">
                        {effectiveOcrDiag.renderedWidthPx} × {effectiveOcrDiag.renderedHeightPx} px
                      </div>
                      <div className="text-[10px] font-mono text-slate-500 mt-0.5">
                        {effectiveOcrDiag.pageWidthPt.toFixed(0)} ×{' '}
                        {effectiveOcrDiag.pageHeightPt.toFixed(0)} pt
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 font-mono text-[10px]">
                    <div className="p-2 rounded bg-slate-50 border border-slate-200 space-y-0.5">
                      <div className="font-sans text-[10px] font-semibold text-slate-600">
                        DBNet Detection Tensor & Boxes
                      </div>
                      <div className="text-slate-700">
                        det input: {effectiveOcrDiag.detWidthPx} × {effectiveOcrDiag.detHeightPx} px
                        (maxSide {effectiveOcrDiag.detMaxSide})
                      </div>
                      <div className="text-slate-700">
                        prob map: {effectiveOcrDiag.detProbMapWidth} ×{' '}
                        {effectiveOcrDiag.detProbMapHeight} · raw boxes: {effectiveOcrDiag.rawBoxCount}
                      </div>
                    </div>
                    <div className="p-2 rounded bg-slate-50 border border-slate-200 space-y-0.5">
                      <div className="font-sans text-[10px] font-semibold text-slate-600">
                        CRNN Recognition Crops & Batches
                      </div>
                      <div className="text-slate-700">
                        targetH: {effectiveOcrDiag.recTargetH}px · maxRecW: {effectiveOcrDiag.recMaxW}px ·
                        batch: {effectiveOcrDiag.recBatchSize ?? 1} ({effectiveOcrDiag.recBatchCount ?? '—'} runs)
                      </div>
                      <div className="text-slate-700">
                        crops: {effectiveOcrDiag.recMinCropPx ?? '—'} →{' '}
                        {effectiveOcrDiag.recMaxCropPx ?? '—'} · recW:{' '}
                        {effectiveOcrDiag.recMinTensorW ?? '—'}–{effectiveOcrDiag.recMaxTensorW ?? '—'}{' '}
                        (avg {effectiveOcrDiag.recAvgTensorW ?? '—'})
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-slate-50 border border-slate-200 font-mono text-[11px] tabular-nums text-slate-700">
                    <span>
                      Raster: <strong className="text-slate-900">{effectiveOcrDiag.rasterMs}ms</strong>
                    </span>
                    <span>
                      Models:{' '}
                      <strong className="text-slate-900">{effectiveOcrDiag.modelLoadMs}ms</strong>
                    </span>
                    <span>
                      Det: <strong className="text-blue-700">{effectiveOcrDiag.detMs}ms</strong>
                    </span>
                    <span>
                      Rec: <strong className="text-cyan-700">{effectiveOcrDiag.recMs}ms</strong>
                    </span>
                    <span>
                      Worker:{' '}
                      <strong className="text-slate-900">{effectiveOcrDiag.workerTotalMs}ms</strong>
                    </span>
                    <span>
                      Total: <strong className="text-emerald-700">{effectiveOcrDiag.totalMs}ms</strong>
                    </span>
                  </div>

                  {prevOcrPageDiagnostics && ocrPageDiagnostics && (
                    <div className="px-2.5 py-1 rounded bg-amber-50/70 border border-amber-200 font-mono text-[10px] text-amber-950 flex flex-wrap items-center justify-between gap-2">
                      <span>
                        Prev Page {currentPage} run: <strong>{prevOcrPageDiagnostics.requestedMode}</strong>{' '}
                        ({prevOcrPageDiagnostics.effectiveDpi} DPI,{' '}
                        {prevOcrPageDiagnostics.renderedWidthPx}×{prevOcrPageDiagnostics.renderedHeightPx}
                        px, detMax {prevOcrPageDiagnostics.detMaxSide})
                      </span>
                      <span>
                        Det {prevOcrPageDiagnostics.detMs}ms · Rec {prevOcrPageDiagnostics.recMs}ms ·
                        Total {prevOcrPageDiagnostics.totalMs}ms ·{' '}
                        {prevOcrPageDiagnostics.recognizedBlockCount} blocks
                      </span>
                    </div>
                  )}

                </div>
              ) : (
                <div className="p-3 text-xs text-slate-500">
                  Run OCR on this page (or click Run Fast / Run Accurate above) to capture DPI,
                  tensor dimensions, and timing breakdown.
                </div>
              )}

              {deskewPageDiagnostics && (
                <div className="px-2.5 pb-2.5">
                  <div className="px-2.5 py-1.5 rounded bg-slate-50 border border-slate-200 font-mono text-[10px] text-slate-700 flex flex-wrap items-center justify-between gap-2">
                    <span>
                      Deskew (P{deskewPageDiagnostics.pageNumber}):{' '}
                      <strong>{deskewPageDiagnostics.outcome}</strong> · detected{' '}
                      {deskewPageDiagnostics.detectedAngleDeg.toFixed(1)}° · applied{' '}
                      {deskewPageDiagnostics.appliedAngleDeg.toFixed(1)}° · src{' '}
                      {deskewPageDiagnostics.source}
                      {(deskewPageDiagnostics.preLineAngleDeg !== null ||
                        deskewPageDiagnostics.preTextAngleDeg !== null ||
                        deskewPageDiagnostics.postLineAngleDeg !== null ||
                        deskewPageDiagnostics.postTextAngleDeg !== null) && (
                        <>
                          {' '}
                          · pre L{' '}
                          {deskewPageDiagnostics.preLineAngleDeg !== null
                            ? `${deskewPageDiagnostics.preLineAngleDeg.toFixed(1)}°`
                            : '—'}
                          /T{' '}
                          {deskewPageDiagnostics.preTextAngleDeg !== null
                            ? `${deskewPageDiagnostics.preTextAngleDeg.toFixed(1)}°`
                            : '—'}{' '}
                          → post L{' '}
                          {deskewPageDiagnostics.postLineAngleDeg !== null
                            ? `${deskewPageDiagnostics.postLineAngleDeg.toFixed(1)}°`
                            : '—'}
                          /T{' '}
                          {deskewPageDiagnostics.postTextAngleDeg !== null
                            ? `${deskewPageDiagnostics.postTextAngleDeg.toFixed(1)}°`
                            : '—'}
                        </>
                      )}
                      {deskewPageDiagnostics.reverted ? ' · reverted' : ''}
                    </span>
                    <span>
                      render {deskewPageDiagnostics.renderMs}ms · lines{' '}
                      {deskewPageDiagnostics.lineDetectMs}ms · text{' '}
                      {deskewPageDiagnostics.textSkewMs}ms · str{' '}
                      {deskewPageDiagnostics.straightenMs}ms · verify{' '}
                      {deskewPageDiagnostics.verifyMs}ms · unacc{' '}
                      {deskewPageDiagnostics.unaccountedMs}ms · total{' '}
                      {deskewPageDiagnostics.totalMs}ms
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* 2. Engine, Backend & Model Status */}
            <div
              data-search-target="settings-ocr-engine-models"
              className="rounded-md border border-slate-200 bg-white overflow-hidden"
            >
              <div className="px-3 py-1.5 bg-slate-100 border-b border-slate-200 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wide text-slate-600">
                <span>2. Engine, Backend & Model Status</span>
                <button
                  type="button"
                  onClick={() => void refreshOcrCacheStatus()}
                  disabled={loadingOcrCache}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-[10px] font-medium normal-case text-slate-700"
                >
                  <RefreshCw className={`w-2.5 h-2.5 ${loadingOcrCache ? 'animate-spin' : ''}`} />
                  <span>Check Cache</span>
                </button>
              </div>
              <div className="p-2.5 space-y-2 text-[11px]">
                <div className="grid grid-cols-2 gap-2 font-mono text-[10px]">
                  <div className="p-2 rounded bg-slate-50 border border-slate-200 space-y-0.5">
                    <div>
                      <span className="text-slate-500">Engine:</span>{' '}
                      <strong className="text-slate-900">
                        {effectiveOcrDiag?.engineRuntimeId ?? ocrEngineRuntime}
                      </strong>{' '}
                      · provider:{' '}
                      <strong className="text-slate-900">
                        {effectiveOcrDiag?.backendProvider ?? 'wasm'}
                      </strong>
                    </div>
                    <div className="text-slate-700">
                      WASM: threads={effectiveOcrDiag?.wasmNumThreads ?? 1} · simd=
                      {String(effectiveOcrDiag?.wasmSimd ?? true)} · proxy=
                      {String(effectiveOcrDiag?.wasmProxy ?? false)}
                    </div>
                    <div className="text-slate-500 truncate" title={effectiveOcrDiag?.wasmUrl || ocrModelConfig.wasmBaseUrl}>
                      path: {effectiveOcrDiag?.wasmUrl || ocrModelConfig.wasmBaseUrl}
                    </div>
                  </div>
                  <div className="p-2 rounded bg-slate-50 border border-slate-200 space-y-0.5">
                    <div>
                      <span className="text-slate-500">Asset Version:</span>{' '}
                      <strong className="text-slate-900">
                        {effectiveOcrDiag?.assetVersion ?? ocrModelConfig.assetVersion}
                      </strong>
                    </div>
                    <div className="text-slate-700">
                      Dict entries:{' '}
                      <strong>{effectiveOcrDiag?.dictLength ?? '—'}</strong> · Rec vocab:{' '}
                      <strong>{effectiveOcrDiag?.recVocabSize ?? '—'}</strong>
                    </div>
                    <div className="text-slate-700">
                      Trailing space token:{' '}
                      <strong>
                        {effectiveOcrDiag?.hasTrailingSpaceToken === null ||
                        effectiveOcrDiag?.hasTrailingSpaceToken === undefined
                          ? '—'
                          : effectiveOcrDiag.hasTrailingSpaceToken
                          ? `yes (idx ${effectiveOcrDiag.spaceTokenIndex})`
                          : 'no'}
                      </strong>
                    </div>
                  </div>
                </div>

                <div className="border border-slate-200 rounded overflow-hidden">
                  <table className="w-full text-left border-collapse text-[10px] font-mono">
                    <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                      <tr>
                        <th className="py-1 px-2 font-medium w-12">Asset</th>
                        <th className="py-1 px-2 font-medium w-28">Source / IDB</th>
                        <th className="py-1 px-2 font-medium w-18 text-right">Size</th>
                        <th className="py-1 px-2 font-medium">Configured / Resolved URL</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {mergedModelAssets.map((asset) => {
                        const displayUrl = asset.resolvedUrl || asset.urls[0] || '—';
                        return (
                          <tr key={asset.asset}>
                            <td className="py-1 px-2 font-semibold text-slate-800 uppercase">
                              {asset.asset}
                            </td>
                            <td className="py-1 px-2 text-slate-700">
                              {asset.source !== 'unknown'
                                ? asset.source
                                : asset.cachedInIndexedDb
                                ? 'indexeddb-cached'
                                : 'not-cached'}
                            </td>
                            <td className="py-1 px-2 text-right tabular-nums text-slate-700">
                              {formatByteSize(asset.byteLength)}
                            </td>
                            <td className="py-1 px-2 text-slate-600 max-w-[260px] truncate" title={asset.urls.join('\n')}>
                              {displayUrl}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            {/* 3. Recognized Blocks & Raw Text Inspection */}
            <div className="rounded-md border border-slate-200 bg-white overflow-hidden">
              <div className="px-3 py-1.5 bg-slate-100 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[10px] font-semibold uppercase tracking-wide text-slate-600">
                <span>
                  3. Recognized Blocks & Raw Worker Text (Page {currentPage}: {pageOcrBlocks.length})
                </span>
                <span className="font-mono normal-case text-slate-700">
                  Conf avg:{' '}
                  {pageOcrConfidenceStats.avg !== null
                    ? `${(pageOcrConfidenceStats.avg * 100).toFixed(1)}%`
                    : '—'}{' '}
                  · min:{' '}
                  {pageOcrConfidenceStats.min !== null
                    ? `${(pageOcrConfidenceStats.min * 100).toFixed(1)}%`
                    : '—'}{' '}
                  · max:{' '}
                  {pageOcrConfidenceStats.max !== null
                    ? `${(pageOcrConfidenceStats.max * 100).toFixed(1)}%`
                    : '—'}{' '}
                  · w/spaces: {pageOcrConfidenceStats.withSpaces}
                </span>
              </div>

              <div className="p-2.5 space-y-2">
                {pageParagraphLayoutStats && (
                  <div className="px-2.5 py-1 rounded bg-slate-50 border border-slate-200 font-mono text-[10px] text-slate-700 flex flex-wrap items-center justify-between gap-2">
                    <span>
                      Paragraph Layout: <strong>{pageParagraphLayoutStats.lineCount}</strong> lines ·{' '}
                      breaks <strong>{pageParagraphLayoutStats.paragraphBreakCount}</strong> (gap{' '}
                      {pageParagraphLayoutStats.breaksBySignal.verticalGap} / indent{' '}
                      {pageParagraphLayoutStats.breaksBySignal.indentOrMarginShift} / struct{' '}
                      {pageParagraphLayoutStats.breaksBySignal.structuralTransition})
                    </span>
                    <span>
                      suppressedEnds{' '}
                      <strong className="text-blue-700">
                        {pageParagraphLayoutStats.suppressedSentenceBreaksCount}
                      </strong>{' '}
                      · wraps {pageParagraphLayoutStats.lineWrapJoinCount} · hyphens{' '}
                      {pageParagraphLayoutStats.hyphenJoinCount}
                      {pageParagraphLayoutStats.medianLineStepPt !== null
                        ? ` · step ${pageParagraphLayoutStats.medianLineStepPt}pt`
                        : ''}
                    </span>
                  </div>
                )}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex items-center rounded-md border border-slate-200 bg-slate-100 p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setOcrRawViewMode('table')}
                      className={`px-2 py-0.5 rounded font-medium ${
                        ocrRawViewMode === 'table'
                          ? 'bg-white text-slate-900 shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Raw Blocks ({filteredPageOcrBlocks.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setOcrRawViewMode('dump')}
                      className={`px-2 py-0.5 rounded font-medium ${
                        ocrRawViewMode === 'dump'
                          ? 'bg-white text-slate-900 shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Raw String Dump
                    </button>
                  </div>

                  <div className="flex items-center gap-1.5 flex-1 min-w-[160px] max-w-[260px]">
                    <div className="relative flex-1">
                      <Search className="w-3 h-3 text-slate-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={ocrSearch}
                        onChange={(e) => setOcrSearch(e.target.value)}
                        placeholder="Filter raw OCR blocks..."
                        className="w-full pl-6 pr-2 py-0.5 text-[11px] bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                      />
                    </div>
                    {ocrRawViewMode === 'dump' && rawOcrTextDump && (
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard?.writeText(rawOcrTextDump).catch(() => {});
                          setCopiedRawDump(true);
                          setTimeout(() => setCopiedRawDump(false), 1600);
                        }}
                        className="px-2 py-0.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-[10px] font-medium text-slate-700 shrink-0"
                      >
                        {copiedRawDump ? 'Copied' : 'Copy Text'}
                      </button>
                    )}
                  </div>
                </div>

                {pageOcrBlocks.length === 0 ? (
                  <div className="py-6 text-center text-xs text-slate-500 border border-dashed border-slate-200 rounded bg-slate-50/60">
                    No OCR blocks stored on Page {currentPage}.
                  </div>
                ) : ocrRawViewMode === 'dump' ? (
                  <pre className="max-h-48 overflow-auto p-2.5 rounded border border-slate-200 bg-slate-50 font-mono text-[11px] text-slate-800 whitespace-pre-wrap break-words select-text">
                    {rawOcrTextDump}
                  </pre>
                ) : (
                  <div className="max-h-52 overflow-auto border border-slate-200 rounded">
                    <table className="w-full text-left border-collapse text-[10px] font-mono">
                      <thead className="bg-slate-50 text-slate-500 border-b border-slate-200 sticky top-0">
                        <tr>
                          <th className="py-1 px-2 font-medium w-8">#</th>
                          <th className="py-1 px-1.5 font-medium w-10">Line</th>
                          <th className="py-1 px-1.5 font-medium w-12 text-right">Conf</th>
                          <th className="py-1 px-1.5 font-medium w-36">Norm [x, y, w, h]</th>
                          <th className="py-1 px-2 font-medium">Raw Block String (JSON)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {filteredPageOcrBlocks.map((b, idx) => (
                          <tr key={b.id} className="hover:bg-slate-50">
                            <td className="py-1 px-2 text-slate-400 tabular-nums">{idx}</td>
                            <td className="py-1 px-1.5 text-slate-600 tabular-nums">
                              {b.lineIndex ?? '—'}
                            </td>
                            <td className="py-1 px-1.5 text-right text-slate-700 tabular-nums">
                              {(b.confidence * 100).toFixed(0)}%
                            </td>
                            <td className="py-1 px-1.5 text-slate-500 tabular-nums whitespace-nowrap">
                              [{b.x.toFixed(3)}, {b.y.toFixed(3)}, {b.width.toFixed(3)},{' '}
                              {b.height.toFixed(3)}]
                            </td>
                            <td
                              className="py-1 px-2 text-slate-900 break-all select-text"
                              title={b.text}
                            >
                              {JSON.stringify(b.text)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          </div>

        </div>
      )}
    </div>
  );

  const pinnedFooter = (
    <div className="shrink-0 px-4 py-2.5 pr-6 border-t border-slate-200 bg-slate-50/70">
      {activeTab === 'general' ? (
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => onResetGeneralSettings?.()}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-md"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset Defaults</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md shrink-0"
          >
            Done
          </button>
        </div>
      ) : activeTab === 'performance' ? (
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() =>
              onChangeGeneralSettings?.({
                ...generalSettings,
                ramBudgetMode: hasDesktopHardwareTelemetry || hardwareInfo ? 'auto' : 'manual',
                pageCacheBudgetMb: 1024,
              })
            }
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-md"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>
              {hasDesktopHardwareTelemetry || hardwareInfo
                ? 'Reset to Auto'
                : 'Reset Target (1 GB)'}
            </span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md shrink-0"
          >
            Done
          </button>
        </div>
      ) : activeTab === 'groups' ? (
        <div className="flex items-center justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md shrink-0"
          >
            Done
          </button>
        </div>
      ) : activeTab === 'proximity' ? (
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              onResetDefaults();
              const resetUi = saveUiSnapSettings(DEFAULT_UI_SNAP_SETTINGS);
              setUiSnapSettings(resetUi);
            }}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-md"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>
              Reset Defaults ({DEFAULT_SNAP_PROXIMITY.textLineRadiusPx}px /{' '}
              {DEFAULT_SNAP_PROXIMITY.textEdgeRadiusPx}px)
            </span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md shrink-0"
          >
            Done
          </button>
        </div>
      ) : activeTab === 'inspector' ? (
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              disabled={!snapshot}
              onClick={() => {
                if (!snapshot) return;
                navigator.clipboard?.writeText(JSON.stringify(snapshot, null, 2)).catch(() => {});
                setCopiedAllJson(true);
                setTimeout(() => setCopiedAllJson(false), 1800);
              }}
              className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 bg-white hover:bg-slate-50 rounded-md disabled:opacity-40"
            >
              {copiedAllJson ? (
                <Check className="w-3.5 h-3.5 text-emerald-600" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>{copiedAllJson ? 'Copied All' : 'Copy All'}</span>
            </button>
            <button
              type="button"
              disabled={!snapshot}
              onClick={() => {
                if (!snapshot) return;
                const payload = {
                  pageNumber: snapshot.pageNumber,
                  pageWidthPt: snapshot.pageWidthPt,
                  pageHeightPt: snapshot.pageHeightPt,
                  filter: debugFilter,
                  search: debugSearch || undefined,
                  ...(filteredTextItems.length > 0 ? { textItems: filteredTextItems } : {}),
                  ...(filteredVectorLines.length > 0 ? { vectorLines: filteredVectorLines } : {}),
                };
                navigator.clipboard?.writeText(JSON.stringify(payload, null, 2)).catch(() => {});
                setCopiedTabJson(true);
                setTimeout(() => setCopiedTabJson(false), 1800);
              }}
              className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 bg-white hover:bg-slate-50 rounded-md disabled:opacity-40"
            >
              {copiedTabJson ? (
                <Check className="w-3.5 h-3.5 text-emerald-600" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>{copiedTabJson ? 'Copied Tab' : 'Copy This Tab'}</span>
            </button>
            <span className="text-[10px] text-slate-400 select-none pl-0.5">JSON format</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md shrink-0"
          >
            Done
          </button>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => handleCopyOcrDiagnostics('compact')}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 bg-white hover:bg-slate-50 rounded-md"
            >
              {copiedOcrDiagnostics ? (
                <Check className="w-3.5 h-3.5 text-emerald-600" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>{copiedOcrDiagnostics ? 'Copied Compact' : 'Copy Compact'}</span>
            </button>
            <button
              type="button"
              onClick={() => handleCopyOcrDiagnostics('full')}
              title="Copy full diagnostics including box coordinates and all model URLs"
              className="flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium text-slate-600 border border-slate-200 bg-slate-50 hover:bg-slate-100 rounded-md"
            >
              {copiedOcrFullDiagnostics ? (
                <Check className="w-3 h-3 text-emerald-600" />
              ) : (
                <Copy className="w-3 h-3" />
              )}
              <span>{copiedOcrFullDiagnostics ? 'Copied Full' : 'Copy Full'}</span>
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md shrink-0"
          >
            Done
          </button>
        </div>
      )}
    </div>
  );

  return (
    <OverlayPortal id="snap-settings-modal">
      {({ zIndex, bringToFront }) => (
        <div
          ref={settingsWindowRef}
          data-overlay-floating="true"
          onPointerDownCapture={bringToFront}
          style={{
            left: windowRect.x,
            top: windowRect.y,
            ...settingsModalSizeStyle,
            ...(settingsFlatCorners.tl ? { borderTopLeftRadius: 0 } : {}),
            ...(settingsFlatCorners.tr ? { borderTopRightRadius: 0 } : {}),
            ...(settingsFlatCorners.br ? { borderBottomRightRadius: 0 } : {}),
            ...(settingsFlatCorners.bl ? { borderBottomLeftRadius: 0 } : {}),
            zIndex,
          }}
          className="fixed bg-white rounded-lg border border-slate-300 shadow-2xl overflow-hidden flex flex-col"
        >
          {/* Pinned Draggable Header */}
          <div
            onPointerDown={handleHeaderPointerDown}
            onPointerMove={handleHeaderPointerMove}
            onPointerUp={handleHeaderPointerUp}
            onPointerCancel={handleHeaderPointerUp}
            onDoubleClick={(e) => {
              if ((e.target as HTMLElement).closest('button, input, [data-settings-search]')) return;
              handleHeaderDoubleClick(e);
            }}
            title="Drag to move · Double-click to reset position and size"
            className="relative z-20 shrink-0 flex items-center justify-between gap-2.5 px-4 py-2.5 border-b border-slate-200 bg-slate-50 cursor-grab active:cursor-grabbing select-none"
          >
            <div className="flex items-center gap-2 min-w-0">
              <GripHorizontal className="w-4 h-4 text-slate-400 shrink-0" />
              <h3 className="text-sm font-semibold text-slate-900 truncate">{windowTitle}</h3>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {/* Compact Settings Search Input + Jump Dropdown */}
              <div
                ref={settingsSearchWrapRef}
                data-settings-search="true"
                className="relative cursor-default"
              >
                <div className="flex items-center gap-1.5 px-2 h-7 w-44 sm:w-52 rounded-md border border-slate-300 bg-white focus-within:border-blue-500 focus-within:ring-1 focus-within:ring-blue-400/40">
                  <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <input
                    ref={settingsSearchInputRef}
                    type="text"
                    value={settingsSearchQuery}
                    onFocus={() => setSettingsSearchOpen(true)}
                    onChange={(e) => {
                      setSettingsSearchQuery(e.target.value);
                      setSettingsSearchOpen(true);
                    }}
                    onKeyDown={(e) => {
                      const trimmed = settingsSearchQuery.trim();
                      const hasCrossLink = Boolean(trimmed && onOpenCommandPaletteWithQuery);
                      const totalRows = settingsSearchResults.length + (hasCrossLink ? 1 : 0);
                      if (e.key === 'ArrowDown') {
                        e.preventDefault();
                        setSettingsSearchOpen(true);
                        if (totalRows > 0) {
                          setSettingsSearchIdx((prev) => (prev + 1) % totalRows);
                        }
                      } else if (e.key === 'ArrowUp') {
                        e.preventDefault();
                        setSettingsSearchOpen(true);
                        if (totalRows > 0) {
                          setSettingsSearchIdx((prev) => (prev - 1 + totalRows) % totalRows);
                        }
                      } else if (e.key === 'Enter') {
                        e.preventDefault();
                        if (settingsSearchIdx < settingsSearchResults.length) {
                          const target = settingsSearchResults[settingsSearchIdx];
                          if (target) {
                            target.run();
                            setSettingsSearchOpen(false);
                            setSettingsSearchQuery('');
                            settingsSearchInputRef.current?.blur();
                          }
                        } else if (hasCrossLink && onOpenCommandPaletteWithQuery) {
                          setSettingsSearchOpen(false);
                          onOpenCommandPaletteWithQuery(trimmed);
                        }
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        if (settingsSearchOpen || settingsSearchQuery) {
                          setSettingsSearchOpen(false);
                          setSettingsSearchQuery('');
                        } else {
                          settingsSearchInputRef.current?.blur();
                        }
                      }
                    }}
                    placeholder="Search settings…"
                    aria-label="Search settings"
                    className="w-full min-w-0 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none select-text"
                  />
                  {settingsSearchQuery && (
                    <button
                      type="button"
                      onClick={() => {
                        setSettingsSearchQuery('');
                        settingsSearchInputRef.current?.focus();
                      }}
                      aria-label="Clear settings search"
                      className="p-0.5 text-slate-400 hover:text-slate-700 rounded shrink-0"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>

                {settingsSearchOpen && (settingsSearchQuery.trim().length > 0 || settingsSearchResults.length > 0) && (
                  <div className="absolute right-0 top-full mt-1.5 w-72 rounded-lg border border-slate-300 bg-white shadow-xl overflow-hidden z-50">
                    <div className="max-h-60 overflow-y-auto py-1">
                      {settingsSearchResults.length === 0 ? (
                        <div className="px-3 py-2.5 text-[11px] text-slate-500 text-center">
                          No matching settings for &ldquo;{settingsSearchQuery.trim()}&rdquo;
                        </div>
                      ) : (
                        settingsSearchResults.map((item, idx) => (
                          <button
                            key={item.id}
                            type="button"
                            onMouseEnter={() => setSettingsSearchIdx(idx)}
                            onClick={() => {
                              item.run();
                              setSettingsSearchOpen(false);
                              setSettingsSearchQuery('');
                            }}
                            className={`w-full px-3 py-1.5 flex flex-col text-left transition-colors cursor-pointer ${
                              settingsSearchIdx === idx
                                ? 'bg-blue-50 text-slate-950'
                                : 'text-slate-800 hover:bg-slate-50'
                            }`}
                          >
                            <span className="text-xs font-semibold text-slate-900 truncate">
                              {item.title}
                            </span>
                            <span className="text-[10px] text-slate-500 truncate">
                              {item.location}
                            </span>
                          </button>
                        ))
                      )}
                    </div>
                    {settingsSearchQuery.trim().length > 0 && onOpenCommandPaletteWithQuery && (
                      <div className="border-t border-slate-200 bg-slate-50 p-1">
                        <button
                          type="button"
                          onMouseEnter={() => setSettingsSearchIdx(settingsSearchResults.length)}
                          onClick={() => {
                            const q = settingsSearchQuery.trim();
                            setSettingsSearchOpen(false);
                            onOpenCommandPaletteWithQuery(q);
                          }}
                          className={`w-full px-2.5 py-1.5 rounded flex items-center justify-between gap-2 text-left text-[11px] font-medium transition-colors cursor-pointer ${
                            settingsSearchIdx === settingsSearchResults.length
                              ? 'bg-indigo-600 text-white'
                              : 'text-indigo-700 hover:bg-indigo-50'
                          }`}
                        >
                          <span className="truncate">
                            Search all tools &amp; ribbon actions for &ldquo;
                            {settingsSearchQuery.trim()}&rdquo; (Ctrl+K)
                          </span>
                          <ArrowRight className="w-3 h-3 shrink-0" />
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={onClose}
                aria-label="Close settings"
                className="p-1 text-slate-500 hover:text-slate-900 rounded hover:bg-slate-200/70 transition-colors shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Pinned 5-Tab Switcher */}
          <div className="shrink-0 px-4 pt-3 pb-2.5 border-b border-slate-100 bg-white">
            {tabSwitcher}
          </div>

          {/* Scrollable / Flexible Tab Body */}
          {tabBodyContent}

          {/* Pinned Footer Controls */}
          {pinnedFooter}

          {/* Persistent muted accent seam line along any touching edge */}
          {settingsTouchingEdges.top && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute top-0 left-0 right-0 h-[1.5px] bg-blue-500/60 z-30"
            />
          )}
          {settingsTouchingEdges.bottom && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute bottom-0 left-0 right-0 h-[1.5px] bg-blue-500/60 z-30"
            />
          )}
          {settingsTouchingEdges.left && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute top-0 bottom-0 left-0 w-[1.5px] bg-blue-500/60 z-30"
            />
          )}
          {settingsTouchingEdges.right && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute top-0 bottom-0 right-0 w-[1.5px] bg-blue-500/60 z-30"
            />
          )}

          {/* Edge & Corner Resize Handles */}
          <ModalResizeHandles
            onResizePointerDown={handleSettingsResizePointerDown}
            onDoubleClickReset={resetSettingsSize}
            label="Resize settings window"
          />

          {/* Sort Cache Order Floating Drag Ghost */}
          {cacheSortDragState && (
            <OverlayPortal id="cache-sort-row-drag-ghost">
              {({ zIndex: ghostZ }) => {
                const draggedKey = cacheSortDragState.entryId;
                const isOther = draggedKey === BLUEPRINT_CACHE_OTHER_KEY;
                const badgeLabel = isOther ? 'Other' : draggedKey;
                const tradeLabel = isOther
                  ? 'Other / Unlisted Trades & Untitled'
                  : getDisciplineTradeName(draggedKey);
                return (
                  <div
                    style={{
                      zIndex: Math.max(ghostZ, OVERLAY_TIER_Z.TOAST),
                      left: cacheSortDragState.pointerX - cacheSortDragState.rowOffsetX,
                      top: cacheSortDragState.pointerY - cacheSortDragState.rowOffsetY,
                      width: cacheSortDragState.rowWidth,
                    }}
                    className="fixed pointer-events-none px-2.5 py-1.5 rounded-md bg-white border-2 border-blue-500 shadow-2xl opacity-80 flex items-center gap-2 text-xs select-none"
                  >
                    <GripVertical className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                    <span
                      className={`inline-flex items-center justify-center min-w-[28px] px-1.5 py-0.5 rounded text-[11px] font-mono font-semibold shrink-0 ${
                        isOther
                          ? 'bg-amber-100 text-amber-900 border border-amber-300'
                          : 'bg-blue-50 text-blue-800 border border-blue-200'
                      }`}
                    >
                      {badgeLabel}
                    </span>
                    <span className="font-medium text-slate-900 truncate">{tradeLabel}</span>
                  </div>
                );
              }}
            </OverlayPortal>
          )}

          {/* Sort Cache Order Right-Click Context Menu */}
          {cacheSortContextMenu && (
            <OverlayPortal id="cache-sort-context-menu">
              {({ zIndex: menuZ }) => {
                const { key, idx, x, y } = cacheSortContextMenu;
                const isOther = key === BLUEPRINT_CACHE_OTHER_KEY;
                const otherIdx = blueprintCacheSortOrder.indexOf(BLUEPRINT_CACHE_OTHER_KEY);
                const lastIdx = blueprintCacheSortOrder.length - 1;
                const displayLabel = isOther
                  ? 'Other'
                  : `${key} — ${getDisciplineTradeName(key)}`;

                return (
                  <div
                    data-cache-sort-context-menu="true"
                    onPointerDown={(e) => e.stopPropagation()}
                    onContextMenu={(e) => e.preventDefault()}
                    style={{
                      zIndex: Math.max(menuZ, OVERLAY_TIER_Z.TOAST),
                      left: x,
                      top: y,
                    }}
                    className="fixed w-48 py-1 rounded-md bg-white border border-slate-200 shadow-xl text-xs text-slate-800 select-none"
                  >
                    <div className="px-2.5 py-1 text-[10px] font-semibold text-slate-400 uppercase tracking-wider truncate border-b border-slate-100">
                      {displayLabel}
                    </div>
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => {
                        handleMoveBlueprintCacheSortEntry(idx, 0);
                        setCacheSortContextMenu(null);
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left hover:bg-blue-50 hover:text-blue-700 disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-slate-800 transition-colors"
                    >
                      <ChevronsUp className="w-3.5 h-3.5 shrink-0" />
                      <span>Move to Top</span>
                    </button>
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => {
                        handleMoveBlueprintCacheSortEntry(idx, idx - 1);
                        setCacheSortContextMenu(null);
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left hover:bg-blue-50 hover:text-blue-700 disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-slate-800 transition-colors"
                    >
                      <ChevronUp className="w-3.5 h-3.5 shrink-0" />
                      <span>Move Up</span>
                    </button>
                    <button
                      type="button"
                      disabled={idx === lastIdx}
                      onClick={() => {
                        handleMoveBlueprintCacheSortEntry(idx, idx + 1);
                        setCacheSortContextMenu(null);
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left hover:bg-blue-50 hover:text-blue-700 disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-slate-800 transition-colors"
                    >
                      <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                      <span>Move Down</span>
                    </button>
                    <button
                      type="button"
                      disabled={idx === lastIdx}
                      onClick={() => {
                        handleMoveBlueprintCacheSortEntry(idx, lastIdx);
                        setCacheSortContextMenu(null);
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left hover:bg-blue-50 hover:text-blue-700 disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-slate-800 transition-colors"
                    >
                      <ChevronsDown className="w-3.5 h-3.5 shrink-0" />
                      <span>Move to Bottom</span>
                    </button>

                    {!isOther && otherIdx >= 0 && (
                      <>
                        <div className="my-1 border-t border-slate-100" />
                        <button
                          type="button"
                          disabled={idx === otherIdx - 1}
                          onClick={() => {
                            handleMoveBlueprintCacheSortRelativeToOther(key, 'above');
                            setCacheSortContextMenu(null);
                          }}
                          className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left hover:bg-amber-50 hover:text-amber-900 disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-slate-800 transition-colors"
                        >
                          <ArrowUpDown className="w-3.5 h-3.5 shrink-0 text-amber-600" />
                          <span>Move Above &ldquo;Other&rdquo;</span>
                        </button>
                        <button
                          type="button"
                          disabled={idx === otherIdx + 1}
                          onClick={() => {
                            handleMoveBlueprintCacheSortRelativeToOther(key, 'below');
                            setCacheSortContextMenu(null);
                          }}
                          className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left hover:bg-amber-50 hover:text-amber-900 disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-slate-800 transition-colors"
                        >
                          <ArrowUpDown className="w-3.5 h-3.5 shrink-0 text-amber-600" />
                          <span>Move Below &ldquo;Other&rdquo;</span>
                        </button>
                      </>
                    )}
                  </div>
                );
              }}
            </OverlayPortal>
          )}

          {/* Persistent "Show me where" Spotlight & Callout for [data-pages-button-target="true"] */}
          {pagesButtonSpotlightRect && (
            <OverlayPortal id="pages-button-spotlight">
              {({ zIndex: spotZ }) => {
                const pad = 4;
                const ringLeft = pagesButtonSpotlightRect.left - pad;
                const ringTop = pagesButtonSpotlightRect.top - pad;
                const ringWidth = pagesButtonSpotlightRect.width + pad * 2;
                const ringHeight = pagesButtonSpotlightRect.height + pad * 2;
                const centerX = pagesButtonSpotlightRect.left + pagesButtonSpotlightRect.width / 2;
                const calloutWidth = 284;
                const calloutLeft = Math.max(
                  8,
                  Math.min(
                    Math.round(centerX - calloutWidth / 2),
                    (typeof window !== 'undefined' ? window.innerWidth : 1280) - calloutWidth - 8
                  )
                );
                const arrowOffsetX = Math.max(
                  14,
                  Math.min(calloutWidth - 14, Math.round(centerX - calloutLeft))
                );
                const calloutTop = ringTop + ringHeight + 8;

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
                      style={{
                        left: calloutLeft,
                        top: calloutTop,
                        width: calloutWidth,
                      }}
                      className="fixed px-2.5 py-1.5 rounded-md bg-blue-600 text-white text-[11px] font-semibold shadow-xl border border-blue-400 flex items-center justify-center text-center leading-snug"
                    >
                      <span
                        style={{ left: arrowOffsetX - 6 }}
                        className="absolute -top-1.5 w-3 h-3 rotate-45 bg-blue-600 border-l border-t border-blue-400"
                      />
                      <span className="relative z-10">
                        Click here to open Pages &amp; jump by trade letter
                      </span>
                    </div>
                  </div>
                );
              }}
            </OverlayPortal>
          )}
        </div>
      )}
    </OverlayPortal>
  );
};

// =========================================================================
// 7. LINE CAP LIST CUSTOMIZATION MODAL (Per-Tool Order & Visibility)
// =========================================================================
const ModalCapPreviewSvg: React.FC<{ cap: LineCapStyle }> = ({ cap }) => {
  const tipX = 23;
  const isReverse = cap.startsWith('reverse-');
  const lineStart = 2;
  const lineEnd = cap === 'none' ? 24 : isReverse ? 17 : 20;
  const dir = 1;

  return (
    <svg width="26" height="14" viewBox="0 0 26 14" className="shrink-0">
      <line x1={lineStart} y1="7" x2={lineEnd} y2="7" stroke="currentColor" strokeWidth="1.75" />
      {cap === 'closed-arrow' && (
        <polygon points={`${tipX},7 ${tipX - dir * 6},3.5 ${tipX - dir * 6},10.5`} fill="currentColor" />
      )}
      {cap === 'open-arrow' && (
        <polyline
          points={`${tipX - dir * 5.5},3.5 ${tipX},7 ${tipX - dir * 5.5},10.5`}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
      )}
      {cap === 'stealth-arrow' && (
        <polygon
          points={`${tipX},7 ${tipX - dir * 7},3 ${tipX - dir * 4.5},7 ${tipX - dir * 7},11`}
          fill="currentColor"
        />
      )}
      {cap === 'reverse-closed-arrow' && (
        <polygon points={`${tipX - dir * 6},7 ${tipX},3.5 ${tipX},10.5`} fill="currentColor" />
      )}
      {cap === 'reverse-open-arrow' && (
        <polyline
          points={`${tipX},3.5 ${tipX - dir * 5.5},7 ${tipX},10.5`}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
      )}
      {cap === 'reverse-stealth-arrow' && (
        <polygon
          points={`${tipX - dir * 6.5},7 ${tipX},3 ${tipX - dir * 2.2},7 ${tipX},11`}
          fill="currentColor"
        />
      )}
      {cap === 'dot' && <circle cx={tipX - dir * 1.5} cy="7" r="2.8" fill="currentColor" />}
      {cap === 'open-dot' && (
        <circle cx={tipX - dir * 1.5} cy="7" r="2.5" fill="#FFFFFF" stroke="currentColor" strokeWidth="1.5" />
      )}
      {cap === 'square' && (
        <rect x={tipX - dir * 2 - 2.2} y="4.8" width="4.4" height="4.4" fill="currentColor" />
      )}
      {cap === 'diamond' && (
        <polygon
          points={`${tipX - dir * 2},3.8 ${tipX - dir * 2 + 3.2},7 ${tipX - dir * 2},10.2 ${
            tipX - dir * 2 - 3.2
          },7`}
          fill="currentColor"
        />
      )}
      {cap === 'tick' && (
        <line x1={tipX - dir * 1.5} y1="2.5" x2={tipX - dir * 1.5} y2="11.5" stroke="currentColor" strokeWidth="1.8" />
      )}
      {cap === 'arch-slash' && (
        <line
          x1={tipX - dir * 1.5 - 3.5}
          y1="11"
          x2={tipX - dir * 1.5 + 3.5}
          y2="3"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      )}
      {cap === 'half-stroke' && (
        <line
          x1={tipX}
          y1="7"
          x2={tipX - dir * 5}
          y2="2.5"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      )}
    </svg>
  );
};

const LINE_CAP_TOOL_TABS: Array<{ id: ToolId; label: string }> = [
  { id: 'line', label: 'Line' },
  { id: 'arrow', label: 'Arrow' },
  { id: 'distance', label: 'Measure' },
];

export const LineCapListModal: React.FC<{
  initialTool: ToolId;
  toolLineCapLists: ToolLineCapListMap;
  onUpdateToolCapList: (tool: ToolId, config: LineCapListConfig) => void;
  onClose: () => void;
}> = ({ initialTool, toolLineCapLists, onUpdateToolCapList, onClose }) => {
  const [selectedTool, setSelectedTool] = useState<ToolId>(
    LINE_CAP_TOOL_TABS.some((t) => t.id === initialTool) ? initialTool : 'line'
  );
  const [dragIdx, setDragIdx] = useState<number | null>(null);

  const config = getLineCapListConfigForTool(toolLineCapLists, selectedTool);

  const moveItem = (fromIdx: number, toIdx: number) => {
    if (toIdx < 0 || toIdx >= config.order.length || fromIdx === toIdx) return;
    const nextOrder = [...config.order];
    const [moved] = nextOrder.splice(fromIdx, 1);
    nextOrder.splice(toIdx, 0, moved);
    onUpdateToolCapList(selectedTool, {
      ...config,
      order: nextOrder,
    });
  };

  const toggleVisible = (cap: LineCapStyle) => {
    onUpdateToolCapList(selectedTool, {
      ...config,
      visible: {
        ...config.visible,
        [cap]: !(config.visible[cap] !== false),
      },
    });
  };

  const activeCount = config.order.filter((c) => config.visible[c] !== false).length;

  return (
    <ModalShell title="Customize Line Caps List" onClose={onClose} maxWidth="max-w-lg">
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-md border border-slate-200">
            {LINE_CAP_TOOL_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSelectedTool(tab.id)}
                className={`px-3 py-1 rounded text-xs font-medium transition-colors ${
                  selectedTool === tab.id
                    ? 'bg-white text-blue-700 shadow-sm font-semibold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label} Tool
              </button>
            ))}
          </div>
          <span className="text-[11px] text-slate-500 font-medium">
            {activeCount} / {config.order.length} visible
          </span>
        </div>

        <p className="text-[11px] text-slate-600">
          Reorder caps and toggle visibility independently for the{' '}
          <span className="font-semibold text-slate-800">
            {LINE_CAP_TOOL_TABS.find((t) => t.id === selectedTool)?.label || selectedTool}
          </span>{' '}
          tool. Reverse arrows start hidden by default.
        </p>

        <div className="max-h-80 overflow-y-auto border border-slate-200 rounded-md divide-y divide-slate-100 bg-white">
          {config.order.map((cap, idx) => {
            const meta = LINE_CAP_OPTIONS.find((o) => o.value === cap);
            const isVisible = config.visible[cap] !== false;
            return (
              <div
                key={cap}
                draggable
                onDragStart={() => setDragIdx(idx)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => {
                  if (dragIdx !== null) moveItem(dragIdx, idx);
                  setDragIdx(null);
                }}
                onDragEnd={() => setDragIdx(null)}
                className={`flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs transition-colors ${
                  dragIdx === idx
                    ? 'bg-blue-50 opacity-70'
                    : isVisible
                    ? 'bg-white hover:bg-slate-50'
                    : 'bg-slate-50/80 text-slate-400'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <span
                    className="cursor-grab active:cursor-grabbing text-slate-400 hover:text-slate-600 p-0.5"
                    title="Drag to reorder"
                  >
                    <GripHorizontal className="w-3.5 h-3.5" />
                  </span>
                  <div className={`flex items-center gap-2 min-w-0 ${isVisible ? 'text-slate-800' : 'text-slate-400'}`}>
                    <ModalCapPreviewSvg cap={cap} />
                    <span className="truncate font-medium">{meta?.label || cap}</span>
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => moveItem(idx, idx - 1)}
                    title="Move up"
                    className="p-1 rounded border border-slate-200 text-slate-600 hover:bg-slate-100 disabled:opacity-30"
                  >
                    <ChevronUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === config.order.length - 1}
                    onClick={() => moveItem(idx, idx + 1)}
                    title="Move down"
                    className="p-1 rounded border border-slate-200 text-slate-600 hover:bg-slate-100 disabled:opacity-30"
                  >
                    <ChevronDown className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => toggleVisible(cap)}
                    title={isVisible ? 'Hide in dropdown' : 'Show in dropdown'}
                    className={`flex items-center gap-1 px-2 py-1 rounded border text-[11px] font-medium transition-colors min-w-[60px] justify-center ${
                      isVisible
                        ? 'bg-emerald-50 border-emerald-300 text-emerald-700 hover:bg-emerald-100'
                        : 'bg-white border-slate-300 text-slate-500 hover:bg-slate-100'
                    }`}
                  >
                    {isVisible ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
                    <span>{isVisible ? 'On' : 'Off'}</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        <div className="flex items-center justify-between pt-1">
          <button
            type="button"
            onClick={() => onUpdateToolCapList(selectedTool, createDefaultLineCapListConfig(selectedTool))}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 border border-slate-300 rounded-md hover:bg-slate-50"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset Tool Defaults</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md"
          >
            Done
          </button>
        </div>
      </div>
    </ModalShell>
  );
};

// =========================================================================
// 8. TYPEWRITER SAVED TEXT LIST MODAL (+ DATE CONFIG & IMPORT/EXPORT MODALS)
// =========================================================================
const WEEKDAY_OPTIONS: Array<{ value: number; short: string; long: string }> = [
  { value: 0, short: 'Sun', long: 'Sunday' },
  { value: 1, short: 'Mon', long: 'Monday' },
  { value: 2, short: 'Tue', long: 'Tuesday' },
  { value: 3, short: 'Wed', long: 'Wednesday' },
  { value: 4, short: 'Thu', long: 'Thursday' },
  { value: 5, short: 'Fri', long: 'Friday' },
  { value: 6, short: 'Sat', long: 'Saturday' },
];

type DateRuleCategory = 'today' | 'offset-days' | 'week' | 'month' | 'static';

function getCategoryFromConfig(config: SavedTextDateConfig): DateRuleCategory {
  if (config.mode === 'today') return 'today';
  if (config.mode === 'offset-days') return 'offset-days';
  if (config.mode === 'day-of-week' || config.mode === 'end-of-week') return 'week';
  if (config.mode === 'day-of-month' || config.mode === 'end-of-month') return 'month';
  return 'static';
}

const DateConfigModal: React.FC<{
  initialConfig: SavedTextDateConfig;
  initialFormat: SavedTextDateFormat;
  isEditing: boolean;
  onSave: (config: SavedTextDateConfig, format: SavedTextDateFormat) => void;
  onClose: () => void;
}> = ({ initialConfig, initialFormat, isEditing, onSave, onClose }) => {
  const [config, setConfig] = useState<SavedTextDateConfig>(() => sanitizeDateConfig(initialConfig));
  const [dateFormat, setDateFormat] = useState<SavedTextDateFormat>(initialFormat);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, [onClose]);

  const category = getCategoryFromConfig(config);
  const resolvedDate = useMemo(() => resolveSavedTextDateObject(config), [config]);
  const formattedPreview = useMemo(
    () => formatSavedTextDate(dateFormat, resolvedDate),
    [dateFormat, resolvedDate]
  );
  const badgeLabel = getSavedTextDateBadge({
    id: 'preview',
    kind: 'date',
    text: '',
    dateFormat,
    dateConfig: config,
    visible: true,
    allowSplitting: true,
  });

  const selectCategory = (cat: DateRuleCategory) => {
    if (cat === 'today') {
      setConfig({ mode: 'today' });
    } else if (cat === 'offset-days') {
      setConfig({
        mode: 'offset-days',
        offsetDays: config.mode === 'offset-days' ? config.offsetDays ?? 7 : 7,
      });
    } else if (cat === 'week') {
      if (config.mode === 'day-of-week' || config.mode === 'end-of-week') return;
      setConfig({ mode: 'day-of-week', weekday: 5, weekScope: 'next' });
    } else if (cat === 'month') {
      if (config.mode === 'day-of-month' || config.mode === 'end-of-month') return;
      setConfig({ mode: 'end-of-month', monthScope: 'this-month' });
    } else {
      setConfig({
        mode: 'static',
        staticDate:
          config.mode === 'static' && config.staticDate
            ? config.staticDate
            : toIsoDateInputValue(new Date()),
      });
    }
  };

  return (
    <ModalShell
      title={isEditing ? 'Configure Saved Date' : 'Add Date'}
      onClose={onClose}
      maxWidth="max-w-lg"
      overlayId="saved-text-date-config-modal"
    >
      <div className="space-y-4">
        {/* Rule Category Selector */}
        <div className="space-y-1.5">
          <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            Date Rule
          </label>
          <div className="grid grid-cols-1 gap-1.5">
            {(
              [
                {
                  id: 'today',
                  title: 'Today’s Date',
                  desc: 'Auto-updates to the current date whenever used',
                  badge: 'TODAY’S DATE',
                },
                {
                  id: 'offset-days',
                  title: 'Add / Subtract Days',
                  desc: '+N or -N days relative to the current date',
                  badge: 'AUTO DATE',
                },
                {
                  id: 'week',
                  title: 'Day of Week / End of Week',
                  desc: 'Target a specific weekday or the end of the week',
                  badge: 'AUTO DATE',
                },
                {
                  id: 'month',
                  title: 'Day of Month / End of Month',
                  desc: 'Specific day of month or last day of the month',
                  badge: 'AUTO DATE',
                },
                {
                  id: 'static',
                  title: 'Static Date',
                  desc: 'Date never changes — locks a fixed calendar date',
                  badge: 'STATIC DATE',
                },
              ] as const
            ).map((opt) => {
              const selected = category === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => selectCategory(opt.id)}
                  className={`w-full flex items-center justify-between gap-3 px-3 py-2 rounded-md border text-left transition-colors ${
                    selected
                      ? 'bg-blue-50/90 border-blue-500 ring-1 ring-blue-500/30'
                      : 'bg-white border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  <div className="min-w-0">
                    <div
                      className={`text-xs font-semibold ${
                        selected ? 'text-blue-900' : 'text-slate-800'
                      }`}
                    >
                      {opt.title}
                    </div>
                    <div className="text-[11px] text-slate-500 leading-snug">{opt.desc}</div>
                  </div>
                  <span
                    className={`px-1.5 py-0.5 rounded border text-[9px] font-bold tracking-wide shrink-0 ${
                      opt.badge === 'TODAY’S DATE'
                        ? 'bg-blue-100 border-blue-200 text-blue-700'
                        : opt.badge === 'AUTO DATE'
                        ? 'bg-violet-100 border-violet-200 text-violet-700'
                        : 'bg-amber-100 border-amber-200 text-amber-800'
                    }`}
                  >
                    {opt.badge}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Rule-Specific Controls */}
        {category === 'offset-days' && (
          <div className="p-3 rounded-md bg-slate-50 border border-slate-200 space-y-2.5">
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-semibold text-slate-700">Days Offset from Today</span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    setConfig({
                      mode: 'offset-days',
                      offsetDays: (config.offsetDays ?? 0) - 1,
                    })
                  }
                  className="w-7 h-7 rounded border border-slate-300 bg-white hover:bg-slate-100 text-xs font-bold text-slate-700"
                >
                  −
                </button>
                <input
                  type="number"
                  value={config.offsetDays ?? 0}
                  onChange={(e) => {
                    const parsed = parseInt(e.target.value, 10);
                    setConfig({
                      mode: 'offset-days',
                      offsetDays: Number.isNaN(parsed)
                        ? 0
                        : Math.max(-36500, Math.min(36500, parsed)),
                    });
                  }}
                  className="w-20 px-2 py-1 text-center text-xs font-mono border border-slate-300 rounded bg-white text-slate-900 focus:outline-none focus:border-blue-500"
                />
                <button
                  type="button"
                  onClick={() =>
                    setConfig({
                      mode: 'offset-days',
                      offsetDays: (config.offsetDays ?? 0) + 1,
                    })
                  }
                  className="w-7 h-7 rounded border border-slate-300 bg-white hover:bg-slate-100 text-xs font-bold text-slate-700"
                >
                  +
                </button>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {[-30, -14, -7, -1, 1, 7, 14, 30].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setConfig({ mode: 'offset-days', offsetDays: preset })}
                  className={`px-2 py-0.5 rounded text-[11px] font-mono border transition-colors ${
                    (config.offsetDays ?? 0) === preset
                      ? 'bg-blue-600 text-white border-blue-600'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                  }`}
                >
                  {preset > 0 ? `+${preset}d` : `${preset}d`}
                </button>
              ))}
            </div>
          </div>
        )}

        {category === 'week' && (
          <div className="p-3 rounded-md bg-slate-50 border border-slate-200 space-y-3">
            <div className="flex items-center gap-1.5 p-0.5 bg-slate-200/70 rounded-md">
              <button
                type="button"
                onClick={() =>
                  setConfig({
                    mode: 'day-of-week',
                    weekday: config.weekday ?? 5,
                    weekScope: config.weekScope || 'next',
                  })
                }
                className={`flex-1 py-1 text-[11px] font-semibold rounded transition-colors ${
                  config.mode === 'day-of-week'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Specific Day of Week
              </button>
              <button
                type="button"
                onClick={() =>
                  setConfig({
                    mode: 'end-of-week',
                    endOfWeekDay: config.endOfWeekDay ?? 6,
                  })
                }
                className={`flex-1 py-1 text-[11px] font-semibold rounded transition-colors ${
                  config.mode === 'end-of-week'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                End of Week
              </button>
            </div>

            {config.mode === 'day-of-week' ? (
              <div className="space-y-2.5">
                <div className="grid grid-cols-7 gap-1">
                  {WEEKDAY_OPTIONS.map((wd) => (
                    <button
                      key={wd.value}
                      type="button"
                      onClick={() => setConfig({ ...config, weekday: wd.value })}
                      className={`py-1.5 rounded text-[11px] font-semibold border transition-colors ${
                        (config.weekday ?? 5) === wd.value
                          ? 'bg-blue-600 text-white border-blue-600'
                          : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                      }`}
                    >
                      {wd.short}
                    </button>
                  ))}
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-slate-600">Occurrence:</span>
                  <div className="flex items-center gap-1.5">
                    {(
                      [
                        { id: 'this-week', label: 'This Week' },
                        { id: 'next', label: 'Next Upcoming' },
                        { id: 'previous', label: 'Previous' },
                      ] as const
                    ).map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => setConfig({ ...config, weekScope: s.id })}
                        className={`px-2 py-1 rounded text-[11px] font-medium border ${
                          (config.weekScope || 'next') === s.id
                            ? 'bg-blue-600 text-white border-blue-600'
                            : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                        }`}
                      >
                        {s.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-slate-600">Week ends on:</span>
                <div className="flex items-center gap-1.5">
                  {(
                    [
                      { id: 5, label: 'Friday' },
                      { id: 6, label: 'Saturday' },
                      { id: 0, label: 'Sunday' },
                    ] as const
                  ).map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => setConfig({ mode: 'end-of-week', endOfWeekDay: d.id })}
                      className={`px-2.5 py-1 rounded text-[11px] font-medium border ${
                        (config.endOfWeekDay ?? 6) === d.id
                          ? 'bg-blue-600 text-white border-blue-600'
                          : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                      }`}
                    >
                      {d.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {category === 'month' && (
          <div className="p-3 rounded-md bg-slate-50 border border-slate-200 space-y-3">
            <div className="flex items-center gap-1.5 p-0.5 bg-slate-200/70 rounded-md">
              <button
                type="button"
                onClick={() =>
                  setConfig({
                    mode: 'day-of-month',
                    dayOfMonth: config.dayOfMonth ?? 1,
                    monthScope: config.monthScope || 'this-month',
                  })
                }
                className={`flex-1 py-1 text-[11px] font-semibold rounded transition-colors ${
                  config.mode === 'day-of-month'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Specific Day of Month
              </button>
              <button
                type="button"
                onClick={() =>
                  setConfig({
                    mode: 'end-of-month',
                    monthScope: config.monthScope || 'this-month',
                  })
                }
                className={`flex-1 py-1 text-[11px] font-semibold rounded transition-colors ${
                  config.mode === 'end-of-month'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                End of Month
              </button>
            </div>

            {config.mode === 'day-of-month' && (
              <div className="flex items-center justify-between gap-2">
                <div>
                  <span className="text-xs font-semibold text-slate-700">Day of Month (1–31)</span>
                  <p className="text-[10px] text-slate-500">
                    Shorter months clamp to the last valid day
                  </p>
                </div>
                <input
                  type="number"
                  min={1}
                  max={31}
                  value={config.dayOfMonth ?? 1}
                  onChange={(e) => {
                    const parsed = parseInt(e.target.value, 10);
                    setConfig({
                      ...config,
                      dayOfMonth: Number.isNaN(parsed) ? 1 : Math.max(1, Math.min(31, parsed)),
                    });
                  }}
                  className="w-20 px-2 py-1 text-center text-xs font-mono border border-slate-300 rounded bg-white text-slate-900 focus:outline-none focus:border-blue-500"
                />
              </div>
            )}

            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-slate-600">Target Month:</span>
              <div className="flex items-center gap-1.5">
                {(
                  [
                    { id: 'prev-month', label: 'Last Month' },
                    { id: 'this-month', label: 'This Month' },
                    { id: 'next-month', label: 'Next Month' },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setConfig({ ...config, monthScope: m.id })}
                    className={`px-2 py-1 rounded text-[11px] font-medium border ${
                      (config.monthScope || 'this-month') === m.id
                        ? 'bg-blue-600 text-white border-blue-600'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {category === 'static' && (
          <div className="p-3 rounded-md bg-amber-50/70 border border-amber-200 space-y-2">
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-slate-800">Fixed Calendar Date</div>
                <div className="text-[11px] text-amber-900">
                  Date never changes once locked here.
                </div>
              </div>
              <input
                type="date"
                value={config.staticDate || toIsoDateInputValue(new Date())}
                onChange={(e) =>
                  setConfig({
                    mode: 'static',
                    staticDate: e.target.value || toIsoDateInputValue(new Date()),
                  })
                }
                className="px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded bg-white text-slate-900 focus:outline-none focus:border-blue-500"
              />
            </div>
          </div>
        )}

        {/* Date Format */}
        <div className="space-y-1">
          <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            Date Format
          </label>
          <select
            value={dateFormat}
            onChange={(e) => setDateFormat(e.target.value as SavedTextDateFormat)}
            className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white text-slate-900 focus:outline-none focus:border-blue-500"
          >
            {SAVED_TEXT_DATE_FORMAT_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label} ({formatSavedTextDate(opt.value, resolvedDate)})
              </option>
            ))}
          </select>
        </div>

        {/* Live Output Preview */}
        <div className="p-2.5 rounded-md bg-slate-50 border border-slate-200 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span
                className={`px-1.5 py-0.5 rounded border text-[9px] font-bold tracking-wide ${
                  badgeLabel === 'TODAY’S DATE'
                    ? 'bg-blue-100 border-blue-200 text-blue-700'
                    : badgeLabel === 'AUTO DATE'
                    ? 'bg-violet-100 border-violet-200 text-violet-700'
                    : 'bg-amber-100 border-amber-200 text-amber-800'
                }`}
              >
                {badgeLabel}
              </span>
              <span className="text-[11px] text-slate-600 truncate">
                {getSavedTextDateRuleSummary(config)}
              </span>
            </div>
          </div>
          <span className="px-2.5 py-1 rounded bg-white border border-slate-300 font-mono text-xs font-semibold text-slate-900 shrink-0">
            {formattedPreview}
          </span>
        </div>

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => onSave(config, dateFormat)}
            className="px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md"
          >
            {isEditing ? 'Save Date' : 'Add Date'}
          </button>
        </div>
      </div>
    </ModalShell>
  );
};

const ImportExportSavedTextModal: React.FC<{
  entries: SavedTextEntry[];
  onImportEntries: (imported: SavedTextEntry[], mode: 'append' | 'replace') => void;
  onClose: () => void;
}> = ({ entries, onImportEntries, onClose }) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [importMode, setImportMode] = useState<'append' | 'replace'>(
    entries.length > 0 ? 'append' : 'replace'
  );
  const [jsonDraft, setJsonDraft] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, [onClose]);

  const handleDownloadExport = () => {
    const json = exportSavedTextJson(entries);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `hezpdf-saved-text-${toIsoDateInputValue(new Date())}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setErrorMsg(null);
    setSuccessMsg(
      `Exported ${entries.length} saved text item${entries.length === 1 ? '' : 's'} to JSON.`
    );
  };

  const handleCopyExport = async () => {
    try {
      await navigator.clipboard?.writeText(exportSavedTextJson(entries));
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setErrorMsg('Unable to access system clipboard. Use Download JSON File instead.');
    }
  };

  const runImportFromString = (rawText: string) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    const result = parseAndValidateSavedTextImport(rawText);
    if (!result.ok) {
      setErrorMsg(result.error);
      return;
    }
    onImportEntries(result.entries, importMode);
    setJsonDraft('');
    setSuccessMsg(
      `${importMode === 'replace' ? 'Replaced list with' : 'Imported'} ${result.entries.length} saved text item${result.entries.length === 1 ? '' : 's'}.`
    );
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      runImportFromString(text);
    } catch {
      setErrorMsg('Failed to read the selected file.');
    }
  };

  return (
    <ModalShell
      title="Import / Export Saved Text"
      onClose={onClose}
      maxWidth="max-w-lg"
      overlayId="saved-text-import-export-modal"
    >
      <div className="space-y-4">
        {/* Export Section */}
        <div className="p-3 rounded-md border border-slate-200 bg-slate-50 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <FileJson className="w-4 h-4 text-blue-600 shrink-0" />
              <span className="text-xs font-semibold text-slate-900">Export Saved Text</span>
            </div>
            <span className="text-[11px] text-slate-500">
              {entries.length} item{entries.length === 1 ? '' : 's'}
            </span>
          </div>
          <p className="text-[11px] text-slate-600 leading-relaxed">
            Save your current saved text items, date rules, and structured addresses to a JSON file for backup or sharing.
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={entries.length === 0}
              onClick={handleDownloadExport}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download JSON File</span>
            </button>
            <button
              type="button"
              disabled={entries.length === 0}
              onClick={handleCopyExport}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              <Copy className="w-3.5 h-3.5" />
              <span>{copied ? 'Copied!' : 'Copy JSON'}</span>
            </button>
          </div>
        </div>

        {/* Import Section */}
        <div className="p-3 rounded-md border border-slate-200 bg-white space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Upload className="w-4 h-4 text-blue-600 shrink-0" />
              <span className="text-xs font-semibold text-slate-900">Import Saved Text</span>
            </div>
            {entries.length > 0 && (
              <div className="flex items-center gap-1 p-0.5 bg-slate-100 rounded text-[11px]">
                <button
                  type="button"
                  onClick={() => setImportMode('append')}
                  className={`px-2 py-0.5 rounded font-medium transition-colors ${
                    importMode === 'append'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Append
                </button>
                <button
                  type="button"
                  onClick={() => setImportMode('replace')}
                  className={`px-2 py-0.5 rounded font-medium transition-colors ${
                    importMode === 'replace'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Replace
                </button>
              </div>
            )}
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            onChange={handleFileChange}
            className="hidden"
          />

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-md border border-dashed border-blue-300 bg-blue-50/50 hover:bg-blue-50 text-xs font-semibold text-blue-700 transition-colors"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Choose JSON File to Import...</span>
          </button>

          <div className="space-y-1.5">
            <label className="block text-[11px] font-medium text-slate-600">
              Or paste exported JSON directly:
            </label>
            <textarea
              rows={4}
              value={jsonDraft}
              onChange={(e) => {
                setJsonDraft(e.target.value);
                if (errorMsg) setErrorMsg(null);
              }}
              placeholder='Paste JSON array or {"entries": [...]} here...'
              className="w-full px-2.5 py-2 text-[11px] font-mono border border-slate-300 rounded-md bg-slate-50/60 text-slate-900 focus:outline-none focus:border-blue-500 resize-y"
            />
            <div className="flex justify-end">
              <button
                type="button"
                disabled={!jsonDraft.trim()}
                onClick={() => runImportFromString(jsonDraft)}
                className="px-3 py-1.5 rounded-md text-xs font-semibold bg-slate-800 hover:bg-slate-900 text-white disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                Import Pasted JSON
              </button>
            </div>
          </div>
        </div>

        {errorMsg && (
          <div className="flex items-start gap-2 p-2.5 rounded-md bg-red-50 border border-red-200 text-xs text-red-800">
            <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}

        {successMsg && (
          <div className="flex items-center gap-2 p-2.5 rounded-md bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 font-medium">
            <Check className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{successMsg}</span>
          </div>
        )}

        <div className="flex justify-end pt-1 border-t border-slate-100">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md"
          >
            Done
          </button>
        </div>
      </div>
    </ModalShell>
  );
};

interface RowDragState {
  fromIdx: number;
  entryId: string;
  pointerX: number;
  pointerY: number;
  rowOffsetX: number;
  rowOffsetY: number;
  rowWidth: number;
  dropGapIdx: number;
}

export const SavedTextListModal: React.FC<{
  entries: SavedTextEntry[];
  onChangeEntries: (entries: SavedTextEntry[]) => void;
  onOpenAdjustSnap?: () => void;
  onClose: () => void;
}> = ({ entries, onChangeEntries, onOpenAdjustSnap, onClose }) => {
  const [addressForm, setAddressForm] = useState<{
    editingId: string | null;
    parts: string[];
  } | null>(null);
  const [dateModalState, setDateModalState] = useState<{
    editingId: string | null;
    config: SavedTextDateConfig;
    format: SavedTextDateFormat;
  } | null>(null);
  const [importExportOpen, setImportExportOpen] = useState(false);

  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const textInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const pendingFocusIdRef = useRef<string | null>(null);
  const pendingScrollBottomRef = useRef<boolean>(false);

  const [dragState, setDragState] = useState<RowDragState | null>(null);
  const dragStateRef = useRef<RowDragState | null>(null);
  dragStateRef.current = dragState;
  const entriesRef = useRef<SavedTextEntry[]>(entries);
  entriesRef.current = entries;
  const onChangeEntriesRef = useRef(onChangeEntries);
  onChangeEntriesRef.current = onChangeEntries;

  // Scroll to bottom and focus newly added text input after render
  useEffect(() => {
    if (!pendingScrollBottomRef.current && !pendingFocusIdRef.current) return;
    const shouldScroll = pendingScrollBottomRef.current;
    const focusId = pendingFocusIdRef.current;
    pendingScrollBottomRef.current = false;
    pendingFocusIdRef.current = null;

    const raf = window.requestAnimationFrame(() => {
      if (shouldScroll && listScrollRef.current) {
        listScrollRef.current.scrollTop = listScrollRef.current.scrollHeight;
      }
      if (focusId) {
        const input = textInputRefs.current[focusId];
        if (input) {
          input.focus();
          input.scrollIntoView({ block: 'nearest' });
        }
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [entries]);

  useEffect(() => {
    if (!addressForm) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setAddressForm(null);
      }
    };
    window.addEventListener('keydown', handleEsc, { capture: true });
    return () => window.removeEventListener('keydown', handleEsc, { capture: true });
  }, [Boolean(addressForm)]);

  const moveEntry = useCallback(
    (fromIdx: number, toIdx: number) => {
      const list = entriesRef.current;
      if (toIdx < 0 || toIdx >= list.length || fromIdx === toIdx) return;
      const next = [...list];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      onChangeEntriesRef.current(next);
    },
    []
  );

  // Pointer-based drag reordering attached strictly to the dedicated drag handle
  useEffect(() => {
    if (!dragState) return;

    let rafId = 0;

    const computeDropGap = (clientY: number): number => {
      const list = entriesRef.current;
      for (let i = 0; i < list.length; i++) {
        const el = rowRefs.current[list[i].id];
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
      if (!ds || !container) return;
      const cRect = container.getBoundingClientRect();
      const edgeZone = 38;
      let delta = 0;
      if (ds.pointerY < cRect.top + edgeZone) {
        delta = -Math.max(3, Math.round(((cRect.top + edgeZone - ds.pointerY) / edgeZone) * 10));
      } else if (ds.pointerY > cRect.bottom - edgeZone) {
        delta = Math.max(3, Math.round(((ds.pointerY - (cRect.bottom - edgeZone)) / edgeZone) * 10));
      }
      if (delta !== 0) {
        container.scrollTop += delta;
        const nextGap = computeDropGap(ds.pointerY);
        setDragState((prev) => (prev ? { ...prev, dropGapIdx: nextGap } : null));
      }
      rafId = window.requestAnimationFrame(tickAutoScroll);
    };

    rafId = window.requestAnimationFrame(tickAutoScroll);

    const handlePointerMove = (e: PointerEvent) => {
      const nextGap = computeDropGap(e.clientY);
      setDragState((prev) =>
        prev
          ? {
              ...prev,
              pointerX: e.clientX,
              pointerY: e.clientY,
              dropGapIdx: nextGap,
            }
          : null
      );
    };

    const handlePointerUp = () => {
      const ds = dragStateRef.current;
      setDragState(null);
      if (!ds) return;
      const targetIdx = ds.dropGapIdx > ds.fromIdx ? ds.dropGapIdx - 1 : ds.dropGapIdx;
      if (targetIdx !== ds.fromIdx) {
        moveEntry(ds.fromIdx, targetIdx);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setDragState(null);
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
  }, [Boolean(dragState), moveEntry]);

  const startRowDrag = (e: React.PointerEvent<HTMLElement>, idx: number, entryId: string) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const rowEl = rowRefs.current[entryId];
    const rect = rowEl?.getBoundingClientRect();
    setDragState({
      fromIdx: idx,
      entryId,
      pointerX: e.clientX,
      pointerY: e.clientY,
      rowOffsetX: rect ? e.clientX - rect.left : 20,
      rowOffsetY: rect ? e.clientY - rect.top : 20,
      rowWidth: rect ? rect.width : 560,
      dropGapIdx: idx,
    });
  };

  const updateEntry = (id: string, patch: Partial<SavedTextEntry>) => {
    const isContentEdit =
      patch.text !== undefined ||
      patch.dateFormat !== undefined ||
      patch.dateConfig !== undefined ||
      patch.addressParts !== undefined ||
      patch.kind !== undefined;
    onChangeEntries(
      entries.map((e) => {
        if (e.id !== id) return e;
        const next: SavedTextEntry = { ...e, ...patch };
        if (isContentEdit && next.isDefaultPreset) {
          delete next.isDefaultPreset;
        }
        return next;
      })
    );
  };

  const deleteEntry = (id: string) => {
    onChangeEntries(entries.filter((e) => e.id !== id));
  };

  const addTextEntry = () => {
    const newId = `saved-text-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const newEntry: SavedTextEntry = {
      id: newId,
      kind: 'text',
      text: '',
      visible: true,
      allowSplitting: true,
    };
    pendingFocusIdRef.current = newId;
    pendingScrollBottomRef.current = true;
    onChangeEntries([...entries, newEntry]);
  };

  const openAddDateModal = () => {
    setDateModalState({
      editingId: null,
      config: { mode: 'today' },
      format: 'MM/DD/YYYY',
    });
  };

  const openEditDateModal = (entry: SavedTextEntry) => {
    setDateModalState({
      editingId: entry.id,
      config: getEffectiveDateConfig(entry),
      format: entry.dateFormat || 'MM/DD/YYYY',
    });
  };

  const handleSaveDateModal = (config: SavedTextDateConfig, format: SavedTextDateFormat) => {
    if (!dateModalState) return;
    if (dateModalState.editingId) {
      updateEntry(dateModalState.editingId, {
        kind: 'date',
        dateConfig: config,
        dateFormat: format,
      });
    } else {
      const newEntry: SavedTextEntry = {
        id: `saved-date-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        kind: 'date',
        text: '',
        dateFormat: format,
        dateConfig: config,
        visible: true,
        allowSplitting: true,
      };
      pendingScrollBottomRef.current = true;
      onChangeEntries([...entries, newEntry]);
    }
    setDateModalState(null);
  };

  const openAddAddressForm = () => {
    setAddressForm({
      editingId: null,
      parts: ['', '', '', '', '', ''],
    });
  };

  const openEditAddressForm = (entry: SavedTextEntry) => {
    setAddressForm({
      editingId: entry.id,
      parts: Array.from({ length: 6 }, (_, i) => entry.addressParts?.[i] || ''),
    });
  };

  const handleSaveAddressForm = () => {
    if (!addressForm) return;
    const normalizedParts = Array.from({ length: 6 }, (_, i) => addressForm.parts[i] || '');
    const hasAnyContent = normalizedParts.some((p) => p.trim().length > 0);
    if (!hasAnyContent) return;

    if (addressForm.editingId) {
      updateEntry(addressForm.editingId, {
        kind: 'address',
        addressParts: normalizedParts,
      });
    } else {
      const newEntry: SavedTextEntry = {
        id: `saved-address-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        kind: 'address',
        text: '',
        addressParts: normalizedParts,
        visible: true,
        allowSplitting: true,
      };
      pendingScrollBottomRef.current = true;
      onChangeEntries([...entries, newEntry]);
    }
    setAddressForm(null);
  };

  const handleImportEntries = (imported: SavedTextEntry[], mode: 'append' | 'replace') => {
    if (mode === 'replace') {
      onChangeEntries(imported);
      return;
    }
    const existingIds = new Set(entries.map((e) => e.id));
    const deduped = imported.map((item, idx) => {
      if (!existingIds.has(item.id)) {
        existingIds.add(item.id);
        return item;
      }
      const nextId = `${item.id}-${Date.now()}-${idx}`;
      existingIds.add(nextId);
      return { ...item, id: nextId };
    });
    pendingScrollBottomRef.current = true;
    onChangeEntries([...entries, ...deduped]);
  };

  const ADDRESS_UNIT_LABELS = [
    'Address Unit 1',
    'Address Unit 2',
    "Address Unit 3 — e.g. City, don't forget the comma",
    'Address Unit 4 — State',
    'Address Unit 5 — ZIP / Postal',
    'Address Unit 6',
  ];

  const ADDRESS_FIELD_PLACEHOLDERS = [
    'e.g. Street / Number',
    'e.g. Suite / Bldg / Apt',
    "e.g. City, don't forget the comma",
    'State',
    'ZIP / Postal',
    'Optional component',
  ];

  const draggedEntry = dragState ? entries[dragState.fromIdx] : null;
  const showDropLineAt = (gapIdx: number) =>
    Boolean(
      dragState &&
        dragState.dropGapIdx === gapIdx &&
        gapIdx !== dragState.fromIdx &&
        gapIdx !== dragState.fromIdx + 1
    );

  const renderDropIndicator = () => (
    <div className="relative h-1 my-0.5 flex items-center pointer-events-none">
      <span className="w-2.5 h-2.5 rounded-full bg-blue-600 border-2 border-white shadow shrink-0 -ml-1" />
      <div className="flex-1 h-[3px] bg-blue-600 rounded-full shadow-[0_0_6px_rgba(37,99,235,0.55)]" />
      <span className="w-2.5 h-2.5 rounded-full bg-blue-600 border-2 border-white shadow shrink-0 -mr-1" />
    </div>
  );

  return (
    <ModalShell title="Edit Typewriter Saved Text List" onClose={onClose} maxWidth="max-w-2xl">
      {addressForm ? (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-semibold text-slate-900">
              {addressForm.editingId ? 'Edit Address Fields' : 'Add Structured Address'}
            </h4>
            <button
              type="button"
              onClick={() => setAddressForm(null)}
              className="text-xs font-medium text-slate-500 hover:text-slate-800"
            >
              Back to list
            </button>
          </div>

          <div className="px-3 py-2 rounded-md bg-amber-50 border border-amber-200 text-[11px] text-amber-900 leading-relaxed">
            Don&apos;t forget to add commas or periods as needed. All periods are preserved in split text. Commas at the beginning and end of a unit will be deleted.
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {addressForm.parts.map((val, idx) => (
              <label key={idx} className="space-y-1 block">
                <span className="text-[10px] font-semibold tracking-wide text-slate-600">
                  {ADDRESS_UNIT_LABELS[idx]}
                </span>
                <input
                  type="text"
                  value={val}
                  onChange={(e) => {
                    const nextParts = [...addressForm.parts];
                    nextParts[idx] = e.target.value;
                    setAddressForm({ ...addressForm, parts: nextParts });
                  }}
                  placeholder={ADDRESS_FIELD_PLACEHOLDERS[idx]}
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white text-slate-900 focus:outline-none focus:border-blue-500"
                />
              </label>
            ))}
          </div>

          {(() => {
            const nonEmpty = addressForm.parts.map((p) => p.trim()).filter(Boolean);
            return (
              <div className="p-2.5 rounded-md bg-slate-50 border border-slate-200 space-y-1.5 text-[11px]">
                <div>
                  <span className="font-semibold text-slate-600">Full Insertion Preview: </span>
                  <span className="text-slate-900 font-medium">
                    {nonEmpty.length > 0 ? nonEmpty.join(' ') : '(empty)'}
                  </span>
                </div>
                {nonEmpty.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-semibold text-slate-600">Split Units:</span>
                    {nonEmpty.map((raw, i) => (
                      <span
                        key={i}
                        className="px-1.5 py-0.5 rounded bg-white border border-slate-300 text-slate-800 font-mono text-[10px]"
                      >
                        {stripEdgeCommas(raw) || raw}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })()}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setAddressForm(null)}
              className="px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 border border-slate-300 rounded-md hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!addressForm.parts.some((p) => p.trim().length > 0)}
              onClick={handleSaveAddressForm}
              className="px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-40 rounded-md"
            >
              {addressForm.editingId ? 'Save Address' : 'Add Address'}
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex items-start justify-between gap-3">
            <p
              data-search-target={entries.length === 0 ? 'saved-text-allow-split' : undefined}
              className="text-[11px] text-slate-600"
            >
              Sort, show/hide, edit, or delete saved text snippets, Today&rsquo;s Date, auto-updating dates, static dates, and structured addresses. Enable{' '}
              <span className="font-semibold text-slate-800">Allow splitting</span> to hover and paste individual units or chunks.
            </p>
            {onOpenAdjustSnap && (
              <button
                type="button"
                onClick={onOpenAdjustSnap}
                className="shrink-0 inline-flex items-center gap-1 text-[11px] font-medium text-blue-600 hover:text-blue-800 hover:underline transition-colors"
              >
                <SlidersHorizontal className="w-3 h-3" />
                <span>Adjust Snap Offsets</span>
              </button>
            )}
          </div>

          <div
            ref={listScrollRef}
            className="max-h-96 overflow-y-auto border border-slate-200 rounded-md p-2 space-y-1.5 bg-slate-50/40"
          >
            {entries.length === 0 ? (
              <div className="py-10 px-4 text-center">
                <p className="text-sm font-semibold text-blue-600 leading-relaxed">
                  Add text, an auto-updating &ldquo;Today&rsquo;s Date,&rdquo; or an address using the buttons below.
                </p>
              </div>
            ) : (
              <>
                {showDropLineAt(0) && renderDropIndicator()}
                {entries.map((entry, idx) => {
                  const previewVal = resolveSavedTextEntryValue(entry);
                  const isBeingDragged = dragState?.fromIdx === idx;
                  const dateBadge = entry.kind === 'date' ? getSavedTextDateBadge(entry) : null;
                  const resolvedEntryDate =
                    entry.kind === 'date' ? resolveSavedTextDateObject(entry.dateConfig) : null;

                  return (
                    <React.Fragment key={entry.id}>
                      <div
                        ref={(el) => {
                          rowRefs.current[entry.id] = el;
                        }}
                        className={`p-2.5 space-y-2 rounded-md border transition-colors ${
                          isBeingDragged
                            ? 'bg-blue-50/50 border-dashed border-blue-400 opacity-40'
                            : entry.visible
                            ? 'bg-white border-slate-200 shadow-2xs'
                            : 'bg-slate-50 border-slate-200 opacity-75'
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onPointerDown={(e) => startRowDrag(e, idx, entry.id)}
                            title="Drag handle to reorder row"
                            aria-label="Drag to reorder"
                            className="cursor-grab active:cursor-grabbing text-slate-400 hover:text-slate-700 hover:bg-slate-100 px-1.5 py-2 -my-1 -ml-1 rounded-md shrink-0 touch-none select-none transition-colors"
                          >
                            <GripVertical className="w-4 h-4" />
                          </button>

                          {entry.kind === 'date' && dateBadge ? (
                            <span
                              className={`px-1.5 py-0.5 rounded border text-[10px] font-bold uppercase tracking-wide shrink-0 ${
                                dateBadge === 'TODAY’S DATE'
                                  ? 'bg-blue-50 border-blue-200 text-blue-700'
                                  : dateBadge === 'AUTO DATE'
                                  ? 'bg-violet-50 border-violet-200 text-violet-700'
                                  : 'bg-amber-50 border-amber-200 text-amber-800'
                              }`}
                            >
                              {dateBadge}
                            </span>
                          ) : (
                            <span className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-[10px] font-semibold uppercase tracking-wide text-slate-600 shrink-0">
                              {entry.kind === 'address' ? 'Address' : 'Text'}
                            </span>
                          )}

                          {entry.kind === 'date' ? (
                            <div className="flex items-center gap-1.5 flex-1 min-w-0">
                              <select
                                value={entry.dateFormat || 'MM/DD/YYYY'}
                                onChange={(e) =>
                                  updateEntry(entry.id, {
                                    dateFormat: e.target.value as SavedTextDateFormat,
                                  })
                                }
                                className="px-2 py-1 text-xs border border-slate-300 rounded bg-white text-slate-900 focus:outline-none focus:border-blue-500 min-w-0 max-w-[175px]"
                              >
                                {SAVED_TEXT_DATE_FORMAT_OPTIONS.map((opt) => (
                                  <option key={opt.value} value={opt.value}>
                                    {opt.label} ({formatSavedTextDate(opt.value, resolvedEntryDate || undefined)})
                                  </option>
                                ))}
                              </select>
                              <span
                                title={getSavedTextDateRuleSummary(entry.dateConfig)}
                                className="text-xs font-mono text-blue-700 bg-blue-50 border border-blue-200 px-2 py-0.5 rounded truncate"
                              >
                                {previewVal}
                              </span>
                              <button
                                type="button"
                                onClick={() => openEditDateModal(entry)}
                                title={`Configure date rule (${getSavedTextDateRuleSummary(entry.dateConfig)})`}
                                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-blue-50 hover:text-blue-700 border border-slate-200 hover:border-blue-200 rounded shrink-0 transition-colors"
                              >
                                <Calendar className="w-3 h-3" />
                                <span>Rule</span>
                              </button>
                            </div>
                          ) : entry.kind === 'address' ? (
                            <div className="flex items-center gap-2 flex-1 min-w-0">
                              <div className="flex-1 min-w-0 px-2.5 py-1 text-xs border border-slate-200 rounded bg-slate-50 text-slate-800 truncate">
                                {previewVal || '(Empty address)'}
                              </div>
                              <button
                                type="button"
                                onClick={() => openEditAddressForm(entry)}
                                className="px-2 py-1 text-[11px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded shrink-0"
                              >
                                Edit Fields
                              </button>
                            </div>
                          ) : (
                            <input
                              ref={(el) => {
                                textInputRefs.current[entry.id] = el;
                              }}
                              type="text"
                              value={entry.text}
                              onChange={(e) => updateEntry(entry.id, { text: e.target.value })}
                              placeholder="Type saved text..."
                              className="flex-1 min-w-0 px-2.5 py-1 text-xs border border-slate-300 rounded bg-white text-slate-900 focus:outline-none focus:border-blue-500 select-text"
                            />
                          )}

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              disabled={idx === 0}
                              onClick={() => moveEntry(idx, idx - 1)}
                              title="Move up"
                              className="p-1 rounded border border-slate-200 text-slate-600 hover:bg-slate-100 disabled:opacity-30"
                            >
                              <ChevronUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={idx === entries.length - 1}
                              onClick={() => moveEntry(idx, idx + 1)}
                              title="Move down"
                              className="p-1 rounded border border-slate-200 text-slate-600 hover:bg-slate-100 disabled:opacity-30"
                            >
                              <ChevronDown className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => deleteEntry(entry.id)}
                              title="Delete entry"
                              className="p-1 rounded border border-slate-200 text-red-600 hover:bg-red-50"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        <div className="flex items-center justify-between pl-8 text-[11px]">
                          <div className="flex items-center gap-4">
                            <label className="flex items-center gap-1.5 cursor-pointer select-none text-slate-700">
                              <input
                                type="checkbox"
                                checked={entry.visible}
                                onChange={(e) => updateEntry(entry.id, { visible: e.target.checked })}
                                className="accent-blue-600 rounded"
                              />
                              <span>Visible in list</span>
                            </label>

                            <label
                              data-search-target={idx === 0 ? 'saved-text-allow-split' : undefined}
                              className="flex items-center gap-1.5 cursor-pointer select-none text-slate-700"
                            >
                              <input
                                type="checkbox"
                                checked={entry.allowSplitting}
                                onChange={(e) =>
                                  updateEntry(entry.id, { allowSplitting: e.target.checked })
                                }
                                className="accent-blue-600 rounded"
                              />
                              <span>
                                {entry.kind === 'address'
                                  ? 'Allow splitting (per address unit)'
                                  : 'Allow splitting'}
                              </span>
                            </label>
                          </div>

                          {entry.kind === 'date' && (
                            <span className="text-[10px] text-slate-500 truncate max-w-[200px]">
                              {getSavedTextDateRuleSummary(entry.dateConfig)}
                            </span>
                          )}
                        </div>
                      </div>
                      {showDropLineAt(idx + 1) && renderDropIndicator()}
                    </React.Fragment>
                  );
                })}
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={addTextEntry}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Text</span>
              </button>
              <button
                type="button"
                data-search-target="saved-text-date-rules"
                onClick={openAddDateModal}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md"
              >
                <Calendar className="w-3.5 h-3.5" />
                <span>Add Date</span>
              </button>
              <button
                type="button"
                onClick={openAddAddressForm}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Address</span>
              </button>
              <button
                type="button"
                data-search-target="saved-text-export-import"
                onClick={() => setImportExportOpen(true)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:text-slate-950 border border-slate-300 rounded-md hover:bg-slate-50"
              >
                <ArrowUpDown className="w-3.5 h-3.5" />
                <span>Import / Export</span>
              </button>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md"
            >
              Done
            </button>
          </div>
        </div>
      )}

      {/* Floating Drag Ghost Preview */}
      {dragState && draggedEntry && (
        <OverlayPortal id="saved-text-row-drag-ghost">
          {({ zIndex }) => (
            <div
              style={{
                zIndex: Math.max(zIndex, OVERLAY_TIER_Z.TOAST),
                left: dragState.pointerX - dragState.rowOffsetX,
                top: dragState.pointerY - dragState.rowOffsetY,
                width: dragState.rowWidth,
              }}
              className="fixed pointer-events-none px-3 py-2.5 rounded-md bg-white border-2 border-blue-500 shadow-2xl opacity-[0.65] flex items-center gap-2.5 select-none"
            >
              <GripVertical className="w-4 h-4 text-blue-600 shrink-0" />
              <span className="px-1.5 py-0.5 rounded bg-blue-50 border border-blue-200 text-[10px] font-bold uppercase tracking-wide text-blue-700 shrink-0">
                {draggedEntry.kind === 'date'
                  ? getSavedTextDateBadge(draggedEntry)
                  : draggedEntry.kind === 'address'
                  ? 'Address'
                  : 'Text'}
              </span>
              <span className="text-xs font-medium text-slate-900 truncate">
                {resolveSavedTextEntryValue(draggedEntry) || '(empty text)'}
              </span>
            </div>
          )}
        </OverlayPortal>
      )}

      {/* Date Configuration Modal */}
      {dateModalState && (
        <DateConfigModal
          initialConfig={dateModalState.config}
          initialFormat={dateModalState.format}
          isEditing={Boolean(dateModalState.editingId)}
          onSave={handleSaveDateModal}
          onClose={() => setDateModalState(null)}
        />
      )}

      {/* Import / Export Modal */}
      {importExportOpen && (
        <ImportExportSavedTextModal
          entries={entries}
          onImportEntries={handleImportEntries}
          onClose={() => setImportExportOpen(false)}
        />
      )}
    </ModalShell>
  );
};

// =========================================================================
// 9. FLOATING DRAGGABLE TYPEWRITER SAVED TEXT WIDGET
// =========================================================================
export interface SelectedSavedTextSelection {
  entryId: string;
  mode: 'full' | 'chunk';
  text: string;
  startIdx?: number;
  endIdx?: number;
  isMulti?: boolean;
}

interface WidgetSelectableUnit {
  uid: string;
  order: number;
  entryId: string;
  entryKind: SavedTextEntry['kind'];
  rawText: string;
  partialText: string;
  addressTotalUnits?: number;
  tokenIdx?: number;
  joinedToPrev?: boolean;
}

export const SavedTextFloatingWidget: React.FC<{
  entries: SavedTextEntry[];
  position: { left: number; top: number };
  isDetached: boolean;
  isPinned: boolean;
  activeSelection: SelectedSavedTextSelection | null;
  pendingText: string | null;
  resetSelectionNonce?: number;
  onSelectSavedText: (selection: SelectedSavedTextSelection) => void;
  onClearSavedText?: () => void;
  onDragMove: (x: number, y: number) => void;
  onDockBack: () => void;
  onTogglePin: () => void;
  onOpenEditModal: () => void;
  onOpenSignatureDropdown: () => void;
  onOpenStampDropdown: () => void;
  onClose: () => void;
}> = ({
  entries,
  position,
  isDetached,
  isPinned,
  activeSelection,
  pendingText,
  resetSelectionNonce = 0,
  onSelectSavedText,
  onClearSavedText,
  onDragMove,
  onDockBack,
  onTogglePin,
  onOpenEditModal,
  onOpenSignatureDropdown,
  onOpenStampDropdown,
  onClose,
}) => {
  const widgetRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const [hoverFullEntryId, setHoverFullEntryId] = useState<string | null>(null);
  const [hoverToken, setHoverToken] = useState<{ entryId: string; tokenIdx: number } | null>(null);
  const [hoverAddressUnit, setHoverAddressUnit] = useState<{ entryId: string; unitIdx: number } | null>(
    null
  );
  const [hoverOrder, setHoverOrder] = useState<number | null>(null);
  const [shiftPressed, setShiftPressed] = useState(false);
  const [ctrlPressed, setCtrlPressed] = useState(false);
  const [multiSelectedList, setMultiSelectedList] = useState<string[]>([]);
  const [multiAnchorOrder, setMultiAnchorOrder] = useState<number | null>(null);
  const [isCollapsedToBar, setIsCollapsedToBar] = useState(false);

  const multiSelectedSet = useMemo(() => new Set(multiSelectedList), [multiSelectedList]);
  const visibleEntries = useMemo(
    () => entries.filter((e) => e.visible && resolveSavedTextEntryValue(e).trim().length > 0),
    [entries]
  );

  const isArmedForPlacement = Boolean(pendingText && pendingText.length > 0);
  const effectiveCollapsed = isCollapsedToBar && isArmedForPlacement;

  // Clear local selection state cleanly upon Typewriter consumption or external reset
  const prevPendingTextRef = useRef<string | null>(pendingText);
  useEffect(() => {
    if (prevPendingTextRef.current && !pendingText) {
      setMultiSelectedList([]);
      setMultiAnchorOrder(null);
      setIsCollapsedToBar(false);
    }
    prevPendingTextRef.current = pendingText;
  }, [pendingText]);

  useEffect(() => {
    if (!isArmedForPlacement) {
      setIsCollapsedToBar(false);
    }
  }, [isArmedForPlacement]);

  useEffect(() => {
    if (resetSelectionNonce > 0) {
      setMultiSelectedList([]);
      setMultiAnchorOrder(null);
      setIsCollapsedToBar(false);
    }
  }, [resetSelectionNonce]);

  const isClickThroughArmed = isArmedForPlacement && !ctrlPressed && !shiftPressed;

  // Clear hover indicators whenever content transitions into click-through mode
  useEffect(() => {
    if (isClickThroughArmed) {
      setHoverOrder(null);
      setHoverFullEntryId(null);
      setHoverToken(null);
      setHoverAddressUnit(null);
    }
  }, [isClickThroughArmed]);

  // Track Ctrl/Shift modifier keys with capture so releasing keys restores click-through reliably
  useEffect(() => {
    const syncMods = (e: KeyboardEvent) => {
      setShiftPressed(e.shiftKey);
      setCtrlPressed(e.ctrlKey || e.metaKey);
    };
    const clearMods = () => {
      setShiftPressed(false);
      setCtrlPressed(false);
    };
    window.addEventListener('keydown', syncMods, { capture: true });
    window.addEventListener('keyup', syncMods, { capture: true });
    window.addEventListener('blur', clearMods);
    return () => {
      window.removeEventListener('keydown', syncMods, { capture: true });
      window.removeEventListener('keyup', syncMods, { capture: true });
      window.removeEventListener('blur', clearMods);
    };
  }, []);

  // Build flat sequential selectable unit map across all visible entries
  const { allUnits, unitsByEntryId, unitByUid } = useMemo(() => {
    const units: WidgetSelectableUnit[] = [];
    const byEntry = new Map<string, WidgetSelectableUnit[]>();
    const byUid = new Map<string, WidgetSelectableUnit>();
    let orderCounter = 0;

    visibleEntries.forEach((entry) => {
      const resolved = resolveSavedTextEntryValue(entry);
      const entryUnits: WidgetSelectableUnit[] = [];

      if (!entry.allowSplitting) {
        const u: WidgetSelectableUnit = {
          uid: `${entry.id}::full`,
          order: orderCounter++,
          entryId: entry.id,
          entryKind: entry.kind,
          rawText: resolved,
          partialText: resolved,
        };
        units.push(u);
        entryUnits.push(u);
        byUid.set(u.uid, u);
      } else if (entry.kind === 'address') {
        const addrUnits = getAddressUnits(entry);
        addrUnits.forEach((au) => {
          const u: WidgetSelectableUnit = {
            uid: `${entry.id}::addr::${au.index}`,
            order: orderCounter++,
            entryId: entry.id,
            entryKind: 'address',
            rawText: au.raw,
            partialText: au.partial,
            addressTotalUnits: addrUnits.length,
          };
          units.push(u);
          entryUnits.push(u);
          byUid.set(u.uid, u);
        });
      } else {
        const tokens = splitSavedTextTokens(resolved);
        let sawNonSpaceSepSincePrev = false;
        let hasPrevTokenUnit = false;
        tokens.forEach((tok, tIdx) => {
          if (/^\s+$/.test(tok.value)) {
            sawNonSpaceSepSincePrev = false;
            return;
          }
          if (tok.kind === 'sep') {
            sawNonSpaceSepSincePrev = true;
            return;
          }
          const u: WidgetSelectableUnit = {
            uid: `${entry.id}::tok::${tIdx}`,
            order: orderCounter++,
            entryId: entry.id,
            entryKind: entry.kind,
            rawText: tok.value,
            partialText: tok.value,
            tokenIdx: tIdx,
            joinedToPrev: hasPrevTokenUnit && sawNonSpaceSepSincePrev,
          };
          units.push(u);
          entryUnits.push(u);
          byUid.set(u.uid, u);
          hasPrevTokenUnit = true;
          sawNonSpaceSepSincePrev = false;
        });
      }

      byEntry.set(entry.id, entryUnits);
    });

    return { allUnits: units, unitsByEntryId: byEntry, unitByUid: byUid };
  }, [visibleEntries]);

  // Keep selected UIDs pruned if entries are edited/deleted
  useEffect(() => {
    setMultiSelectedList((prev) => {
      if (prev.length === 0) return prev;
      const next = prev.filter((uid) => unitByUid.has(uid));
      return next.length === prev.length ? prev : next;
    });
  }, [unitByUid]);

  // Shift-hover live range preview
  const shiftPreviewRange = useMemo<[number, number] | null>(() => {
    if (!shiftPressed || multiAnchorOrder === null || hoverOrder === null) return null;
    return [Math.min(multiAnchorOrder, hoverOrder), Math.max(multiAnchorOrder, hoverOrder)];
  }, [shiftPressed, multiAnchorOrder, hoverOrder]);

  // Compute combined insertion string preserving array order (Ctrl multi-row click order, same-row order, or Shift range order)
  const buildCombinedText = useCallback(
    (uidList: string[]): string => {
      if (uidList.length === 0) return '';
      const selected: WidgetSelectableUnit[] = [];
      uidList.forEach((uid) => {
        const u = unitByUid.get(uid);
        if (u) selected.push(u);
      });
      if (selected.length === 0) return '';

      const countByAddressEntry = new Map<string, number>();
      selected.forEach((u) => {
        if (u.entryKind === 'address') {
          countByAddressEntry.set(u.entryId, (countByAddressEntry.get(u.entryId) || 0) + 1);
        }
      });

      const entryTokensCache = new Map<string, ReturnType<typeof splitSavedTextTokens>>();
      const parts: string[] = [];

      for (let i = 0; i < selected.length; i++) {
        const u = selected[i];
        const prev = i > 0 ? selected[i - 1] : null;

        if (u.entryKind === 'address') {
          const isFullAddr =
            u.addressTotalUnits !== undefined &&
            (countByAddressEntry.get(u.entryId) || 0) === u.addressTotalUnits;
          const textPart = isFullAddr ? u.rawText : u.partialText;
          if (!textPart) continue;
          if (parts.length > 0) parts.push(' ');
          parts.push(textPart);
          continue;
        }

        if (
          prev &&
          prev.entryId === u.entryId &&
          prev.entryKind !== 'address' &&
          prev.tokenIdx !== undefined &&
          u.tokenIdx !== undefined &&
          u.order === prev.order + 1 &&
          u.joinedToPrev
        ) {
          let tokens = entryTokensCache.get(u.entryId);
          if (!tokens) {
            const entryObj = visibleEntries.find((e) => e.id === u.entryId);
            tokens = entryObj ? splitSavedTextTokens(resolveSavedTextEntryValue(entryObj)) : [];
            entryTokensCache.set(u.entryId, tokens);
          }
          const between = tokens
            .slice(prev.tokenIdx + 1, u.tokenIdx)
            .map((t) => t.value)
            .join('');
          parts.push(between + u.partialText);
        } else {
          if (parts.length > 0) parts.push(' ');
          parts.push(u.partialText);
        }
      }

      return parts.join('').trim();
    },
    [unitByUid, visibleEntries]
  );

  const applyMultiClick = (
    entryId: string,
    targetOrders: number[],
    targetUids: string[],
    isCtrl: boolean,
    isShift: boolean
  ) => {
    if (targetUids.length === 0) return;
    const minOrder = Math.min(...targetOrders);
    const maxOrder = Math.max(...targetOrders);
    let nextList: string[] = [];

    if (isShift) {
      const anchor = multiAnchorOrder ?? minOrder;
      const rangeStart = Math.min(anchor, minOrder);
      const rangeEnd = Math.max(anchor, maxOrder);
      const rangeUids = allUnits
        .filter((u) => u.order >= rangeStart && u.order <= rangeEnd)
        .map((u) => u.uid);

      if (isCtrl) {
        const seen = new Set(multiSelectedList);
        nextList = [...multiSelectedList];
        rangeUids.forEach((uid) => {
          if (!seen.has(uid)) {
            seen.add(uid);
            nextList.push(uid);
          }
        });
      } else {
        nextList = rangeUids;
      }

      if (multiAnchorOrder === null) {
        setMultiAnchorOrder(minOrder);
      }
    } else if (isCtrl) {
      const targetSet = new Set(targetUids);
      const allAlreadySelected = targetUids.every((uid) => multiSelectedSet.has(uid));
      if (allAlreadySelected) {
        nextList = multiSelectedList.filter((uid) => !targetSet.has(uid));
      } else {
        const hasSameRowAlready = multiSelectedList.some(
          (uid) => unitByUid.get(uid)?.entryId === entryId
        );
        const targetSorted = [...targetUids].sort(
          (a, b) => (unitByUid.get(a)?.order ?? 0) - (unitByUid.get(b)?.order ?? 0)
        );
        if (!hasSameRowAlready) {
          // Multi-row Ctrl clicks combine strictly in click order across rows
          nextList = [...multiSelectedList, ...targetSorted];
        } else {
          // Multiple units on the same row follow that row's natural left-to-right unit order
          const mergedSameRow = Array.from(
            new Set([
              ...multiSelectedList.filter((uid) => unitByUid.get(uid)?.entryId === entryId),
              ...targetSorted,
            ])
          ).sort((a, b) => (unitByUid.get(a)?.order ?? 0) - (unitByUid.get(b)?.order ?? 0));

          let insertedSameRow = false;
          nextList = [];
          multiSelectedList.forEach((uid) => {
            if (unitByUid.get(uid)?.entryId === entryId) {
              if (!insertedSameRow) {
                nextList.push(...mergedSameRow);
                insertedSameRow = true;
              }
            } else {
              nextList.push(uid);
            }
          });
        }
      }
      setMultiAnchorOrder(maxOrder);
    }

    setMultiSelectedList(nextList);
    const combined = buildCombinedText(nextList);
    if (combined) {
      onSelectSavedText({
        entryId: nextList.length === 1 ? entryId : '__multi__',
        mode: 'full',
        text: combined,
        isMulti: true,
      });
    } else {
      onClearSavedText?.();
    }
  };

  const {
    touchingEdges: savedTextTouchingEdges,
    flatCorners: savedTextFlatCorners,
    beginDrag: beginSavedTextDrag,
    applyDrag: applySavedTextDrag,
    endDrag: endSavedTextDrag,
    commitCurrentAnchor: commitSavedTextAnchor,
  } = useUiPanelSnap({
    id: 'saved-text-floating-widget',
    enabled: isDetached,
    panelRef: widgetRef,
    isModalWithBackdrop: false,
    persistAnchor: true,
    defaultSize: { width: 328, height: effectiveCollapsed ? 38 : 260 },
    position: isDetached ? { x: position.left, y: position.top } : null,
    onPositionChange: (pos) => {
      onDragMove(pos.x, pos.y);
    },
  });

  const {
    size: savedTextSize,
    handleResizePointerDown: handleSavedTextResizePointerDown,
    resetSize: resetSavedTextSize,
  } = useModalResize({
    id: 'saved-text-floating-widget',
    panelRef: widgetRef,
    open: true,
    disabled: effectiveCollapsed,
    position: { x: position.left, y: position.top },
    setPosition: (nextPos) => onDragMove(nextPos.x, nextPos.y),
    defaultSize: { width: 328, height: 260 },
    initialAutoHeight: true,
    enableBottomDockRule: false,
    minWidth: 260,
    minHeight: 160,
    commitCurrentAnchor: commitSavedTextAnchor,
  });

  const handleHeaderPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button, [data-no-drag="true"]')) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const rect = widgetRef.current?.getBoundingClientRect();
    const origX = rect ? rect.left : position.left;
    const origY = rect ? rect.top : position.top;
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX,
      origY,
    };
    beginSavedTextDrag(origX, origY);
  };

  const handleHeaderPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    const snapped = applySavedTextDrag(
      dragRef.current.origX + dx,
      dragRef.current.origY + dy,
      e.ctrlKey
    );
    onDragMove(snapped.x, snapped.y);
  };

  const handleHeaderPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current) {
      dragRef.current = null;
      endSavedTextDrag();
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
  };

  return (
    <OverlayPortal id="saved-text-floating-widget">
      {({ zIndex, bringToFront }) => (
        <div
          ref={widgetRef}
          data-saved-text-widget="true"
          data-overlay-floating="true"
          onPointerDownCapture={(e) => {
            bringToFront();
            if (e.shiftKey !== shiftPressed) setShiftPressed(e.shiftKey);
            if ((e.ctrlKey || e.metaKey) !== ctrlPressed) setCtrlPressed(e.ctrlKey || e.metaKey);
          }}
          onMouseMove={(e) => {
            if (e.shiftKey !== shiftPressed) setShiftPressed(e.shiftKey);
            if ((e.ctrlKey || e.metaKey) !== ctrlPressed) setCtrlPressed(e.ctrlKey || e.metaKey);
          }}
          onMouseLeave={() => {
            setHoverOrder(null);
            setHoverFullEntryId(null);
            setHoverToken(null);
            setHoverAddressUnit(null);
          }}
          style={{
            top: position.top,
            left: position.left,
            width: savedTextSize.width,
            ...(!effectiveCollapsed && savedTextSize.height !== null
              ? { height: savedTextSize.height }
              : {}),
            maxHeight: Math.max(
              160,
              (typeof window !== 'undefined' ? window.innerHeight : 800) -
                Math.max(0, position.top) -
                BOTTOM_VIEWPORT_MARGIN_PX
            ),
            zIndex,
          }}
          className={`fixed max-w-[calc(100vw-16px)] flex flex-col select-none ${
            isClickThroughArmed ? 'pointer-events-none' : 'pointer-events-auto'
          }`}
        >
      {/* Draggable Title Bar: always 100% opaque and interactive regardless of armed click-through */}
      <div
        onPointerDown={handleHeaderPointerDown}
        onPointerMove={handleHeaderPointerMove}
        onPointerUp={handleHeaderPointerUp}
        onPointerCancel={handleHeaderPointerUp}
        title="Drag anywhere to float above the PDF workspace"
        style={
          isDetached
            ? {
                ...(savedTextFlatCorners.tl ? { borderTopLeftRadius: 0 } : {}),
                ...(savedTextFlatCorners.tr ? { borderTopRightRadius: 0 } : {}),
                ...(effectiveCollapsed && savedTextFlatCorners.bl
                  ? { borderBottomLeftRadius: 0 }
                  : {}),
                ...(effectiveCollapsed && savedTextFlatCorners.br
                  ? { borderBottomRightRadius: 0 }
                  : {}),
              }
            : undefined
        }
        className={`pointer-events-auto opacity-100 flex items-center justify-between px-2.5 py-1.5 bg-slate-100 border border-slate-300 shadow-md cursor-grab active:cursor-grabbing ${
          effectiveCollapsed ? 'rounded-lg' : 'rounded-t-lg'
        }`}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <GripHorizontal className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <span className="text-[11px] font-semibold text-slate-800 truncate">
            {entries.length === 0 ? 'Add Text (Typewriter)' : 'Saved Text (Typewriter)'}
          </span>
          {effectiveCollapsed && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-blue-100 text-blue-700 text-[9px] font-bold uppercase tracking-wide shrink-0">
              Armed
            </span>
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={onTogglePin}
            title={
              isPinned
                ? `Pinned (${isDetached ? 'Float' : 'Docked'} mode) — stays open across clicks`
                : `Unpinned (${isDetached ? 'Float' : 'Docked'} mode) — closes on placement or click outside`
            }
            className={`p-1 rounded border transition-colors ${
              isPinned
                ? 'bg-blue-600 text-white border-blue-600 hover:bg-blue-700'
                : 'bg-white text-slate-500 border-slate-300 hover:text-slate-900 hover:bg-slate-50'
            }`}
          >
            {isPinned ? <Pin className="w-3 h-3" /> : <PinOff className="w-3 h-3" />}
          </button>
          {isDetached && (
            <button
              type="button"
              onClick={onDockBack}
              title="Dock back to Typewriter ribbon button"
              className="px-1.5 py-0.5 text-[10px] font-medium text-slate-600 hover:text-slate-900 bg-white border border-slate-300 rounded hover:bg-slate-50"
            >
              Dock
            </button>
          )}
          <button
            type="button"
            disabled={!isArmedForPlacement}
            onClick={() => {
              if (!isArmedForPlacement) return;
              setIsCollapsedToBar((prev) => !prev);
            }}
            title={
              !isArmedForPlacement
                ? 'Select saved text to arm placement, then click minimize to collapse menu to the top bar'
                : effectiveCollapsed
                ? 'Expand Saved Text menu'
                : 'Collapse menu to top bar while armed for placement'
            }
            aria-label={effectiveCollapsed ? 'Expand Saved Text menu' : 'Collapse Saved Text menu to top bar'}
            aria-pressed={effectiveCollapsed}
            className={`p-0.5 rounded transition-colors ${
              !isArmedForPlacement
                ? 'text-slate-300 cursor-not-allowed'
                : effectiveCollapsed
                ? 'bg-slate-200/90 text-slate-900 hover:bg-slate-300/80'
                : 'text-slate-500 hover:text-slate-900 hover:bg-slate-200/80'
            }`}
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onClose}
            title="Close Saved Text menu"
            className="p-0.5 text-slate-500 hover:text-slate-900 rounded hover:bg-slate-200/80 transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Transparent-Only Helper Hint: readable & non-blocking above the 75% list */}
      {!effectiveCollapsed && isClickThroughArmed && (
        <div className="pointer-events-none bg-slate-800/90 text-white px-2.5 py-1 text-[10px] font-medium leading-tight border-x border-slate-700 text-center">
          Click selection again or press Esc to change • Hold Ctrl/Shift to multi-select
        </div>
      )}

      {/* Content Container: collapses away when eye toggle is active while armed */}
      {!effectiveCollapsed && (
      <div
        style={
          isDetached
            ? {
                ...(savedTextFlatCorners.bl ? { borderBottomLeftRadius: 0 } : {}),
                ...(savedTextFlatCorners.br ? { borderBottomRightRadius: 0 } : {}),
              }
            : undefined
        }
        className={`flex-1 min-h-0 flex flex-col bg-white border-x border-b border-slate-300 rounded-b-lg shadow-2xl overflow-hidden transition-opacity duration-150 ${
          isClickThroughArmed ? 'opacity-75 pointer-events-none' : 'opacity-100 pointer-events-auto'
        }`}
      >
        {/* Saved Entries List */}
        <div
          className={`flex-1 min-h-0 overflow-y-auto divide-y divide-slate-100 ${
            savedTextSize.height !== null ? '' : 'max-h-72'
          }`}
        >
          {visibleEntries.length === 0 ? (
            <div className="px-3 py-4 text-center text-xs space-y-2">
              {entries.length === 0 ? (
                <>
                  <p className="font-semibold text-blue-600 leading-snug">
                    No saved text yet. Add text, Auto-Updating &ldquo;Today&rsquo;s Date&rdquo;, or an address.
                  </p>
                  <button
                    type="button"
                    onClick={onOpenEditModal}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-semibold shadow-sm"
                  >
                    <Plus className="w-3 h-3" />
                    <span>Add Text</span>
                  </button>
                </>
              ) : (
                <p className="text-slate-400">
                  No visible non-empty saved text entries. Click &ldquo;Edit list&rdquo; below to add or enable entries.
                </p>
              )}
            </div>
          ) : (
            visibleEntries.map((entry) => {
              const resolved = resolveSavedTextEntryValue(entry);
              const entryUnits = unitsByEntryId.get(entry.id) || [];
              const addrUnits = entry.kind === 'address' ? getAddressUnits(entry) : [];
              const tokens =
                entry.kind !== 'address' && entry.allowSplitting
                  ? splitSavedTextTokens(resolved)
                  : [];
              const hoverRange =
                entry.kind !== 'address' &&
                entry.allowSplitting &&
                hoverToken?.entryId === entry.id
                  ? resolveHoveredTokenRange(tokens, hoverToken.tokenIdx)
                  : null;

              const allEntryUnitsSelected =
                entryUnits.length > 0 &&
                entryUnits.every((u) => multiSelectedSet.has(u.uid));

              const isEntryActiveFull =
                allEntryUnitsSelected ||
                (multiSelectedList.length === 0 &&
                  Boolean(pendingText) &&
                  activeSelection?.entryId === entry.id &&
                  activeSelection.mode === 'full');
              const isFullHovered = hoverFullEntryId === entry.id;

              const handleFullEntryHoverEnter = () => {
                setHoverFullEntryId(entry.id);
                setHoverToken(null);
                setHoverAddressUnit(null);
                if (entryUnits.length > 0) {
                  setHoverOrder(entryUnits[entryUnits.length - 1].order);
                }
              };

              const handleFullEntryHoverLeave = () => {
                setHoverFullEntryId((prev) => (prev === entry.id ? null : prev));
              };

              const unselectRowIfAlreadyFull = (e: React.MouseEvent): boolean => {
                if (e.ctrlKey || e.metaKey || e.shiftKey) return false;
                if (!isEntryActiveFull) return false;
                setMultiSelectedList([]);
                setMultiAnchorOrder(null);
                onClearSavedText?.();
                return true;
              };

              const handleFullEntryClick = (e: React.MouseEvent) => {
                if (unselectRowIfAlreadyFull(e)) return;
                if (e.ctrlKey || e.metaKey || e.shiftKey) {
                  applyMultiClick(
                    entry.id,
                    entryUnits.map((u) => u.order),
                    entryUnits.map((u) => u.uid),
                    e.ctrlKey || e.metaKey,
                    e.shiftKey
                  );
                  return;
                }
                setMultiSelectedList(entryUnits.map((u) => u.uid));
                setMultiAnchorOrder(entryUnits[0]?.order ?? null);
                onSelectSavedText({
                  entryId: entry.id,
                  mode: 'full',
                  text: resolved,
                });
              };

              return (
                <div
                  key={entry.id}
                  className={`flex items-stretch text-xs transition-colors ${
                    isEntryActiveFull ? 'pointer-events-auto ' : ''
                  }${
                    isEntryActiveFull
                      ? 'bg-blue-600 text-white'
                      : isFullHovered
                      ? 'bg-blue-100 text-blue-950'
                      : 'bg-white text-slate-800'
                  }`}
                >
                  {/* Left selection gutter: hovering highlights full entry light blue; clicking selects full entry */}
                  <button
                    type="button"
                    title="Select entire entry (preserves all commas)"
                    onMouseEnter={handleFullEntryHoverEnter}
                    onMouseLeave={handleFullEntryHoverLeave}
                    onClick={handleFullEntryClick}
                    className={`w-7 shrink-0 border-r flex items-center justify-center transition-colors ${
                      isEntryActiveFull
                        ? 'border-blue-500 bg-blue-700 text-white'
                        : isFullHovered
                        ? 'border-blue-200 bg-blue-200/80 text-blue-900'
                        : 'border-slate-200 bg-slate-50 text-slate-400 hover:bg-blue-200/70 hover:text-blue-800'
                    }`}
                  >
                    <Check
                      className={`w-3 h-3 ${
                        isEntryActiveFull || isFullHovered ? 'opacity-100' : 'opacity-40'
                      }`}
                    />
                  </button>

                  {/* Entry body (whitespace to the right of text mirrors full-row hover/click identically) */}
                  {!entry.allowSplitting ? (
                    (() => {
                      const unit = entryUnits[0];
                      const inShiftPreview =
                        Boolean(unit && shiftPreviewRange) &&
                        unit!.order >= shiftPreviewRange![0] &&
                        unit!.order <= shiftPreviewRange![1];
                      const inMulti = Boolean(unit && multiSelectedSet.has(unit.uid));

                      return (
                        <button
                          type="button"
                          onMouseEnter={handleFullEntryHoverEnter}
                          onMouseLeave={handleFullEntryHoverLeave}
                          onClick={(e) => {
                            if (unselectRowIfAlreadyFull(e)) return;
                            if ((e.ctrlKey || e.metaKey || e.shiftKey) && unit) {
                              applyMultiClick(
                                entry.id,
                                [unit.order],
                                [unit.uid],
                                e.ctrlKey || e.metaKey,
                                e.shiftKey
                              );
                              return;
                            }
                            setMultiSelectedList(unit ? [unit.uid] : []);
                            setMultiAnchorOrder(unit ? unit.order : null);
                            onSelectSavedText({
                              entryId: entry.id,
                              mode: 'full',
                              text: resolved,
                            });
                          }}
                          className={`flex-1 min-w-0 px-2.5 py-2 text-left whitespace-pre-wrap break-words leading-snug transition-colors ${
                            inMulti || isEntryActiveFull ? 'pointer-events-auto ' : ''
                          }${
                            inMulti
                              ? 'bg-blue-600 text-white'
                              : inShiftPreview
                              ? 'bg-blue-200 text-blue-950'
                              : ''
                          }`}
                        >
                          {resolved}
                        </button>
                      );
                    })()
                  ) : entry.kind === 'address' ? (
                    <div
                      onMouseEnter={(e) => {
                        if (e.target === e.currentTarget) handleFullEntryHoverEnter();
                      }}
                      onMouseMove={(e) => {
                        if (e.target === e.currentTarget) {
                          if (hoverFullEntryId !== entry.id) setHoverFullEntryId(entry.id);
                          if (hoverAddressUnit) setHoverAddressUnit(null);
                          if (entryUnits.length > 0) {
                            const lastOrd = entryUnits[entryUnits.length - 1].order;
                            if (hoverOrder !== lastOrd) setHoverOrder(lastOrd);
                          }
                        }
                      }}
                      onMouseLeave={() => {
                        handleFullEntryHoverLeave();
                        setHoverAddressUnit((prev) => (prev?.entryId === entry.id ? null : prev));
                      }}
                      onClick={(e) => {
                        if (e.target !== e.currentTarget) return;
                        handleFullEntryClick(e);
                      }}
                      className="flex-1 min-w-0 px-2.5 py-2 text-left whitespace-pre-wrap break-words leading-snug cursor-pointer"
                    >
                      <span
                        data-inline-content="true"
                        onClick={(e) => {
                          e.stopPropagation();
                          unselectRowIfAlreadyFull(e);
                        }}
                      >
                        {addrUnits.map((au, uIdx) => {
                          const unit = entryUnits[uIdx];
                          const inMulti = Boolean(unit && multiSelectedSet.has(unit.uid));
                          const inShiftPreview =
                            Boolean(unit && shiftPreviewRange) &&
                            unit!.order >= shiftPreviewRange![0] &&
                            unit!.order <= shiftPreviewRange![1];
                          const isUnitHovered =
                            hoverAddressUnit?.entryId === entry.id &&
                            hoverAddressUnit.unitIdx === uIdx;
                          const isActiveSingleUnit =
                            multiSelectedList.length === 0 &&
                            Boolean(pendingText) &&
                            activeSelection?.entryId === entry.id &&
                            activeSelection.mode === 'chunk' &&
                            activeSelection.startIdx === uIdx;

                          return (
                            <React.Fragment key={`${entry.id}-addr-${uIdx}`}>
                              {uIdx > 0 && ' '}
                              <span
                                onMouseEnter={() => {
                                  setHoverFullEntryId(null);
                                  setHoverAddressUnit({ entryId: entry.id, unitIdx: uIdx });
                                  if (unit) setHoverOrder(unit.order);
                                }}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (unselectRowIfAlreadyFull(e)) return;
                                  if (
                                    !e.ctrlKey &&
                                    !e.metaKey &&
                                    !e.shiftKey &&
                                    (inMulti || isActiveSingleUnit)
                                  ) {
                                    setMultiSelectedList([]);
                                    setMultiAnchorOrder(null);
                                    onClearSavedText?.();
                                    return;
                                  }
                                  if ((e.ctrlKey || e.metaKey || e.shiftKey) && unit) {
                                    applyMultiClick(
                                      entry.id,
                                      [unit.order],
                                      [unit.uid],
                                      e.ctrlKey || e.metaKey,
                                      e.shiftKey
                                    );
                                    return;
                                  }
                                  setMultiSelectedList(unit ? [unit.uid] : []);
                                  setMultiAnchorOrder(unit ? unit.order : null);
                                  // Partial insertion strips leading & trailing commas while preserving internal commas & periods
                                  onSelectSavedText({
                                    entryId: entry.id,
                                    mode: 'chunk',
                                    text: au.partial,
                                    startIdx: uIdx,
                                    endIdx: uIdx,
                                  });
                                }}
                                title={
                                  inMulti || isActiveSingleUnit
                                    ? `Click again to unselect "${au.partial}"`
                                    : `Partial unit: "${au.partial}"`
                                }
                                className={`rounded-[2px] px-0.5 -mx-0.5 transition-colors ${
                                  inMulti || isActiveSingleUnit
                                    ? 'pointer-events-auto cursor-pointer bg-blue-600 text-white'
                                    : !isEntryActiveFull &&
                                      !isFullHovered &&
                                      (inShiftPreview || isUnitHovered)
                                    ? 'bg-blue-200 text-blue-950'
                                    : ''
                                }`}
                              >
                                {au.raw}
                              </span>
                            </React.Fragment>
                          );
                        })}
                      </span>
                    </div>
                  ) : (
                    <div
                      onMouseEnter={(e) => {
                        if (e.target === e.currentTarget) handleFullEntryHoverEnter();
                      }}
                      onMouseMove={(e) => {
                        if (e.target === e.currentTarget) {
                          if (hoverFullEntryId !== entry.id) setHoverFullEntryId(entry.id);
                          if (hoverToken) setHoverToken(null);
                          if (entryUnits.length > 0) {
                            const lastOrd = entryUnits[entryUnits.length - 1].order;
                            if (hoverOrder !== lastOrd) setHoverOrder(lastOrd);
                          }
                        }
                      }}
                      onMouseLeave={() => {
                        handleFullEntryHoverLeave();
                        setHoverToken((prev) => (prev?.entryId === entry.id ? null : prev));
                      }}
                      onClick={(e) => {
                        if (e.target !== e.currentTarget) return;
                        handleFullEntryClick(e);
                      }}
                      className="flex-1 min-w-0 px-2.5 py-2 text-left whitespace-pre-wrap break-words leading-snug cursor-pointer"
                    >
                      <span
                        data-inline-content="true"
                        onClick={(e) => {
                          e.stopPropagation();
                          unselectRowIfAlreadyFull(e);
                        }}
                      >
                        {tokens.map((tok, tIdx) => {
                          const tokUnit = entryUnits.find((u) => u.tokenIdx === tIdx);
                          const inHoverRange =
                            hoverRange !== null &&
                            tIdx >= hoverRange.startIdx &&
                            tIdx <= hoverRange.endIdx;
                          const inMulti = Boolean(tokUnit && multiSelectedSet.has(tokUnit.uid));
                          const inShiftPreview =
                            Boolean(tokUnit && shiftPreviewRange) &&
                            tokUnit!.order >= shiftPreviewRange![0] &&
                            tokUnit!.order <= shiftPreviewRange![1];
                          const inActiveChunk =
                            Boolean(pendingText) &&
                            activeSelection?.entryId === entry.id &&
                            activeSelection.mode === 'chunk' &&
                            activeSelection.startIdx !== undefined &&
                            activeSelection.endIdx !== undefined &&
                            tIdx >= activeSelection.startIdx &&
                            tIdx <= activeSelection.endIdx;

                          return (
                            <span
                              key={`${entry.id}-tok-${tIdx}`}
                              onMouseEnter={() => {
                                setHoverFullEntryId(null);
                                setHoverToken({ entryId: entry.id, tokenIdx: tIdx });
                                if (tokUnit) {
                                  setHoverOrder(tokUnit.order);
                                } else {
                                  const resolvedHover = resolveHoveredTokenRange(tokens, tIdx);
                                  if (resolvedHover) {
                                    const matching = entryUnits.find(
                                      (u) =>
                                        u.tokenIdx !== undefined &&
                                        u.tokenIdx >= resolvedHover.startIdx &&
                                        u.tokenIdx <= resolvedHover.endIdx
                                    );
                                    if (matching) setHoverOrder(matching.order);
                                  }
                                }
                              }}
                              onClick={(e) => {
                                e.stopPropagation();
                                if (unselectRowIfAlreadyFull(e)) return;
                                if (
                                  !e.ctrlKey &&
                                  !e.metaKey &&
                                  !e.shiftKey &&
                                  (inMulti || inActiveChunk)
                                ) {
                                  setMultiSelectedList([]);
                                  setMultiAnchorOrder(null);
                                  onClearSavedText?.();
                                  return;
                                }
                                const resolvedChunk = resolveHoveredTokenRange(tokens, tIdx);
                                if (!resolvedChunk) return;

                                const matchingUnits = entryUnits.filter(
                                  (u) =>
                                    u.tokenIdx !== undefined &&
                                    u.tokenIdx >= resolvedChunk.startIdx &&
                                    u.tokenIdx <= resolvedChunk.endIdx
                                );

                                if (e.ctrlKey || e.metaKey || e.shiftKey) {
                                  if (matchingUnits.length > 0) {
                                    applyMultiClick(
                                      entry.id,
                                      matchingUnits.map((u) => u.order),
                                      matchingUnits.map((u) => u.uid),
                                      e.ctrlKey || e.metaKey,
                                      e.shiftKey
                                    );
                                    return;
                                  }
                                }

                                setMultiSelectedList(matchingUnits.map((u) => u.uid));
                                setMultiAnchorOrder(matchingUnits[0]?.order ?? null);
                                onSelectSavedText({
                                  entryId: entry.id,
                                  mode: 'chunk',
                                  text: resolvedChunk.text,
                                  startIdx: resolvedChunk.startIdx,
                                  endIdx: resolvedChunk.endIdx,
                                });
                              }}
                              className={`rounded-[2px] transition-colors ${
                                inMulti || inActiveChunk
                                  ? 'pointer-events-auto cursor-pointer bg-blue-600 text-white'
                                  : !isEntryActiveFull &&
                                    !isFullHovered &&
                                    (inShiftPreview || inHoverRange)
                                  ? 'bg-blue-200 text-blue-950'
                                  : ''
                              }`}
                            >
                              {tok.value}
                            </span>
                          );
                        })}
                      </span>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Multi-select hint banner positioned between the saved text list and "Edit list" */}
        {(ctrlPressed || shiftPressed || multiSelectedList.length > 1) && (
          <div className="shrink-0 px-2.5 py-1 bg-blue-50/90 border-t border-blue-200/70 flex items-center justify-between text-[10px] text-blue-800">
            <span>
              {multiSelectedList.length > 1
                ? `${multiSelectedList.length} units selected (Ctrl/Shift to adjust)`
                : shiftPressed
                ? 'Shift: click or hover range to multi-select'
                : 'Ctrl: click units to toggle multi-select'}
            </span>
            {multiSelectedList.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setMultiSelectedList([]);
                  setMultiAnchorOrder(null);
                  onClearSavedText?.();
                }}
                className="font-semibold text-blue-700 hover:text-blue-950 underline"
              >
                Clear
              </button>
            )}
          </div>
        )}

        {/* Footer: Signatures (Pacifico) + Stamps + Edit list */}
        <div className="shrink-0 border-t border-slate-200 bg-slate-50 px-2 py-1.5 flex items-center gap-1">
          <button
            type="button"
            onClick={onOpenSignatureDropdown}
            title="Open Signatures menu"
            style={{ fontFamily: '"Pacifico", cursive' }}
            className="flex-1 flex items-center justify-center px-2 py-1 rounded text-[14px] leading-tight text-slate-700 hover:text-blue-700 hover:bg-blue-50 border border-transparent hover:border-blue-200 transition-colors whitespace-nowrap"
          >
            Signatures
          </button>
          <div className="w-px h-4 bg-slate-200 shrink-0" />
          <button
            type="button"
            onClick={onOpenStampDropdown}
            title="Open Stamps menu"
            className="flex-1 flex items-center justify-center gap-1.5 px-2 py-1.5 rounded text-xs font-medium text-slate-700 hover:text-blue-700 hover:bg-blue-50 border border-transparent hover:border-blue-200 transition-colors whitespace-nowrap"
          >
            <Stamp className="w-3.5 h-3.5 shrink-0" />
            <span>Stamps</span>
          </button>
          <div className="w-px h-4 bg-slate-200 shrink-0" />
          <button
            type="button"
            onClick={onOpenEditModal}
            className="flex-1 flex items-center justify-center gap-1.5 px-2 py-1.5 rounded text-xs font-medium text-slate-700 hover:text-blue-700 hover:bg-blue-50 transition-colors whitespace-nowrap"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
            <span>Edit list</span>
          </button>
        </div>
      </div>
      )}
      {/* Persistent muted accent seam line along any touching edge (undocked floating mode) */}
      {isDetached && savedTextTouchingEdges.top && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-0 left-0 right-0 h-[1.5px] bg-blue-500/60 z-30"
        />
      )}
      {isDetached && savedTextTouchingEdges.bottom && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute bottom-0 left-0 right-0 h-[1.5px] bg-blue-500/60 z-30"
        />
      )}
      {isDetached && savedTextTouchingEdges.left && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-0 bottom-0 left-0 w-[1.5px] bg-blue-500/60 z-30"
        />
      )}
      {isDetached && savedTextTouchingEdges.right && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-0 bottom-0 right-0 w-[1.5px] bg-blue-500/60 z-30"
        />
      )}
      {!effectiveCollapsed && (
        <ModalResizeHandles
          onResizePointerDown={handleSavedTextResizePointerDown}
          onDoubleClickReset={resetSavedTextSize}
          label="Resize Saved Text widget"
        />
      )}
        </div>
      )}
    </OverlayPortal>
  );
};

// =========================================================================
// ADJUST SNAP MODAL (Global Typewriter & Signature Snap Offset Preferences)
// =========================================================================
export const AdjustSnapModal: React.FC<{
  offsets: SnapOffsetSettings;
  initialTool?: 'typewriter' | 'signature';
  previewFontFamily?: string;
  previewFontWeight?: string;
  previewFontStyle?: string;
  previewLineHeight?: number;
  onChange: (next: SnapOffsetSettings) => void;
  onResetDefaults: () => void;
  onClose: () => void;
}> = ({
  offsets,
  initialTool = 'typewriter',
  previewFontFamily = 'Helvetica, Arial, sans-serif',
  previewFontWeight = 'normal',
  previewFontStyle = 'normal',
  previewLineHeight = 1,
  onChange,
  onResetDefaults,
  onClose,
}) => {
  const [selectedTarget, setSelectedTarget] = useState<'typewriter' | 'signature'>(initialTool);
  const currentPrefs = offsets[selectedTarget];
  const currentTabIndentIn =
    typeof offsets.typewriterTabIndentIn === 'number' &&
    Number.isFinite(offsets.typewriterTabIndentIn)
      ? offsets.typewriterTabIndentIn
      : DEFAULT_SNAP_OFFSET_SETTINGS.typewriterTabIndentIn;

  const [underscoreDraft, setUnderscoreDraft] = useState<string>(
    currentPrefs.underscoreOffsetPct.toFixed(2)
  );
  const [vectorDraft, setVectorDraft] = useState<string>(
    currentPrefs.vectorOffsetPct.toFixed(2)
  );
  const [tabIndentDraft, setTabIndentDraft] = useState<string>(
    currentTabIndentIn.toFixed(3)
  );
  const [tabInputFocused, setTabInputFocused] = useState(false);
  const tabSelectOnMouseUpRef = useRef(false);

  // Interactive zoom for preview viewports on BOTH tabs (0.5x – 4.0x)
  const [previewZoom, setPreviewZoom] = useState<number>(1);
  const underscoreViewportRef = useRef<HTMLDivElement | null>(null);
  const vectorViewportRef = useRef<HTMLDivElement | null>(null);
  const panStateRef = useRef<{
    el: HTMLDivElement;
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  } | null>(null);
  const [isPanning, setIsPanning] = useState(false);

  const clampZoom = (z: number) => Math.round(Math.max(0.5, Math.min(4, z)) * 100) / 100;
  const handleZoomIn = () => setPreviewZoom((z) => clampZoom(z + 0.25));
  const handleZoomOut = () => setPreviewZoom((z) => clampZoom(z - 0.25));
  const handleZoomReset = () => setPreviewZoom(1);

  useEffect(() => {
    setSelectedTarget(initialTool);
  }, [initialTool]);

  useEffect(() => {
    setUnderscoreDraft(offsets[selectedTarget].underscoreOffsetPct.toFixed(2));
    setVectorDraft(offsets[selectedTarget].vectorOffsetPct.toFixed(2));
  }, [selectedTarget, offsets]);

  useEffect(() => {
    if (!tabInputFocused) {
      setTabIndentDraft(currentTabIndentIn.toFixed(3));
    }
  }, [currentTabIndentIn, tabInputFocused]);

  // Smooth mouse-wheel zoom on both preview viewports (non-passive so outer modal doesn't scroll)
  useEffect(() => {
    const viewports = [underscoreViewportRef.current, vectorViewportRef.current].filter(
      (el): el is HTMLDivElement => Boolean(el)
    );
    if (viewports.length === 0) return;

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const target = e.currentTarget as HTMLDivElement;
      const rect = target.getBoundingClientRect();
      const pointerX = e.clientX - rect.left;
      const pointerY = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;

      setPreviewZoom((prev) => {
        const next = clampZoom(prev * factor);
        if (next === prev) return prev;
        const ratio = next / prev;
        const nextScrollLeft = Math.max(0, (target.scrollLeft + pointerX) * ratio - pointerX);
        const nextScrollTop = Math.max(0, (target.scrollTop + pointerY) * ratio - pointerY);
        requestAnimationFrame(() => {
          target.scrollLeft = nextScrollLeft;
          target.scrollTop = nextScrollTop;
        });
        return next;
      });
    };

    viewports.forEach((vp) => vp.addEventListener('wheel', handleWheel, { passive: false }));
    return () => {
      viewports.forEach((vp) => vp.removeEventListener('wheel', handleWheel));
    };
  }, [selectedTarget]);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const p = panStateRef.current;
      if (!p) return;
      p.el.scrollLeft = p.scrollLeft - (e.clientX - p.startX);
      p.el.scrollTop = p.scrollTop - (e.clientY - p.startY);
    };
    const onUp = () => {
      if (panStateRef.current) {
        panStateRef.current = null;
        setIsPanning(false);
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  const startViewportPan = (e: React.MouseEvent<HTMLDivElement>) => {
    if (previewZoom <= 1 || e.button !== 0) return;
    e.preventDefault();
    panStateRef.current = {
      el: e.currentTarget,
      startX: e.clientX,
      startY: e.clientY,
      scrollLeft: e.currentTarget.scrollLeft,
      scrollTop: e.currentTarget.scrollTop,
    };
    setIsPanning(true);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const parseOffsetPct = (raw: string): number | null => {
    const trimmed = raw.trim();
    if (
      trimmed === '' ||
      trimmed === '-' ||
      trimmed === '+' ||
      trimmed === '.' ||
      trimmed === '-.' ||
      trimmed === '+.'
    ) {
      return null;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) return null;
    return Math.round(Math.max(-200, Math.min(200, parsed)) * 100) / 100;
  };

  const parseTabIndentIn = (raw: string): number | null => {
    const trimmed = raw.trim();
    if (trimmed === '' || trimmed === '.') return null;
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed < 0) return null;
    return Math.round(Math.max(0, Math.min(4, parsed)) * 1000) / 1000;
  };

  const updateField = (field: 'underscoreOffsetPct' | 'vectorOffsetPct', val: number) => {
    onChange({
      ...offsets,
      [selectedTarget]: {
        ...offsets[selectedTarget],
        [field]: val,
      },
    });
  };

  const updateTabIndentIn = (val: number) => {
    const clamped = Math.round(Math.max(0, Math.min(4, val)) * 1000) / 1000;
    onChange({
      ...offsets,
      typewriterTabIndentIn: clamped,
    });
  };

  const commitDraft = (field: 'underscoreOffsetPct' | 'vectorOffsetPct', draft: string) => {
    const parsed = parseOffsetPct(draft);
    if (parsed === null) {
      const resetVal = offsets[selectedTarget][field];
      if (field === 'underscoreOffsetPct') setUnderscoreDraft(resetVal.toFixed(2));
      else setVectorDraft(resetVal.toFixed(2));
      return;
    }
    updateField(field, parsed);
    if (field === 'underscoreOffsetPct') setUnderscoreDraft(parsed.toFixed(2));
    else setVectorDraft(parsed.toFixed(2));
  };

  const commitTabDraft = (draft: string) => {
    const parsed = parseTabIndentIn(draft);
    if (parsed === null) {
      setTabIndentDraft(currentTabIndentIn.toFixed(3));
      return;
    }
    updateTabIndentIn(parsed);
    setTabIndentDraft(parsed.toFixed(3));
  };

  // Exact 100% PDF scale (1pt = 96/72 CSS px -> 12pt font = 16px, 2pt vector line = 2.667px)
  const PT_TO_PX = 96 / 72;
  const PREVIEW_W_PX = 468;
  const PREVIEW_H_PX = 96;
  const PREVIEW_W_PT = PREVIEW_W_PX / PT_TO_PX; // 351pt
  const PREVIEW_H_PT = PREVIEW_H_PX / PT_TO_PX; // 72pt

  const normalizedFontFamily = resolveAnnotationCssFontFamily(previewFontFamily);
  const lineH = Math.max(0.8, previewLineHeight || 1);
  const singleLineHeightPt =
    selectedTarget === 'typewriter' ? 12 * lineH : SIGNATURE_REF_TEXT_HEIGHT_PT;
  const descent12Pt = getFontDescentPt(
    12,
    normalizedFontFamily,
    previewFontWeight,
    previewFontStyle
  );

  // Synthetic 12pt Underscore target matching real PDF PageSnapTargets
  const UNDERSCORE_BASE_PT = 38; // ~50.7px
  const UNDERSCORE_START_PT = 64;
  const UNDERSCORE_END_PT = 248;
  const underscoreTargets = useMemo<PageSnapTargets>(
    () => ({
      textLines: [
        {
          xMinPt: 15,
          xMaxPt: UNDERSCORE_END_PT,
          baselineYPt: UNDERSCORE_BASE_PT,
          descenderYPt: UNDERSCORE_BASE_PT + 2.4,
          ascenderYPt: UNDERSCORE_BASE_PT - 9.6,
          fontSizePt: 12,
        },
      ],
      textChunks: [],
      vectorLines: [
        {
          orientation: 'h',
          posPt: UNDERSCORE_BASE_PT + 1.5,
          startPt: UNDERSCORE_START_PT,
          endPt: UNDERSCORE_END_PT,
          thicknessPt: 0.72,
          source: 'vector',
          origin: 'line-equiv-text',
          baselineYPt: UNDERSCORE_BASE_PT,
          fontSizePt: 12,
        },
      ],
    }),
    []
  );

  // Synthetic 2pt Vector Line target matching real PDF PageSnapTargets
  const VECTOR_TOP_PT = 38; // ~50.7px
  const VECTOR_THICKNESS_PT = 2;
  const VECTOR_START_PT = 30;
  const VECTOR_END_PT = 248;
  const vectorTargets = useMemo<PageSnapTargets>(
    () => ({
      textLines: [],
      textChunks: [],
      vectorLines: [
        {
          orientation: 'h',
          posPt: VECTOR_TOP_PT + VECTOR_THICKNESS_PT / 2,
          startPt: VECTOR_START_PT,
          endPt: VECTOR_END_PT,
          thicknessPt: VECTOR_THICKNESS_PT,
          source: 'vector',
          origin: 'vector',
        },
      ],
    }),
    []
  );

  const previewMath = useMemo(() => {
    const solveTw = (
      targets: PageSnapTargets,
      rawXPt: number,
      rawYPt: number,
      offs: SnapOffsetSettings
    ) =>
      solveSmartTypewriterSnap({
        rawXPt,
        rawYPt,
        pageWidthPt: PREVIEW_W_PT,
        pageHeightPt: PREVIEW_H_PT,
        scale: PT_TO_PX,
        fontSizePt: 12,
        fontFamily: normalizedFontFamily,
        fontWeight: previewFontWeight,
        fontStyle: previewFontStyle,
        lineHeight: lineH,
        targets,
        useBaseline: true,
        useBelowText: false,
        useTopOfText: false,
        useLineSnap: true,
        smartAlign: true,
        snapOffsetSettings: offs,
      });

    const solveStamp = (targets: PageSnapTargets, rawYPt: number, offs: SnapOffsetSettings) =>
      solveSmartStampSnap({
        rawXPt: 130,
        rawYPt,
        pageWidthPt: PREVIEW_W_PT,
        pageHeightPt: PREVIEW_H_PT,
        scale: PT_TO_PX,
        baseWidthPt: 72,
        baseHeightPt: 20,
        writingLineOffsetY: 0.85,
        centerOffsetX: 0.5,
        targets,
        useBaseline: true,
        useBelowText: false,
        useTopOfText: false,
        useLineSnap: true,
        smartAlign: false,
        snapOffsetSettings: offs,
      });

    // Position the Typewriter "Sample" at the Tab stop (or Left if tab is 0) so users see both
    // vertical offset AND live Tab alignment movement simultaneously
    const tabPt = resolveTypewriterTabIndentPt(offsets);
    const underscoreSampleX =
      tabPt > 0 ? UNDERSCORE_START_PT + tabPt + 1 : UNDERSCORE_START_PT + 1;
    const vectorSampleX =
      tabPt > 0 ? VECTOR_START_PT + tabPt + 1 : VECTOR_START_PT + 1;

    return {
      baseUnderscoreTw: solveTw(
        underscoreTargets,
        UNDERSCORE_START_PT + 1,
        UNDERSCORE_BASE_PT,
        DEFAULT_SNAP_OFFSET_SETTINGS
      ),
      activeUnderscoreTw: solveTw(underscoreTargets, underscoreSampleX, UNDERSCORE_BASE_PT, offsets),
      baseVectorTw: solveTw(
        vectorTargets,
        VECTOR_START_PT + 1,
        VECTOR_TOP_PT,
        DEFAULT_SNAP_OFFSET_SETTINGS
      ),
      activeVectorTw: solveTw(vectorTargets, vectorSampleX, VECTOR_TOP_PT, offsets),
      baseUnderscoreStamp: solveStamp(
        underscoreTargets,
        UNDERSCORE_BASE_PT,
        DEFAULT_SNAP_OFFSET_SETTINGS
      ),
      activeUnderscoreStamp: solveStamp(underscoreTargets, UNDERSCORE_BASE_PT, offsets),
      baseVectorStamp: solveStamp(vectorTargets, VECTOR_TOP_PT, DEFAULT_SNAP_OFFSET_SETTINGS),
      activeVectorStamp: solveStamp(vectorTargets, VECTOR_TOP_PT, offsets),
    };
  }, [
    PREVIEW_H_PT,
    PREVIEW_W_PT,
    PT_TO_PX,
    lineH,
    normalizedFontFamily,
    offsets,
    previewFontStyle,
    previewFontWeight,
    underscoreTargets,
    vectorTargets,
  ]);

  const underscoreWritingLinePx =
    (selectedTarget === 'typewriter'
      ? previewMath.baseUnderscoreTw.baselineYPt
      : previewMath.baseUnderscoreStamp.writingLineYPt) * PT_TO_PX;
  const vectorWritingLinePx =
    (selectedTarget === 'typewriter'
      ? previewMath.baseVectorTw.baselineYPt
      : previewMath.baseVectorStamp.writingLineYPt) * PT_TO_PX;

  const activeTabIndentPt = resolveTypewriterTabIndentPt(offsets);

  const renderSmartAlignTags = (
    lineStartPt: number,
    lineEndPt: number,
    guideYPx: number
  ) => {
    const lineMidPt = (lineStartPt + lineEndPt) / 2;
    const rawTabPt = lineStartPt + activeTabIndentPt;
    const tabClampedPt = Math.min(lineEndPt, Math.max(lineStartPt, rawTabPt));
    const leftPx = lineStartPt * PT_TO_PX;
    const tabPx = tabClampedPt * PT_TO_PX;
    const centerPx = lineMidPt * PT_TO_PX;
    const rightPx = lineEndPt * PT_TO_PX;
    const tabValid = activeTabIndentPt > 0 && rawTabPt < lineMidPt - 6;
    const staggerTabY = Math.abs(tabPx - leftPx) < 26 || Math.abs(centerPx - tabPx) < 28;

    const markers: Array<{
      id: string;
      label: string;
      xPx: number;
      anchor: 'start' | 'middle' | 'end';
      accent: string;
      bg: string;
      yOffset: number;
      dimmed?: boolean;
    }> = [
      {
        id: 'left',
        label: 'Left',
        xPx: leftPx,
        anchor: 'start',
        accent: '#1D4ED8',
        bg: '#EFF6FF',
        yOffset: 15,
      },
      {
        id: 'tab',
        label: 'Tab',
        xPx: tabPx,
        anchor: 'middle',
        accent: '#0E7490',
        bg: '#ECFEFF',
        yOffset: staggerTabY ? 28 : 15,
        dimmed: !tabValid,
      },
      {
        id: 'center',
        label: 'Center',
        xPx: centerPx,
        anchor: 'middle',
        accent: '#1D4ED8',
        bg: '#EFF6FF',
        yOffset: 15,
      },
      {
        id: 'right',
        label: 'Right',
        xPx: rightPx,
        anchor: 'end',
        accent: '#1D4ED8',
        bg: '#EFF6FF',
        yOffset: 15,
      },
    ];

    return (
      <g>
        {/* Subtle span indicator from Left to Tab */}
        {activeTabIndentPt > 0 && (
          <line
            x1={leftPx}
            y1={guideYPx + 4}
            x2={tabPx}
            y2={guideYPx + 4}
            stroke={tabValid ? '#0891B2' : '#94A3B8'}
            strokeWidth="1.5"
            strokeDasharray={tabValid ? undefined : '2 2'}
          />
        )}
        {markers.map((m) => (
          <g key={m.id} opacity={m.dimmed ? 0.5 : 1}>
            <line
              x1={m.xPx}
              y1={guideYPx - 10}
              x2={m.xPx}
              y2={guideYPx + (m.yOffset - 8)}
              stroke={m.accent}
              strokeWidth={m.id === 'tab' ? 1.25 : 1}
              strokeDasharray={m.id === 'tab' ? undefined : '2 2'}
            />
            <circle
              cx={m.xPx}
              cy={guideYPx}
              r={m.id === 'tab' ? 3 : 2.5}
              fill={m.accent}
              stroke="#FFFFFF"
              strokeWidth="1"
            />
            <text
              x={m.xPx}
              y={guideYPx + m.yOffset}
              textAnchor={m.anchor}
              fill={m.accent}
              fontSize="9.5"
              fontFamily="system-ui, -apple-system, sans-serif"
              fontWeight="700"
              stroke="rgba(255, 255, 255, 0.96)"
              strokeWidth="3"
              strokeLinejoin="round"
              style={{ paintOrder: 'stroke' }}
            >
              {m.label}
            </text>
          </g>
        ))}
      </g>
    );
  };

  const isAllDefault =
    offsets.typewriter.underscoreOffsetPct === DEFAULT_SNAP_OFFSET_SETTINGS.typewriter.underscoreOffsetPct &&
    offsets.typewriter.vectorOffsetPct === DEFAULT_SNAP_OFFSET_SETTINGS.typewriter.vectorOffsetPct &&
    offsets.signature.underscoreOffsetPct === DEFAULT_SNAP_OFFSET_SETTINGS.signature.underscoreOffsetPct &&
    offsets.signature.vectorOffsetPct === DEFAULT_SNAP_OFFSET_SETTINGS.signature.vectorOffsetPct &&
    Math.abs(currentTabIndentIn - DEFAULT_SNAP_OFFSET_SETTINGS.typewriterTabIndentIn) <= 0.0005;

  const TAB_PRESETS = [
    { label: '⅛"', value: 0.125, title: '0.125 in (9.0 pt)' },
    { label: '¼"', value: 0.25, title: '0.250 in (18.0 pt)' },
    { label: '½"', value: 0.5, title: '0.500 in (36.0 pt)' },
  ] as const;

  return (
    <ModalShell title="Adjust Snap Offsets" onClose={onClose} maxWidth="max-w-xl">
      <div className="space-y-3.5">
        {/* Global Tool Target Selector + Preview Zoom Controls (applies to both tabs) */}
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
          <div className="inline-flex rounded-md bg-slate-100 p-0.5 border border-slate-200">
            <button
              type="button"
              onClick={() => setSelectedTarget('typewriter')}
              className={`px-3 py-1 rounded text-xs font-semibold transition-colors ${
                selectedTarget === 'typewriter'
                  ? 'bg-white text-blue-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Text (Typewriter)
            </button>
            <button
              type="button"
              onClick={() => setSelectedTarget('signature')}
              className={`px-3 py-1 rounded text-xs font-semibold transition-colors ${
                selectedTarget === 'signature'
                  ? 'bg-white text-blue-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Signatures
            </button>
          </div>

          <div className="flex items-center gap-2">
            <div
              className="inline-flex items-center rounded border border-slate-300 bg-white overflow-hidden"
              title="Zoom previews (or use mouse wheel over any preview; drag to pan when zoomed)"
            >
              <button
                type="button"
                onClick={handleZoomOut}
                disabled={previewZoom <= 0.5}
                title="Zoom Out"
                aria-label="Zoom out preview"
                className="px-1.5 py-1 text-slate-600 hover:bg-slate-100 disabled:opacity-35 transition-colors"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={handleZoomReset}
                title="Reset Zoom to 100%"
                className="px-2 py-1 text-[11px] font-mono tabular-nums text-slate-700 hover:bg-slate-100 border-x border-slate-200 min-w-[46px] text-center transition-colors"
              >
                {Math.round(previewZoom * 100)}%
              </button>
              <button
                type="button"
                onClick={handleZoomIn}
                disabled={previewZoom >= 4}
                title="Zoom In"
                aria-label="Zoom in preview"
                className="px-1.5 py-1 text-slate-600 hover:bg-slate-100 disabled:opacity-35 transition-colors"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* SECTION 1: TEXT UNDERSCORES */}
        <div
          data-search-target="snap-offset-underscores"
          className="rounded-md border border-slate-200 bg-slate-50/70 p-3 space-y-2.5"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <h4 className="text-xs font-semibold text-slate-800">1. Text Underscores</h4>
              <p className="text-[11px] text-slate-600 leading-snug mt-0.5">
                {selectedTarget === 'typewriter'
                  ? 'Targets the real text baseline rather than variable underscore ink boxes, keeping typed text aligned row-for-row with adjacent text.'
                  : 'Snaps the signature writing line directly to the text-derived underscore baseline (no automatic font descent offset).'}
              </p>
            </div>
            <label className="shrink-0 flex flex-col items-end gap-0.5">
              <span className="text-[10px] font-medium text-slate-500">Offset (%)</span>
              <span className="flex items-center gap-1">
                <input
                  type="text"
                  inputMode="decimal"
                  aria-label="Text Underscores Offset Percentage"
                  value={underscoreDraft}
                  onChange={(e) => {
                    const val = e.target.value;
                    setUnderscoreDraft(val);
                    const parsed = parseOffsetPct(val);
                    if (parsed !== null) {
                      updateField('underscoreOffsetPct', parsed);
                    }
                  }}
                  onBlur={() => commitDraft('underscoreOffsetPct', underscoreDraft)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      commitDraft('underscoreOffsetPct', underscoreDraft);
                      (e.currentTarget as HTMLInputElement).blur();
                    }
                  }}
                  className="w-16 h-7 px-1.5 text-xs font-mono tabular-nums text-right bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                />
                <span className="text-xs text-slate-500 font-mono">%</span>
              </span>
            </label>
          </div>

          {/* 12pt Live Underscore Preview (Zoomable & Pannable) */}
          <div
            ref={underscoreViewportRef}
            data-pdf-paper="true"
            onMouseDown={startViewportPan}
            className={`rounded border border-slate-200 bg-white overflow-auto ${
              previewZoom > 1 ? (isPanning ? 'cursor-grabbing' : 'cursor-grab') : ''
            }`}
            style={{ maxHeight: 170 }}
          >
            <div
              className="relative mx-auto overflow-hidden select-none"
              style={{
                width: PREVIEW_W_PX * previewZoom,
                height: PREVIEW_H_PX * previewZoom,
              }}
            >
              <div
                className="relative"
                style={{
                  width: PREVIEW_W_PX,
                  height: PREVIEW_H_PX,
                  transform: `scale(${previewZoom})`,
                  transformOrigin: 'top left',
                }}
              >
                <svg
                  width={PREVIEW_W_PX}
                  height={PREVIEW_H_PX}
                  viewBox={`0 0 ${PREVIEW_W_PX} ${PREVIEW_H_PX}`}
                  className="block pointer-events-none"
                >
                  {/* Calculated Writing Line guide across preview */}
                  <line
                    x1={12}
                    y1={underscoreWritingLinePx}
                    x2={360}
                    y2={underscoreWritingLinePx}
                    stroke="#0284C7"
                    strokeWidth="1"
                    strokeDasharray="4 3"
                  />
                  <text
                    x={366}
                    y={underscoreWritingLinePx + 3.5}
                    fill="#0284C7"
                    fontSize="10"
                    fontFamily="system-ui, -apple-system, sans-serif"
                    fontWeight="600"
                  >
                    Writing line
                  </text>

                  {/* Native 12pt Example:___________________________ on real baseline */}
                  <text
                    x={20}
                    y={UNDERSCORE_BASE_PT * PT_TO_PX}
                    fill="#0F172A"
                    fontSize={12 * PT_TO_PX}
                    fontFamily="Helvetica, Arial, sans-serif"
                  >
                    Example:___________________________
                  </text>

                  {selectedTarget === 'typewriter' &&
                    renderSmartAlignTags(
                      UNDERSCORE_START_PT,
                      UNDERSCORE_END_PT,
                      underscoreWritingLinePx
                    )}

                  {selectedTarget === 'signature' && (
                    <g>
                      <line
                        x1={previewMath.activeUnderscoreStamp.boxLeftPt * PT_TO_PX}
                        y1={previewMath.activeUnderscoreStamp.writingLineYPt * PT_TO_PX}
                        x2={
                          (previewMath.activeUnderscoreStamp.boxLeftPt +
                            previewMath.activeUnderscoreStamp.boxWidthPt) *
                          PT_TO_PX
                        }
                        y2={previewMath.activeUnderscoreStamp.writingLineYPt * PT_TO_PX}
                        stroke="#94A3B8"
                        strokeWidth="1"
                        strokeDasharray="2 2"
                      />
                      <text
                        x={previewMath.activeUnderscoreStamp.boxLeftPt * PT_TO_PX + 6}
                        y={previewMath.activeUnderscoreStamp.writingLineYPt * PT_TO_PX - 2}
                        fill="#64748B"
                        fontSize="17"
                        style={{ fontFamily: '"Pacifico", cursive' }}
                      >
                        Signature
                      </text>
                    </g>
                  )}
                </svg>

                {selectedTarget === 'typewriter' && (
                  <div
                    style={{
                      left: previewMath.activeUnderscoreTw.boxLeftPt * PT_TO_PX,
                      top: previewMath.activeUnderscoreTw.boxTopPt * PT_TO_PX,
                      width: previewMath.activeUnderscoreTw.boxWidthPt * PT_TO_PX,
                      fontFamily: normalizedFontFamily,
                      fontWeight: previewFontWeight || 'normal',
                      fontStyle: previewFontStyle || 'normal',
                      fontSize: 12 * PT_TO_PX,
                      lineHeight: lineH,
                      padding: `0 ${2 * PT_TO_PX}px`,
                      boxSizing: 'border-box',
                      color: '#475569',
                      textAlign: previewMath.activeUnderscoreTw.textAlign,
                      opacity: 0.78,
                    }}
                    className="absolute pointer-events-none whitespace-nowrap select-none rounded-[2px] outline-1 outline-dashed outline-cyan-500/75"
                  >
                    {previewMath.activeUnderscoreTw.placeholderText}
                  </div>
                )}
              </div>
            </div>
          </div>
          <div className="flex items-center justify-between text-[10px] text-slate-500">
            <span>
              % of {selectedTarget === 'typewriter' ? `12pt line height (${singleLineHeightPt.toFixed(1)}pt)` : `12pt reference height (${SIGNATURE_REF_TEXT_HEIGHT_PT}pt)`}
            </span>
            <span>+ moves up · − moves down · Scroll over preview to zoom</span>
          </div>
        </div>

        {/* SECTION 2: VECTOR LINES */}
        <div
          data-search-target="snap-offset-vectors"
          className="rounded-md border border-slate-200 bg-slate-50/70 p-3 space-y-2.5"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <h4 className="text-xs font-semibold text-slate-800">2. Vector Lines</h4>
              <p className="text-[11px] text-slate-600 leading-snug mt-0.5">
                {selectedTarget === 'typewriter'
                  ? 'Places the text baseline 1/3 of the active font bottom-to-baseline descent above the top of drawn PDF vector lines, plus your offset.'
                  : 'Aligns the calibrated signature writing line to the top edge of drawn PDF vector lines, plus your offset.'}
              </p>
            </div>
            <label className="shrink-0 flex flex-col items-end gap-0.5">
              <span className="text-[10px] font-medium text-slate-500">Offset (%)</span>
              <span className="flex items-center gap-1">
                <input
                  type="text"
                  inputMode="decimal"
                  aria-label="Vector Lines Offset Percentage"
                  value={vectorDraft}
                  onChange={(e) => {
                    const val = e.target.value;
                    setVectorDraft(val);
                    const parsed = parseOffsetPct(val);
                    if (parsed !== null) {
                      updateField('vectorOffsetPct', parsed);
                    }
                  }}
                  onBlur={() => commitDraft('vectorOffsetPct', vectorDraft)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      commitDraft('vectorOffsetPct', vectorDraft);
                      (e.currentTarget as HTMLInputElement).blur();
                    }
                  }}
                  className="w-16 h-7 px-1.5 text-xs font-mono tabular-nums text-right bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                />
                <span className="text-xs text-slate-500 font-mono">%</span>
              </span>
            </label>
          </div>

          {/* 12pt Live Vector Line Preview (Zoomable & Pannable) */}
          <div
            ref={vectorViewportRef}
            data-pdf-paper="true"
            onMouseDown={startViewportPan}
            className={`rounded border border-slate-200 bg-white overflow-auto ${
              previewZoom > 1 ? (isPanning ? 'cursor-grabbing' : 'cursor-grab') : ''
            }`}
            style={{ maxHeight: 170 }}
          >
            <div
              className="relative mx-auto overflow-hidden select-none"
              style={{
                width: PREVIEW_W_PX * previewZoom,
                height: PREVIEW_H_PX * previewZoom,
              }}
            >
              <div
                className="relative"
                style={{
                  width: PREVIEW_W_PX,
                  height: PREVIEW_H_PX,
                  transform: `scale(${previewZoom})`,
                  transformOrigin: 'top left',
                }}
              >
                <svg
                  width={PREVIEW_W_PX}
                  height={PREVIEW_H_PX}
                  viewBox={`0 0 ${PREVIEW_W_PX} ${PREVIEW_H_PX}`}
                  className="block pointer-events-none"
                >
                  {/* Solid 2pt black Vector Line (top edge at VECTOR_TOP_PT * PT_TO_PX) */}
                  <line
                    x1={VECTOR_START_PT * PT_TO_PX}
                    y1={(VECTOR_TOP_PT + VECTOR_THICKNESS_PT / 2) * PT_TO_PX}
                    x2={VECTOR_END_PT * PT_TO_PX}
                    y2={(VECTOR_TOP_PT + VECTOR_THICKNESS_PT / 2) * PT_TO_PX}
                    stroke="#0F172A"
                    strokeWidth={VECTOR_THICKNESS_PT * PT_TO_PX}
                  />

                  {/* Calculated Writing Line (for Typewriter: 1/3 descent above vector top edge; for Signature: top edge) */}
                  <line
                    x1={12}
                    y1={vectorWritingLinePx}
                    x2={360}
                    y2={vectorWritingLinePx}
                    stroke="#0284C7"
                    strokeWidth="1"
                    strokeDasharray="4 3"
                  />
                  <text
                    x={366}
                    y={vectorWritingLinePx + 3.5}
                    fill="#0284C7"
                    fontSize="10"
                    fontFamily="system-ui, -apple-system, sans-serif"
                    fontWeight="600"
                  >
                    Writing line
                  </text>

                  {selectedTarget === 'typewriter' &&
                    renderSmartAlignTags(
                      VECTOR_START_PT,
                      VECTOR_END_PT,
                      vectorWritingLinePx
                    )}

                  {selectedTarget === 'signature' && (
                    <g>
                      <line
                        x1={previewMath.activeVectorStamp.boxLeftPt * PT_TO_PX}
                        y1={previewMath.activeVectorStamp.writingLineYPt * PT_TO_PX}
                        x2={
                          (previewMath.activeVectorStamp.boxLeftPt +
                            previewMath.activeVectorStamp.boxWidthPt) *
                          PT_TO_PX
                        }
                        y2={previewMath.activeVectorStamp.writingLineYPt * PT_TO_PX}
                        stroke="#94A3B8"
                        strokeWidth="1"
                        strokeDasharray="2 2"
                      />
                      <text
                        x={previewMath.activeVectorStamp.boxLeftPt * PT_TO_PX + 6}
                        y={previewMath.activeVectorStamp.writingLineYPt * PT_TO_PX - 2}
                        fill="#64748B"
                        fontSize="17"
                        style={{ fontFamily: '"Pacifico", cursive' }}
                      >
                        Signature
                      </text>
                    </g>
                  )}
                </svg>

                {selectedTarget === 'typewriter' && (
                  <div
                    style={{
                      left: previewMath.activeVectorTw.boxLeftPt * PT_TO_PX,
                      top: previewMath.activeVectorTw.boxTopPt * PT_TO_PX,
                      width: previewMath.activeVectorTw.boxWidthPt * PT_TO_PX,
                      fontFamily: normalizedFontFamily,
                      fontWeight: previewFontWeight || 'normal',
                      fontStyle: previewFontStyle || 'normal',
                      fontSize: 12 * PT_TO_PX,
                      lineHeight: lineH,
                      padding: `0 ${2 * PT_TO_PX}px`,
                      boxSizing: 'border-box',
                      color: '#475569',
                      textAlign: previewMath.activeVectorTw.textAlign,
                      opacity: 0.78,
                    }}
                    className="absolute pointer-events-none whitespace-nowrap select-none rounded-[2px] outline-1 outline-dashed outline-cyan-500/75"
                  >
                    {previewMath.activeVectorTw.placeholderText}
                  </div>
                )}
              </div>
            </div>
          </div>
          <div className="flex items-center justify-between text-[10px] text-slate-500">
            <span>
              {selectedTarget === 'typewriter'
                ? `Auto lift: 1/3 descent (${(descent12Pt / 3).toFixed(2)}pt at 12pt)`
                : `Vector line thickness shown: 2pt`}
            </span>
            <span>+ moves up · − moves down · 2 decimals</span>
          </div>
        </div>

        {/* SECTION 3: SMART ALIGNMENT TAB SIZE (Typewriter Tab Only) */}
        {selectedTarget === 'typewriter' && (
          <div
            data-search-target="snap-offset-tab-size"
            className="rounded-md border border-slate-200 bg-slate-50/70 p-3 space-y-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <h4 className="text-xs font-semibold text-slate-800">
                  3. Smart Alignment Tab Size
                </h4>
                <p className="text-[11px] text-slate-600 leading-snug mt-0.5">
                  Distance from the left edge of a writing line for the <strong>Tab</strong> stop
                  (live-shown above alongside Left, Center, and Right).
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="flex items-center gap-1">
                  <input
                    type="text"
                    inputMode="decimal"
                    aria-label="Tab Size in inches"
                    value={tabIndentDraft}
                    onMouseDown={(e) => {
                      if (document.activeElement !== e.currentTarget) {
                        tabSelectOnMouseUpRef.current = true;
                      }
                    }}
                    onFocus={(e) => {
                      setTabInputFocused(true);
                      e.currentTarget.select();
                    }}
                    onMouseUp={(e) => {
                      if (tabSelectOnMouseUpRef.current) {
                        e.preventDefault();
                        e.currentTarget.select();
                        tabSelectOnMouseUpRef.current = false;
                      }
                    }}
                    onChange={(e) => {
                      const raw = e.target.value;
                      if (!/^[0-9.\s]*$/.test(raw)) return;
                      setTabIndentDraft(raw);
                      const parsed = parseTabIndentIn(raw);
                      if (parsed !== null) {
                        updateTabIndentIn(parsed);
                      }
                    }}
                    onBlur={() => {
                      setTabInputFocused(false);
                      tabSelectOnMouseUpRef.current = false;
                      commitTabDraft(tabIndentDraft);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        commitTabDraft(tabIndentDraft);
                        (e.currentTarget as HTMLInputElement).blur();
                      }
                    }}
                    className="w-[70px] h-7 px-1.5 text-xs font-mono tabular-nums text-right bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                  />
                  <span className="text-xs text-slate-500 font-mono">in</span>
                </span>
                <div className="inline-flex items-center gap-1">
                  {TAB_PRESETS.map((preset) => {
                    const isActive = Math.abs(currentTabIndentIn - preset.value) <= 0.0005;
                    return (
                      <button
                        key={preset.value}
                        type="button"
                        title={preset.title}
                        onClick={() => {
                          updateTabIndentIn(preset.value);
                          setTabIndentDraft(preset.value.toFixed(3));
                        }}
                        className={`px-2 h-7 rounded text-xs font-mono tabular-nums border transition-colors ${
                          isActive
                            ? 'bg-blue-50 border-blue-500 text-blue-700 font-semibold'
                            : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
            <div className="flex items-center justify-between text-[10px] text-slate-500">
              <span>
                Tab offset: {currentTabIndentIn.toFixed(3)}&quot; ({activeTabIndentPt.toFixed(1)} pt)
              </span>
              <span>Global preference · Saved across all PDFs · 3 decimals</span>
            </div>
          </div>
        )}

        {/* Footer */}
        <div className="flex items-center justify-between pt-2 border-t border-slate-100">
          <button
            type="button"
            disabled={isAllDefault}
            onClick={onResetDefaults}
            className="px-3 py-1.5 text-xs font-medium rounded border border-slate-300 text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            Reset Defaults
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 text-xs font-semibold rounded bg-blue-600 text-white hover:bg-blue-700 transition-colors"
          >
            Done
          </button>
        </div>
      </div>
    </ModalShell>
  );
};

// =========================================================================
// FORM FIELD PROPERTIES MODAL
// =========================================================================
interface FormFieldPropertiesModalProps {
  annotation: PdfAnnotation;
  allAnnotations?: PdfAnnotation[];
  pageDimensionsPt: { width: number; height: number };
  numPages?: number;
  calculationOrder?: string[];
  onChangeCalculationOrder?: (nextOrder: string[]) => void;
  onSave: (patch: Partial<PdfAnnotation>) => void;
  onClose: () => void;
}

const FORM_FIELD_COLOR_PRESETS = [
  '#0F172A',
  '#1D4ED8',
  '#DC2626',
  '#16A34A',
  '#D97706',
  '#FFFFFF',
  'transparent',
];

const CHECK_MARK_STYLE_OPTIONS: Array<{ value: FormCheckMarkStyle; label: string }> = [
  { value: 'check', label: 'Check (\u2713)' },
  { value: 'cross', label: 'Cross (\u2715)' },
  { value: 'circle', label: 'Circle (\u25CF)' },
  { value: 'square', label: 'Square (\u25A0)' },
  { value: 'diamond', label: 'Diamond (\u25C6)' },
  { value: 'star', label: 'Star (\u2605)' },
];

export const FormFieldPropertiesModal: React.FC<FormFieldPropertiesModalProps> = ({
  annotation,
  allAnnotations = [],
  pageDimensionsPt,
  numPages = 1,
  calculationOrder,
  onChangeCalculationOrder,
  onSave,
  onClose,
}) => {
  const isTextField = annotation.type === 'form-textfield';
  const isCheckbox = annotation.type === 'form-checkbox';
  const isRadio = annotation.type === 'form-radio';
  const isCheckOrRadio = isCheckbox || isRadio;
  const isDropdown = annotation.type === 'form-dropdown';
  const isListbox = annotation.type === 'form-listbox';
  const isChoiceField = isDropdown || isListbox;
  const isButton = annotation.type === 'form-button';
  const isHezCreatedButton = isButton && annotation.formField?.originalFlags === undefined;

  const [activeTab, setActiveTab] = useState<
    'general' | 'appearance' | 'options' | 'formatCalc' | 'position'
  >('general');
  const [fieldName, setFieldName] = useState(annotation.fieldName || '');
  const [tooltip, setTooltip] = useState(annotation.formField?.tooltip || '');
  const [mappingNameAutoSync, setMappingNameAutoSync] = useState<boolean>(
    annotation.formField?.mappingNameAutoSync ?? false
  );
  const [mappingName, setMappingName] = useState<string>(() => {
    if (typeof annotation.formField?.mappingName === 'string') {
      return annotation.formField.mappingName;
    }
    if (annotation.formField?.mappingNameAutoSync) {
      return toExcelSafeMappingName(annotation.fieldName || '');
    }
    return '';
  });

  const [defaultValue, setDefaultValue] = useState(annotation.formField?.defaultValue || '');
  const [valueText, setValueText] = useState(annotation.text || '');
  const [checked, setChecked] = useState(Boolean(annotation.formField?.checked));
  const [defaultChecked, setDefaultChecked] = useState(Boolean(annotation.formField?.defaultChecked));
  const [exportValue, setExportValue] = useState(
    annotation.formField?.exportValue || (isRadio ? 'Option_1' : 'Yes')
  );
  const [markStyle, setMarkStyle] = useState<FormCheckMarkStyle>(
    annotation.formField?.markStyle || (isRadio ? 'circle' : 'check')
  );

  const [choiceOptions, setChoiceOptions] = useState<FormChoiceOption[]>(() =>
    (annotation.formField?.options || []).map((o) => ({ ...o }))
  );
  const [allowCustomText, setAllowCustomText] = useState<boolean>(
    Boolean(annotation.formField?.allowCustomText)
  );
  const [multiSelect, setMultiSelect] = useState<boolean>(
    Boolean(annotation.formField?.multiSelect)
  );
  const [selectedValues, setSelectedValues] = useState<string[]>(() =>
    annotation.formField?.selectedValues
      ? [...annotation.formField.selectedValues]
      : annotation.text
      ? [annotation.text]
      : []
  );
  const [defaultSelectedValues, setDefaultSelectedValues] = useState<string[]>(() =>
    annotation.formField?.defaultSelectedValues
      ? [...annotation.formField.defaultSelectedValues]
      : annotation.formField?.defaultValue
      ? [annotation.formField.defaultValue]
      : []
  );

  const [buttonCaption, setButtonCaption] = useState<string>(
    annotation.formField?.buttonCaption ?? 'Button'
  );
  const [buttonActionType, setButtonActionType] = useState<FormButtonActionType>(
    annotation.formField?.buttonActionType ?? 'none'
  );
  const [buttonActionUrl, setButtonActionUrl] = useState<string>(
    annotation.formField?.buttonActionUrl ?? ''
  );
  const [buttonActionPage, setButtonActionPage] = useState<number>(
    annotation.formField?.buttonActionPage ?? 1
  );

  const [readOnly, setReadOnly] = useState(Boolean(annotation.formField?.readOnly));
  const [required, setRequired] = useState(Boolean(annotation.formField?.required));
  const [noExport, setNoExport] = useState(Boolean(annotation.formField?.noExport));
  const [hidden, setHidden] = useState(Boolean(annotation.formField?.hidden));
  const [noPrint, setNoPrint] = useState(Boolean(annotation.formField?.noPrint));
  const [noView, setNoView] = useState(Boolean(annotation.formField?.noView));
  const [annotLocked, setAnnotLocked] = useState(Boolean(annotation.formField?.annotLocked));

  const [shrinkToFit, setShrinkToFit] = useState(
    Boolean(annotation.formField?.shrinkToFit) || annotation.style.fontSize === 0
  );
  const [fontFamily, setFontFamily] = useState(
    normalizeToStandardPdfFontFamily(annotation.style.fontFamily)
  );
  const [fontSize, setFontSize] = useState<number>(annotation.style.fontSize || 11);
  const [fontWeight, setFontWeight] = useState<'normal' | 'bold'>(
    annotation.style.fontWeight === 'bold' ? 'bold' : 'normal'
  );
  const [fontStyle, setFontStyle] = useState<'normal' | 'italic'>(
    annotation.style.fontStyle === 'italic' ? 'italic' : 'normal'
  );
  const [textColor, setTextColor] = useState(annotation.style.textColor || '#0F172A');

  const [strokeColor, setStrokeColor] = useState(annotation.style.strokeColor || 'transparent');
  const [borderOpacity, setBorderOpacity] = useState<number>(annotation.style.borderOpacity ?? 0);
  const [borderWidth, setBorderWidth] = useState<number>(
    annotation.formField?.borderWidth ?? annotation.style.strokeWidth ?? 0
  );
  const [borderStyle, setBorderStyle] = useState<FormBorderStyle>(
    annotation.formField?.borderStyle ??
      (annotation.style.lineStyle === 'dashed' ? 'dashed' : 'solid')
  );

  const [fillColor, setFillColor] = useState(annotation.style.fillColor || 'transparent');
  const [fillOpacity, setFillOpacity] = useState<number>(annotation.style.fillOpacity ?? 0);

  const [textAlign, setTextAlign] = useState<TextAlignment>(
    annotation.style.textAlign || annotation.textAlign || (isButton ? 'center' : 'left')
  );
  const [multiline, setMultiline] = useState(Boolean(annotation.formField?.multiline));
  const [password, setPassword] = useState(Boolean(annotation.formField?.password));
  const [scrollLongText, setScrollLongText] = useState(
    annotation.formField?.scrollLongText !== false
  );
  const [comb, setComb] = useState(Boolean(annotation.formField?.comb));
  const [fileSelect, setFileSelect] = useState(Boolean(annotation.formField?.fileSelect));
  const [doNotSpellCheck, setDoNotSpellCheck] = useState(
    Boolean(annotation.formField?.doNotSpellCheck)
  );
  const [richText, setRichText] = useState(Boolean(annotation.formField?.richText));
  const [noToggleToOff, setNoToggleToOff] = useState(
    Boolean(annotation.formField?.noToggleToOff)
  );
  const [radiosInUnison, setRadiosInUnison] = useState(
    Boolean(annotation.formField?.radiosInUnison)
  );
  const [sortOptions, setSortOptions] = useState(Boolean(annotation.formField?.sortOptions));
  const [commitOnSelChange, setCommitOnSelChange] = useState(
    Boolean(annotation.formField?.commitOnSelChange)
  );
  const [maxLengthStr, setMaxLengthStr] = useState<string>(
    annotation.formField?.maxLength ? String(annotation.formField.maxLength) : ''
  );
  const [formatRule, setFormatRule] = useState<FormFormatRule | undefined>(
    annotation.formField?.formatRule
  );
  const [validationRule, setValidationRule] = useState<FormValidationRule | undefined>(
    annotation.formField?.validationRule
  );
  const [calculationRule, setCalculationRule] = useState<FormCalculationRule | undefined>(
    annotation.formField?.calculationRule
  );
  const [rawAaScripts, setRawAaScripts] = useState<FormRawAaScripts | undefined>(
    annotation.formField?.rawAaScripts
  );
  const [draftCalculationOrder, setDraftCalculationOrder] = useState<string[] | undefined>(
    calculationOrder ? [...calculationOrder] : undefined
  );
  const [calcOrderDirty, setCalcOrderDirty] = useState(false);

  const pw = Math.max(72, pageDimensionsPt.width || 612);
  const ph = Math.max(72, pageDimensionsPt.height || 792);
  const roundPosition3 = (val: number) => Math.round(val * 1000) / 1000;
  const formatPositionDim = (ptVal: number, unit: 'pt' | 'in') =>
    Number((unit === 'in' ? ptVal / 72 : ptVal).toFixed(3)).toString();
  const [positionUnit, setPositionUnit] = useState<'pt' | 'in'>('pt');
  const [leftPt, setLeftPt] = useState<number>(() => roundPosition3(annotation.x * pw));
  const [topPt, setTopPt] = useState<number>(() => roundPosition3(annotation.y * ph));
  const [widthPt, setWidthPt] = useState<number>(() => roundPosition3(annotation.width * pw));
  const [heightPt, setHeightPt] = useState<number>(() => roundPosition3(annotation.height * ph));
  const [leftDraft, setLeftDraft] = useState<string>(() =>
    formatPositionDim(roundPosition3(annotation.x * pw), 'pt')
  );
  const [topDraft, setTopDraft] = useState<string>(() =>
    formatPositionDim(roundPosition3(annotation.y * ph), 'pt')
  );
  const [widthDraft, setWidthDraft] = useState<string>(() =>
    formatPositionDim(roundPosition3(annotation.width * pw), 'pt')
  );
  const [heightDraft, setHeightDraft] = useState<string>(() =>
    formatPositionDim(roundPosition3(annotation.height * ph), 'pt')
  );
  const handleSwitchPositionUnit = (nextUnit: 'pt' | 'in') => {
    if (nextUnit === positionUnit) return;
    setPositionUnit(nextUnit);
    setLeftDraft(formatPositionDim(leftPt, nextUnit));
    setTopDraft(formatPositionDim(topPt, nextUnit));
    setWidthDraft(formatPositionDim(widthPt, nextUnit));
    setHeightDraft(formatPositionDim(heightPt, nextUnit));
  };

  const effectiveBorderWidthForFit = getEffectiveFieldBorderWidthPt({
    strokeColor,
    strokeWidth: strokeColor !== 'transparent' ? borderWidth : 0,
  });
  const isModalSingleLineTextField = annotation.type === 'form-textfield' && !multiline;
  const isModalMultilineTextField = annotation.type === 'form-textfield' && multiline;
  const derivedAutoMaxPt = deriveAutoMaxFontSizePt(
    heightPt,
    effectiveBorderWidthForFit,
    isModalMultilineTextField
  );
  const currentAutoRenderedPt = computeFormFieldFontSizePt({
    text: isButton ? buttonCaption : valueText || defaultValue,
    boxWidthPt: Math.max(12, widthPt - (isDropdown ? 14 : isButton ? 8 : 0)),
    boxHeightPt: Math.max(4, heightPt),
    maxFontSizePt: shrinkToFit
      ? isModalMultilineTextField
        ? 0
        : derivedAutoMaxPt
      : fontSize || 11,
    shrinkToFit,
    multiline: isModalMultilineTextField,
    borderWidthPt: effectiveBorderWidthForFit,
    lineHeight: shrinkToFit && isModalMultilineTextField ? 1.12 : 1.15,
    fontFamily,
    fontWeight,
    fontStyle,
  });
  const [autoMaxDraft, setAutoMaxDraft] = useState<string>(() => String(derivedAutoMaxPt));
  const [autoMaxFocused, setAutoMaxFocused] = useState(false);

  useEffect(() => {
    if (!autoMaxFocused) {
      setAutoMaxDraft(String(derivedAutoMaxPt));
    }
  }, [derivedAutoMaxPt, autoMaxFocused]);

  const applyModalAutoMaxFontPt = (nextMaxPt: number) => {
    const clampedMax = Math.max(4, Math.min(72, Math.round(nextMaxPt * 10) / 10));
    setFontSize(clampedMax);
    if (isModalSingleLineTextField) {
      const nextHeightPt = computeBoxHeightPtForAutoMaxFont(
        clampedMax,
        effectiveBorderWidthForFit
      );
      const resized = resizeSingleLineBoxAroundBaselinePt(
        topPt,
        heightPt,
        nextHeightPt,
        effectiveBorderWidthForFit,
        ph
      );
      const nextTopRounded = roundPosition3(resized.topPt);
      const nextHeightRounded = roundPosition3(resized.heightPt);
      setTopPt(nextTopRounded);
      setHeightPt(nextHeightRounded);
      setTopDraft(formatPositionDim(nextTopRounded, positionUnit));
      setHeightDraft(formatPositionDim(nextHeightRounded, positionUnit));
    }
  };

  const linkedOtherFieldsCount = useMemo(() => {
    const trimmed = fieldName.trim();
    if (!trimmed) return 0;
    let count = 0;
    for (const a of allAnnotations) {
      if (a.id !== annotation.id && isFormFieldType(a.type) && (a.fieldName || '').trim() === trimmed) {
        count++;
      }
    }
    return count;
  }, [allAnnotations, annotation.id, fieldName]);

  const handleFieldNameChange = (nextName: string) => {
    setFieldName(nextName);
    if (mappingNameAutoSync) {
      setMappingName(toExcelSafeMappingName(nextName));
    }
  };

  const handleMappingNameChange = (nextMapName: string) => {
    setMappingName(nextMapName);
    setMappingNameAutoSync(false);
  };

  const handleSave = () => {
    const parsedMax = parseInt(maxLengthStr.trim(), 10);
    const cleanMaxLen = Number.isFinite(parsedMax) && parsedMax > 0 ? parsedMax : undefined;
    const defaultFallbackName = isRadio
      ? 'RadioGroup_1'
      : isCheckbox
      ? 'Checkbox_1'
      : isDropdown
      ? 'Dropdown_1'
      : isListbox
      ? 'ListBox_1'
      : isButton
      ? 'Button_1'
      : 'TextField_1';
    const cleanFieldName = fieldName.trim() || defaultFallbackName;
    const cleanMappingName = mappingNameAutoSync
      ? toExcelSafeMappingName(cleanFieldName)
      : mappingName.trim() || undefined;

    const cleanOptions: FormChoiceOption[] = choiceOptions.map((o, idx) => ({
      label: o.label.trim() || `Option ${idx + 1}`,
      exportValue: o.exportValue && o.exportValue.trim() ? o.exportValue.trim() : undefined,
    }));

    const cleanBorderWidth = Math.max(0, Math.min(12, borderWidth));
    const nextFormField: FormFieldConfig = {
      ...annotation.formField,
      tooltip: tooltip.trim() || undefined,
      mappingName: cleanMappingName,
      mappingNameAutoSync,
      readOnly,
      required,
      noExport,
      hidden,
      noPrint,
      noView,
      annotLocked,
      borderWidth: cleanBorderWidth,
      borderStyle,
      ...(isCheckOrRadio
        ? {
            checked,
            defaultChecked,
            exportValue: exportValue.trim() || (isRadio ? 'Option_1' : 'Yes'),
            markStyle,
            ...(isRadio ? { noToggleToOff, radiosInUnison } : {}),
          }
        : isChoiceField
        ? {
            shrinkToFit,
            options: cleanOptions,
            allowCustomText: isDropdown ? allowCustomText : false,
            sortOptions,
            commitOnSelChange,
            ...(isDropdown ? { doNotSpellCheck } : {}),
            multiSelect: isListbox ? multiSelect : false,
            selectedValues: isListbox
              ? selectedValues
              : valueText
              ? [valueText]
              : [],
            defaultValue: isListbox ? (defaultSelectedValues[0] || '') : defaultValue,
            defaultSelectedValues: isListbox
              ? defaultSelectedValues
              : defaultValue
              ? [defaultValue]
              : [],
          }
        : isButton
        ? {
            shrinkToFit,
            buttonCaption: buttonCaption,
            buttonActionType,
            buttonActionUrl: buttonActionType === 'uri' ? buttonActionUrl.trim() : undefined,
            buttonActionPage:
              buttonActionType === 'goto'
                ? Math.max(1, Math.min(Math.max(1, numPages || 999), Math.floor(buttonActionPage || 1)))
                : undefined,
          }
        : {
            shrinkToFit,
            multiline,
            password,
            scrollLongText,
            comb: comb && Boolean(cleanMaxLen) && !multiline && !password,
            fileSelect,
            doNotSpellCheck,
            richText,
            maxLength: cleanMaxLen,
            defaultValue,
            formatRule,
            validationRule,
            calculationRule,
            rawAaScripts,
          }),
    };

    const nextStyle: AnnotationStyle = {
      ...annotation.style,
      fontFamily,
      fontSize: shrinkToFit
        ? Math.max(4, Math.min(72, derivedAutoMaxPt || fontSize || 11))
        : Math.max(3, Math.min(72, fontSize || 11)),
      fontWeight,
      fontStyle,
      underline: false,
      strikethrough: false,
      textColor: textColor === 'transparent' ? '#0F172A' : textColor,
      textOpacity: 1,
      strokeColor,
      borderOpacity: strokeColor === 'transparent' ? 0 : borderOpacity,
      strokeWidth: cleanBorderWidth,
      lineStyle: borderStyle === 'dashed' ? 'dashed' : 'solid',
      fillColor,
      fillOpacity: fillColor === 'transparent' ? 0 : fillOpacity,
      textAlign,
      verticalAlign: isListbox || (!isChoiceField && !isButton && multiline) ? 'top' : 'middle',
      lineHeight: 1.15,
      opacity: 1,
    };

    const minWidthPt = isCheckOrRadio ? 6 : 12;
    const minHeightPt = isCheckOrRadio ? 6 : 10;
    const nextW = Math.max(minWidthPt / pw, Math.min(1, Math.max(minWidthPt, widthPt) / pw));
    const nextH = Math.max(minHeightPt / ph, Math.min(1, Math.max(minHeightPt, heightPt) / ph));
    const nextX = Math.max(0, Math.min(1 - nextW, leftPt / pw));
    const nextY = Math.max(0, Math.min(1 - nextH, topPt / ph));

    const resolvedText =
      isCheckOrRadio || isButton
        ? ''
        : isListbox
        ? selectedValues[0] || ''
        : cleanMaxLen && !isChoiceField
        ? valueText.slice(0, cleanMaxLen)
        : valueText;

    if (calcOrderDirty && draftCalculationOrder && onChangeCalculationOrder) {
      onChangeCalculationOrder(draftCalculationOrder);
    }
    onSave({
      fieldName: cleanFieldName,
      text: resolvedText,
      textAlign,
      x: nextX,
      y: nextY,
      width: nextW,
      height: nextH,
      style: nextStyle,
      formField: nextFormField,
    });
    onClose();
  };

  const modalTitle = isRadio
    ? 'Radio Button Properties'
    : isCheckbox
    ? 'Checkbox Properties'
    : isDropdown
    ? 'Dropdown Properties'
    : isListbox
    ? 'List Box Properties'
    : isButton
    ? 'Button Properties'
    : 'Text Field Properties';

  return (
    <ModalShell title={modalTitle} onClose={onClose} maxWidth="max-w-lg">
      <div className="space-y-3">
        {/* Tabs */}
        <div className="flex items-center gap-1 border-b border-slate-200 -mx-4 px-4 pb-2 flex-wrap">
          {(
            [
              { id: 'general', label: 'General' },
              { id: 'appearance', label: 'Appearance' },
              { id: 'options', label: 'Options' },
              ...(isTextField ? ([{ id: 'formatCalc', label: 'Format & Calc' }] as const) : []),
              { id: 'position', label: 'Position & Size' },
            ] as const
          ).map((tab) => {
            const hasActiveFormatCalc =
              tab.id === 'formatCalc' &&
              Boolean(
                (formatRule && formatRule.kind !== 'none') ||
                  validationRule ||
                  calculationRule
              );
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded transition-colors ${
                  activeTab === tab.id
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <span>{tab.label}</span>
                {hasActiveFormatCalc && (
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      activeTab === tab.id ? 'bg-white' : 'bg-blue-500'
                    }`}
                  />
                )}
              </button>
            );
          })}
        </div>

        {/* Tab Body */}
        <div className="min-h-[290px] space-y-3 pr-0.5">
          {activeTab === 'general' && (
            <div className="space-y-3">
              {/* 1. Field Name (/T) */}
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-800">
                    Field Name (<code className="text-[10px] font-mono text-slate-600">/T</code>) — Links Fields
                  </span>
                  {linkedOtherFieldsCount > 0 && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-blue-50 text-blue-700 border border-blue-200">
                      <Link2 className="w-3 h-3" />
                      Linked with {linkedOtherFieldsCount} other field{linkedOtherFieldsCount === 1 ? '' : 's'}
                    </span>
                  )}
                </div>
                <input
                  type="text"
                  value={fieldName}
                  onChange={(e) => handleFieldNameChange(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                  placeholder={
                    isRadio
                      ? 'e.g. RadioGroup_1'
                      : isCheckbox
                      ? 'e.g. Checkbox_1'
                      : isDropdown
                      ? 'e.g. Dropdown_1'
                      : isListbox
                      ? 'e.g. ListBox_1'
                      : 'e.g. TextField_1'
                  }
                />
                <p className="text-[10px] text-slate-500 leading-snug">
                  Fields with the same Field Name are linked (text/choice fields mirror values; radio buttons form a mutually exclusive group; checkboxes with the same Export Value sync together).
                </p>
              </div>

              {/* 2. Tooltip / Description (/TU) */}
              <div className="space-y-1">
                <span className="text-[11px] font-semibold text-slate-800 block">
                  Tooltip / Description (<code className="text-[10px] font-mono text-slate-600">/TU</code>)
                </span>
                <input
                  type="text"
                  value={tooltip}
                  onChange={(e) => setTooltip(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                  placeholder="Optional helper text shown on hover"
                />
                <p className="text-[10px] text-slate-500 leading-snug">
                  Shown on hover and read by screen readers. Does not link fields.
                </p>
              </div>

              {/* 3. Mapping / Export Name (/TM) */}
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-800">
                    Mapping / Export Name (<code className="text-[10px] font-mono text-slate-600">/TM</code>)
                  </span>
                  {mappingNameAutoSync && (
                    <span className="text-[10px] text-slate-400 font-medium">Auto-synced from Field Name</span>
                  )}
                </div>
                <input
                  type="text"
                  value={mappingName}
                  onChange={(e) => handleMappingNameChange(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                  placeholder="e.g. Full_Name_1"
                />
                <p className="text-[10px] text-slate-500 leading-snug">
                  Column name used when exporting form data to Excel/spreadsheets. Does not link fields.
                </p>
              </div>

              {/* Categorized General & Visibility Flags from shared catalog */}
              {(() => {
                const parsedMaxForFlag = parseInt(maxLengthStr.trim(), 10);
                const draftFlagConfig: FormFieldConfig = {
                  ...annotation.formField,
                  readOnly,
                  required,
                  noExport,
                  hidden,
                  noPrint,
                  noView,
                  annotLocked,
                  multiline,
                  password,
                  scrollLongText,
                  comb,
                  fileSelect,
                  doNotSpellCheck,
                  richText,
                  noToggleToOff,
                  radiosInUnison,
                  allowCustomText,
                  sortOptions,
                  multiSelect,
                  commitOnSelChange,
                  maxLength:
                    Number.isFinite(parsedMaxForFlag) && parsedMaxForFlag > 0
                      ? parsedMaxForFlag
                      : undefined,
                };
                const catalogGroups = getCategorizedFlagsForTypes([annotation.type], {
                  isEditableDropdown: isDropdown ? allowCustomText : undefined,
                }).filter((g) => g.category === 'general' || g.category === 'visibility');
                if (catalogGroups.length === 0) return null;
                return (
                  <div className="space-y-2.5">
                    {catalogGroups.map((group) => (
                      <div
                        key={group.category}
                        className="p-2.5 rounded-md bg-slate-50 border border-slate-200 space-y-2"
                      >
                        <div className="text-[11px] font-semibold text-slate-700">
                          {group.label} Flags
                        </div>
                        <div className="space-y-1.5">
                          {group.flags.map((def) => {
                            const checkedNow = getFormFieldFlagChecked(def.key, draftFlagConfig);
                            return (
                              <label
                                key={def.key}
                                className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer"
                              >
                                <input
                                  type="checkbox"
                                  checked={checkedNow}
                                  onChange={(e) => {
                                    const patch = buildFormFieldFlagPatch(
                                      def.key,
                                      e.target.checked
                                    );
                                    if (patch.readOnly !== undefined) setReadOnly(patch.readOnly);
                                    if (patch.required !== undefined) setRequired(patch.required);
                                    if (patch.noExport !== undefined) setNoExport(patch.noExport);
                                    if (patch.hidden !== undefined) setHidden(patch.hidden);
                                    if (patch.noPrint !== undefined) setNoPrint(patch.noPrint);
                                    if (patch.noView !== undefined) setNoView(patch.noView);
                                    if (patch.annotLocked !== undefined) {
                                      setAnnotLocked(patch.annotLocked);
                                    }
                                  }}
                                  className="mt-0.5 accent-blue-600 shrink-0"
                                />
                                <div className="leading-tight">
                                  <div className="font-medium text-slate-800">{def.label}</div>
                                  <div className="text-[10px] text-slate-500">
                                    {def.description}
                                  </div>
                                </div>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                );
              })()}
            </div>
          )}

          {activeTab === 'appearance' && (
            <div className="space-y-3">
              {!isCheckOrRadio && (
                <>
                  {/* Auto-Shrink highlighted control */}
                  <div className="p-2.5 rounded-md bg-blue-50/70 border border-blue-200 space-y-1.5">
                    <label className="flex items-center gap-2 text-xs font-semibold text-slate-900 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={shrinkToFit}
                        onChange={(e) => {
                          const nextChecked = e.target.checked;
                          setShrinkToFit(nextChecked);
                          if (nextChecked) {
                            setAutoMaxDraft(String(derivedAutoMaxPt));
                          } else if (!fontSize || fontSize <= 0) {
                            setFontSize(derivedAutoMaxPt || 11);
                          }
                        }}
                        className="accent-blue-600"
                      />
                      <span>Auto font size (Shrink text size to fit the form field)</span>
                    </label>
                    <p className="text-[10px] text-slate-600 pl-5 leading-snug">
                      Automatically scales down the text inside this box so long entries fit cleanly inside the field bounds without clipping (PDF <code className="font-mono">0 Tf</code>).
                    </p>
                    {shrinkToFit && (
                      <div className="ml-5 pt-1.5 mt-1 border-t border-blue-200/70 space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                          <span className="font-medium text-slate-700">
                            Current:{' '}
                            <span className="font-mono tabular-nums font-semibold text-blue-700">
                              {currentAutoRenderedPt} pt
                            </span>
                          </span>
                          {isModalMultilineTextField ? (
                            <span className="text-slate-600 font-mono tabular-nums">
                              Max: {derivedAutoMaxPt} pt{' '}
                              <span className="font-sans text-[10px] text-slate-500">
                                (12 pt multiline PDF cap)
                              </span>
                            </span>
                          ) : (
                            <label className="flex items-center gap-1.5">
                              <span className="font-medium text-slate-700">Max (from height):</span>
                              <input
                                type="number"
                                min={4}
                                max={72}
                                step={0.5}
                                value={autoMaxDraft}
                                onFocus={() => setAutoMaxFocused(true)}
                                onChange={(e) => {
                                  const raw = e.target.value;
                                  setAutoMaxDraft(raw);
                                  const n = parseFloat(raw);
                                  if (Number.isFinite(n) && n >= 4 && n <= 72) {
                                    applyModalAutoMaxFontPt(n);
                                  }
                                }}
                                onBlur={() => {
                                  setAutoMaxFocused(false);
                                  const n = parseFloat(autoMaxDraft);
                                  if (Number.isFinite(n) && n >= 4 && n <= 72) {
                                    applyModalAutoMaxFontPt(n);
                                  } else {
                                    setAutoMaxDraft(String(derivedAutoMaxPt));
                                  }
                                }}
                                className="w-16 px-1.5 py-0.5 text-xs font-mono tabular-nums bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                              />
                              <span className="text-[10px] text-slate-500">pt</span>
                            </label>
                          )}
                        </div>
                        {!isModalMultilineTextField && (
                          <div className="text-[10px] text-slate-500 leading-snug">
                            Adjusts field height around the writing line so Chrome/Foxit/Acrobat auto-size to this max.
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Font Controls */}
                  <div className="grid grid-cols-2 gap-2.5">
                    <label className="block space-y-1">
                      <span className="text-[11px] font-semibold text-slate-700">Font Family</span>
                      <select
                        value={fontFamily}
                        onChange={(e) => setFontFamily(e.target.value)}
                        className="w-full px-2 py-1.5 text-xs border border-slate-300 rounded bg-white focus:outline-none focus:border-blue-500"
                      >
                        <option value={STANDARD_PDF_FONT_HELVETICA}>Helvetica / Sans</option>
                        <option value={STANDARD_PDF_FONT_TIMES}>Times New Roman / Serif</option>
                        <option value={STANDARD_PDF_FONT_COURIER}>Courier / Monospace</option>
                      </select>
                    </label>

                    <label className="block space-y-1">
                      <span className="text-[11px] font-semibold text-slate-700">
                        {shrinkToFit ? 'Font Size (Auto)' : 'Font Size (pt)'}
                      </span>
                      {shrinkToFit ? (
                        <input
                          type="text"
                          readOnly
                          disabled
                          value={`Auto (Max ${derivedAutoMaxPt} pt)`}
                          className="w-full px-2 py-1.5 text-xs font-mono tabular-nums bg-slate-100 text-slate-500 border border-slate-200 rounded cursor-not-allowed"
                        />
                      ) : (
                        <input
                          type="number"
                          min={4}
                          max={72}
                          step={0.5}
                          value={fontSize || 11}
                          onChange={(e) => {
                            const n = parseFloat(e.target.value);
                            if (Number.isFinite(n)) setFontSize(n);
                          }}
                          className="w-full px-2 py-1.5 text-xs font-mono tabular-nums border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                        />
                      )}
                    </label>
                  </div>

                  {/* Font Style Buttons (Bold & Italic only — 1:1 AcroForm parity) */}
                  <div className="flex items-center gap-1.5">
                    <span className="text-[11px] font-semibold text-slate-700 mr-1">Text Style:</span>
                    <button
                      type="button"
                      onClick={() => setFontWeight((w) => (w === 'bold' ? 'normal' : 'bold'))}
                      className={`px-2.5 py-1 text-xs font-bold rounded border ${
                        fontWeight === 'bold'
                          ? 'bg-blue-50 border-blue-500 text-blue-700'
                          : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      B
                    </button>
                    <button
                      type="button"
                      onClick={() => setFontStyle((s) => (s === 'italic' ? 'normal' : 'italic'))}
                      className={`px-2.5 py-1 text-xs italic font-serif rounded border ${
                        fontStyle === 'italic'
                          ? 'bg-blue-50 border-blue-500 text-blue-700'
                          : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      I
                    </button>
                  </div>
                </>
              )}

              {/* Text / Mark Color */}
              <div className="p-2.5 rounded-md bg-slate-50 border border-slate-200 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-700">
                    {isCheckOrRadio ? 'Check / Mark Color' : 'Text Color'}
                  </span>
                  <MsPaintColorPicker
                    label={isCheckOrRadio ? 'Mark Color' : 'Text Color'}
                    value={textColor}
                    presets={['#0F172A', '#1D4ED8', '#DC2626', '#16A34A', '#475569']}
                    onChange={(c) => setTextColor(c)}
                  />
                </div>
              </div>

              {/* Border Color, Width, Style & Opacity */}
              <div className="p-2.5 rounded-md bg-slate-50 border border-slate-200 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-700">Border Color</span>
                  <MsPaintColorPicker
                    label="Border Color"
                    value={strokeColor}
                    allowTransparent
                    presets={FORM_FIELD_COLOR_PRESETS}
                    onChange={(c) => {
                      setStrokeColor(c);
                      if (c !== 'transparent') {
                        if (borderOpacity === 0) setBorderOpacity(1);
                        if (!borderWidth || borderWidth === 0) {
                          setBorderWidth(1);
                          if (!borderStyle) setBorderStyle('solid');
                        }
                      } else {
                        setBorderOpacity(0);
                        setBorderWidth(0);
                      }
                    }}
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <label className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-slate-600">Border Width</span>
                    <select
                      value={borderWidth}
                      onChange={(e) => {
                        const n = parseFloat(e.target.value);
                        if (!Number.isFinite(n)) return;
                        setBorderWidth(n);
                        if (n > 0) {
                          if (strokeColor === 'transparent') setStrokeColor('#0F172A');
                          if (borderOpacity === 0) setBorderOpacity(1);
                        } else {
                          setBorderOpacity(0);
                        }
                      }}
                      className="px-2 py-1 text-xs font-mono tabular-nums border border-slate-300 bg-white rounded"
                    >
                      {![0, 1, 2, 3].includes(borderWidth) && (
                        <option value={borderWidth}>{borderWidth} pt</option>
                      )}
                      <option value={0}>0 pt (None)</option>
                      <option value={1}>1 pt (Thin)</option>
                      <option value={2}>2 pt (Medium)</option>
                      <option value={3}>3 pt (Thick)</option>
                    </select>
                  </label>
                  <label className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-slate-600">Border Style</span>
                    <select
                      value={borderStyle}
                      onChange={(e) => {
                        const nextStyle = e.target.value as FormBorderStyle;
                        setBorderStyle(nextStyle);
                        if (borderWidth === 0) {
                          setBorderWidth(1);
                          if (strokeColor === 'transparent') setStrokeColor('#0F172A');
                          if (borderOpacity === 0) setBorderOpacity(1);
                        }
                      }}
                      className="px-2 py-1 text-xs border border-slate-300 bg-white rounded"
                    >
                      <option value="solid">Solid</option>
                      <option value="dashed">Dashed</option>
                      <option value="beveled">Beveled</option>
                      <option value="inset">Inset</option>
                      <option value="underline">Underline</option>
                    </select>
                  </label>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-[11px] text-slate-600 w-24 shrink-0">Border Opacity</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={strokeColor === 'transparent' ? 0 : borderOpacity}
                    disabled={strokeColor === 'transparent'}
                    onChange={(e) => setBorderOpacity(parseFloat(e.target.value))}
                    className="flex-1 accent-blue-600 h-1.5 cursor-pointer disabled:opacity-40"
                  />
                  <InlineEditableNumber
                    value={Math.round((strokeColor === 'transparent' ? 0 : borderOpacity) * 100)}
                    min={0}
                    max={100}
                    decimals={0}
                    suffix="%"
                    disabled={strokeColor === 'transparent'}
                    ariaLabel="Border Opacity (%)"
                    onChange={(pct) => setBorderOpacity(Math.round(pct) / 100)}
                    className="text-[11px] font-mono tabular-nums text-slate-800 w-10 text-right"
                  />
                </div>
              </div>

              {/* Fill Color & Opacity */}
              <div className="p-2.5 rounded-md bg-slate-50 border border-slate-200 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-700">Background Fill</span>
                  <MsPaintColorPicker
                    label="Fill Color"
                    value={fillColor}
                    allowTransparent
                    presets={FORM_FIELD_COLOR_PRESETS}
                    onChange={(c) => {
                      setFillColor(c);
                      if (c !== 'transparent' && fillOpacity === 0) setFillOpacity(1);
                    }}
                  />
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-[11px] text-slate-600 w-24 shrink-0">Fill Opacity</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={fillColor === 'transparent' ? 0 : fillOpacity}
                    disabled={fillColor === 'transparent'}
                    onChange={(e) => setFillOpacity(parseFloat(e.target.value))}
                    className="flex-1 accent-blue-600 h-1.5 cursor-pointer disabled:opacity-40"
                  />
                  <InlineEditableNumber
                    value={Math.round((fillColor === 'transparent' ? 0 : fillOpacity) * 100)}
                    min={0}
                    max={100}
                    decimals={0}
                    suffix="%"
                    disabled={fillColor === 'transparent'}
                    ariaLabel="Fill Opacity (%)"
                    onChange={(pct) => setFillOpacity(Math.round(pct) / 100)}
                    className="text-[11px] font-mono tabular-nums text-slate-800 w-10 text-right"
                  />
                </div>
              </div>
            </div>
          )}

          {activeTab === 'options' && (
            <div className="space-y-3">
              {isButton ? (
                <>
                  <div className="grid grid-cols-2 gap-2.5">
                    <label className="block space-y-1">
                      <span className="text-[11px] font-semibold text-slate-700">
                        Caption (<code className="text-[10px] font-mono text-slate-600">/MK /CA</code>)
                      </span>
                      <input
                        type="text"
                        value={buttonCaption}
                        onChange={(e) => setButtonCaption(e.target.value)}
                        placeholder="Button"
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                      />
                    </label>

                    <label className="block space-y-1">
                      <span className="text-[11px] font-semibold text-slate-700">
                        Click Action (<code className="text-[10px] font-mono text-slate-600">/A</code>)
                      </span>
                      <select
                        value={buttonActionType}
                        onChange={(e) => {
                          const nextAction = e.target.value as FormButtonActionType;
                          setButtonActionType(nextAction);
                          if (
                            isHezCreatedButton &&
                            (nextAction === 'reset' || nextAction === 'print')
                          ) {
                            setNoPrint(true);
                          }
                        }}
                        className="w-full px-2 py-1.5 text-xs border border-slate-300 rounded bg-white focus:outline-none focus:border-blue-500"
                      >
                        <option value="none">None</option>
                        <option value="reset">Reset Form</option>
                        <option value="print">Print</option>
                        <option value="uri">Open URL</option>
                        <option value="goto">Go to Page</option>
                      </select>
                    </label>
                  </div>

                  {buttonActionType === 'uri' && (
                    <label className="block space-y-1">
                      <span className="text-[11px] font-semibold text-slate-700">Target URL</span>
                      <input
                        type="text"
                        value={buttonActionUrl}
                        onChange={(e) => setButtonActionUrl(e.target.value)}
                        placeholder="https://example.com or mailto:user@example.com"
                        className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                      />
                      <p className="text-[10px] text-slate-500">
                        Opens externally in Fill Mode when using a valid <code className="font-mono">http://</code>, <code className="font-mono">https://</code>, or <code className="font-mono">mailto:</code> URL.
                      </p>
                    </label>
                  )}

                  {buttonActionType === 'goto' && (
                    <label className="block space-y-1">
                      <span className="text-[11px] font-semibold text-slate-700">
                        Target Page (1–{Math.max(1, numPages || 1)})
                      </span>
                      <input
                        type="number"
                        min={1}
                        max={Math.max(1, numPages || 999)}
                        value={buttonActionPage}
                        onChange={(e) => {
                          const parsed = parseInt(e.target.value, 10);
                          if (Number.isFinite(parsed)) {
                            setButtonActionPage(
                              Math.max(1, Math.min(Math.max(1, numPages || 999), parsed))
                            );
                          }
                        }}
                        className="w-28 px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                      />
                    </label>
                  )}

                  {(buttonActionType === 'reset' || buttonActionType === 'print') && (
                    <p className="text-[10px] text-slate-500 leading-snug bg-slate-50 border border-slate-200 rounded p-2">
                      {buttonActionType === 'reset'
                        ? 'Resets editable form fields to their default values in a single undoable step. Screen Only (No Print) is enabled automatically for HezPDF-created action buttons and can be toggled in the General tab.'
                        : 'Triggers the Print dialog in Fill Mode and exports a standard PDF /Named /Print action. Screen Only (No Print) is enabled automatically for HezPDF-created action buttons and can be toggled in the General tab.'}
                    </p>
                  )}

                  <div className="space-y-1">
                    <span className="text-[11px] font-semibold text-slate-700">Caption Alignment</span>
                    <div className="flex items-center gap-1.5">
                      {(['left', 'center', 'right'] as TextAlignment[]).map((al) => (
                        <button
                          key={al}
                          type="button"
                          onClick={() => setTextAlign(al)}
                          className={`px-3 py-1 text-xs font-medium capitalize rounded border ${
                            textAlign === al
                              ? 'bg-blue-50 border-blue-500 text-blue-700'
                              : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          {al}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              ) : isCheckOrRadio ? (
                <>
                  <div className="grid grid-cols-2 gap-2.5">
                    <label className="block space-y-1">
                      <span className="text-[11px] font-semibold text-slate-700">Mark Style</span>
                      <select
                        value={markStyle}
                        onChange={(e) => setMarkStyle(e.target.value as FormCheckMarkStyle)}
                        className="w-full px-2 py-1.5 text-xs border border-slate-300 rounded bg-white focus:outline-none focus:border-blue-500"
                      >
                        {CHECK_MARK_STYLE_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="block space-y-1">
                      <span className="text-[11px] font-semibold text-slate-700">Export Value</span>
                      <input
                        type="text"
                        value={exportValue}
                        onChange={(e) => setExportValue(e.target.value)}
                        placeholder={isRadio ? 'Option_1' : 'Yes'}
                        className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                      />
                    </label>
                  </div>
                  <p className="text-[10px] text-slate-500 leading-snug">
                    {isRadio
                      ? 'Radio buttons with the same Field Name form an exclusive group; each choice in the group should have its own Export Value (e.g. Option_1, Option_2).'
                      : 'Checkboxes with the same Field Name and Export Value will mirror their checked state.'}
                  </p>

                  <div className="p-2.5 rounded-md bg-slate-50 border border-slate-200 space-y-2">
                    <div className="text-[11px] font-semibold text-slate-700">State &amp; Defaults</div>
                    <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => setChecked(e.target.checked)}
                        className="accent-blue-600"
                      />
                      <span>Currently checked / selected</span>
                    </label>
                    <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={defaultChecked}
                        onChange={(e) => setDefaultChecked(e.target.checked)}
                        className="accent-blue-600"
                      />
                      <span>Checked by default (used when Reset Form is clicked)</span>
                    </label>
                  </div>

                  {isRadio &&
                    (() => {
                      const radioGroup = getCategorizedFlagsForTypes(['form-radio']).find(
                        (g) => g.category === 'radio'
                      );
                      if (!radioGroup) return null;
                      const draftRadioConfig: FormFieldConfig = {
                        ...annotation.formField,
                        noToggleToOff,
                        radiosInUnison,
                      };
                      return (
                        <div className="p-2.5 rounded-md bg-slate-50 border border-slate-200 space-y-2">
                          <div className="text-[11px] font-semibold text-slate-700">
                            {radioGroup.label} Flags
                          </div>
                          <div className="space-y-1.5">
                            {radioGroup.flags.map((def) => {
                              const checkedNow = getFormFieldFlagChecked(def.key, draftRadioConfig);
                              return (
                                <label
                                  key={def.key}
                                  className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer"
                                >
                                  <input
                                    type="checkbox"
                                    checked={checkedNow}
                                    onChange={(e) => {
                                      const patch = buildFormFieldFlagPatch(
                                        def.key,
                                        e.target.checked
                                      );
                                      if (patch.noToggleToOff !== undefined) {
                                        setNoToggleToOff(patch.noToggleToOff);
                                      }
                                      if (patch.radiosInUnison !== undefined) {
                                        setRadiosInUnison(patch.radiosInUnison);
                                      }
                                    }}
                                    className="mt-0.5 accent-blue-600 shrink-0"
                                  />
                                  <div className="leading-tight">
                                    <div className="font-medium text-slate-800">{def.label}</div>
                                    <div className="text-[10px] text-slate-500">
                                      {def.description}
                                    </div>
                                  </div>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })()}
                </>
              ) : isChoiceField ? (
                <>
                  {/* Choice Options List Editor */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold text-slate-700">
                        Choice Options (<code className="text-[10px] font-mono text-slate-600">/Opt</code>)
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setChoiceOptions((prev) => [
                            ...prev,
                            { label: `Option ${prev.length + 1}` },
                          ])
                        }
                        className="px-2 py-0.5 text-[11px] font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded"
                      >
                        + Add Option
                      </button>
                    </div>

                    <div className="max-h-40 overflow-y-auto border border-slate-200 rounded-md divide-y divide-slate-100 bg-white">
                      {choiceOptions.length === 0 ? (
                        <div className="p-3 text-center text-xs text-slate-400">
                          No options yet. Click &ldquo;+ Add Option&rdquo; to add choices.
                        </div>
                      ) : (
                        choiceOptions.map((opt, idx) => {
                          const optVal = opt.exportValue || opt.label;
                          const isDefaultOpt = isListbox
                            ? defaultSelectedValues.includes(optVal) || defaultSelectedValues.includes(opt.label)
                            : defaultValue === optVal || defaultValue === opt.label;
                          return (
                            <div key={idx} className="flex items-center gap-1.5 p-1.5 text-xs">
                              <input
                                type="text"
                                value={opt.label}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setChoiceOptions((prev) =>
                                    prev.map((item, i) => (i === idx ? { ...item, label: val } : item))
                                  );
                                }}
                                placeholder="Item Label"
                                className="flex-1 min-w-0 px-2 py-1 text-xs border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                              />
                              <input
                                type="text"
                                value={opt.exportValue || ''}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setChoiceOptions((prev) =>
                                    prev.map((item, i) =>
                                      i === idx ? { ...item, exportValue: val || undefined } : item
                                    )
                                  );
                                }}
                                placeholder="Export value (optional)"
                                className="w-36 px-2 py-1 text-xs font-mono border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                              />
                              <button
                                type="button"
                                title={isDefaultOpt ? 'Default choice (click to unset)' : 'Set as default choice'}
                                onClick={() => {
                                  if (isListbox) {
                                    if (isDefaultOpt) {
                                      setDefaultSelectedValues((prev) =>
                                        prev.filter((v) => v !== optVal && v !== opt.label)
                                      );
                                    } else {
                                      setDefaultSelectedValues((prev) =>
                                        multiSelect ? [...prev, optVal] : [optVal]
                                      );
                                    }
                                  } else {
                                    setDefaultValue(isDefaultOpt ? '' : optVal);
                                  }
                                }}
                                className={`px-1.5 py-1 text-[10px] font-semibold rounded border ${
                                  isDefaultOpt
                                    ? 'bg-blue-600 text-white border-blue-600'
                                    : 'bg-slate-50 text-slate-600 border-slate-300 hover:bg-slate-100'
                                }`}
                              >
                                Def
                              </button>
                              <button
                                type="button"
                                disabled={idx === 0}
                                title="Move Up"
                                onClick={() =>
                                  setChoiceOptions((prev) => {
                                    if (idx === 0) return prev;
                                    const copy = [...prev];
                                    const tmp = copy[idx - 1];
                                    copy[idx - 1] = copy[idx];
                                    copy[idx] = tmp;
                                    return copy;
                                  })
                                }
                                className="px-1.5 py-1 text-slate-600 hover:bg-slate-100 rounded disabled:opacity-30"
                              >
                                &uarr;
                              </button>
                              <button
                                type="button"
                                disabled={idx === choiceOptions.length - 1}
                                title="Move Down"
                                onClick={() =>
                                  setChoiceOptions((prev) => {
                                    if (idx >= prev.length - 1) return prev;
                                    const copy = [...prev];
                                    const tmp = copy[idx + 1];
                                    copy[idx + 1] = copy[idx];
                                    copy[idx] = tmp;
                                    return copy;
                                  })
                                }
                                className="px-1.5 py-1 text-slate-600 hover:bg-slate-100 rounded disabled:opacity-30"
                              >
                                &darr;
                              </button>
                              <button
                                type="button"
                                title="Remove Option"
                                onClick={() =>
                                  setChoiceOptions((prev) => prev.filter((_, i) => i !== idx))
                                }
                                className="px-1.5 py-1 text-red-600 hover:bg-red-50 rounded"
                              >
                                &times;
                              </button>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>

                  {/* Choice Behavior & Current Value */}
                  <div className="grid grid-cols-2 gap-2.5">
                    <label className="block space-y-1">
                      <span className="text-[11px] font-semibold text-slate-700">Horizontal Align</span>
                      <select
                        value={textAlign}
                        onChange={(e) => setTextAlign(e.target.value as TextAlignment)}
                        className="w-full px-2 py-1.5 text-xs border border-slate-300 rounded bg-white focus:outline-none focus:border-blue-500"
                      >
                        <option value="left">Left</option>
                        <option value="center">Center</option>
                        <option value="right">Right</option>
                      </select>
                    </label>

                    {isDropdown ? (
                      <label className="block space-y-1">
                        <span className="text-[11px] font-semibold text-slate-700">Current Selected Value</span>
                        {allowCustomText ? (
                          <input
                            type="text"
                            value={valueText}
                            onChange={(e) => setValueText(e.target.value)}
                            placeholder="Select or type custom value"
                            className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                          />
                        ) : (
                          <select
                            value={valueText}
                            onChange={(e) => setValueText(e.target.value)}
                            className="w-full px-2 py-1.5 text-xs border border-slate-300 rounded bg-white focus:outline-none focus:border-blue-500"
                          >
                            <option value="">(None)</option>
                            {choiceOptions.map((o, i) => {
                              const val = o.exportValue || o.label;
                              return (
                                <option key={i} value={val}>
                                  {o.label}
                                </option>
                              );
                            })}
                          </select>
                        )}
                      </label>
                    ) : (
                      <div className="space-y-1">
                        <span className="text-[11px] font-semibold text-slate-700 block">
                          Selected ({selectedValues.length})
                        </span>
                        <button
                          type="button"
                          onClick={() => setSelectedValues([])}
                          className="px-2.5 py-1.5 text-xs text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded"
                        >
                          Clear Current Selection
                        </button>
                      </div>
                    )}
                  </div>

                  {(() => {
                    const choiceGroup = getCategorizedFlagsForTypes([annotation.type], {
                      isEditableDropdown: isDropdown ? allowCustomText : undefined,
                    }).find((g) => g.category === 'choice');
                    if (!choiceGroup) return null;
                    const draftChoiceConfig: FormFieldConfig = {
                      ...annotation.formField,
                      allowCustomText,
                      sortOptions,
                      multiSelect,
                      doNotSpellCheck,
                      commitOnSelChange,
                    };
                    return (
                      <div className="p-2.5 rounded-md bg-slate-50 border border-slate-200 space-y-2">
                        <div className="text-[11px] font-semibold text-slate-700">
                          {choiceGroup.label} Flags
                        </div>
                        <div className="space-y-1.5">
                          {choiceGroup.flags.map((def) => {
                            const checkedNow = getFormFieldFlagChecked(def.key, draftChoiceConfig);
                            return (
                              <label
                                key={def.key}
                                className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer"
                              >
                                <input
                                  type="checkbox"
                                  checked={checkedNow}
                                  onChange={(e) => {
                                    const nextVal = e.target.checked;
                                    const patch = buildFormFieldFlagPatch(def.key, nextVal);
                                    if (patch.allowCustomText !== undefined) {
                                      setAllowCustomText(patch.allowCustomText);
                                    }
                                    if (patch.sortOptions !== undefined) {
                                      setSortOptions(patch.sortOptions);
                                    }
                                    if (patch.multiSelect !== undefined) {
                                      setMultiSelect(patch.multiSelect);
                                      if (!patch.multiSelect && selectedValues.length > 1) {
                                        setSelectedValues([selectedValues[0]]);
                                      }
                                      if (
                                        !patch.multiSelect &&
                                        defaultSelectedValues.length > 1
                                      ) {
                                        setDefaultSelectedValues([defaultSelectedValues[0]]);
                                      }
                                    }
                                    if (patch.doNotSpellCheck !== undefined) {
                                      setDoNotSpellCheck(patch.doNotSpellCheck);
                                    }
                                    if (patch.commitOnSelChange !== undefined) {
                                      setCommitOnSelChange(patch.commitOnSelChange);
                                    }
                                  }}
                                  className="mt-0.5 accent-blue-600 shrink-0"
                                />
                                <div className="leading-tight">
                                  <div className="font-medium text-slate-800">{def.label}</div>
                                  <div className="text-[10px] text-slate-500">
                                    {def.description}
                                  </div>
                                </div>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })()}
                </>
              ) : (
                <>
                  <label className="block space-y-1">
                    <span className="text-[11px] font-semibold text-slate-700">Current Text Value</span>
                    {multiline ? (
                      <textarea
                        rows={2}
                        value={valueText}
                        onChange={(e) => setValueText(e.target.value)}
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                      />
                    ) : (
                      <input
                        type="text"
                        value={valueText}
                        onChange={(e) => setValueText(e.target.value)}
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                      />
                    )}
                  </label>

                  <label className="block space-y-1">
                    <span className="text-[11px] font-semibold text-slate-700">
                      Default Value (<code className="text-[10px] font-mono text-slate-600">/DV</code>)
                    </span>
                    <input
                      type="text"
                      value={defaultValue}
                      onChange={(e) => setDefaultValue(e.target.value)}
                      placeholder="Optional PDF default value"
                      className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                    />
                  </label>

                  <div className="grid grid-cols-2 gap-2.5">
                    <label className="block space-y-1">
                      <span className="text-[11px] font-semibold text-slate-700">Horizontal Align</span>
                      <select
                        value={textAlign}
                        onChange={(e) => setTextAlign(e.target.value as TextAlignment)}
                        className="w-full px-2 py-1.5 text-xs border border-slate-300 rounded bg-white focus:outline-none focus:border-blue-500"
                      >
                        <option value="left">Left</option>
                        <option value="center">Center</option>
                        <option value="right">Right</option>
                      </select>
                    </label>

                    <label className="block space-y-1">
                      <span className="text-[11px] font-semibold text-slate-700">Character Limit (MaxLen)</span>
                      <input
                        type="number"
                        min={1}
                        max={10000}
                        placeholder="Unlimited"
                        value={maxLengthStr}
                        onChange={(e) => setMaxLengthStr(e.target.value)}
                        className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                      />
                    </label>
                  </div>

                  {(() => {
                    const textGroup = getCategorizedFlagsForTypes(['form-textfield']).find(
                      (g) => g.category === 'text'
                    );
                    if (!textGroup) return null;
                    const parsedMaxForText = parseInt(maxLengthStr.trim(), 10);
                    const hasValidMaxLen =
                      Number.isFinite(parsedMaxForText) && parsedMaxForText > 0;
                    const draftTextConfig: FormFieldConfig = {
                      ...annotation.formField,
                      multiline,
                      password,
                      comb,
                      scrollLongText,
                      doNotSpellCheck,
                      richText,
                      fileSelect,
                      maxLength: hasValidMaxLen ? parsedMaxForText : undefined,
                    };
                    return (
                      <div className="p-2.5 rounded-md bg-slate-50 border border-slate-200 space-y-2">
                        <div className="text-[11px] font-semibold text-slate-700">
                          {textGroup.label} Flags
                        </div>
                        <div className="space-y-1.5">
                          {textGroup.flags.map((def) => {
                            const checkedNow = getFormFieldFlagChecked(def.key, draftTextConfig);
                            const isCombDisabled =
                              def.key === 'comb' && (multiline || password || !hasValidMaxLen);
                            return (
                              <label
                                key={def.key}
                                className={`flex items-start gap-2 text-xs text-slate-700 ${
                                  isCombDisabled
                                    ? 'opacity-50 cursor-not-allowed'
                                    : 'cursor-pointer'
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  disabled={isCombDisabled}
                                  checked={checkedNow}
                                  onChange={(e) => {
                                    const patch = buildFormFieldFlagPatch(
                                      def.key,
                                      e.target.checked
                                    );
                                    if (patch.multiline !== undefined) {
                                      setMultiline(patch.multiline);
                                    }
                                    if (patch.password !== undefined) {
                                      setPassword(patch.password);
                                    }
                                    if (patch.comb !== undefined) {
                                      setComb(patch.comb);
                                    }
                                    if (patch.scrollLongText !== undefined) {
                                      setScrollLongText(patch.scrollLongText);
                                    }
                                    if (patch.doNotSpellCheck !== undefined) {
                                      setDoNotSpellCheck(patch.doNotSpellCheck);
                                    }
                                    if (patch.richText !== undefined) {
                                      setRichText(patch.richText);
                                    }
                                    if (patch.fileSelect !== undefined) {
                                      setFileSelect(patch.fileSelect);
                                    }
                                  }}
                                  className="mt-0.5 accent-blue-600 shrink-0"
                                />
                                <div className="leading-tight">
                                  <div className="font-medium text-slate-800">{def.label}</div>
                                  <div className="text-[10px] text-slate-500">
                                    {def.description}
                                  </div>
                                  {def.key === 'multiline' && (
                                    <div className="text-[10px] text-slate-400 italic mt-0.5">
                                      Always top-aligned (PDF standard)
                                    </div>
                                  )}
                                </div>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })()}
                </>
              )}
            </div>
          )}

          {activeTab === 'formatCalc' && isTextField && (
            <FormFormatCalcControls
              fieldName={fieldName}
              formField={{
                ...annotation.formField,
                tooltip,
                mappingName,
                readOnly,
                formatRule,
                validationRule,
                calculationRule,
                rawAaScripts,
              }}
              allAnnotations={allAnnotations}
              calculationOrder={draftCalculationOrder}
              onChangeCalculationOrder={
                onChangeCalculationOrder
                  ? (nextOrder) => {
                      setDraftCalculationOrder(nextOrder);
                      setCalcOrderDirty(true);
                    }
                  : undefined
              }
              onChangeFormField={(patch) => {
                if ('formatRule' in patch) setFormatRule(patch.formatRule);
                if ('validationRule' in patch) setValidationRule(patch.validationRule);
                if ('calculationRule' in patch) setCalculationRule(patch.calculationRule);
                if ('rawAaScripts' in patch) setRawAaScripts(patch.rawAaScripts);
                if ('readOnly' in patch && patch.readOnly !== undefined) {
                  setReadOnly(patch.readOnly);
                }
              }}
              section="all"
            />
          )}

          {activeTab === 'position' && (() => {
            const minWidthPt = isCheckOrRadio ? 6 : 12;
            const minHeightPt = isCheckOrRadio ? 6 : 10;
            const stepVal = positionUnit === 'in' ? 0.001 : 0.5;
            const minWidthDisplay =
              positionUnit === 'in' ? Number((minWidthPt / 72).toFixed(3)) : minWidthPt;
            const minHeightDisplay =
              positionUnit === 'in' ? Number((minHeightPt / 72).toFixed(3)) : minHeightPt;
            return (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[11px] text-slate-600">
                    Coordinates &amp; dimensions in{' '}
                    {positionUnit === 'in' ? 'inches (1 in = 72 pt)' : 'PDF points (1 in = 72 pt)'}{' '}
                    measured from top-left of page {annotation.pageNumber}.
                  </div>
                  <div
                    role="group"
                    aria-label="Position units"
                    className="inline-flex items-center rounded border border-slate-300 bg-slate-100 p-0.5 shrink-0"
                  >
                    {(['pt', 'in'] as const).map((unit) => (
                      <button
                        key={unit}
                        type="button"
                        aria-pressed={positionUnit === unit}
                        onClick={() => handleSwitchPositionUnit(unit)}
                        className={`px-2 py-0.5 text-[10.5px] font-mono font-semibold rounded transition-colors ${
                          positionUnit === unit
                            ? 'bg-white text-blue-700 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {unit}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <label className="block space-y-1">
                    <span className="text-[11px] font-semibold text-slate-700">
                      Left X ({positionUnit})
                    </span>
                    <input
                      type="number"
                      step={stepVal}
                      value={leftDraft}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setLeftDraft(raw);
                        const n = parseFloat(raw);
                        if (Number.isFinite(n)) {
                          setLeftPt(positionUnit === 'in' ? n * 72 : n);
                        }
                      }}
                      onBlur={() => setLeftDraft(formatPositionDim(leftPt, positionUnit))}
                      className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-[11px] font-semibold text-slate-700">
                      Top Y ({positionUnit})
                    </span>
                    <input
                      type="number"
                      step={stepVal}
                      value={topDraft}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setTopDraft(raw);
                        const n = parseFloat(raw);
                        if (Number.isFinite(n)) {
                          setTopPt(positionUnit === 'in' ? n * 72 : n);
                        }
                      }}
                      onBlur={() => setTopDraft(formatPositionDim(topPt, positionUnit))}
                      className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-[11px] font-semibold text-slate-700">
                      Width ({positionUnit})
                    </span>
                    <input
                      type="number"
                      min={minWidthDisplay}
                      step={stepVal}
                      value={widthDraft}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setWidthDraft(raw);
                        const n = parseFloat(raw);
                        if (Number.isFinite(n)) {
                          setWidthPt(positionUnit === 'in' ? n * 72 : n);
                        }
                      }}
                      onBlur={() => setWidthDraft(formatPositionDim(widthPt, positionUnit))}
                      className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-[11px] font-semibold text-slate-700">
                      Height ({positionUnit})
                    </span>
                    <input
                      type="number"
                      min={minHeightDisplay}
                      step={stepVal}
                      value={heightDraft}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setHeightDraft(raw);
                        const n = parseFloat(raw);
                        if (Number.isFinite(n)) {
                          setHeightPt(positionUnit === 'in' ? n * 72 : n);
                        }
                      }}
                      onBlur={() => setHeightDraft(formatPositionDim(heightPt, positionUnit))}
                      className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                    />
                  </label>
                </div>
              </div>
            );
          })()}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 border border-slate-300 rounded-md"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSave}
            className="px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md"
          >
            Apply Properties
          </button>
        </div>
      </div>
    </ModalShell>
  );
};

// =========================================================================
// INSERTION MODE MODAL
// =========================================================================
export const InsertionModeModal: React.FC<{
  currentPage: number;
  numPages: number;
  importedGroupCount?: number;
  onImportFiles: (placement: 'start' | 'after-current' | 'end') => void;
  onOpenPageGroups?: () => void;
  onTurnOff: () => void;
  onClose: () => void;
}> = ({
  currentPage,
  numPages,
  importedGroupCount = 0,
  onImportFiles,
  onOpenPageGroups,
  onTurnOff,
  onClose,
}) => {
  const [placement, setPlacement] = useState<'start' | 'after-current' | 'end'>('end');

  useEffect(() => {
    if (numPages <= 1 && placement === 'after-current') {
      setPlacement('end');
    }
  }, [numPages, placement]);

  return (
    <ModalShell title="Insertion Mode Active" onClose={onClose} maxWidth="max-w-md">
      <div className="space-y-4">
        <div className="p-3 rounded-lg bg-blue-50 border border-blue-200 text-xs text-blue-950 leading-relaxed space-y-1.5">
          <div>
            <strong>Insertion Mode is ON.</strong> Drag and drop PDF files onto the viewport to
            reveal contextual drop zones:
          </div>
          {numPages <= 1 ? (
            <ul className="text-[11px] text-blue-900 space-y-0.5 pl-3 list-disc">
              <li>
                <strong>Top Half (50%):</strong> Insert at the start (before Page 1)
              </li>
              <li>
                <strong>Bottom Half (50%):</strong> Insert at the end (after Page 1)
              </li>
            </ul>
          ) : (
            <ul className="text-[11px] text-blue-900 space-y-0.5 pl-3 list-disc">
              <li>
                <strong>Top Zone:</strong> Insert at the start (before Page 1)
              </li>
              <li>
                <strong>Middle Zone:</strong> Aligns dynamically to visible page seams to insert
                between pages (or merges cleanly when no seam is visible on the first/last page)
              </li>
              <li>
                <strong>Bottom Zone:</strong> Insert at the end (after Page {numPages})
              </li>
            </ul>
          )}
        </div>

        <div className="space-y-1.5">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            Import Placement (for file picker)
          </div>
          <div className={`grid gap-1.5 ${numPages > 1 ? 'grid-cols-3' : 'grid-cols-2'}`}>
            <button
              type="button"
              onClick={() => setPlacement('start')}
              className={`py-1.5 px-2 rounded border text-xs font-medium transition-colors ${
                placement === 'start'
                  ? 'bg-blue-50 border-blue-500 text-blue-700'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              At Start
            </button>
            {numPages > 1 && (
              <button
                type="button"
                onClick={() => setPlacement('after-current')}
                className={`py-1.5 px-2 rounded border text-xs font-medium transition-colors tabular-nums ${
                  placement === 'after-current'
                    ? 'bg-blue-50 border-blue-500 text-blue-700'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                }`}
              >
                After p. {currentPage}
              </button>
            )}
            <button
              type="button"
              onClick={() => setPlacement('end')}
              className={`py-1.5 px-2 rounded border text-xs font-medium transition-colors ${
                placement === 'end'
                  ? 'bg-blue-50 border-blue-500 text-blue-700'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              At End
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2">
          <button
            type="button"
            onClick={() => onImportFiles(placement)}
            className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-sm transition-colors"
          >
            <Upload className="w-4 h-4" />
            <span>Import PDF Files...</span>
          </button>
          {onOpenPageGroups && (
            <button
              type="button"
              onClick={onOpenPageGroups}
              className="w-full flex items-center justify-center gap-2 py-2 px-4 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium transition-colors tabular-nums"
            >
              <FolderKanban className="w-3.5 h-3.5" />
              <span>View Page Groups ({importedGroupCount})</span>
            </button>
          )}
          <button
            type="button"
            onClick={onTurnOff}
            className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-md bg-red-600 hover:bg-red-700 text-white text-xs font-semibold shadow-sm transition-colors"
          >
            <Power className="w-4 h-4" />
            <span>Turn off Inserting Mode</span>
          </button>
        </div>
      </div>
    </ModalShell>
  );
};

// =========================================================================
// PDF EXPORT DIAGNOSTIC MODAL
// =========================================================================
export const ExportDiagnosticModal: React.FC<{
  report: ExportDiagnosticReport;
  onClose: () => void;
}> = ({ report, onClose }) => {
  const [copied, setCopied] = useState(false);

  const formattedReport = useMemo(() => {
    const lines: string[] = [
      '=== HezPDF Export Diagnostic Report ===',
      `Timestamp: ${new Date(report.timestamp).toISOString()}`,
      `Operation: ${report.operation}`,
      `Error: ${report.errorName}: ${report.errorMessage}`,
      '',
      '--- Document State ---',
      `File Name: ${report.fileName}`,
      `Pages: ${report.pageCount}`,
      `PDF Bytes: ${report.pdfByteLength}`,
      `Annotations: ${report.annotationCount}`,
      `Type Counts: ${JSON.stringify(report.annotationTypeCounts)}`,
    ];
    if (report.failingAnnotationId) {
      lines.push('', '--- Failing Annotation Context ---');
      lines.push(`ID: ${report.failingAnnotationId}`);
      if (report.failingAnnotationType) lines.push(`Type: ${report.failingAnnotationType}`);
      if (report.failingAnnotationPage !== undefined) {
        lines.push(`Page: ${report.failingAnnotationPage}`);
      }
      if (report.failingTextSample) {
        lines.push(`Text Sample: ${JSON.stringify(report.failingTextSample)}`);
      }
      if (report.failingCharCodes && report.failingCharCodes.length > 0) {
        lines.push(
          `Special / Non-WinAnsi Chars: ${report.failingCharCodes
            .map((c) => `${JSON.stringify(c.char)} (${c.codeHex} @${c.index})`)
            .join(', ')}`
        );
      }
    }
    if (report.stepLogs.length > 0) {
      lines.push('', '--- Step Logs ---', ...report.stepLogs);
    }
    if (report.stack) {
      lines.push('', '--- Stack Trace ---', report.stack);
    }
    return lines.join('\n');
  }, [report]);

  const handleCopy = () => {
    navigator.clipboard
      ?.writeText(formattedReport)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1800);
      })
      .catch(() => {});
  };

  return (
    <ModalShell title="PDF Export Error Diagnostics" onClose={onClose} maxWidth="max-w-2xl">
      <div className="space-y-3.5 pr-1">
        <div className="p-3 rounded-lg bg-red-50 border border-red-200 flex items-start gap-2.5">
          <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="text-xs font-bold text-red-900">
              {report.operation === 'extract-export' ? 'Extract & Export' : 'PDF Export'} Failed ({report.errorName})
            </div>
            <div className="text-xs text-red-800 break-words font-medium">{report.errorMessage}</div>
            <div className="text-[10px] text-red-600 font-mono">
              {new Date(report.timestamp).toLocaleString()}
            </div>
          </div>
        </div>

        {/* Document State Summary */}
        <div className="p-2.5 rounded-md bg-slate-50 border border-slate-200 space-y-1.5">
          <div className="text-[11px] font-semibold text-slate-800">Document State Snapshot</div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-3 gap-y-1 text-[11px]">
            <div>
              <span className="text-slate-500">File: </span>
              <span className="font-mono text-slate-800 break-all">{report.fileName}</span>
            </div>
            <div>
              <span className="text-slate-500">Pages: </span>
              <span className="font-mono text-slate-800">{report.pageCount}</span>
            </div>
            <div>
              <span className="text-slate-500">Markups: </span>
              <span className="font-mono text-slate-800">{report.annotationCount}</span>
            </div>
            <div>
              <span className="text-slate-500">PDF Size: </span>
              <span className="font-mono text-slate-800">
                {(report.pdfByteLength / 1024).toFixed(1)} KB
              </span>
            </div>
          </div>
          {Object.keys(report.annotationTypeCounts).length > 0 && (
            <div className="text-[10px] text-slate-600 font-mono pt-1 border-t border-slate-200/70">
              Breakdown:{' '}
              {Object.entries(report.annotationTypeCounts)
                .map(([k, v]) => `${k}: ${v}`)
                .join(' · ')}
            </div>
          )}
        </div>

        {/* Annotation Context (if failure occurred inside a specific annotation) */}
        {report.failingAnnotationId && (
          <div className="p-2.5 rounded-md bg-amber-50 border border-amber-200 space-y-1.5 text-[11px]">
            <div className="font-semibold text-amber-900">Failing Annotation Context</div>
            <div className="grid grid-cols-3 gap-2 font-mono text-amber-950">
              <div>ID: {report.failingAnnotationId}</div>
              <div>Type: {report.failingAnnotationType || 'unknown'}</div>
              <div>Page: {report.failingAnnotationPage ?? '?'}</div>
            </div>
            {report.failingTextSample && (
              <div className="text-amber-900">
                <span className="font-semibold">Text Sample: </span>
                <code className="bg-white/80 px-1.5 py-0.5 rounded border border-amber-200 break-all">
                  {report.failingTextSample}
                </code>
              </div>
            )}
            {report.failingCharCodes && report.failingCharCodes.length > 0 && (
              <div className="text-amber-900">
                <span className="font-semibold">Special / Non-WinAnsi Chars: </span>
                <code className="bg-white/80 px-1.5 py-0.5 rounded border border-amber-200 break-all">
                  {report.failingCharCodes
                    .map((c) => `${JSON.stringify(c.char)} [${c.codeHex} @${c.index}]`)
                    .join(', ')}
                </code>
              </div>
            )}
          </div>
        )}

        {/* Execution Step Logs */}
        {report.stepLogs.length > 0 && (
          <div className="space-y-1">
            <div className="text-[11px] font-semibold text-slate-700">Export Pipeline Logs</div>
            <pre className="p-2.5 rounded-md bg-slate-900 text-slate-100 text-[10px] font-mono max-h-36 overflow-auto whitespace-pre-wrap leading-relaxed">
              {report.stepLogs.join('\n')}
            </pre>
          </div>
        )}

        {/* Stack Trace */}
        {report.stack && (
          <div className="space-y-1">
            <div className="text-[11px] font-semibold text-slate-700">Stack Trace</div>
            <pre className="p-2.5 rounded-md bg-slate-100 border border-slate-200 text-slate-800 text-[10px] font-mono max-h-40 overflow-auto whitespace-pre-wrap break-words leading-relaxed">
              {report.stack}
            </pre>
          </div>
        )}

        <div className="flex items-center justify-between pt-2 border-t border-slate-200">
          <button
            type="button"
            onClick={handleCopy}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-300 rounded-md"
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-600" />
                <span>Copied Report</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                <span>Copy Diagnostic Report</span>
              </>
            )}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 text-xs font-semibold text-white bg-slate-800 hover:bg-slate-900 rounded-md"
          >
            Close
          </button>
        </div>
      </div>
    </ModalShell>
  );
};

// =========================================================================
// PDF EXPORT SANITIZATION NOTICE MODAL
// =========================================================================
export const ExportSanitizationModal: React.FC<{
  summary: ExportSanitizationSummary;
  onClose: () => void;
}> = ({ summary, onClose }) => {
  const opLabel =
    summary.operation === 'extract-export'
      ? 'Extract & Export PDF'
      : summary.operation === 'flatten-pdf'
      ? 'Flatten PDF'
      : 'Export PDF';

  return (
    <ModalShell
      title="Characters Sanitized During PDF Export"
      onClose={onClose}
      maxWidth="max-w-2xl"
    >
      <div className="space-y-4 pr-1">
        <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-200 flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="text-sm font-bold text-amber-950">
              {opLabel} Completed with Character Sanitization
            </div>
            <p className="text-xs text-amber-900 leading-relaxed">
              Your file <span className="font-mono font-semibold">{summary.fileName}</span> was
              exported safely. Because standard PDF fonts use <span className="font-semibold">WinAnsi</span>{' '}
              encoding, unsupported characters (such as emojis, special symbols, or non-WinAnsi accents)
              found in {summary.totalAffectedAnnotations}{' '}
              {summary.totalAffectedAnnotations === 1 ? 'annotation' : 'annotations'} were cleaned to
              prevent PDF encoding errors.
            </p>
          </div>
        </div>

        {/* Summary Metrics */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <div className="p-2.5 rounded-md bg-slate-50 border border-slate-200">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              Affected Markups
            </div>
            <div className="text-lg font-bold text-slate-900 mt-0.5">
              {summary.totalAffectedAnnotations}
            </div>
          </div>
          <div className="p-2.5 rounded-md bg-red-50/70 border border-red-200">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-red-700">
              Unsupported Characters Removed
            </div>
            <div className="text-lg font-bold text-red-900 mt-0.5">
              {summary.allStrippedOutliers.length}
            </div>
          </div>
          <div className="p-2.5 rounded-md bg-blue-50/70 border border-blue-200">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-blue-700">
              Accents Normalized (NFD)
            </div>
            <div className="text-lg font-bold text-blue-900 mt-0.5">
              {summary.allDiacriticFallbacks.length}
            </div>
          </div>
        </div>

        {/* Stripped Outliers List */}
        {summary.allStrippedOutliers.length > 0 && (
          <div className="p-3 rounded-md bg-white border border-slate-200 space-y-2">
            <div className="text-xs font-semibold text-slate-800">
              Removed Unsupported Characters ({summary.allStrippedOutliers.length})
            </div>
            <div className="flex flex-wrap gap-1.5">
              {summary.allStrippedOutliers.map((ch, idx) => {
                const cp = ch.codePointAt(0);
                const hex = cp !== undefined ? `U+${cp.toString(16).toUpperCase().padStart(4, '0')}` : '';
                return (
                  <span
                    key={`${ch}-${idx}`}
                    className="inline-flex items-center gap-1.5 px-2 py-1 rounded bg-red-50 border border-red-200 text-xs text-red-900 font-mono"
                  >
                    <span className="font-sans text-sm leading-none">{ch}</span>
                    {hex && <span className="text-[10px] text-red-600">{hex}</span>}
                  </span>
                );
              })}
            </div>
          </div>
        )}

        {/* Diacritic NFD Fallbacks List */}
        {summary.allDiacriticFallbacks.length > 0 && (
          <div className="p-3 rounded-md bg-white border border-slate-200 space-y-2">
            <div className="text-xs font-semibold text-slate-800">
              Diacritic Fallbacks Applied ({summary.allDiacriticFallbacks.length})
            </div>
            <div className="flex flex-wrap gap-1.5">
              {summary.allDiacriticFallbacks.map((entry, idx) => (
                <span
                  key={`${entry.from}-${entry.to}-${idx}`}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-blue-50 border border-blue-200 text-xs font-mono text-blue-900"
                >
                  <span>{entry.from}</span>
                  <span className="text-blue-500">&rarr;</span>
                  <span className="font-semibold">{entry.to}</span>
                </span>
              ))}
            </div>
          </div>
        )}

        {/* Control chars note */}
        {summary.totalStrippedControls > 0 && (
          <div className="p-2.5 rounded-md bg-slate-50 border border-slate-200 text-xs text-slate-700">
            Stripped <span className="font-semibold">{summary.totalStrippedControls}</span>{' '}
            unsupported control character(s) during export flattening.
          </div>
        )}

        {/* Per-annotation details */}
        {summary.entries.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-xs font-semibold text-slate-800">
              Sanitized Annotations ({summary.entries.length})
            </div>
            <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
              {summary.entries.map((item) => (
                <div
                  key={item.annotationId}
                  className="p-2.5 rounded-md bg-slate-50 border border-slate-200 text-[11px] space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900">
                      Page {item.pageNumber} &middot; {item.annotationType}
                    </span>
                    <span className="font-mono text-[10px] text-slate-500">
                      {item.annotationId}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-2 text-[11px]">
                    {item.strippedOutliers.length > 0 && (
                      <span className="text-red-700 font-medium">
                        Removed: {item.strippedOutliers.join(', ')}
                      </span>
                    )}
                    {item.diacriticFallbacks.length > 0 && (
                      <span className="text-blue-700 font-medium">
                        Normalized:{' '}
                        {item.diacriticFallbacks.map((f) => `${f.from}->${f.to}`).join(', ')}
                      </span>
                    )}
                    {item.strippedControlCount > 0 && (
                      <span className="text-slate-600">
                        Controls cleaned: {item.strippedControlCount}
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1 border-t border-slate-200/80">
                    <div className="bg-white px-2 py-1 rounded border border-slate-200 text-slate-600 break-words">
                      <span className="text-[10px] font-semibold text-slate-400 uppercase block">
                        Before
                      </span>
                      <span className="font-mono text-[10px]">{item.originalSample || '(empty)'}</span>
                    </div>
                    <div className="bg-white px-2 py-1 rounded border border-slate-200 text-slate-900 break-words">
                      <span className="text-[10px] font-semibold text-emerald-600 uppercase block">
                        Exported As
                      </span>
                      <span className="font-mono text-[10px]">{item.cleanedSample || '(empty)'}</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Layout overflow diagnostics (text exceeded fixed box or page bounds; preserved without truncation) */}
        {summary.layoutWarnings && summary.layoutWarnings.length > 0 && (
          <div className="p-3 rounded-md bg-amber-50/70 border border-amber-200 space-y-1.5">
            <div className="text-xs font-semibold text-amber-900">
              Layout &amp; Fit Notices ({summary.layoutWarnings.length})
            </div>
            <div className="space-y-1 max-h-36 overflow-y-auto pr-1">
              {summary.layoutWarnings.map((lw, idx) => (
                <div
                  key={`${lw.annotationId}-${lw.reason}-${idx}`}
                  className="text-[11px] text-amber-950 bg-white/80 px-2 py-1 rounded border border-amber-200/80"
                >
                  {lw.message}
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="flex justify-end pt-2 border-t border-slate-200">
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md shadow-xs"
          >
            Got It
          </button>
        </div>
      </div>
    </ModalShell>
  );
};

// =========================================================================
// PDF PASSWORD PROMPT MODAL (Tier 2 / Tier 3 Decryption)
// =========================================================================
export const PdfPasswordModal: React.FC<{
  fileName: string;
  isRetry: boolean;
  onSubmit: (password: string) => void;
  onCancel: () => void;
}> = ({ fileName, isRetry, onSubmit, onCancel }) => {
  const [password, setPassword] = useState<string>('');
  const [showPassword, setShowPassword] = useState<boolean>(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setPassword('');
    const t = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 30);
    return () => window.clearTimeout(t);
  }, [fileName, isRetry]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!password) return;
    onSubmit(password);
  };

  return (
    <ModalShell title="Password Required" onClose={onCancel} maxWidth="max-w-md">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="flex items-start gap-3 p-3 rounded-lg bg-slate-50 border border-slate-200">
          <div className="w-8 h-8 rounded-md bg-blue-100 text-blue-700 flex items-center justify-center shrink-0">
            <Lock className="w-4 h-4" />
          </div>
          <div className="min-w-0 flex-1 space-y-1">
            <div className="text-xs font-semibold text-slate-900 truncate" title={fileName}>
              {fileName}
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              This PDF is encrypted with a document open password. Enter the password to decrypt
              and normalize it for editing.
            </p>
          </div>
        </div>

        {isRetry && (
          <div className="p-2.5 rounded-md bg-red-50 border border-red-200 flex items-center gap-2 text-xs text-red-800 font-medium">
            <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
            <span>Incorrect password. Please try again.</span>
          </div>
        )}

        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1.5">
            PDF Password
          </label>
          <div className="relative flex items-center">
            <input
              ref={inputRef}
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  onCancel();
                }
              }}
              placeholder="Enter document password..."
              autoComplete="off"
              className="w-full pr-9 pl-3 py-2 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-blue-500"
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              title={showPassword ? 'Hide password' : 'Show password'}
              className="absolute right-2 p-1 text-slate-400 hover:text-slate-700 rounded"
            >
              {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
          <button
            type="button"
            onClick={onCancel}
            className="px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!password}
            className="px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md disabled:opacity-50"
          >
            Unlock PDF
          </button>
        </div>
      </form>
    </ModalShell>
  );
};

// =========================================================================
// PRINT SPECIAL CHARACTERS COMPATIBILITY PROMPT MODAL
// =========================================================================
export const PrintSanitizationModal: React.FC<{
  summary: ExportSanitizationSummary;
  isRenderingExact: boolean;
  onPrintFast: () => void;
  onPrintExact: () => void;
  onCancel: () => void;
}> = ({ summary, isRenderingExact, onPrintFast, onPrintExact, onCancel }) => {
  return (
    <ModalShell
      title="Special Characters Found Before Printing"
      onClose={isRenderingExact ? () => undefined : onCancel}
      maxWidth="max-w-xl"
    >
      <div className="space-y-4 pr-1">
        <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-200 flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="text-sm font-bold text-amber-950">
              Some markups contain characters that fast PDF printing cannot display directly
            </div>
            <p className="text-xs text-amber-900 leading-relaxed">
              We found special symbols, emojis, or accented letters in{' '}
              <span className="font-semibold">
                {summary.totalAffectedAnnotations}{' '}
                {summary.totalAffectedAnnotations === 1 ? 'markup' : 'markups'}
              </span>
              . Choose <span className="font-semibold">Print Fast</span> to simplify or skip those
              characters, or choose{' '}
              <span className="font-semibold">Print Exactly As Shown</span> to print every page
              exactly as it appears on screen (takes a moment longer).
            </p>
          </div>
        </div>

        {summary.entries.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-xs font-semibold text-slate-800">
              Affected Markups ({summary.entries.length})
            </div>
            <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
              {summary.entries.map((item) => (
                <div
                  key={item.annotationId}
                  className="p-2.5 rounded-md bg-slate-50 border border-slate-200 text-xs space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900">
                      Page {item.pageNumber} &middot; {item.annotationType}
                    </span>
                  </div>
                  <div className="bg-white px-2.5 py-1.5 rounded border border-slate-200 text-slate-800 break-words">
                    {item.originalSample || '(empty)'}
                  </div>
                  <div className="flex flex-wrap gap-2 text-[11px]">
                    {item.strippedOutliers.length > 0 && (
                      <span className="text-red-700 font-medium">
                        Would be skipped: {item.strippedOutliers.join(', ')}
                      </span>
                    )}
                    {item.diacriticFallbacks.length > 0 && (
                      <span className="text-blue-700 font-medium">
                        Would be simplified:{' '}
                        {item.diacriticFallbacks.map((f) => `${f.from} \u2192 ${f.to}`).join(', ')}
                      </span>
                    )}
                    {item.strippedControlCount > 0 && (
                      <span className="text-slate-600">
                        Hidden formatting characters removed: {item.strippedControlCount}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 pt-2.5 border-t border-slate-200">
          <button
            type="button"
            disabled={isRenderingExact}
            onClick={onCancel}
            className="px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={isRenderingExact}
            onClick={onPrintFast}
            className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 border border-slate-300 rounded-md disabled:opacity-50"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>Print Fast (Adjust Characters)</span>
          </button>
          <button
            type="button"
            disabled={isRenderingExact}
            onClick={onPrintExact}
            className="flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md shadow-xs disabled:opacity-70"
          >
            {isRenderingExact ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Printer className="w-3.5 h-3.5" />
            )}
            <span>
              {isRenderingExact
                ? 'Preparing Exact Print...'
                : 'Print Exactly As Shown (Slower)'}
            </span>
          </button>
        </div>
      </div>
    </ModalShell>
  );
};

// =========================================================================
// PRINT PAGES MODAL (Universal HTML-Iframe Canvas Print Pipeline)
// =========================================================================
export const PrintPagesModal: React.FC<{
  open: boolean;
  currentPage: number;
  numPages: number;
  pageQueues: PageQueue[];
  activePageQueueId: string | null;
  isPreparing: boolean;
  progress: { current: number; total: number } | null;
  onCancelPrepare: () => void;
  onPrint: (params: {
    pages: number[];
    includeMarkups: boolean;
    quality: 'standard' | 'high';
  }) => void;
  onClose: () => void;
}> = ({
  open,
  currentPage,
  numPages,
  pageQueues,
  activePageQueueId,
  isPreparing,
  progress,
  onCancelPrepare,
  onPrint,
  onClose,
}) => {
  const queuesWithPages = useMemo(
    () => pageQueues.filter((q) => q.pages.length > 0),
    [pageQueues]
  );

  const [scope, setScope] = useState<'current' | 'all' | 'queue' | 'custom'>(() =>
    numPages > 10 ? 'current' : 'all'
  );
  const [selectedQueueId, setSelectedQueueId] = useState<string>(() => {
    if (activePageQueueId && queuesWithPages.some((q) => q.id === activePageQueueId)) {
      return activePageQueueId;
    }
    return queuesWithPages[0]?.id ?? '';
  });
  const [customRange, setCustomRange] = useState<string>(`${Math.max(1, currentPage)}`);
  const [includeMarkups, setIncludeMarkups] = useState<boolean>(true);
  const [quality, setQuality] = useState<'standard' | 'high'>('standard');
  const wasOpenRef = useRef<boolean>(false);

  // Smart defaults ONLY when modal transitions false -> true
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;

    setScope(numPages > 10 ? 'current' : 'all');
    const clampedCurrent = Math.min(Math.max(1, currentPage), Math.max(1, numPages));
    setCustomRange(`${clampedCurrent}`);
    setIncludeMarkups(true);
    setQuality('standard');
    const preferredQueueId =
      activePageQueueId && queuesWithPages.some((q) => q.id === activePageQueueId)
        ? activePageQueueId
        : queuesWithPages[0]?.id ?? '';
    setSelectedQueueId(preferredQueueId);
  }, [open, numPages, currentPage, activePageQueueId, queuesWithPages]);

  // Keep selectedQueueId valid if queues change
  useEffect(() => {
    if (queuesWithPages.length === 0) {
      setSelectedQueueId('');
      if (scope === 'queue') {
        setScope(numPages > 10 ? 'current' : 'all');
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
  }, [queuesWithPages, selectedQueueId, activePageQueueId, scope, numPages]);

  const selectedQueue = useMemo(
    () => queuesWithPages.find((q) => q.id === selectedQueueId) ?? queuesWithPages[0] ?? null,
    [queuesWithPages, selectedQueueId]
  );

  const customPages = useMemo(
    () => (numPages > 0 ? parsePageRange(customRange, numPages) : []),
    [customRange, numPages]
  );

  const resolvedPages = useMemo(() => {
    if (numPages <= 0) return [];
    if (scope === 'current') {
      const p = Math.min(Math.max(1, currentPage), numPages);
      return [p];
    }
    if (scope === 'all') {
      return Array.from({ length: numPages }, (_, i) => i + 1);
    }
    if (scope === 'queue') {
      if (!selectedQueue) return [];
      return Array.from(
        new Set(selectedQueue.pages.filter((p) => p >= 1 && p <= numPages))
      ).sort((a, b) => a - b);
    }
    return customPages;
  }, [scope, currentPage, numPages, selectedQueue, customPages]);

  // Press Enter to print when idle and not focused on a button/select/link
  useEffect(() => {
    if (!open || isPreparing) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.key !== 'Enter' ||
        e.defaultPrevented ||
        e.shiftKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey
      ) {
        return;
      }
      if (resolvedPages.length === 0) return;
      const activeEl = document.activeElement as HTMLElement | null;
      const tag = activeEl?.tagName;
      if (tag === 'BUTTON' || tag === 'A' || tag === 'SELECT') {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      onPrint({ pages: resolvedPages, includeMarkups, quality });
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, isPreparing, resolvedPages, includeMarkups, quality, onPrint]);

  if (!open) return null;

  const progressCurrent = progress?.current ?? 0;
  const progressTotal = progress?.total ?? Math.max(1, resolvedPages.length);
  const progressPct =
    progressTotal > 0 ? Math.min(100, Math.round((progressCurrent / progressTotal) * 100)) : 0;

  return (
    <ModalShell
      title="Print Pages"
      onClose={isPreparing ? onCancelPrepare : onClose}
      maxWidth="max-w-md"
      overlayId="print-pages-modal"
    >
      <div className="space-y-4">
        <div className={isPreparing ? 'space-y-4 opacity-60 pointer-events-none select-none' : 'space-y-4'}>
          {/* Pages to Print */}
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-slate-700">
              Pages to Print
            </label>

            {/* 1. Current page */}
            <label
              className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg border cursor-pointer transition-colors ${
                scope === 'current'
                  ? 'border-blue-500 bg-blue-50/50'
                  : 'border-slate-200 bg-white hover:bg-slate-50'
              }`}
            >
              <div className="flex items-center gap-2">
                <input
                  type="radio"
                  name="hez-print-scope"
                  checked={scope === 'current'}
                  disabled={isPreparing}
                  onChange={() => setScope('current')}
                  className="accent-blue-600"
                />
                <span className="text-xs font-medium text-slate-900">Current page</span>
              </div>
              <span className="text-[11px] font-mono tabular-nums text-slate-500">
                Page {currentPage}
              </span>
            </label>

            {/* 2. All pages */}
            <div
              className={`px-3 py-2 rounded-lg border transition-colors ${
                scope === 'all'
                  ? 'border-blue-500 bg-blue-50/50'
                  : 'border-slate-200 bg-white hover:bg-slate-50'
              }`}
            >
              <label className="flex items-center justify-between gap-2 cursor-pointer">
                <div className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="hez-print-scope"
                    checked={scope === 'all'}
                    disabled={isPreparing}
                    onChange={() => setScope('all')}
                    className="accent-blue-600"
                  />
                  <span className="text-xs font-medium text-slate-900">All pages</span>
                </div>
                <span className="text-[11px] font-mono tabular-nums text-slate-500">
                  1–{numPages}
                </span>
              </label>
              {numPages > 25 && scope === 'all' && (
                <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-amber-700 bg-amber-50 border border-amber-200/80 rounded px-2 py-1">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-600" />
                  <span>Preparing {numPages} pages for print may take a moment.</span>
                </div>
              )}
            </div>

            {/* 3. Page Queue */}
            <div
              className={`px-3 py-2 rounded-lg border transition-colors ${
                queuesWithPages.length === 0
                  ? 'border-slate-200 bg-slate-50/70 opacity-70'
                  : scope === 'queue'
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
                    name="hez-print-scope"
                    checked={scope === 'queue'}
                    disabled={isPreparing || queuesWithPages.length === 0}
                    onChange={() => setScope('queue')}
                    className="accent-blue-600"
                  />
                  <span className="text-xs font-medium text-slate-900">Page Queue</span>
                </label>

                {queuesWithPages.length === 0 ? (
                  <span className="text-[11px] text-slate-400">No pages queued yet</span>
                ) : queuesWithPages.length === 1 ? (
                  <span className="text-[11px] font-mono tabular-nums text-slate-600 truncate max-w-[210px]">
                    {queuesWithPages[0].name} ({queuesWithPages[0].pages.length}{' '}
                    {queuesWithPages[0].pages.length === 1 ? 'page' : 'pages'})
                  </span>
                ) : (
                  <select
                    value={selectedQueue?.id ?? ''}
                    disabled={isPreparing}
                    onChange={(e) => {
                      setSelectedQueueId(e.target.value);
                      setScope('queue');
                    }}
                    aria-label="Select Page Queue to print"
                    className="max-w-[210px] px-2 py-1 text-[11px] font-medium bg-white border border-slate-300 rounded text-slate-800 focus:outline-none focus:border-blue-500"
                  >
                    {queuesWithPages.map((q) => (
                      <option key={q.id} value={q.id}>
                        {q.name} ({q.pages.length} {q.pages.length === 1 ? 'page' : 'pages'})
                      </option>
                    ))}
                  </select>
                )}
              </div>
            </div>

            {/* 4. Custom pages */}
            <div
              onClick={() => {
                if (!isPreparing && scope !== 'custom') {
                  setScope('custom');
                }
              }}
              className={`px-3 py-2 rounded-lg border transition-colors cursor-pointer space-y-1.5 ${
                scope === 'custom'
                  ? 'border-blue-500 bg-blue-50/50'
                  : 'border-slate-200 bg-white hover:bg-slate-50'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="radio"
                    name="hez-print-scope"
                    checked={scope === 'custom'}
                    disabled={isPreparing}
                    onChange={() => setScope('custom')}
                    className="accent-blue-600"
                  />
                  <span className="text-xs font-medium text-slate-900">Custom pages</span>
                </label>
                {scope === 'custom' && (
                  <span
                    className={`text-[11px] font-mono tabular-nums ${
                      customPages.length > 0 ? 'text-blue-700' : 'text-slate-400'
                    }`}
                  >
                    {customPages.length} {customPages.length === 1 ? 'page' : 'pages'} matched
                  </span>
                )}
              </div>
              <input
                type="text"
                value={customRange}
                disabled={isPreparing}
                onFocus={() => setScope('custom')}
                onChange={(e) => {
                  setCustomRange(e.target.value);
                  if (scope !== 'custom') setScope('custom');
                }}
                placeholder="e.g. 1-5, 12, 18-20"
                className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-500"
              />
            </div>
          </div>

          {/* Compact Options */}
          <div className="space-y-3 pt-2 border-t border-slate-100">
            <label className="flex items-center gap-2 text-xs text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={includeMarkups}
                disabled={isPreparing}
                onChange={(e) => setIncludeMarkups(e.target.checked)}
                className="accent-blue-600"
              />
              <span className="font-medium">Include annotations &amp; markups</span>
            </label>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700">
                Print Quality
              </label>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    { id: 'standard' as const, label: 'Standard (Fast, ~180 DPI)' },
                    { id: 'high' as const, label: 'High (~250 DPI)' },
                  ]
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={isPreparing}
                    onClick={() => setQuality(opt.id)}
                    className={`px-2.5 py-1.5 rounded-md border text-[11px] font-medium text-center transition-colors cursor-pointer ${
                      quality === opt.id
                        ? 'bg-blue-50 border-blue-500 text-blue-800'
                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Footer / Progress State */}
        {isPreparing ? (
          <div className="pt-3 border-t border-slate-200 space-y-2.5">
            <div className="flex items-center justify-between text-xs text-slate-700">
              <span className="flex items-center gap-1.5 font-medium">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
                <span>
                  Preparing page {progressCurrent} / {progressTotal}...
                </span>
              </span>
              <span className="font-mono tabular-nums text-[11px] text-slate-500">
                {progressPct}%
              </span>
            </div>
            <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
              <div
                className="h-full bg-blue-600 rounded-full transition-all duration-150"
                style={{ width: `${progressPct}%` }}
              />
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={onCancelPrepare}
                className="px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={resolvedPages.length === 0}
              onClick={() => onPrint({ pages: resolvedPages, includeMarkups, quality })}
              className="flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md shadow-xs disabled:opacity-40 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>
                Print ({resolvedPages.length} {resolvedPages.length === 1 ? 'page' : 'pages'})
              </span>
            </button>
          </div>
        )}
      </div>
    </ModalShell>
  );
};

// =========================================================================
// COMPRESS PDF MODAL
// =========================================================================
function formatCompactFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatAttachmentSizeMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0.00';
  const mb = bytes / (1024 * 1024);
  if (mb < 0.01) return '<0.01';
  return mb >= 10 ? mb.toFixed(1) : mb.toFixed(2);
}

function buildCompressedCopyFileName(fileName: string): string {
  const trimmed = (fileName || 'document.pdf').trim() || 'document.pdf';
  const base = trimmed.replace(/\.pdf$/i, '') || 'document';
  return `${base}_compressed.pdf`;
}

export const CompressPdfModal: React.FC<{
  sourcePdfBytes: Uint8Array;
  docKey?: string | null;
  fileName: string;
  annotations: PdfAnnotation[];
  defaultMeasureSettings?: MeasureSettings;
  onClose: () => void;
  onSaveCompressedCopy: (compressedBytes: Uint8Array, suggestedFileName: string) => Promise<boolean>;
}> = ({
  sourcePdfBytes,
  docKey,
  fileName,
  annotations,
  defaultMeasureSettings,
  onClose,
  onSaveCompressedCopy,
}) => {
  const [level, setLevel] = useState<PdfCompressionLevel>('basic');
  const [grayscale, setGrayscale] = useState<boolean>(false);
  const [attachments, setAttachments] = useState<PdfAttachmentInspection>({
    count: 0,
    totalBytes: 0,
  });
  const [removeAttachments, setRemoveAttachments] = useState<boolean>(true);
  const [isCompressing, setIsCompressing] = useState<boolean>(false);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [progress, setProgress] = useState<PdfCompressionProgress | null>(null);
  const [result, setResult] = useState<CompressPdfResult | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const abortControllerRef = useRef<AbortController | null>(null);

  // Inspect embedded non-.hez attachments whenever the working PDF changes
  useEffect(() => {
    let cancelled = false;
    void inspectPdfAttachments(sourcePdfBytes).then((info) => {
      if (!cancelled) {
        setAttachments(info);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [sourcePdfBytes]);

  // Abort any running compression if modal closes/unmounts
  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  const handleOptionChange = (updater: () => void) => {
    if (isCompressing || isSaving) return;
    updater();
    setResult(null);
    setErrorMessage(null);
  };

  const handleRunCompression = async () => {
    if (isCompressing || isSaving) return;
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setIsCompressing(true);
    setErrorMessage(null);
    setResult(null);
    setProgress({ current: 0, total: 100, stage: 'Preparing document...' });

    try {
      // Always compress from original working PDF bytes (never re-compress previous output)
      const res = await compressPdfDocument({
        pdfBytes: sourcePdfBytes,
        docKey,
        level,
        annotations,
        defaultMeasureSettings,
        grayscale: level === 'strong' ? grayscale : false,
        removeAttachments: attachments.count > 0 ? removeAttachments : false,
        onProgress: (p) => setProgress(p),
        signal: controller.signal,
      });
      setResult(res);
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        setProgress(null);
      } else {
        console.error('PDF compression failed:', err);
        setErrorMessage(
          err instanceof Error && err.message
            ? err.message
            : 'Could not compress this PDF document.'
        );
      }
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      setIsCompressing(false);
    }
  };

  const handleCancelCompression = () => {
    abortControllerRef.current?.abort();
  };

  const handleSaveCopy = async () => {
    if (!result || isCompressing || isSaving) return;
    setIsSaving(true);
    try {
      const suggestedName = buildCompressedCopyFileName(fileName);
      await onSaveCompressedCopy(result.compressedBytes, suggestedName);
    } finally {
      setIsSaving(false);
    }
  };

  const handleRequestClose = () => {
    if (isSaving) return;
    if (isCompressing) {
      abortControllerRef.current?.abort();
    }
    onClose();
  };

  const progressPct =
    progress && progress.total > 0
      ? Math.max(0, Math.min(100, Math.round((progress.current / progress.total) * 100)))
      : 0;

  const savedPct = useMemo(() => {
    if (!result || result.originalSize <= 0) return 0;
    const raw = ((result.originalSize - result.compressedSize) / result.originalSize) * 100;
    return Math.max(0, Math.round(raw));
  }, [result]);

  const compressionOptions: Array<{
    id: PdfCompressionLevel;
    title: string;
    badge: string;
    description: string;
  }> = [
    {
      id: 'lossless',
      title: 'Lossless (Uneditable Copy)',
      badge: '0% visual loss',
      description:
        'Flattens annotations & form fields, strips editable .hez project data, thumbnails & private app data.',
    },
    {
      id: 'basic',
      title: 'Basic Compression',
      badge: 'Recommended',
      description:
        'Downsamples images above 190 ppi to 175 ppi (High JPEG); best for emailing.',
    },
    {
      id: 'strong',
      title: 'Strong Compression',
      badge: 'Smallest file',
      description:
        'Downsamples images above 150 ppi to 125 ppi (Medium JPEG) for smaller files.',
    },
  ];

  return (
    <ModalShell
      title="Compress PDF"
      onClose={handleRequestClose}
      maxWidth="max-w-lg"
      overlayId="compress-pdf-modal"
    >
      <div className="space-y-4">
        <div className="flex items-center justify-between text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-md px-3 py-2">
          <span className="truncate font-medium text-slate-800" title={fileName}>
            {fileName || 'Document.pdf'}
          </span>
          <span className="font-mono tabular-nums text-[11px] text-slate-500 shrink-0 ml-3">
            Original: {formatCompactFileSize(sourcePdfBytes.byteLength)}
          </span>
        </div>

        {/* Compression Level Selector */}
        <div className="space-y-2">
          <label className="block text-xs font-semibold text-slate-700">
            Compression Level
          </label>
          <div className="space-y-2">
            {compressionOptions.map((opt) => {
              const selected = level === opt.id;
              return (
                <div
                  key={opt.id}
                  onClick={() => handleOptionChange(() => setLevel(opt.id))}
                  className={`rounded-lg border p-2.5 transition-colors ${
                    isCompressing || isSaving ? 'opacity-70 cursor-not-allowed' : 'cursor-pointer'
                  } ${
                    selected
                      ? 'border-blue-500 bg-blue-50/50'
                      : 'border-slate-200 bg-white hover:bg-slate-50'
                  }`}
                >
                  <label className="flex items-start gap-2.5 cursor-pointer">
                    <input
                      type="radio"
                      name="hez-compress-level"
                      checked={selected}
                      disabled={isCompressing || isSaving}
                      onChange={() => handleOptionChange(() => setLevel(opt.id))}
                      className="mt-0.5 accent-blue-600 shrink-0"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-900">{opt.title}</span>
                        <span
                          className={`text-[10px] font-medium px-1.5 py-0.5 rounded shrink-0 ${
                            selected
                              ? 'bg-blue-100 text-blue-800'
                              : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          {opt.badge}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-600 mt-0.5 leading-snug">
                        {opt.description}
                      </p>
                    </div>
                  </label>

                  {opt.id === 'strong' && selected && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="mt-2 pt-2 pl-6 border-t border-blue-200/70"
                    >
                      <label className="flex items-center gap-2 text-xs text-slate-800 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={grayscale}
                          disabled={isCompressing || isSaving}
                          onChange={(e) =>
                            handleOptionChange(() => setGrayscale(e.target.checked))
                          }
                          className="accent-blue-600"
                        />
                        <span className="font-medium">Convert images to Grayscale</span>
                      </label>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Conditional Embedded Attachments Removal Checkbox */}
        {attachments.count > 0 && (
          <div className="p-2.5 rounded-md border border-slate-200 bg-slate-50/70">
            <label className="flex items-center gap-2 text-xs text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={removeAttachments}
                disabled={isCompressing || isSaving}
                onChange={(e) =>
                  handleOptionChange(() => setRemoveAttachments(e.target.checked))
                }
                className="accent-blue-600 shrink-0"
              />
              <Paperclip className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              <span className="font-medium">
                Remove embedded file attachments ({attachments.count} file(s) ·{' '}
                {formatAttachmentSizeMb(attachments.totalBytes)} MB)
              </span>
            </label>
          </div>
        )}

        {/* Error Display */}
        {errorMessage && (
          <div className="flex items-start gap-2 p-2.5 rounded-md border border-red-200 bg-red-50 text-xs text-red-800">
            <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
            <span>{errorMessage}</span>
          </div>
        )}

        {/* Progress Bar */}
        {isCompressing && (
          <div className="p-3 rounded-md border border-blue-200 bg-blue-50/50 space-y-2">
            <div className="flex items-center justify-between text-xs text-slate-700">
              <span className="flex items-center gap-1.5 font-medium truncate">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600 shrink-0" />
                <span className="truncate">{progress?.stage || 'Compressing PDF...'}</span>
              </span>
              <span className="font-mono tabular-nums text-[11px] text-slate-500 ml-2 shrink-0">
                {progressPct}%
              </span>
            </div>
            <div className="w-full h-1.5 bg-blue-100 rounded-full overflow-hidden">
              <div
                className="h-full bg-blue-600 rounded-full transition-all duration-150"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>
        )}

        {/* Before -> After Readout */}
        {result && !isCompressing && (
          <div className="p-3 rounded-lg border border-emerald-200 bg-emerald-50/70 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-emerald-900">
                <Check className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>Compression Complete</span>
              </span>
              <span className="text-xs font-mono font-semibold tabular-nums text-emerald-800">
                {formatCompactFileSize(result.originalSize)} →{' '}
                {formatCompactFileSize(result.compressedSize)} (Saved {savedPct}%)
              </span>
            </div>
            {(level === 'basic' || level === 'strong') && result.imagesCompressed === 0 ? (
              <p className="text-[11px] text-emerald-800">
                No large images found — structural cleanup saved {savedPct}%.
              </p>
            ) : result.imagesCompressed > 0 ? (
              <p className="text-[11px] text-emerald-800">
                Optimized {result.imagesCompressed} of {result.imagesEvaluated} evaluated image
                {result.imagesEvaluated === 1 ? '' : 's'}. Transparent stamps and logos were preserved.
              </p>
            ) : (
              <p className="text-[11px] text-emerald-800">
                Uneditable lossless copy ready. Your original working file remains unchanged.
              </p>
            )}
          </div>
        )}

        {/* Footer Actions */}
        <div className="flex items-center justify-between gap-2 pt-3 border-t border-slate-200">
          <span className="text-[11px] text-slate-500">
            Saves as a separate copy without overwriting your master PDF.
          </span>
          <div className="flex items-center gap-2 shrink-0">
            {isCompressing ? (
              <button
                type="button"
                onClick={handleCancelCompression}
                className="px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer"
              >
                Cancel
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={handleRequestClose}
                  className="px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md cursor-pointer disabled:opacity-40"
                >
                  Close
                </button>
                {result ? (
                  <button
                    type="button"
                    disabled={isSaving}
                    onClick={() => void handleSaveCopy()}
                    className="flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-md shadow-xs cursor-pointer disabled:opacity-40"
                  >
                    {isSaving ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Download className="w-3.5 h-3.5" />
                    )}
                    <span>{isSaving ? 'Saving...' : 'Save Compressed Copy...'}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handleRunCompression()}
                    className="flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md shadow-xs cursor-pointer"
                  >
                    <Minimize2 className="w-3.5 h-3.5" />
                    <span>Compress</span>
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </ModalShell>
  );
};

const BORDERLESS_MARK_STYLES: Array<{ value: FormCheckMarkStyle; label: string }> = [
  { value: 'check', label: 'Check' },
  { value: 'cross', label: 'Cross' },
  { value: 'circle', label: 'Circle' },
  { value: 'square', label: 'Square' },
  { value: 'diamond', label: 'Diamond' },
  { value: 'star', label: 'Star' },
];

export const BorderlessCheckboxOversizeModal: React.FC<{
  initialTool: 'form-checkbox' | 'form-radio';
  toolSnapSettings: ToolSnapSettingsMap;
  onChangePct: (tool: 'form-checkbox' | 'form-radio', pct: number) => void;
  onClose: () => void;
}> = ({ initialTool, toolSnapSettings, onChangePct, onClose }) => {
  const [selectedTool, setSelectedTool] = useState<'form-checkbox' | 'form-radio'>(initialTool);
  const [previewMarkStyle, setPreviewMarkStyle] = useState<FormCheckMarkStyle>(
    initialTool === 'form-radio' ? 'circle' : 'check'
  );

  useEffect(() => {
    setSelectedTool(initialTool);
    setPreviewMarkStyle(initialTool === 'form-radio' ? 'circle' : 'check');
  }, [initialTool]);

  const rawPct = toolSnapSettings[selectedTool]?.borderlessOversizePct;
  const pct =
    typeof rawPct === 'number' && Number.isFinite(rawPct)
      ? Math.max(0, Math.min(40, Math.round(rawPct)))
      : 20;

  const updatePct = (nextRaw: number) => {
    const clamped = Number.isFinite(nextRaw) ? Math.max(0, Math.min(40, Math.round(nextRaw))) : 20;
    onChangePct(selectedTool, clamped);
  };

  const baseBoxPx = 64;
  const rectBoxPx = baseBoxPx * (1 + pct / 100);
  const effectiveFillPct = Math.round(75 * (1 + pct / 100));

  return (
    <ModalShell
      title="Borderless Auto-Fit Oversize"
      onClose={onClose}
      maxWidth="max-w-lg"
      overlayId="borderless-checkbox-oversize-modal"
    >
      <div className="space-y-3.5">
        <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-100">
          <div className="inline-flex rounded-md bg-slate-100 p-0.5 border border-slate-200">
            <button
              type="button"
              onClick={() => {
                setSelectedTool('form-checkbox');
                setPreviewMarkStyle('check');
              }}
              className={`px-3 py-1 rounded text-xs font-semibold transition-colors ${
                selectedTool === 'form-checkbox'
                  ? 'bg-white text-blue-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Checkbox
            </button>
            <button
              type="button"
              onClick={() => {
                setSelectedTool('form-radio');
                setPreviewMarkStyle('circle');
              }}
              className={`px-3 py-1 rounded text-xs font-semibold transition-colors ${
                selectedTool === 'form-radio'
                  ? 'bg-white text-blue-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Radio Button
            </button>
          </div>
          <span className="text-[11px] font-mono text-slate-500">
            Mark size: ~{effectiveFillPct}% of printed box
          </span>
        </div>

        <p className="text-[11.5px] text-slate-600 leading-relaxed">
          Acrobat, Foxit, and PDFium draw check and radio marks at ~75% of the field box and ignore
          padding metadata. When placing a <strong>borderless</strong> field inside a pre-printed PDF
          square, oversizing the invisible field box lets the rendered mark fill the printed box
          naturally. Only applies to borderless fields auto-fitted to a printed box.
        </p>

        {/* Live Preview Canvas */}
        <div className="rounded-md border border-slate-200 bg-slate-50 p-4 flex flex-col items-center gap-3">
          <div
            data-pdf-paper="true"
            className="relative flex items-center justify-center w-[124px] h-[124px] bg-white rounded border border-slate-200 shadow-2xs"
          >
            {/* Dashed Blue Oversized Field /Rect */}
            <div
              className="absolute border-[1.5px] border-dashed border-blue-500 bg-blue-500/5 flex items-center justify-center transition-all duration-75"
              style={{
                width: `${rectBoxPx}px`,
                height: `${rectBoxPx}px`,
                borderRadius: selectedTool === 'form-radio' ? '9999px' : undefined,
              }}
            >
              {/* Viewer ~75% Mark */}
              <svg
                viewBox="0 0 24 24"
                className="w-[75%] h-[75%] pointer-events-none shrink-0"
                aria-hidden="true"
              >
                {previewMarkStyle === 'check' && (
                  <path
                    d="M4.5 12.6L9.6 17.7L19.5 6.3"
                    fill="none"
                    stroke="#0F172A"
                    strokeWidth="2.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                )}
                {previewMarkStyle === 'cross' && (
                  <path
                    d="M6 6L18 18M18 6L6 18"
                    fill="none"
                    stroke="#0F172A"
                    strokeWidth="2.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                )}
                {previewMarkStyle === 'circle' && (
                  <circle cx="12" cy="12" r="5.6" fill="#0F172A" />
                )}
                {previewMarkStyle === 'square' && (
                  <rect x="6" y="6" width="12" height="12" rx="1.2" fill="#0F172A" />
                )}
                {previewMarkStyle === 'diamond' && (
                  <polygon points="12,4.5 19.5,12 12,19.5 4.5,12" fill="#0F172A" />
                )}
                {previewMarkStyle === 'star' && (
                  <polygon
                    points="12,3.5 14.3,9.2 20.4,9.6 15.7,13.6 17.2,19.6 12,16.3 6.8,19.6 8.3,13.6 3.6,9.6 9.7,9.2"
                    fill="#0F172A"
                  />
                )}
              </svg>
            </div>

            {/* Black Pre-Printed PDF Box */}
            <div
              className="relative pointer-events-none border-2 border-slate-900"
              style={{
                width: `${baseBoxPx}px`,
                height: `${baseBoxPx}px`,
                borderRadius: selectedTool === 'form-radio' ? '9999px' : undefined,
              }}
            />
          </div>

          <div className="flex flex-wrap items-center justify-center gap-3 text-[10.5px] text-slate-600">
            <span className="inline-flex items-center gap-1.5">
              <span
                data-pdf-paper="true"
                className="w-3 h-3 bg-white border-2 border-slate-900 inline-block"
              />
              <span>Pre-printed PDF square</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-3 border border-dashed border-blue-500 bg-blue-500/10 inline-block" />
              <span>Field box (+{pct}%)</span>
            </span>
          </div>

          {/* Preview Mark Switcher */}
          <div className="flex flex-wrap items-center justify-center gap-1 pt-1">
            {BORDERLESS_MARK_STYLES.map((ms) => (
              <button
                key={ms.value}
                type="button"
                onClick={() => setPreviewMarkStyle(ms.value)}
                className={`px-2 py-0.5 rounded text-[11px] font-medium border transition-colors ${
                  previewMarkStyle === ms.value
                    ? 'bg-cyan-50 border-cyan-500 text-cyan-800'
                    : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-100'
                }`}
              >
                {ms.label}
              </button>
            ))}
          </div>
        </div>

        {/* Slider + Numeric Input */}
        <div data-search-target="borderless-oversize-slider" className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-slate-700">Oversize Percentage</span>
            <span className="flex items-center gap-1">
              <input
                type="number"
                min={0}
                max={40}
                step={1}
                value={pct}
                onChange={(e) => updatePct(Number(e.target.value))}
                className="w-16 h-7 px-2 text-right text-xs font-mono bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500"
              />
              <span className="text-xs text-slate-500 font-mono">%</span>
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={40}
            step={1}
            value={pct}
            onChange={(e) => updatePct(Number(e.target.value))}
            className="w-full accent-cyan-600 cursor-pointer"
          />
          <div className="flex justify-between text-[10px] font-mono text-slate-400">
            <span>0% (exact box)</span>
            <span>20% (default)</span>
            <span>40%</span>
          </div>
        </div>

        {/* Footer Buttons */}
        <div className="flex items-center justify-between pt-2 border-t border-slate-100">
          <button
            type="button"
            onClick={() => updatePct(20)}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer"
          >
            Reset Default (20%)
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md shadow-xs cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </ModalShell>
  );
};




