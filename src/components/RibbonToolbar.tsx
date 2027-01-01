import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Clipboard,
  Maximize2,
  Mail,
  PanelTopClose,
  FileText,
  MoveHorizontal,
  Scan,
  RotateCcw,
  RotateCw,
  RefreshCw,
  FilePlus2,
  FilePenLine,
  Trash2,
  FileOutput,
  ScanText,
  Layers,
  Ruler,
  Keyboard,
  Highlighter,
  SquareDashed,
  Columns3,
  SearchCheck,
  Check,
  Square,
  ArrowUpRight,
  Minus,
  ZoomIn,
  ZoomOut,
  Circle,
  Cloud,
  MessageSquare,
  TextCursorInput,
  Wand2,
  FormInput,
  PenTool,
  Pencil,
  Stamp,
  Copy,
  Palette,
  ChevronLeft,
  ChevronRight,
  Move,
  ArrowLeft,
  ArrowUpToLine,
  ArrowUp,
  ArrowDown,
  ArrowUpDown,
  ArrowDownToLine,
  Lock,
  Unlock,
  ChevronDown,
  Pin,
  Magnet,
  Search,
  Settings,
  SlidersHorizontal,
  ALargeSmall,
  Bold,
  Italic,
  Underline,
  Strikethrough,
  Superscript,
  Subscript,
  Baseline,
  List,
  ListOrdered,
  AlignLeft,
  AlignCenter,
  AlignRight,
  AlignJustify,
  ListCollapse,
  IndentIncrease,
  IndentDecrease,
  CaseSensitive,
  MoreHorizontal,
  Link,
  Unlink,
  Edit3,
  Sparkles,
  Save,
  BookmarkCheck,
  Eraser,
  CheckSquare,
  CircleDot,
  Plus,
  Flag,
  MousePointerClick,
  Eye,
  Calculator,
  Hash,
  AlertTriangle,
  FolderOpen,
  Pilcrow,
  SquarePen,
  Loader2,
  FlipHorizontal2,
  FlipVertical2,
  ImagePlus,
  PaintBucket,
  EyeOff,
} from 'lucide-react';
import {
  AlignOperation,
  AnnotationStyle,
  ClipboardPayload,
  ColumnSelectMode,
  DistanceScale,
  DistanceUnit,
  DocumentPrintMarginSettings,
  FlatEditFilters,
  FlatEditScope,
  FormatPreset,
  FractionPrecision,
  InspectZoomSettings,
  LayerDirection,
  LineCapAlign,
  LineCapLinkSettings,
  LineCapStyle,
  LineStyle,
  MeasureSettings,
  PaperUnit,
  PdfAnnotation,
  PredefinedStamp,
  QuickTagSettings,
  RibbonTab,
  TextCaseMode,
  TextListType,
  TextSelectCopyFormat,
  ToolCapLinkSettingsMap,
  FormBorderStyle,
  FormButtonActionType,
  FormCheckMarkStyle,
  FormChoiceOption,
  FormFieldConfig,
  FormFieldToolId,
  FormModeEditTrigger,
  FormModeOtherMarkupsMode,
  PageTabOrderMode,
  ToolFormFieldDefaultsMap,
  ToolId,
  ToolLineCapListMap,
  ToolSnapSettings,
  ToolSnapSettingsMap,
  ViewHistoryEntry,
  ZoomMode,
} from '../types/pdf';
import {
  ActivePrinterMarginInfo,
  DEFAULT_DOCUMENT_PRINT_MARGIN_SETTINGS,
  formatPrintMarginsSummary,
  resolveCustomMarginsForSwitch,
  resolvePrinterDetectedMarginsIn,
} from '../utils/printMarginSettings';
import { PrintMarginInputsGrid } from './PrintMarginInputsGrid';
import {
  FlatReorderAction,
  FlatTextLineObject,
  SystemFontEntry,
} from '../utils/desktopBridge';
import { FlatEditableItem, FlatInlineParagraphSession } from './FlatPdfEditOverlay';
import {
  computeMedianFlatLineStepPt,
  sortFlatTextLinesTopToBottom,
} from '../utils/flatEditConversion';
import {
  formatFlatFontFamilyDisplayName,
  groupFlatSystemFonts,
  resolveFlatFontFaceForStyle,
} from '../utils/flatEditFonts';
import {
  DEFAULT_MEASURE_SETTINGS,
  getCapLinkSettingsForTool,
  getDefaultCapAlign,
  getEffectiveAnnotEndCap,
  getEffectiveAnnotStartCap,
  getLineCapListConfigForTool,
  resolveCapAlign,
} from '../utils/lineCaps';
import {
  DEFAULT_TOOL_SNAP,
  allowsWritingLineTarget,
  isAngleSnapTool,
  isSnapEligibleTool,
  resolveEffectiveSnapConfig,
} from '../utils/snapEngine';
import {
  DEFAULT_STYLE,
  FONT_FAMILY_OPTIONS,
  FONT_SIZE_OPTIONS,
  LINE_CAP_OPTIONS,
  LINE_STYLE_OPTIONS,
  LINE_THICKNESS_OPTIONS,
  PRESET_TOP_LEVEL_COLOR_OPACITY_KEYS,
  QUICK_HIGHLIGHT_COLORS,
  QUICK_TEXT_COLORS,
  formatFontFamilyDisplayLabel,
  formatToolOrTypeLabel,
  getStrokeDashArray,
  isFormFieldType,
  isLineCapToolOrType,
  isStylePropertyValidForType,
  isTextCapableFormFieldType,
  isTextCapableToolOrType,
  normalizeToStandardPdfFontFamily,
  resolveAnnotationCssFontFamily,
  toExcelSafeMappingName,
} from '../utils/styleCapabilities';
import {
  registerCustomFlatEditFontFace,
  registerCustomFontFamilyVariants,
} from '../utils/customFontRegistry';
import {
  DEFAULT_FORM_RECOGNITION_OPTIONS,
  FormRecognitionOptions,
  FormRecognitionRequest,
} from '../utils/formRecognition';
import { PresetShapePreview } from './PresetShapePreview';
import {
  BUILTIN_SIMPLE_CHECKMARK_STAMP,
  getStampSymbolById,
  stampColorToRgba,
} from '../utils/stampSymbols';
import { StampSymbolSvg } from './StampSymbolSvg';
import { OVERLAY_TIER_Z, OverlayPortal, TOOLBAR_TIER_Z } from '../utils/uiStacking';
import { collectResolvedRunStyles, markRibbonPointerInteraction } from '../utils/richText';
import {
  MIXED_SWATCH_GRADIENT,
  formatMixedListTooltip,
  summarizeToggle,
  summarizeValues,
} from '../utils/mixedSelectionState';
import {
  DEFAULT_INSPECT_ZOOM_SETTINGS,
  DEFAULT_QUICK_TAG_SETTINGS,
} from '../utils/settingsPersistence';
import { parseTabOrderPageRange } from '../utils/formTabOrder';
import {
  buildFormFieldFlagPatch,
  countActiveFormFieldFlags,
  getCategorizedFlagsForTypes,
  getFormFieldFlagChecked,
} from '../utils/formFieldFlags';
import {
  FormFormatCalcControls,
  getCalcBadgeLabel,
  getFormatBadgeLabel,
} from './FormFormatCalcControls';
import {
  computeBoxHeightPtForAutoMaxFont,
  computeFormFieldFontSizePt,
  deriveAutoMaxFontSizePt,
  getEffectiveFieldBorderWidthPt,
  getKnownPageSizePt,
  resizeSingleLineBoxAroundBaselinePt,
} from '../utils/formFieldFit';
import {
  computeTypewriterFitScale,
  hasTypewriterBoxBackgroundOrBorder,
  isTypewriterAutoShrinkEnabled,
  resolveTypewriterLocalSizePt,
} from '../utils/typewriterLayout';
import {
  TEXTBOX_INNER_PADDING_PT,
  hasTextboxBoxBackgroundOrBorder,
} from '../utils/textboxLayout';
import { formatTrimmedNumber } from './InlineEditableNumber';
import { MixedDiagonalToggleContent } from './MixedDiagonalToggleContent';
import { ModeToolStack } from './ModeToolStack';
import {
  MainRibbonItemId,
  MainRibbonItemSize,
  MainRibbonLayoutPrefs,
  MainRibbonMode,
  createDefaultMainRibbonLayoutPrefs,
  getUsedMainRibbonItemIds,
  packMainRibbonEntries,
  resolveMainRibbonEntries,
} from '../utils/ribbonConfig';

const DEFAULT_FALLBACK_RIBBON_PREFS: MainRibbonLayoutPrefs = createDefaultMainRibbonLayoutPrefs();

export function isCreationToolId(tool: ToolId): boolean {
  return (
    tool !== 'hand' &&
    tool !== 'text-select' &&
    tool !== 'annot-select' &&
    tool !== 'snapshot' &&
    tool !== 'flat-edit'
  );
}

interface RibbonToolbarProps {
  activeTab: RibbonTab;
  onTabChange: (tab: RibbonTab) => void;
  activeTool: ToolId;
  lockedTool: ToolId | null;
  onSelectTool: (tool: ToolId, isMultiClick?: boolean, options?: { keepCurrentTab?: boolean }) => void;
  onLockTool: (tool: ToolId | null, options?: { keepCurrentTab?: boolean }) => void;
  zoomMode: ZoomMode;
  onZoomAction: (mode: ZoomMode) => void;
  onSetZoomScale: (scale: number) => void;
  onRotateCurrent: (delta: number) => void;
  onOpenRotateModal: () => void;
  canRevertAutoRotate?: boolean;
  onRevertAutoRotate?: () => void;
  onOpenInsertModal: () => void;
  onOpenDeleteModal: () => void;
  onOpenExtractModal: () => void;
  onOpenFixScanModal: () => void;
  ocrRunning?: boolean;
  deskewRunning?: boolean;
  onToggleSearchBar: () => void;
  searchBarOpen: boolean;
  onRunFormRecognition: (request?: FormRecognitionRequest) => void;
  onOpenSignaturesModal: () => void;
  onOpenStampsModal: () => void;
  onOpenClipboardPopover: () => void;
  clipboard: ClipboardPayload | null;
  annotationCount: number;
  selectedAnnotations: PdfAnnotation[];
  activeStyle: AnnotationStyle;
  onUpdateStyle: (
    patch: Partial<AnnotationStyle>,
    options?: { skipPresetSync?: boolean }
  ) => void;
  onUpdateFieldName: (fieldName: string) => void;
  onChangeTextCase: (mode: TextCaseMode) => void;
  onToggleTextList: (listType: TextListType) => void;
  onAdjustTextIndent?: (delta: 1 | -1) => void;
  presets: FormatPreset[];
  activePresetId: string | null;
  onSelectPreset: (presetId: string) => void;
  onUpdateActivePreset?: (presetId: string) => void;
  onOpenPresetModal: (initialSection?: 'border' | 'fill' | 'text', initialPresetId?: string) => void;
  onAlignSelected: (op: AlignOperation) => void;
  treatAlignAsIndividuals: boolean;
  onToggleTreatAsIndividuals: () => void;
  distanceScale: DistanceScale;
  onDistanceScaleChange: (patch: Partial<DistanceScale>) => void;
  measureSettings: MeasureSettings;
  onMeasureSettingsChange: (patch: Partial<MeasureSettings>) => void;
  onDuplicateSelected: () => void;
  onDeleteSelected: () => void;
  onReorderSelected: (direction: LayerDirection) => void;
  currentPage: number;
  numPages: number;
  onJumpToPage: (page: number) => void;
  scale: number;
  minScale?: number;
  onZoomStep: (delta: number) => void;
  inspectZoomSettings: InspectZoomSettings;
  onUpdateInspectZoomSettings: (patch: Partial<InspectZoomSettings>) => void;
  inspectScale: number;
  onInspectZoom: () => void;
  nudgeStepPt: number;
  onNudgeStepChange: (pt: number) => void;
  globalSnapEnabled: boolean;
  onToggleGlobalSnap: () => void;
  toolSnapSettings: ToolSnapSettingsMap;
  onUpdateToolSnap: (tool: ToolId, patch: Partial<ToolSnapSettings>) => void;
  ctrlPressed: boolean;
  shiftPressed: boolean;
  lastCreationTool: ToolId | null;
  onOpenSnapSettings: () => void;
  onOpenCommandPalette?: () => void;
  isBusy: boolean;
  toolCapLinkSettings: ToolCapLinkSettingsMap;
  onUpdateToolCapLinkSettings: (tools: ToolId[], patch: Partial<LineCapLinkSettings>) => void;
  symbolAlignments: Record<LineCapStyle, LineCapAlign>;
  onUpdateCapAlignmentForCap: (
    side: 'start' | 'end',
    capStyle: LineCapStyle,
    align: LineCapAlign
  ) => void;
  toolLineCapLists: ToolLineCapListMap;
  onOpenCapListModal: (tool: ToolId) => void;
  savedTextCount: number;
  savedTextWidgetOpen: boolean;
  onToggleSavedTextWidget: (anchorRect: { left: number; top: number }) => void;
  stamps: PredefinedStamp[];
  activeSignature: PredefinedStamp | null;
  onSelectSignature: (sig: PredefinedStamp) => void;
  activeStamp: PredefinedStamp | null;
  onSelectStamp: (
    stamp: PredefinedStamp,
    options?: { lock?: boolean; keepCurrentTab?: boolean }
  ) => void;
  onToggleStampLock?: (options?: { keepCurrentTab?: boolean }) => void;
  lockStampsByDefault?: boolean;
  checkmarkStampId?: string | null;
  resolvedCheckmarkStamp?: PredefinedStamp | null;
  onSelectCheckmarkStampId?: (stampId: string | null) => void;
  openSignatureDropdownNonce?: number;
  openStampDropdownNonce?: number;
  onOpenAdjustSnapModal: (initialTool?: 'typewriter' | 'signature') => void;
  onOpenBorderlessOversizeModal?: (tool: 'form-checkbox' | 'form-radio') => void;
  insertionMode?: boolean;
  onOpenInsertionModeModal?: () => void;
  richTextRangeStyle?: AnnotationStyle | null;
  richTextMixedKeys?: Array<keyof AnnotationStyle>;
  richTextResolvedRunStyles?: AnnotationStyle[] | null;
  onRestoreRichTextFocus?: () => void;
  pagesPanelOpen?: boolean;
  onTogglePagesPanel?: (
    anchorRect: { left: number; top: number },
    triggerSource?: 'tabrow-pages-pill' | 'ribbon-pages-btn'
  ) => void;
  pageQueueModeActive?: boolean;
  pageQueueCount?: number;
  onTogglePageQueueMode?: () => void;
  quickTagSettings?: QuickTagSettings;
  onUpdateQuickTagSettings?: (patch: Partial<QuickTagSettings>) => void;
  onResetQuickTagSettings?: () => void;
  onCreateQuickTag?: (text: string) => boolean;
  showTagInput?: boolean;
  isBlueprintMode?: boolean;
  isFormMode?: boolean;
  onEnterFormMode?: () => void;
  onExitFormMode?: () => void;
  onSaveFormForOthers?: () => void;
  onExitAndFlattenForm?: () => void;
  onSetFormDefaults?: () => void;
  onClearFormFields?: () => void;
  tempFormFieldColor?: string;
  onChangeTempFormFieldColor?: (color: string) => void;
  formModeOtherMarkupsMode?: FormModeOtherMarkupsMode;
  onChangeFormModeOtherMarkupsMode?: (mode: FormModeOtherMarkupsMode) => void;
  formModeEditTrigger?: FormModeEditTrigger;
  onChangeFormModeEditTrigger?: (trigger: FormModeEditTrigger) => void;
  activeRadioGroupName?: string;
  onStartNewRadioGroup?: () => void;
  onFutureButtonClick?: () => void;
  onOpenEmailModal?: () => void;
  viewHistory?: ViewHistoryEntry[];
  viewHistoryIndex?: number;
  onPreviousView?: () => void;
  onNextView?: () => void;
  onJumpToViewHistoryIndex?: (index: number) => void;
  columnSelectMode?: ColumnSelectMode;
  onSelectColumnMode?: (mode: ColumnSelectMode) => void;
  hasActiveColumnSelection?: boolean;
  textSelectIncludeTextAnnots?: boolean;
  onToggleTextSelectIncludeTextAnnots?: () => void;
  showNearTextAltHint?: boolean;
  onToggleShowNearTextAltHint?: () => void;
  textSelectCopyFormat?: TextSelectCopyFormat;
  onChangeTextSelectCopyFormat?: (format: TextSelectCopyFormat) => void;
  printMarginSettings?: DocumentPrintMarginSettings;
  onChangePrintMarginSettings?: (next: DocumentPrintMarginSettings) => void;
  usePrintMarginsAsDefault?: boolean;
  onToggleUsePrintMarginsAsDefault?: (useAsDefault: boolean) => void;
  activePrinterMarginInfo?: ActivePrinterMarginInfo | null;
  onOpenPrintMarginSettings?: () => void;
  allAnnotations?: PdfAnnotation[];
  focusedFillFormField?: PdfAnnotation | null;
  onUpdateFormFieldAnnotation?: (id: string, patch: Partial<PdfAnnotation>) => void;
  onApplyFillFormFieldStyle?: (
    id: string,
    stylePatch: Partial<AnnotationStyle>,
    formFieldPatch?: Partial<FormFieldConfig>
  ) => void;
  onOpenFormFieldPropertiesModal?: (id: string) => void;
  onRequestApplyFormTextFormattingToAll?: (sourceAnnotId: string) => void;
  toolFormFieldDefaults?: ToolFormFieldDefaultsMap;
  onUpdateToolFormFieldDefault?: (tool: FormFieldToolId, patch: Partial<FormFieldConfig>) => void;
  currentPageTabOrderMode?: PageTabOrderMode;
  onChangeCurrentPageTabOrderMode?: (mode: PageTabOrderMode) => void;
  onApplyTabOrderModeToAllPages?: (mode: PageTabOrderMode) => void;
  onApplyTabOrderToPages?: (
    mode: PageTabOrderMode,
    scope: 'all' | 'following' | 'specific',
    specificPages?: number[]
  ) => void;
  tabOrderToolActive?: boolean;
  onToggleTabOrderTool?: () => void;
  showTabNumbers?: boolean;
  showTabNumbersAlways?: boolean;
  onToggleShowTabNumbers?: () => void;
  onSetShowTabNumbersAlways?: (always: boolean) => void;
  onClearCurrentPageTabOrder?: () => void;
  calculationOrder?: string[];
  onChangeCalculationOrder?: (nextOrder: string[]) => void;
  hasFormFields?: boolean;
  isFixFormApplied?: boolean;
  onOpenFixFormModal?: () => void;
  isReadOnly?: boolean;
  onHideRibbon?: () => void;
  canEnterReadingMode?: boolean;
  onEnterReadingMode?: () => void;
  mainRibbonLayoutPrefs?: MainRibbonLayoutPrefs;
  onOpenCustomizeRibbon?: (mode?: MainRibbonMode) => void;
  // Edit Flat PDF Tool Format props (Prompt 4B)
  flatEditScope?: FlatEditScope;
  onChangeFlatEditScope?: (scope: FlatEditScope) => void;
  flatEditFilters?: FlatEditFilters;
  onChangeFlatEditFilters?: (filters: FlatEditFilters) => void;
  flatEditSelectedObjects?: FlatEditableItem[];
  flatEditSelectionPageNumber?: number | null;
  flatEditSelectionPageHeightPt?: number | null;
  flatEditCurrentPageWarning?: {
    pageNumber: number;
    isLikelyScan: boolean;
    pathsTruncated: boolean;
    shownCount: number;
    totalPathCount: number;
  } | null;
  onOpenFlatEditPageWarning?: () => void;
  flatEditSystemFonts?: SystemFontEntry[];
  onEnsureFlatEditSystemFonts?: (forceRefresh?: boolean) => Promise<SystemFontEntry[]>;
  onLoadFlatEditFontFile?: () => Promise<SystemFontEntry | null>;
  onApplyFlatTextStyle?: (patch: {
    fontId?: string | null;
    fontSizePt?: number | null;
    bold?: boolean | null;
    italic?: boolean | null;
    fillColorHex?: string | null;
    letterSpacingPt?: number | null;
    align?: 'left' | 'center' | 'right';
  }) => Promise<void>;
  onOpenFlatJoinParagraphModal?: () => void;
  flatEditInlineEditing?: boolean;
  flatEditInlineAlign?: 'left' | 'center' | 'right' | null;
  flatEditPersistedBoxAlign?: 'left' | 'center' | 'right' | null;
  flatEditCanUngroupParagraph?: boolean;
  onUngroupFlatParagraph?: () => void;
  flatEditParagraphSession?: FlatInlineParagraphSession | null;
  onUpdateFlatParagraphLineHeight?: (lineHeightPt: number) => void;
  onCommitFlatParagraph?: (options?: { exitToHand?: boolean }) => Promise<void>;
  flatEditAutoGrowRight?: boolean;
  flatEditAutoGrowDown?: boolean;
  onToggleFlatEditAutoGrowRight?: () => void;
  onToggleFlatEditAutoGrowDown?: () => void;
  onConvertFlatLinesToAnnotation?: (
    targetType: 'typewriter' | 'textbox',
    pageNumber: number,
    lines: FlatTextLineObject[]
  ) => Promise<void>;
  onApplyFlatPathStyle?: (patch: {
    strokeColorHex?: string | null;
    fillColorHex?: string | null;
    strokeWidthPt?: number | null;
    lineStyle?: 'solid' | 'dashed' | 'dotted' | null;
    opacity?: number | null;
  }) => Promise<void>;
  onTransformSelectedFlatImages?: (
    op: 'rotate-ccw' | 'rotate-cw' | 'flip-h' | 'flip-v'
  ) => Promise<void>;
  onReplaceSelectedFlatImage?: () => Promise<void>;
  onReorderSelectedFlatObjects?: (action: FlatReorderAction) => Promise<void>;
  onDeleteSelectedFlatObjects?: () => Promise<void>;
}

interface LargeButtonProps {
  icon: React.ReactNode;
  label: string;
  active?: boolean;
  locked?: boolean;
  disabled?: boolean;
  dangerGlow?: boolean;
  emeraldActive?: boolean;
  hasChevron?: boolean;
  badgeCount?: number;
  badgeTitle?: string;
  indicatorDot?: boolean;
  indicatorDotTitle?: string;
  indicatorDotColorClass?: string;
  title?: string;
  searchTarget?: string;
  dataAttrs?: Record<string, string | undefined>;
  onMouseDown?: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onDoubleClick?: () => void;
  accent?: boolean;
  lockPosition?: 'left' | 'right';
}

const LargeRibbonButton: React.FC<LargeButtonProps> = ({
  icon,
  label,
  active,
  locked,
  disabled,
  dangerGlow,
  emeraldActive,
  hasChevron,
  badgeCount,
  badgeTitle,
  indicatorDot,
  indicatorDotTitle,
  indicatorDotColorClass = 'bg-blue-500',
  title,
  searchTarget,
  dataAttrs,
  onMouseDown,
  onClick,
  onDoubleClick,
  accent,
  lockPosition = 'right',
}) => (
  <button
    type="button"
    data-search-target={searchTarget}
    {...dataAttrs}
    disabled={disabled}
    title={title || label}
    onMouseDown={onMouseDown}
    onClick={onClick}
    onDoubleClick={onDoubleClick}
    className={`relative group flex flex-col items-center justify-center gap-1 px-2 py-1.5 min-w-[54px] h-[64px] rounded-md text-[11px] font-medium leading-tight transition-colors select-none whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-blue-600 ${
      disabled
        ? 'opacity-40 cursor-not-allowed text-slate-400'
        : dangerGlow
        ? 'bg-red-600 text-white border border-red-500 shadow-[0_0_12px_rgba(220,38,38,0.75)] ring-2 ring-red-400/60 hover:bg-red-700'
        : locked
        ? 'bg-blue-50 text-blue-700 ring-1 ring-amber-400'
        : emeraldActive
        ? 'bg-emerald-50/90 text-emerald-800 ring-1 ring-emerald-300 hover:bg-emerald-100/80'
        : active
        ? 'bg-blue-50 text-blue-700 ring-1 ring-blue-300/80'
        : accent
        ? 'text-slate-800 hover:bg-amber-50 hover:text-amber-800'
        : 'text-slate-700 hover:bg-slate-100 hover:text-slate-950'
    }`}
  >
    {locked && !disabled && (
      <span
        className={`absolute top-1 ${
          lockPosition === 'left' ? 'left-1' : 'right-1'
        } text-amber-600 pointer-events-none`}
        title="Locked in multi-use sticky mode"
      >
        <Lock className="w-2.5 h-2.5" />
      </span>
    )}
    {!locked && !disabled && indicatorDot && (
      <span
        title={indicatorDotTitle}
        aria-hidden={!indicatorDotTitle}
        className={`absolute top-1.5 right-1.5 w-2 h-2 rounded-full ${indicatorDotColorClass} ring-2 ring-white pointer-events-none`}
      />
    )}
    {!disabled && typeof badgeCount === 'number' && badgeCount > 0 && (
      <span
        title={badgeTitle}
        className="absolute top-1 right-1 inline-flex items-center justify-center min-w-[14px] h-[14px] px-1 rounded-full bg-slate-600 text-white text-[9px] font-bold leading-none tabular-nums pointer-events-none"
      >
        {badgeCount}
      </span>
    )}
    <span className="flex items-center justify-center w-5 h-5">{icon}</span>
    <span className="inline-flex items-center gap-0.5 text-center tracking-[-0.01em]">
      <span>{label}</span>
      {hasChevron && <ChevronDown className="w-2.5 h-2.5 shrink-0 opacity-75" />}
    </span>
  </button>
);

interface LargeSplitSlotConfig {
  icon: React.ReactNode;
  label: string;
  subLabel?: string;
  subShortLabel?: string;
  active?: boolean;
  locked?: boolean;
  disabled?: boolean;
  dangerGlow?: boolean;
  emeraldActive?: boolean;
  hasChevron?: boolean;
  badgeCount?: number;
  badgeTitle?: string;
  indicatorDot?: boolean;
  indicatorDotTitle?: string;
  indicatorDotColorClass?: string;
  title: string;
  searchTarget?: string;
  dataAttrs?: Record<string, string | undefined>;
  wrapRef?: React.RefObject<HTMLDivElement | null>;
  cornerAction?: React.ReactNode;
  onMouseDown?: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onDoubleClick?: () => void;
  onContextMenu?: (e: React.MouseEvent<HTMLButtonElement>) => void;
}

interface LargeSplitRibbonButtonProps {
  parent: LargeSplitSlotConfig;
  sub: LargeSplitSlotConfig;
  containerDataAttrs?: Record<string, string | undefined>;
  containerRef?: React.RefObject<HTMLDivElement | null>;
}

/**
 * Unified 64px Large Split-Button renderer for any parent + sub-button pairing on the Home ribbon.
 * Top ~2/3 (42px) renders the parent tool/action; bottom ~1/3 (20px) renders the sub-button with
 * dynamic text fitting, badges/dots, and native trigger/spotlight attributes.
 */
const LargeSplitRibbonButton: React.FC<LargeSplitRibbonButtonProps> = ({
  parent,
  sub,
  containerDataAttrs,
  containerRef,
}) => {
  const subBtnRef = useRef<HTMLButtonElement | null>(null);
  const subProbeRef = useRef<HTMLSpanElement | null>(null);
  const fullSubLabel = sub.subLabel || sub.label;
  const shortSubLabel = sub.subShortLabel || fullSubLabel;
  const [fittedSubLabel, setFittedSubLabel] = useState<string>(fullSubLabel);

  useLayoutEffect(() => {
    const measure = () => {
      if (shortSubLabel === fullSubLabel) {
        setFittedSubLabel(fullSubLabel);
        return;
      }
      const btn = subBtnRef.current;
      const probe = subProbeRef.current;
      if (!btn || !probe) {
        setFittedSubLabel(fullSubLabel);
        return;
      }
      const textW = probe.getBoundingClientRect().width;
      const chromeReserve =
        8 +
        (sub.hasChevron ? 12 : 0) +
        (typeof sub.badgeCount === 'number' && sub.badgeCount > 0 ? 18 : 0) +
        (sub.indicatorDot ? 10 : 0) +
        (sub.locked ? 12 : 0);
      setFittedSubLabel(textW + chromeReserve <= btn.clientWidth ? fullSubLabel : shortSubLabel);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [
    fullSubLabel,
    shortSubLabel,
    sub.hasChevron,
    sub.badgeCount,
    sub.indicatorDot,
    sub.locked,
    parent.label,
  ]);

  const parentActive = Boolean(!parent.disabled && (parent.active || parent.locked || parent.emeraldActive));
  const subActive = Boolean(!sub.disabled && (sub.active || sub.locked || sub.emeraldActive || sub.dangerGlow));

  const containerBorderClass =
    parent.disabled && sub.disabled
      ? 'opacity-40 border-transparent text-slate-400'
      : parent.locked
      ? 'bg-blue-50 text-blue-700 border-amber-400'
      : parent.dangerGlow || sub.dangerGlow
      ? 'border-red-300 text-slate-700'
      : parent.emeraldActive
      ? 'bg-emerald-50/70 text-emerald-800 border-emerald-300'
      : parentActive || subActive
      ? 'bg-blue-50 text-blue-700 border-blue-300'
      : 'border-transparent text-slate-700 hover:border-slate-200';

  const topButton = (
    <button
      type="button"
      data-search-target={parent.searchTarget}
      {...parent.dataAttrs}
      disabled={parent.disabled}
      title={parent.title}
      onMouseDown={parent.onMouseDown}
      onClick={parent.onClick}
      onDoubleClick={parent.onDoubleClick}
      onContextMenu={parent.onContextMenu}
      className={`relative flex-[2] w-full flex flex-col items-center justify-center gap-0.5 px-1.5 rounded-t-[5px] text-[11px] font-medium leading-none transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-blue-600 ${
        parent.disabled
          ? 'opacity-40 cursor-not-allowed text-slate-400'
          : parent.dangerGlow
          ? 'bg-red-600 text-white hover:bg-red-700'
          : parent.emeraldActive
          ? 'bg-emerald-50/90 text-emerald-800 hover:bg-emerald-100/80'
          : parent.active || parent.locked
          ? 'bg-blue-50 text-blue-700'
          : 'hover:bg-slate-100 hover:text-slate-950'
      }`}
    >
      {!parent.disabled && parent.locked && (
        <span
          className={`absolute top-1 ${
            parent.cornerAction ? 'left-1' : 'right-1'
          } text-amber-600 pointer-events-none`}
          title="Locked in multi-use sticky mode"
        >
          <Lock className="w-2.5 h-2.5" />
        </span>
      )}
      {!parent.disabled && !parent.locked && parent.indicatorDot && (
        <span
          title={parent.indicatorDotTitle}
          aria-hidden={!parent.indicatorDotTitle}
          className={`absolute top-1 right-1 w-1.5 h-1.5 rounded-full ${
            parent.indicatorDotColorClass || 'bg-blue-500'
          } ring-1 ring-white pointer-events-none`}
        />
      )}
      {!parent.disabled && typeof parent.badgeCount === 'number' && parent.badgeCount > 0 && (
        <span
          title={parent.badgeTitle}
          className="absolute top-0.5 right-0.5 inline-flex items-center justify-center min-w-[13px] h-[13px] px-1 rounded-full bg-slate-600 text-white text-[8.5px] font-bold leading-none tabular-nums pointer-events-none"
        >
          {parent.badgeCount}
        </span>
      )}
      <span className="flex items-center justify-center w-[17px] h-[17px]">{parent.icon}</span>
      <span className="inline-flex items-center gap-0.5 tracking-[-0.01em]">
        <span>{parent.label}</span>
        {parent.hasChevron && <ChevronDown className="w-2.5 h-2.5 shrink-0 opacity-75" />}
      </span>
    </button>
  );

  const bottomButton = (
    <button
      ref={subBtnRef}
      type="button"
      data-search-target={sub.searchTarget}
      {...sub.dataAttrs}
      disabled={sub.disabled}
      title={sub.title}
      onMouseDown={sub.onMouseDown}
      onClick={sub.onClick}
      onDoubleClick={sub.onDoubleClick}
      onContextMenu={sub.onContextMenu}
      className={`relative flex-1 w-full rounded-b-[5px] border-t flex items-center justify-center gap-0.5 px-1 text-[10px] font-medium leading-none transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-blue-600 ${
        sub.disabled
          ? 'opacity-40 cursor-not-allowed border-slate-200 bg-slate-50/70 text-slate-400'
          : sub.dangerGlow
          ? 'bg-red-600 text-white border border-red-500 shadow-[0_0_12px_rgba(220,38,38,0.75)] ring-2 ring-red-400/60 hover:bg-red-700 z-10'
          : sub.emeraldActive
          ? 'bg-emerald-600 text-white border-emerald-500 hover:bg-emerald-700'
          : sub.locked
          ? 'bg-blue-600 text-white border-amber-400 ring-1 ring-amber-400/80'
          : sub.active
          ? 'bg-blue-600 text-white border-blue-500'
          : parentActive
          ? 'border-blue-200 bg-blue-100/60 text-blue-700 hover:bg-blue-100'
          : 'border-slate-200 bg-slate-50/90 text-slate-600 hover:bg-slate-200/70 hover:text-slate-900'
      }`}
    >
      <span
        ref={subProbeRef}
        aria-hidden="true"
        className="fixed -top-[9999px] left-0 text-[10px] font-medium leading-none whitespace-nowrap pointer-events-none"
      >
        {fullSubLabel}
      </span>
      {!sub.disabled && sub.locked && (
        <Lock className="w-2 h-2 shrink-0 text-amber-200" aria-hidden="true" />
      )}
      <span className="truncate">{fittedSubLabel}</span>
      {!sub.disabled && sub.indicatorDot && (
        <span
          title={sub.indicatorDotTitle}
          aria-hidden={!sub.indicatorDotTitle}
          className={`w-1.5 h-1.5 rounded-full shrink-0 ${
            sub.active || sub.emeraldActive || sub.dangerGlow
              ? 'bg-white'
              : sub.indicatorDotColorClass || 'bg-blue-500'
          }`}
        />
      )}
      {!sub.disabled && typeof sub.badgeCount === 'number' && sub.badgeCount > 0 && (
        <span
          title={sub.badgeTitle}
          className="inline-flex items-center justify-center min-w-[13px] h-[13px] px-1 rounded-full bg-slate-600 text-white text-[9px] font-bold leading-none tabular-nums shrink-0"
        >
          {sub.badgeCount}
        </span>
      )}
      {sub.hasChevron && <ChevronDown className="w-2.5 h-2.5 shrink-0" />}
    </button>
  );

  return (
    <div
      ref={containerRef}
      {...containerDataAttrs}
      className={`relative flex flex-col min-w-[64px] h-[64px] rounded-md select-none shrink-0 border transition-colors ${containerBorderClass}`}
    >
      {parent.wrapRef || parent.cornerAction ? (
        <div ref={parent.wrapRef} className="relative flex-[2] w-full flex min-h-0">
          {topButton}
          {parent.cornerAction}
        </div>
      ) : (
        topButton
      )}
      {sub.wrapRef ? (
        <div ref={sub.wrapRef} className="flex-1 w-full flex min-h-0">
          {bottomButton}
        </div>
      ) : (
        bottomButton
      )}
    </div>
  );
};

interface SmallButtonProps {
  icon: React.ReactNode;
  label: string;
  active?: boolean;
  locked?: boolean;
  dangerGlow?: boolean;
  indicatorDot?: boolean;
  indicatorDotTitle?: string;
  disabled?: boolean;
  title?: string;
  searchTarget?: string;
  fullWidth?: boolean;
  flex1?: boolean;
  dataAttrs?: Record<string, string | undefined>;
  onMouseDown?: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onDoubleClick?: () => void;
}

const SmallRibbonButton: React.FC<SmallButtonProps> = ({
  icon,
  label,
  active,
  locked,
  dangerGlow,
  indicatorDot,
  indicatorDotTitle,
  disabled,
  title,
  searchTarget,
  fullWidth,
  flex1,
  dataAttrs,
  onMouseDown,
  onClick,
  onDoubleClick,
}) => (
  <button
    type="button"
    data-search-target={searchTarget}
    {...dataAttrs}
    disabled={disabled}
    title={title || label}
    onMouseDown={onMouseDown}
    onClick={onClick}
    onDoubleClick={onDoubleClick}
    className={`relative flex items-center gap-1.5 px-2 h-[21px] ${
      flex1 ? 'flex-1 min-w-0' : fullWidth ? 'w-full' : ''
    } rounded text-[11px] font-medium transition-colors select-none whitespace-nowrap ${
      flex1 ? '' : 'shrink-0'
    } focus-visible:outline-2 focus-visible:outline-blue-600 ${
      disabled
        ? 'opacity-40 cursor-not-allowed text-slate-400'
        : dangerGlow
        ? 'bg-red-600 text-white border border-red-500 shadow-[0_0_12px_rgba(220,38,38,0.75)] ring-2 ring-red-400/60 hover:bg-red-700'
        : locked
        ? 'bg-blue-50 text-blue-700 ring-1 ring-amber-400'
        : active
        ? 'bg-blue-50 text-blue-700 ring-1 ring-blue-300/80'
        : 'text-slate-700 hover:bg-slate-100 hover:text-slate-950'
    }`}
  >
    <span className="relative flex items-center justify-center w-3.5 h-3.5 shrink-0">
      {icon}
      {indicatorDot && (
        <span
          title={indicatorDotTitle}
          className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full bg-blue-600 ring-1 ring-white"
        />
      )}
    </span>
    <span>{label}</span>
    {locked && (
      <Lock
        className="w-2.5 h-2.5 text-amber-600 ml-0.5 shrink-0"
        aria-label="Locked sticky mode"
      />
    )}
  </button>
);

interface IconRibbonButtonProps {
  icon: React.ReactNode;
  label: string;
  active?: boolean;
  locked?: boolean;
  dangerGlow?: boolean;
  indicatorDot?: boolean;
  indicatorDotColorClass?: string;
  disabled?: boolean;
  title?: string;
  searchTarget?: string;
  dataAttrs?: Record<string, string | undefined>;
  onMouseDown?: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onDoubleClick?: () => void;
  onContextMenu?: (e: React.MouseEvent<HTMLButtonElement>) => void;
}

const IconRibbonButton: React.FC<IconRibbonButtonProps> = ({
  icon,
  label,
  active,
  locked,
  dangerGlow,
  indicatorDot,
  indicatorDotColorClass = 'bg-blue-600',
  disabled,
  title,
  searchTarget,
  dataAttrs,
  onMouseDown,
  onClick,
  onDoubleClick,
  onContextMenu,
}) => (
  <button
    type="button"
    data-search-target={searchTarget}
    {...dataAttrs}
    disabled={disabled}
    title={title || label}
    aria-label={label}
    onMouseDown={onMouseDown}
    onClick={onClick}
    onDoubleClick={onDoubleClick}
    onContextMenu={onContextMenu}
    className={`relative flex items-center justify-center w-[21px] h-[21px] rounded transition-colors select-none shrink-0 focus-visible:outline-2 focus-visible:outline-blue-600 ${
      disabled
        ? 'opacity-40 cursor-not-allowed text-slate-400'
        : dangerGlow
        ? 'bg-red-600 text-white border border-red-500 shadow-[0_0_10px_rgba(220,38,38,0.75)] ring-1 ring-red-400/70 hover:bg-red-700'
        : locked
        ? 'bg-blue-50 text-blue-700 ring-1 ring-amber-400'
        : active
        ? 'bg-blue-50 text-blue-700 ring-1 ring-blue-300/80'
        : 'text-slate-700 hover:bg-slate-100 hover:text-slate-950'
    }`}
  >
    <span className="flex items-center justify-center w-3.5 h-3.5">{icon}</span>
    {indicatorDot && (
      <span
        aria-hidden="true"
        className={`absolute top-0.5 right-0.5 w-1.5 h-1.5 rounded-full ${indicatorDotColorClass} ring-1 ring-white pointer-events-none`}
      />
    )}
    {locked && (
      <span
        aria-hidden="true"
        className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-amber-500 ring-1 ring-white pointer-events-none"
      />
    )}
  </button>
);

function getMixedFontSizePlaceholder(
  sortedDistinctSizes: readonly number[],
  includesAuto = false
): string {
  if (!includesAuto && sortedDistinctSizes.length === 2) {
    const a = formatTrimmedNumber(sortedDistinctSizes[0]);
    const b = formatTrimmedNumber(sortedDistinctSizes[1]);
    const combined = `${a}/${b}`;
    if (combined.length <= 7) {
      return combined;
    }
  }
  return '—';
}

const IconToggleBtn: React.FC<{
  icon: React.ReactNode;
  title: string;
  active?: boolean;
  mixed?: boolean;
  disabled?: boolean;
  onClick: () => void;
}> = ({ icon, title, active, mixed, disabled, onClick }) => {
  const isMixed = Boolean(mixed && !active && !disabled);
  return (
    <button
      type="button"
      disabled={disabled}
      title={title}
      aria-pressed={isMixed ? 'mixed' : active}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={`relative overflow-hidden w-[24px] h-[24px] rounded flex items-center justify-center transition-colors shrink-0 ${
        disabled
          ? 'opacity-40 cursor-not-allowed text-slate-400'
          : active
          ? 'bg-blue-100 text-blue-700 ring-1 ring-blue-300'
          : isMixed
          ? 'ribbon-mixed-toggle border'
          : 'text-slate-700 hover:bg-slate-100 hover:text-slate-950'
      }`}
    >
      <MixedDiagonalToggleContent mixed={isMixed} className="flex items-center justify-center">
        {icon}
      </MixedDiagonalToggleContent>
    </button>
  );
};

const RibbonGroup: React.FC<{
  label: string;
  title?: string;
  children: React.ReactNode;
  isLast?: boolean;
  compact?: boolean;
}> = ({ label, title, children, isLast, compact }) => (
  <div
    aria-label={label}
    title={title}
    className={`flex items-center gap-1 h-[66px] ${compact ? 'px-1' : 'px-2'} shrink-0 ${
      isLast ? '' : 'border-r border-slate-200'
    }`}
  >
    {children}
  </div>
);

/** Crisp custom visual drawings for Line Caps */
const LineCapPreviewSvg: React.FC<{ cap: LineCapStyle; side: 'start' | 'end' }> = ({
  cap,
  side,
}) => {
  const isStart = side === 'start';
  const tipX = isStart ? 3 : 23;
  const isReverse = cap.startsWith('reverse-');
  const lineStart = cap === 'none' ? 2 : isStart ? (isReverse ? 9 : 6) : 2;
  const lineEnd = cap === 'none' ? 24 : isStart ? 24 : isReverse ? 17 : 20;
  const dir = isStart ? -1 : 1;

  return (
    <svg width="26" height="14" viewBox="0 0 26 14" className="shrink-0">
      <line x1={lineStart} y1="7" x2={lineEnd} y2="7" stroke="currentColor" strokeWidth="1.75" />
      {cap === 'closed-arrow' && (
        <polygon
          points={`${tipX},7 ${tipX - dir * 6},3.5 ${tipX - dir * 6},10.5`}
          fill="currentColor"
        />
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
        <polygon
          points={`${tipX - dir * 6},7 ${tipX},3.5 ${tipX},10.5`}
          fill="currentColor"
        />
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
        <circle
          cx={tipX - dir * 1.5}
          cy="7"
          r="2.5"
          fill="#FFFFFF"
          stroke="currentColor"
          strokeWidth="1.5"
        />
      )}
      {cap === 'square' && (
        <rect
          x={tipX - dir * 2 - 2.2}
          y="4.8"
          width="4.4"
          height="4.4"
          fill="currentColor"
        />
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
        <line
          x1={tipX - dir * 1.5}
          y1="2.5"
          x2={tipX - dir * 1.5}
          y2="11.5"
          stroke="currentColor"
          strokeWidth="1.8"
        />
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

/** Compact icon representing Center vs Right Edge anchor alignment for a line cap */
const CapAlignIcon: React.FC<{ align: LineCapAlign }> = ({ align }) => {
  if (align === 'center') {
    return (
      <svg width="16" height="14" viewBox="0 0 16 14" fill="none" className="shrink-0">
        <line x1="8" y1="1.5" x2="8" y2="12.5" stroke="#2563EB" strokeWidth="1.5" strokeDasharray="2 1.5" />
        <rect x="4" y="4" width="8" height="6" rx="1" fill="currentColor" fillOpacity="0.2" stroke="currentColor" strokeWidth="1.3" />
        <circle cx="8" cy="7" r="1.4" fill="#2563EB" />
      </svg>
    );
  }
  return (
    <svg width="16" height="14" viewBox="0 0 16 14" fill="none" className="shrink-0">
      <line x1="12.5" y1="1.5" x2="12.5" y2="12.5" stroke="#2563EB" strokeWidth="1.7" />
      <rect x="3" y="4" width="9.5" height="6" rx="1" fill="currentColor" fillOpacity="0.2" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="12.5" cy="7" r="1.4" fill="#2563EB" />
    </svg>
  );
};

/** Overlapping-pages + left-arrow icon for Previous View */
const PreviousViewIcon: React.FC = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" className="w-4 h-4 shrink-0">
    <rect
      x="2"
      y="2"
      width="7"
      height="7"
      rx="1.2"
      stroke="currentColor"
      strokeWidth="1.25"
    />
    <rect
      x="5.5"
      y="6.5"
      width="8"
      height="7.5"
      rx="1.2"
      fill="white"
      stroke="currentColor"
      strokeWidth="1.25"
    />
    <path
      d="M14.5 4.2H9.8"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
    />
    <path
      d="M11.6 2.3L9.5 4.2L11.6 6.1"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

/** Overlapping-pages + right-arrow icon for Next View */
const NextViewIcon: React.FC = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" className="w-4 h-4 shrink-0">
    <rect
      x="2.5"
      y="2"
      width="8"
      height="7.5"
      rx="1.2"
      stroke="currentColor"
      strokeWidth="1.25"
    />
    <rect
      x="6"
      y="5.5"
      width="8"
      height="8"
      rx="1.2"
      fill="white"
      stroke="currentColor"
      strokeWidth="1.25"
    />
    <path
      d="M1.5 11.8H6.5"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
    />
    <path
      d="M4.7 9.9L6.8 11.8L4.7 13.7"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

const FRACTION_PRECISION_OPTIONS: Array<{ value: FractionPrecision; label: string }> = [
  { value: 'none', label: 'No rounding' },
  { value: '64', label: '1/64' },
  { value: '32', label: '1/32' },
  { value: '16', label: '1/16' },
  { value: '8', label: '1/8' },
  { value: '4', label: '1/4' },
  { value: '2', label: '1/2' },
  { value: '1', label: 'Whole' },
];

/** Crisp visual drawings for Direct Alignment buttons (Left, Right, Top, Bottom) */
const AlignDirectionIcon: React.FC<{ dir: 'left' | 'right' | 'top' | 'bottom' }> = ({ dir }) => {
  if (dir === 'left') {
    return (
      <svg
        viewBox="0 0 24 24"
        preserveAspectRatio="xMidYMid meet"
        fill="none"
        className="w-full h-full block"
      >
        <line x1="2.2" y1="1.5" x2="2.2" y2="22.5" stroke="#2563EB" strokeWidth="2.4" strokeLinecap="round" />
        <rect x="5.5" y="3.5" width="16.5" height="7" rx="1.2" fill="#DBEAFE" stroke="currentColor" strokeWidth="1.5" />
        <rect x="5.5" y="13.5" width="11" height="7" rx="1.2" fill="#93C5FD" stroke="currentColor" strokeWidth="1.5" />
      </svg>
    );
  }
  if (dir === 'right') {
    return (
      <svg
        viewBox="0 0 24 24"
        preserveAspectRatio="xMidYMid meet"
        fill="none"
        className="w-full h-full block"
      >
        <line x1="21.8" y1="1.5" x2="21.8" y2="22.5" stroke="#2563EB" strokeWidth="2.4" strokeLinecap="round" />
        <rect x="2" y="3.5" width="16.5" height="7" rx="1.2" fill="#DBEAFE" stroke="currentColor" strokeWidth="1.5" />
        <rect x="7.5" y="13.5" width="11" height="7" rx="1.2" fill="#93C5FD" stroke="currentColor" strokeWidth="1.5" />
      </svg>
    );
  }
  if (dir === 'top') {
    return (
      <svg
        viewBox="0 0 24 24"
        preserveAspectRatio="xMidYMid meet"
        fill="none"
        className="w-full h-full block"
      >
        <line x1="1.5" y1="2.2" x2="22.5" y2="2.2" stroke="#2563EB" strokeWidth="2.4" strokeLinecap="round" />
        <rect x="3.5" y="5.5" width="7" height="16.5" rx="1.2" fill="#DBEAFE" stroke="currentColor" strokeWidth="1.5" />
        <rect x="13.5" y="5.5" width="7" height="11" rx="1.2" fill="#93C5FD" stroke="currentColor" strokeWidth="1.5" />
      </svg>
    );
  }
  return (
    <svg
      viewBox="0 0 24 24"
      preserveAspectRatio="xMidYMid meet"
      fill="none"
      className="w-full h-full block"
    >
      <line x1="1.5" y1="21.8" x2="22.5" y2="21.8" stroke="#2563EB" strokeWidth="2.4" strokeLinecap="round" />
      <rect x="3.5" y="2" width="7" height="16.5" rx="1.2" fill="#DBEAFE" stroke="currentColor" strokeWidth="1.5" />
      <rect x="13.5" y="7.5" width="7" height="11" rx="1.2" fill="#93C5FD" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
};

const SCALE_PRESETS: Array<{ label: string; scale: DistanceScale }> = [
  { label: '1:1 (Actual)', scale: { paperValue: 1, paperUnit: 'in', realValue: 1, realUnit: 'in' } },
  { label: '1/4" = 1 ft', scale: { paperValue: 0.25, paperUnit: 'in', realValue: 1, realUnit: 'ft' } },
  { label: '1/8" = 1 ft', scale: { paperValue: 0.125, paperUnit: 'in', realValue: 1, realUnit: 'ft' } },
  { label: '1" = 10 ft', scale: { paperValue: 1, paperUnit: 'in', realValue: 10, realUnit: 'ft' } },
  { label: '1 cm = 1 m', scale: { paperValue: 1, paperUnit: 'cm', realValue: 1, realUnit: 'm' } },
  { label: '1 mm = 100 mm', scale: { paperValue: 1, paperUnit: 'mm', realValue: 100, realUnit: 'mm' } },
];

function getContextRelevance(
  selectedAnnotations: PdfAnnotation[],
  activeTool: ToolId
): {
  hasContext: boolean;
  showStrokeColor: boolean;
  showFillColor: boolean;
  showLineWidth: boolean;
  showLineStyle: boolean;
  showLineCaps: boolean;
  showTextControls: boolean;
  showTextboxAutoGrow: boolean;
  showDistanceScale: boolean;
  showFieldName: boolean;
  contextLabel: string;
} {
  const types: string[] =
    selectedAnnotations.length > 0
      ? selectedAnnotations.map((a) =>
          (a.type === 'image-stamp' || a.type === 'signature') && a.imageDataUrl
            ? 'raster-image'
            : a.type
        )
      : (() => {
          if (
            activeTool === 'hand' ||
            activeTool === 'text-select' ||
            activeTool === 'annot-select' ||
            activeTool === 'snapshot'
          ) {
            return [];
          }
          if (activeTool === 'signature') return ['signature'];
          if (activeTool === 'stamp') return ['text-stamp'];
          return [activeTool];
        })();

  if (types.length === 0) {
    return {
      hasContext: false,
      showStrokeColor: false,
      showFillColor: false,
      showLineWidth: false,
      showLineStyle: false,
      showLineCaps: false,
      showTextControls: false,
      showTextboxAutoGrow: false,
      showDistanceScale: false,
      showFieldName: false,
      contextLabel: 'No markup selected',
    };
  }

  const has = (list: string[]) => types.some((t) => list.includes(t));

  const showStrokeColor = has([
    'line',
    'arrow',
    'distance',
    'rect',
    'oval',
    'cloud',
    'ink',
    'textbox',
    'callout',
    'typewriter',
    'image-stamp',
    'text-stamp',
    'form-textfield',
    'form-checkbox',
    'form-radio',
    'form-dropdown',
    'form-listbox',
    'form-button',
    'form-signature',
  ]);

  const showFillColor = has([
    'rect',
    'oval',
    'cloud',
    'highlight',
    'area-highlight',
    'typewriter',
    'textbox',
    'callout',
    'form-textfield',
    'form-checkbox',
    'form-radio',
    'form-dropdown',
    'form-listbox',
    'form-button',
    'form-signature',
  ]);

  const showLineWidth = has([
    'line',
    'arrow',
    'distance',
    'rect',
    'oval',
    'cloud',
    'ink',
    'typewriter',
    'textbox',
    'callout',
    'form-textfield',
    'form-checkbox',
    'form-radio',
    'form-dropdown',
    'form-listbox',
    'form-button',
    'form-signature',
  ]);

  const showLineStyle = has([
    'line',
    'arrow',
    'distance',
    'rect',
    'oval',
    'cloud',
    'ink',
    'typewriter',
    'textbox',
    'callout',
    'form-textfield',
    'form-checkbox',
    'form-radio',
    'form-dropdown',
    'form-listbox',
    'form-button',
    'form-signature',
  ]);

  const showLineCaps = types.some((t) => isLineCapToolOrType(t));
  const showTextControls = types.some((t) => isTextCapableToolOrType(t));
  const showTextboxAutoGrow =
    selectedAnnotations.length > 0
      ? selectedAnnotations.some((a) => a.type === 'textbox')
      : activeTool === 'textbox';
  const showDistanceScale = has(['distance']);
  const showFieldName =
    selectedAnnotations.length === 1 && isFormFieldType(selectedAnnotations[0].type);

  const contextLabel =
    selectedAnnotations.length > 1
      ? `${selectedAnnotations.length} items selected`
      : selectedAnnotations.length === 1
      ? selectedAnnotations[0].type === 'image-stamp' && selectedAnnotations[0].imageDataUrl
        ? 'Snapshot / Image'
        : formatToolOrTypeLabel(selectedAnnotations[0].type)
      : formatToolOrTypeLabel(activeTool);

  return {
    hasContext: true,
    showStrokeColor,
    showFillColor,
    showLineWidth,
    showLineStyle,
    showLineCaps,
    showTextControls,
    showTextboxAutoGrow,
    showDistanceScale,
    showFieldName,
    contextLabel,
  };
}

interface FlatEditToolFormatBarProps {
  isBusy: boolean;
  scope: FlatEditScope;
  onChangeScope?: (scope: FlatEditScope) => void;
  filters: FlatEditFilters;
  onChangeFilters?: (filters: FlatEditFilters) => void;
  selectedObjects: FlatEditableItem[];
  selectionPageNumber: number | null;
  selectionPageHeightPt?: number | null;
  currentPageWarning: {
    pageNumber: number;
    isLikelyScan: boolean;
    pathsTruncated: boolean;
    shownCount: number;
    totalPathCount: number;
  } | null;
  onOpenPageWarning?: () => void;
  systemFonts: SystemFontEntry[];
  onEnsureSystemFonts?: (forceRefresh?: boolean) => Promise<SystemFontEntry[]>;
  onLoadFontFile?: () => Promise<SystemFontEntry | null>;
  onApplyTextStyle?: (patch: {
    fontId?: string | null;
    fontSizePt?: number | null;
    bold?: boolean | null;
    italic?: boolean | null;
    fillColorHex?: string | null;
    letterSpacingPt?: number | null;
    align?: 'left' | 'center' | 'right';
  }) => Promise<void>;
  onOpenJoinParagraph?: () => void;
  isInlineTextEditing?: boolean;
  inlineEditAlign?: 'left' | 'center' | 'right' | null;
  persistedBoxAlign?: 'left' | 'center' | 'right' | null;
  canUngroupParagraph?: boolean;
  onUngroupParagraph?: () => void;
  paragraphSession?: FlatInlineParagraphSession | null;
  onUpdateParagraphLineHeight?: (lineHeightPt: number) => void;
  onCommitParagraph?: (options?: { exitToHand?: boolean }) => Promise<void>;
  autoGrowRight?: boolean;
  autoGrowDown?: boolean;
  onToggleAutoGrowRight?: () => void;
  onToggleAutoGrowDown?: () => void;
  onConvertLinesToAnnotation?: (
    targetType: 'typewriter' | 'textbox',
    pageNumber: number,
    lines: FlatTextLineObject[]
  ) => Promise<void>;
  onApplyPathStyle?: (patch: {
    strokeColorHex?: string | null;
    fillColorHex?: string | null;
    strokeWidthPt?: number | null;
    lineStyle?: 'solid' | 'dashed' | 'dotted' | null;
    opacity?: number | null;
  }) => Promise<void>;
  onTransformSelectedImages?: (
    op: 'rotate-ccw' | 'rotate-cw' | 'flip-h' | 'flip-v'
  ) => Promise<void>;
  onReplaceSelectedImage?: () => Promise<void>;
  onReorderSelectedObjects?: (action: FlatReorderAction) => Promise<void>;
  computeFixedPos: (el: HTMLElement, menuWidth?: number) => { top: number; left: number };
  onToolbarMouseDownCapture: (e: React.MouseEvent<HTMLElement>) => void;
}

const FLAT_SHAPE_STROKE_WIDTH_PRESETS = [0.5, 1, 1.5, 2, 3, 4, 6, 8];
const FLAT_LETTER_SPACING_PRESETS = [-1, -0.5, -0.25, 0, 0.25, 0.5, 1, 1.5, 2, 3, 4] as const;

function roundFlatLetterSpacingPt(value: number): number {
  const rounded = Math.round(value * 1000) / 1000;
  return Object.is(rounded, -0) ? 0 : rounded;
}
const FLAT_SHAPE_QUICK_COLORS = [
  '#000000',
  '#334155',
  '#64748B',
  '#FFFFFF',
  '#EF4444',
  '#F97316',
  '#EAB308',
  '#22C55E',
  '#3B82F6',
  '#6366F1',
  '#A855F7',
  '#EC4899',
];

const FLAT_ALIGN_LABELS: Record<'left' | 'center' | 'right', string> = {
  left: 'Left',
  center: 'Center',
  right: 'Right',
};

const FLAT_LINE_STYLE_LABELS: Record<'solid' | 'dashed' | 'dotted', string> = {
  solid: 'Solid',
  dashed: 'Dashed',
  dotted: 'Dotted',
};

function getFlatPathEffectiveOpacityPct(path: {
  fillColorHex: string | null;
  fillOpacity?: number;
  strokeOpacity?: number;
}): number {
  const rawOpacity =
    path.fillColorHex !== null && typeof path.fillOpacity === 'number'
      ? path.fillOpacity
      : typeof path.strokeOpacity === 'number'
      ? path.strokeOpacity
      : 1;
  return Math.round(Math.max(0, Math.min(1, rawOpacity)) * 100);
}

const FlatEditToolFormatBar: React.FC<FlatEditToolFormatBarProps> = ({
  isBusy,
  scope,
  onChangeScope,
  filters,
  onChangeFilters,
  selectedObjects,
  selectionPageNumber,
  selectionPageHeightPt = null,
  currentPageWarning,
  onOpenPageWarning,
  systemFonts,
  onEnsureSystemFonts,
  onLoadFontFile,
  onApplyTextStyle,
  onOpenJoinParagraph,
  isInlineTextEditing = false,
  inlineEditAlign = null,
  persistedBoxAlign = null,
  canUngroupParagraph = false,
  onUngroupParagraph,
  paragraphSession = null,
  onUpdateParagraphLineHeight,
  onCommitParagraph,
  autoGrowRight = false,
  autoGrowDown = true,
  onToggleAutoGrowRight,
  onToggleAutoGrowDown,
  onConvertLinesToAnnotation,
  onApplyPathStyle,
  onTransformSelectedImages,
  onReplaceSelectedImage,
  onReorderSelectedObjects,
  computeFixedPos,
  onToolbarMouseDownCapture,
}) => {
  const selectedTextLines = useMemo(
    () =>
      selectedObjects
        .filter((o): o is Extract<FlatEditableItem, { kind: 'text' }> => o.kind === 'text')
        .map((o) => o.line),
    [selectedObjects]
  );
  const selectedPaths = useMemo(
    () =>
      selectedObjects
        .filter((o): o is Extract<FlatEditableItem, { kind: 'shape' }> => o.kind === 'shape')
        .map((o) => o.path),
    [selectedObjects]
  );
  const selectedImages = useMemo(
    () =>
      selectedObjects
        .filter((o): o is Extract<FlatEditableItem, { kind: 'image' }> => o.kind === 'image')
        .map((o) => o.image),
    [selectedObjects]
  );

  const primaryLine = selectedTextLines[0] ?? null;
  const primaryPath = selectedPaths[0] ?? null;
  const isParagraphEditing = Boolean(paragraphSession);
  const hasTextSelection = selectedTextLines.length > 0;
  const hasActiveTextTarget = isParagraphEditing || hasTextSelection || isInlineTextEditing;
  const hasMultiTextSelection = selectedTextLines.length >= 2 && selectionPageNumber !== null;
  const hasTopLevelSelected = useMemo(
    () => selectedObjects.some((o) => !o.inFormXObject && !o.isSharedForm),
    [selectedObjects]
  );

  // Strictly contextual group visibility
  const showTextGroups = hasActiveTextTarget;
  const showShapeGroup = !showTextGroups && selectedPaths.length > 0;
  const showImageGroup = !showTextGroups && selectedPaths.length === 0 && selectedImages.length > 0;
  const showArrangeGroup =
    hasTopLevelSelected && !isParagraphEditing && !isInlineTextEditing;

  const [fontOpen, setFontOpen] = useState(false);
  const [fontPos, setFontPos] = useState({ top: 0, left: 0 });
  const [fontSearch, setFontSearch] = useState('');
  const [loadingFonts, setLoadingFonts] = useState(false);
  const [loadingFontFile, setLoadingFontFile] = useState(false);
  const fontTriggerRef = useRef<HTMLDivElement | null>(null);
  const fontMenuRef = useRef<HTMLDivElement | null>(null);

  const [sizeOpen, setSizeOpen] = useState(false);
  const [sizePos, setSizePos] = useState({ top: 0, left: 0 });
  const [sizeDraft, setSizeDraft] = useState('12');
  const sizeTriggerRef = useRef<HTMLDivElement | null>(null);
  const sizeMenuRef = useRef<HTMLDivElement | null>(null);

  const [colorOpen, setColorOpen] = useState(false);
  const [colorPos, setColorPos] = useState({ top: 0, left: 0 });
  const colorTriggerRef = useRef<HTMLDivElement | null>(null);
  const colorMenuRef = useRef<HTMLDivElement | null>(null);

  const [strokeColorOpen, setStrokeColorOpen] = useState(false);
  const [strokeColorPos, setStrokeColorPos] = useState({ top: 0, left: 0 });
  const strokeColorTriggerRef = useRef<HTMLDivElement | null>(null);
  const strokeColorMenuRef = useRef<HTMLDivElement | null>(null);

  const [fillColorOpen, setFillColorOpen] = useState(false);
  const [fillColorPos, setFillColorPos] = useState({ top: 0, left: 0 });
  const fillColorTriggerRef = useRef<HTMLDivElement | null>(null);
  const fillColorMenuRef = useRef<HTMLDivElement | null>(null);

  const [strokeWidthOpen, setStrokeWidthOpen] = useState(false);
  const [strokeWidthPos, setStrokeWidthPos] = useState({ top: 0, left: 0 });
  const strokeWidthTriggerRef = useRef<HTMLDivElement | null>(null);
  const strokeWidthMenuRef = useRef<HTMLDivElement | null>(null);
  const [strokeWidthDraft, setStrokeWidthDraft] = useState('1');
  const [shapeOpacityDraft, setShapeOpacityDraft] = useState('100');
  const strokeWidthDirtyRef = useRef(false);
  const strokeWidthCancelBlurRef = useRef(false);
  const shapeOpacityDirtyRef = useRef(false);
  const shapeOpacityCancelBlurRef = useRef(false);

  const [letterSpacingOpen, setLetterSpacingOpen] = useState(false);
  const [letterSpacingPos, setLetterSpacingPos] = useState({ top: 0, left: 0 });
  const letterSpacingTriggerRef = useRef<HTMLDivElement | null>(null);
  const letterSpacingMenuRef = useRef<HTMLDivElement | null>(null);
  const [letterSpacingDraft, setLetterSpacingDraft] = useState('');
  const letterSpacingDirtyRef = useRef(false);
  const letterSpacingCancelBlurRef = useRef(false);
  const [lineHeightDraft, setLineHeightDraft] = useState('14');

  const selectedTextLinesKey = useMemo(
    () =>
      selectedTextLines
        .map(
          (l) =>
            `${l.id}:${l.fontName}:${l.rawFontName}:${l.fontSizePt}:${l.isBold ? 1 : 0}:${
              l.isItalic ? 1 : 0
            }:${l.fillColorHex}:${l.detectedAlign}:${l.letterSpacingPt ?? 'null'}`
        )
        .join('|'),
    [selectedTextLines]
  );

  const selectedPathsKey = useMemo(
    () =>
      selectedPaths
        .map(
          (p) =>
            `${p.id}:${p.strokeColorHex ?? ''}:${p.fillColorHex ?? ''}:${p.strokeWidthPt}:${
              p.lineStyle ?? ''
            }:${p.fillOpacity ?? ''}:${p.strokeOpacity ?? ''}`
        )
        .join('|'),
    [selectedPaths]
  );

  // Honest multi-select text style derivation (when not editing a single unified paragraph)
  const uniqueFontNames = useMemo(() => {
    if (paragraphSession) {
      return [formatFlatFontFamilyDisplayName(paragraphSession.fontName)];
    }
    const seen = new Map<string, string>();
    for (const line of selectedTextLines) {
      const label = formatFlatFontFamilyDisplayName(line.fontName || line.rawFontName);
      const normKey = label.toLowerCase();
      if (!seen.has(normKey)) {
        seen.set(normKey, label);
      }
    }
    return Array.from(seen.values()).sort((a, b) => a.localeCompare(b));
  }, [paragraphSession, selectedTextLines]);
  const isFontMixed = !paragraphSession && uniqueFontNames.length > 1;

  const uniqueFontSizes = useMemo(() => {
    if (paragraphSession) {
      return [Math.round((paragraphSession.fontSizePt || 12) * 10) / 10];
    }
    const seen = new Set<number>();
    for (const line of selectedTextLines) {
      seen.add(Math.round((line.fontSizePt || 12) * 10) / 10);
    }
    return Array.from(seen).sort((a, b) => a - b);
  }, [paragraphSession, selectedTextLines]);
  const isSizeMixed = !paragraphSession && uniqueFontSizes.length > 1;

  const activeFontSizePt = paragraphSession
    ? paragraphSession.fontSizePt
    : uniqueFontSizes.length === 1
    ? uniqueFontSizes[0]
    : primaryLine?.fontSizePt ?? 12;

  const allBold = paragraphSession
    ? Boolean(paragraphSession.isBold)
    : selectedTextLines.length > 0 && selectedTextLines.every((l) => Boolean(l.isBold));
  const someBold = paragraphSession
    ? Boolean(paragraphSession.isBold)
    : selectedTextLines.some((l) => Boolean(l.isBold));
  const isBoldMixed = !paragraphSession && !allBold && someBold;

  const allItalic = paragraphSession
    ? Boolean(paragraphSession.isItalic)
    : selectedTextLines.length > 0 && selectedTextLines.every((l) => Boolean(l.isItalic));
  const someItalic = paragraphSession
    ? Boolean(paragraphSession.isItalic)
    : selectedTextLines.some((l) => Boolean(l.isItalic));
  const isItalicMixed = !paragraphSession && !allItalic && someItalic;

  const uniqueTextColors = useMemo(() => {
    if (paragraphSession) {
      return [(paragraphSession.fillColorHex || '#0F172A').toUpperCase()];
    }
    const seen = new Set<string>();
    for (const line of selectedTextLines) {
      seen.add((line.fillColorHex || '#0F172A').toUpperCase());
    }
    return Array.from(seen).sort((a, b) => a.localeCompare(b));
  }, [paragraphSession, selectedTextLines]);
  const isTextColorMixed = !paragraphSession && uniqueTextColors.length > 1;
  const activeColorHex = (
    paragraphSession
      ? paragraphSession.fillColorHex || '#0F172A'
      : uniqueTextColors[0] || '#0F172A'
  ).toUpperCase();

  const representedAligns = useMemo(() => {
    if (paragraphSession) {
      return [paragraphSession.align];
    }
    if (inlineEditAlign) {
      return [inlineEditAlign];
    }
    if (persistedBoxAlign) {
      return [persistedBoxAlign];
    }
    const present = new Set<'left' | 'center' | 'right'>();
    for (const line of selectedTextLines) {
      if (line.detectedAlign === 'left' || line.detectedAlign === 'center' || line.detectedAlign === 'right') {
        present.add(line.detectedAlign);
      }
    }
    return (['left', 'center', 'right'] as const).filter((a) => present.has(a));
  }, [paragraphSession, inlineEditAlign, persistedBoxAlign, selectedTextLines]);
  const isAlignMixed = !paragraphSession && !inlineEditAlign && !persistedBoxAlign && representedAligns.length > 1;
  const activeAlign =
    paragraphSession
      ? paragraphSession.align
      : inlineEditAlign
      ? inlineEditAlign
      : persistedBoxAlign
      ? persistedBoxAlign
      : !isAlignMixed && representedAligns.length === 1
      ? representedAligns[0]
      : undefined;

  const isLineHeightNotApplicable = !isParagraphEditing && selectedTextLines.length < 2;

  const flatLetterSpacingSummary = useMemo(
    () =>
      summarizeValues(
        selectedTextLines,
        (line) =>
          typeof line.letterSpacingPt === 'number' && Number.isFinite(line.letterSpacingPt)
            ? roundFlatLetterSpacingPt(line.letterSpacingPt)
            : null,
        {
          normalizeKey: (v) => (v === null ? '__null__' : formatTrimmedNumber(v, 3)),
          formatLabel: (v) => (v === null ? 'Varies' : `${formatTrimmedNumber(v, 3)} pt`),
          sort: (a, b) => {
            if (a === null && b === null) return 0;
            if (a === null) return 1;
            if (b === null) return -1;
            return a - b;
          },
        }
      ),
    [selectedTextLines]
  );
  const isFlatLetterSpacingMixed = !paragraphSession && flatLetterSpacingSummary.isMixed;
  const isFlatLetterSpacingUnavailable =
    !paragraphSession &&
    selectedTextLines.length > 0 &&
    !flatLetterSpacingSummary.isMixed &&
    flatLetterSpacingSummary.value === null;
  const uniformFlatLetterSpacingPt = paragraphSession
    ? roundFlatLetterSpacingPt(paragraphSession.letterSpacingPt || 0)
    : !flatLetterSpacingSummary.isMixed && typeof flatLetterSpacingSummary.value === 'number'
    ? flatLetterSpacingSummary.value
    : null;

  // Honest multi-select shape style derivation
  const {
    uniqueStrokeColorLabels,
    isStrokeColorMixed,
    activeStrokeColorHex,
    uniqueFillColorLabels,
    isFillColorMixed,
    activeFillColorHex,
    isStrokePropsNotApplicable,
    uniqueStrokeWidths,
    isStrokeWidthMixed,
    uniformStrokeWidthPt,
    representedLineStyles,
    isLineStyleMixed,
    activeLineStyle,
    uniqueShapeOpacities,
    isShapeOpacityMixed,
    uniformShapeOpacityPct,
  } = useMemo(() => {
    const strokeHexSet = new Set<string>();
    let hasNoStroke = false;
    const fillHexSet = new Set<string>();
    let hasNoFill = false;
    const strokedPaths: typeof selectedPaths = [];
    const opacitySet = new Set<number>();

    for (const p of selectedPaths) {
      if (p.strokeColorHex) {
        strokeHexSet.add(p.strokeColorHex.toUpperCase());
        strokedPaths.push(p);
      } else {
        hasNoStroke = true;
      }
      if (p.fillColorHex) {
        fillHexSet.add(p.fillColorHex.toUpperCase());
      } else {
        hasNoFill = true;
      }
      opacitySet.add(getFlatPathEffectiveOpacityPct(p));
    }

    const strokeLabels = Array.from(strokeHexSet).sort((a, b) => a.localeCompare(b));
    if (hasNoStroke && selectedPaths.length > 0) strokeLabels.push('None');
    const strokeMixed = strokeLabels.length > 1;
    const singleStrokeHex =
      !strokeMixed && strokeLabels.length === 1 && strokeLabels[0] !== 'None'
        ? strokeLabels[0]
        : null;

    const fillLabels = Array.from(fillHexSet).sort((a, b) => a.localeCompare(b));
    if (hasNoFill && selectedPaths.length > 0) fillLabels.push('None');
    const fillMixed = fillLabels.length > 1;
    const singleFillHex =
      !fillMixed && fillLabels.length === 1 && fillLabels[0] !== 'None' ? fillLabels[0] : null;

    const strokeNA = selectedPaths.length > 0 && strokedPaths.length === 0;

    const widthSet = new Set<number>();
    const styleSet = new Set<'solid' | 'dashed' | 'dotted'>();
    for (const p of strokedPaths) {
      widthSet.add(Math.round((p.strokeWidthPt || 0) * 10) / 10);
      styleSet.add(p.lineStyle ?? 'solid');
    }
    const sortedWidths = Array.from(widthSet).sort((a, b) => a - b);
    const widthMixed = !strokeNA && sortedWidths.length > 1;
    const singleWidthPt = !strokeNA && sortedWidths.length === 1 ? sortedWidths[0] : null;

    const repStyles = (['solid', 'dashed', 'dotted'] as const).filter((s) => styleSet.has(s));
    const styleMixed = !strokeNA && repStyles.length > 1;
    const singleStyle = !strokeNA && repStyles.length === 1 ? repStyles[0] : null;

    const sortedOpacities = Array.from(opacitySet).sort((a, b) => a - b);
    const opacityMixed = sortedOpacities.length > 1;
    const singleOpacity = sortedOpacities.length === 1 ? sortedOpacities[0] : null;

    return {
      uniqueStrokeColorLabels: strokeLabels,
      isStrokeColorMixed: strokeMixed,
      activeStrokeColorHex: singleStrokeHex,
      uniqueFillColorLabels: fillLabels,
      isFillColorMixed: fillMixed,
      activeFillColorHex: singleFillHex,
      isStrokePropsNotApplicable: strokeNA,
      uniqueStrokeWidths: sortedWidths,
      isStrokeWidthMixed: widthMixed,
      uniformStrokeWidthPt: singleWidthPt,
      representedLineStyles: repStyles,
      isLineStyleMixed: styleMixed,
      activeLineStyle: singleStyle,
      uniqueShapeOpacities: sortedOpacities,
      isShapeOpacityMixed: opacityMixed,
      uniformShapeOpacityPct: singleOpacity,
    };
  }, [selectedPaths]);

  useEffect(() => {
    letterSpacingDirtyRef.current = false;
    if (paragraphSession) {
      const roundedSize = Math.round((paragraphSession.fontSizePt || 12) * 10) / 10;
      setSizeDraft(String(roundedSize));
      setLetterSpacingDraft(
        formatTrimmedNumber(roundFlatLetterSpacingPt(paragraphSession.letterSpacingPt || 0), 3)
      );
      setLineHeightDraft(String(Math.round((paragraphSession.lineHeightPt || 14) * 10) / 10));
      return;
    }
    if (selectedTextLines.length > 0) {
      if (isSizeMixed) {
        setSizeDraft('');
      } else {
        const rounded = Math.round((uniqueFontSizes[0] ?? primaryLine?.fontSizePt ?? 12) * 10) / 10;
        setSizeDraft(String(rounded));
      }
      if (selectedTextLines.length >= 2) {
        const measuredLineStep = computeMedianFlatLineStepPt(
          sortFlatTextLinesTopToBottom(selectedTextLines),
          selectionPageHeightPt && selectionPageHeightPt > 0 ? selectionPageHeightPt : 792
        );
        if (measuredLineStep !== null && Number.isFinite(measuredLineStep)) {
          const clampedStep = Math.max(6, Math.min(200, measuredLineStep));
          setLineHeightDraft(String(Math.round(clampedStep * 10) / 10));
        } else {
          setLineHeightDraft('');
        }
      } else {
        setLineHeightDraft('');
      }
      setLetterSpacingDraft(
        uniformFlatLetterSpacingPt !== null
          ? formatTrimmedNumber(uniformFlatLetterSpacingPt, 3)
          : ''
      );
    } else {
      setSizeDraft('');
      setLineHeightDraft('');
      setLetterSpacingDraft('');
    }
  }, [
    paragraphSession?.pageNumber,
    paragraphSession?.fontSizePt,
    paragraphSession?.letterSpacingPt,
    paragraphSession?.lineHeightPt,
    primaryLine?.id,
    primaryLine?.fontSizePt,
    selectedTextLinesKey,
    selectedTextLines,
    isSizeMixed,
    uniqueFontSizes,
    uniformFlatLetterSpacingPt,
    selectionPageHeightPt,
  ]);

  useEffect(() => {
    strokeWidthDirtyRef.current = false;
    shapeOpacityDirtyRef.current = false;
    if (selectedPaths.length === 0) {
      setStrokeWidthDraft('');
      setShapeOpacityDraft('');
      return;
    }
    if (isStrokePropsNotApplicable || isStrokeWidthMixed || uniformStrokeWidthPt === null) {
      setStrokeWidthDraft('');
    } else {
      setStrokeWidthDraft(String(uniformStrokeWidthPt));
    }
    if (isShapeOpacityMixed || uniformShapeOpacityPct === null) {
      setShapeOpacityDraft('');
    } else {
      setShapeOpacityDraft(String(uniformShapeOpacityPct));
    }
  }, [
    selectedPathsKey,
    selectedPaths.length,
    isStrokePropsNotApplicable,
    isStrokeWidthMixed,
    uniformStrokeWidthPt,
    isShapeOpacityMixed,
    uniformShapeOpacityPct,
  ]);

  useEffect(() => {
    if (
      !fontOpen &&
      !sizeOpen &&
      !colorOpen &&
      !letterSpacingOpen &&
      !strokeColorOpen &&
      !fillColorOpen &&
      !strokeWidthOpen
    ) {
      return;
    }
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (
        fontOpen &&
        !fontTriggerRef.current?.contains(target) &&
        !fontMenuRef.current?.contains(target)
      ) {
        setFontOpen(false);
      }
      if (
        sizeOpen &&
        !sizeTriggerRef.current?.contains(target) &&
        !sizeMenuRef.current?.contains(target)
      ) {
        setSizeOpen(false);
      }
      if (
        colorOpen &&
        !colorTriggerRef.current?.contains(target) &&
        !colorMenuRef.current?.contains(target)
      ) {
        setColorOpen(false);
      }
      if (
        letterSpacingOpen &&
        !letterSpacingTriggerRef.current?.contains(target) &&
        !letterSpacingMenuRef.current?.contains(target)
      ) {
        setLetterSpacingOpen(false);
      }
      if (
        strokeColorOpen &&
        !strokeColorTriggerRef.current?.contains(target) &&
        !strokeColorMenuRef.current?.contains(target)
      ) {
        setStrokeColorOpen(false);
      }
      if (
        fillColorOpen &&
        !fillColorTriggerRef.current?.contains(target) &&
        !fillColorMenuRef.current?.contains(target)
      ) {
        setFillColorOpen(false);
      }
      if (
        strokeWidthOpen &&
        !strokeWidthTriggerRef.current?.contains(target) &&
        !strokeWidthMenuRef.current?.contains(target)
      ) {
        setStrokeWidthOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown, true);
    return () => window.removeEventListener('mousedown', onPointerDown, true);
  }, [
    fontOpen,
    sizeOpen,
    colorOpen,
    letterSpacingOpen,
    strokeColorOpen,
    fillColorOpen,
    strokeWidthOpen,
  ]);

  const groupedFonts = useMemo(() => groupFlatSystemFonts(systemFonts), [systemFonts]);

  const groupedFilteredFonts = useMemo(() => {
    const q = fontSearch.trim().toLowerCase();
    const qCompact = q.replace(/\s+/g, '');
    if (!q) return groupedFonts;
    return groupedFonts.filter((group) => {
      const candidates = [
        group.label,
        group.stretchBadge || '',
        ...group.faces.flatMap((f) => [
          f.displayName || '',
          f.family,
          f.stretch || '',
          f.postScriptName,
        ]),
      ];
      return candidates.some((val) => {
        if (!val) return false;
        const lower = val.toLowerCase();
        return lower.includes(q) || lower.replace(/\s+/g, '').includes(qCompact);
      });
    });
  }, [groupedFonts, fontSearch]);

  const textControlsDisabled = isBusy || !hasActiveTextTarget;
  const displayFontName = paragraphSession
    ? formatFlatFontFamilyDisplayName(paragraphSession.fontName)
    : isFontMixed
    ? 'Mixed'
    : uniqueFontNames[0] || 'Select text...';

  const commitSizeDraft = () => {
    if (!hasActiveTextTarget || !onApplyTextStyle) return;
    if (sizeDraft.trim() === '') {
      if (!isSizeMixed) {
        setSizeDraft(String(Math.round((activeFontSizePt || 12) * 10) / 10));
      }
      return;
    }
    const parsed = Number.parseFloat(sizeDraft);
    if (!Number.isFinite(parsed)) {
      setSizeDraft(isSizeMixed ? '' : String(Math.round((activeFontSizePt || 12) * 10) / 10));
      return;
    }
    const clamped = Math.max(6, Math.min(144, Math.round(parsed * 10) / 10));
    setSizeDraft(String(clamped));
    if (isSizeMixed || Math.abs(clamped - activeFontSizePt) > 0.05) {
      void onApplyTextStyle({ fontSizePt: clamped });
    }
  };

  const commitLetterSpacingDraft = () => {
    if (letterSpacingCancelBlurRef.current) {
      letterSpacingCancelBlurRef.current = false;
      letterSpacingDirtyRef.current = false;
      return;
    }
    if (!letterSpacingDirtyRef.current) return;
    letterSpacingDirtyRef.current = false;
    if (!hasActiveTextTarget || !onApplyTextStyle) return;
    const resetDraft = () =>
      setLetterSpacingDraft(
        uniformFlatLetterSpacingPt !== null
          ? formatTrimmedNumber(uniformFlatLetterSpacingPt, 3)
          : ''
      );
    if (letterSpacingDraft.trim() === '') {
      resetDraft();
      return;
    }
    const parsed = Number.parseFloat(letterSpacingDraft);
    if (!Number.isFinite(parsed)) {
      resetDraft();
      return;
    }
    const clamped = Math.max(-10, Math.min(40, roundFlatLetterSpacingPt(parsed)));
    setLetterSpacingDraft(formatTrimmedNumber(clamped, 3));
    void onApplyTextStyle({ letterSpacingPt: clamped });
  };

  const commitLineHeightDraft = () => {
    if (!paragraphSession || !onUpdateParagraphLineHeight) return;
    if (lineHeightDraft.trim() === '') {
      setLineHeightDraft(String(Math.round((paragraphSession.lineHeightPt || 14) * 10) / 10));
      return;
    }
    const parsed = Number.parseFloat(lineHeightDraft);
    if (!Number.isFinite(parsed)) {
      setLineHeightDraft(String(Math.round((paragraphSession.lineHeightPt || 14) * 10) / 10));
      return;
    }
    const clamped = Math.max(6, Math.min(200, Math.round(parsed * 10) / 10));
    setLineHeightDraft(String(clamped));
    onUpdateParagraphLineHeight(clamped);
  };

  const commitStrokeWidthDraft = () => {
    if (strokeWidthCancelBlurRef.current) {
      strokeWidthCancelBlurRef.current = false;
      strokeWidthDirtyRef.current = false;
      return;
    }
    if (!strokeWidthDirtyRef.current) return;
    strokeWidthDirtyRef.current = false;
    if (!primaryPath || isStrokePropsNotApplicable || !onApplyPathStyle) return;
    if (strokeWidthDraft.trim() === '') {
      if (!isStrokeWidthMixed && uniformStrokeWidthPt !== null) {
        setStrokeWidthDraft(String(uniformStrokeWidthPt));
      }
      return;
    }
    const parsed = Number.parseFloat(strokeWidthDraft);
    if (!Number.isFinite(parsed)) {
      setStrokeWidthDraft(
        isStrokeWidthMixed || uniformStrokeWidthPt === null ? '' : String(uniformStrokeWidthPt)
      );
      return;
    }
    const clamped = Math.max(0, Math.min(72, Math.round(parsed * 10) / 10));
    setStrokeWidthDraft(String(clamped));
    void onApplyPathStyle({ strokeWidthPt: clamped });
  };

  const commitShapeOpacityDraft = () => {
    if (shapeOpacityCancelBlurRef.current) {
      shapeOpacityCancelBlurRef.current = false;
      shapeOpacityDirtyRef.current = false;
      return;
    }
    if (!shapeOpacityDirtyRef.current) return;
    shapeOpacityDirtyRef.current = false;
    if (!primaryPath || !onApplyPathStyle) return;
    if (shapeOpacityDraft.trim() === '') {
      if (!isShapeOpacityMixed && uniformShapeOpacityPct !== null) {
        setShapeOpacityDraft(String(uniformShapeOpacityPct));
      }
      return;
    }
    const parsed = Number.parseFloat(shapeOpacityDraft);
    if (!Number.isFinite(parsed)) {
      setShapeOpacityDraft(
        isShapeOpacityMixed || uniformShapeOpacityPct === null
          ? ''
          : String(uniformShapeOpacityPct)
      );
      return;
    }
    const clampedPct = Math.max(0, Math.min(100, Math.round(parsed)));
    setShapeOpacityDraft(String(clampedPct));
    void onApplyPathStyle({ opacity: clampedPct / 100 });
  };

  const handleOpenFontDropdown = (el: HTMLElement) => {
    setFontPos(computeFixedPos(el, 256));
    setFontOpen((prev) => {
      const next = !prev;
      if (next && onEnsureSystemFonts && systemFonts.length === 0) {
        setLoadingFonts(true);
        void onEnsureSystemFonts().finally(() => setLoadingFonts(false));
      }
      return next;
    });
  };

  const handleLoadFontFromDropdown = async () => {
    if (!onLoadFontFile || loadingFontFile) return;
    setLoadingFontFile(true);
    try {
      const loaded = await onLoadFontFile();
      if (loaded && onApplyTextStyle && hasActiveTextTarget) {
        setFontOpen(false);
        await onApplyTextStyle({ fontId: loaded.id });
      }
    } finally {
      setLoadingFontFile(false);
    }
  };

  const hasPageWarning = Boolean(
    currentPageWarning && (currentPageWarning.isLikelyScan || currentPageWarning.pathsTruncated)
  );
  const pageWarningLabel = currentPageWarning?.isLikelyScan
    ? 'Scanned Page'
    : currentPageWarning?.pathsTruncated
    ? 'Paths Capped'
    : '';

  const hasAnyContextualGroup =
    showTextGroups || showShapeGroup || showImageGroup || showArrangeGroup;

  return (
    <>
      {/* Group 1: Target & Filters (Always visible) */}
      <RibbonGroup label="Target & Filters" isLast={!hasAnyContextualGroup}>
        <div className="flex flex-col justify-center gap-1 h-[54px] px-0.5">
          {/* Top Row: Scope segmented toggle + optional page warning badge */}
          <div className="flex items-center gap-1.5">
            <div className="inline-flex h-[24px] rounded border border-slate-300 bg-slate-100 p-0.5 shrink-0">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => onChangeScope?.('flat-only')}
                title="Select and edit native flat PDF objects only"
                className={`px-2 h-full rounded-[3px] text-[10.5px] font-semibold leading-none transition-colors cursor-pointer ${
                  scope === 'flat-only'
                    ? 'bg-blue-600 text-white shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Flat PDF Only
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => onChangeScope?.('everything')}
                title="Allow clicking annotations and flat PDF objects in the same mode"
                className={`px-2 h-full rounded-[3px] text-[10.5px] font-semibold leading-none transition-colors cursor-pointer ${
                  scope === 'everything'
                    ? 'bg-blue-600 text-white shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Flat + Annots
              </button>
            </div>

            {hasPageWarning && onOpenPageWarning && (
              <button
                type="button"
                onClick={onOpenPageWarning}
                title={
                  currentPageWarning?.isLikelyScan
                    ? `Page ${currentPageWarning.pageNumber} appears to be a scanned image — click for details`
                    : `Page ${currentPageWarning?.pageNumber} has ${currentPageWarning?.totalPathCount.toLocaleString()} vector paths — click for details`
                }
                className="inline-flex items-center gap-1 h-[24px] px-1.5 rounded border border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 text-[10px] font-semibold leading-none transition-colors cursor-pointer shrink-0"
              >
                <AlertTriangle className="w-3 h-3 text-amber-600 shrink-0" />
                <span className="whitespace-nowrap">{pageWarningLabel}</span>
              </button>
            )}
          </div>

          {/* Bottom Row: Text / Images / Shapes / Hidden filter pills */}
          <div className="flex items-center gap-1">
            {(
              [
                { key: 'text' as const, label: 'Text' },
                { key: 'images' as const, label: 'Images' },
                { key: 'shapes' as const, label: 'Shapes' },
              ] as const
            ).map((pill) => {
              const active = filters[pill.key];
              return (
                <button
                  key={pill.key}
                  type="button"
                  disabled={isBusy}
                  aria-pressed={active}
                  onClick={() =>
                    onChangeFilters?.({
                      ...filters,
                      [pill.key]: !active,
                    })
                  }
                  className={`h-[24px] px-2 rounded border text-[10.5px] font-semibold leading-none transition-colors cursor-pointer ${
                    active
                      ? 'bg-blue-50 border-blue-400 text-blue-700'
                      : 'bg-white border-slate-300 text-slate-500 hover:bg-slate-50 hover:text-slate-700'
                  }`}
                >
                  {pill.label}
                </button>
              );
            })}
            <button
              type="button"
              disabled={isBusy || !filters.shapes}
              aria-pressed={Boolean(filters.showWhiteOrHidden)}
              title="Show white background fills and hidden/invisible vector paths"
              onClick={() =>
                onChangeFilters?.({
                  ...filters,
                  showWhiteOrHidden: !filters.showWhiteOrHidden,
                })
              }
              className={`inline-flex items-center gap-1 h-[24px] px-2 rounded border text-[10.5px] font-semibold leading-none transition-colors ${
                isBusy || !filters.shapes
                  ? 'bg-slate-50 border-slate-200 text-slate-400 cursor-not-allowed'
                  : filters.showWhiteOrHidden
                  ? 'bg-amber-50 border-amber-400 text-amber-800 cursor-pointer'
                  : 'bg-white border-slate-300 text-slate-500 hover:bg-slate-50 hover:text-slate-700 cursor-pointer'
              }`}
            >
              <EyeOff className="w-3 h-3 shrink-0" />
              <span>Hidden</span>
            </button>
          </div>
        </div>
      </RibbonGroup>

      {/* Contextual Text Groups: Font, Paragraph, Auto Grow, Convert */}
      {showTextGroups && (
        <>
          {/* Group 2: Font */}
          <RibbonGroup label="Font">
        <div className="flex flex-col justify-center gap-1 h-[54px] px-0.5">
          {/* Top Row: Searchable Font Dropdown + Font Size Combobox */}
          <div className="flex items-center gap-1">
            {/* Font Dropdown */}
            <div ref={fontTriggerRef} className="relative">
              <button
                type="button"
                disabled={textControlsDisabled}
                title={
                  !hasActiveTextTarget
                    ? 'Select a flat PDF text line to change font'
                    : isFontMixed
                    ? `Mixed fonts: ${formatMixedListTooltip(uniqueFontNames)}`
                    : `Font: ${displayFontName}`
                }
                onClick={(e) => handleOpenFontDropdown(e.currentTarget)}
                className={`flex items-center justify-between gap-1 w-[148px] h-[24px] px-2 rounded border text-[11px] transition-colors ${
                  textControlsDisabled
                    ? 'bg-slate-50 border-slate-200 text-slate-400 cursor-not-allowed'
                    : fontOpen
                    ? 'bg-blue-50 border-blue-400 text-blue-800 cursor-pointer'
                    : 'bg-white border-slate-300 text-slate-800 hover:border-slate-400 cursor-pointer'
                }`}
              >
                <span
                  className={`truncate font-medium ${
                    isFontMixed && !textControlsDisabled ? 'text-slate-500 italic' : ''
                  }`}
                >
                  {displayFontName}
                </span>
                <ChevronDown className="w-3 h-3 text-slate-400 shrink-0" />
              </button>

              <OverlayPortal id="ribbon-flat-edit-font-menu" open={fontOpen}>
                {({ zIndex, bringToFront }) => (
                  <div
                    ref={fontMenuRef}
                    data-ribbon-popover="true"
                    onMouseDownCapture={onToolbarMouseDownCapture}
                    onPointerDownCapture={bringToFront}
                    style={{ top: fontPos.top, left: fontPos.left, zIndex }}
                    className="fixed w-64 bg-white border border-slate-200 rounded-md shadow-2xl overflow-hidden flex flex-col"
                  >
                    <div className="p-2 border-b border-slate-100">
                      <div className="relative">
                        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="text"
                          value={fontSearch}
                          onChange={(e) => setFontSearch(e.target.value)}
                          placeholder="Search fonts..."
                          autoFocus
                          className="w-full h-7 pl-7 pr-2 rounded border border-slate-300 bg-white text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-blue-500"
                        />
                      </div>
                    </div>

                    <div className="max-h-56 overflow-y-auto divide-y divide-slate-100">
                      {loadingFonts ? (
                        <div className="flex items-center justify-center gap-2 py-5 text-xs text-slate-500">
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
                          <span>Loading fonts...</span>
                        </div>
                      ) : groupedFilteredFonts.length === 0 ? (
                        <div className="px-3 py-4 text-center text-xs text-slate-500">
                          No matching fonts
                        </div>
                      ) : (
                        groupedFilteredFonts.map((group) => {
                          const isSelectedFamily =
                            !isFontMixed &&
                            displayFontName.toLowerCase() === group.label.toLowerCase();
                          return (
                            <button
                              key={group.key}
                              type="button"
                              onClick={() => {
                                const targetFace =
                                  resolveFlatFontFaceForStyle(group.faces, allBold, allItalic) ??
                                  group.canonicalFont;
                                setFontOpen(false);
                                void onApplyTextStyle?.({ fontId: targetFace.id });
                              }}
                              className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs transition-colors cursor-pointer ${
                                isSelectedFamily
                                  ? 'bg-blue-50 text-blue-700 font-semibold'
                                  : 'text-slate-700 hover:bg-blue-50 hover:text-blue-700'
                              }`}
                            >
                              <span className="truncate font-medium">{group.label}</span>
                              <div className="flex items-center gap-1 shrink-0">
                                {group.stretchBadge && (
                                  <span className="text-[9.5px] px-1 py-0.5 rounded bg-slate-100 text-slate-600 font-medium">
                                    {group.stretchBadge}
                                  </span>
                                )}
                                {group.source === 'custom' && (
                                  <span className="text-[9px] px-1 py-0.5 rounded bg-indigo-100 text-indigo-700 font-semibold">
                                    Custom
                                  </span>
                                )}
                              </div>
                            </button>
                          );
                        })
                      )}
                    </div>

                    <div className="p-1.5 border-t border-slate-200 bg-slate-50">
                      <button
                        type="button"
                        disabled={loadingFontFile}
                        onClick={() => void handleLoadFontFromDropdown()}
                        className="w-full flex items-center justify-center gap-1.5 h-7 px-2 rounded border border-slate-300 bg-white hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 text-xs font-semibold text-slate-700 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        {loadingFontFile ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <FolderOpen className="w-3.5 h-3.5 text-blue-600" />
                        )}
                        <span>Load .ttf / .otf File...</span>
                      </button>
                    </div>
                  </div>
                )}
              </OverlayPortal>
            </div>

            {/* Font Size Combobox (6..144 pt) */}
            {(() => {
              const flatMixedSizePlaceholder = isSizeMixed
                ? getMixedFontSizePlaceholder(uniqueFontSizes, false)
                : '—';
              const isFlatDualSizePlaceholder =
                isSizeMixed && flatMixedSizePlaceholder !== '—';
              return (
            <div ref={sizeTriggerRef} className="relative">
              <div
                title={
                  isSizeMixed
                    ? `Mixed font sizes: ${formatMixedListTooltip(uniqueFontSizes.map(String))} pt`
                    : 'Font Size (pt, 6–144)'
                }
                className={`flex items-center h-[24px] w-[58px] rounded border overflow-hidden ${
                  textControlsDisabled
                    ? 'bg-slate-50 border-slate-200 text-slate-400'
                    : sizeOpen
                    ? 'bg-white border-blue-400 text-slate-800'
                    : 'bg-white border-slate-300 text-slate-800 hover:border-slate-400'
                }`}
              >
                <input
                  type="text"
                  disabled={textControlsDisabled}
                  value={sizeDraft}
                  placeholder={flatMixedSizePlaceholder}
                  onChange={(e) => setSizeDraft(e.target.value)}
                  onBlur={commitSizeDraft}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitSizeDraft();
                      setSizeOpen(false);
                    }
                  }}
                  title={
                    isSizeMixed
                      ? `Mixed font sizes: ${formatMixedListTooltip(uniqueFontSizes.map(String))} pt`
                      : 'Font Size (pt, 6–144)'
                  }
                  className={`ribbon-seamless-input w-full h-full px-1.5 text-[11px] font-mono tabular-nums bg-transparent focus:outline-none disabled:cursor-not-allowed ${
                    isFlatDualSizePlaceholder
                      ? 'ribbon-dual-size-placeholder placeholder:text-slate-500'
                      : 'placeholder:text-slate-400'
                  }`}
                />
                <button
                  type="button"
                  disabled={textControlsDisabled}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    setSizePos(
                      computeFixedPos(e.currentTarget.parentElement ?? e.currentTarget, 88)
                    );
                    setSizeOpen((v) => !v);
                  }}
                  aria-label="Font size presets"
                  className="h-full px-1 border-l border-slate-200 text-slate-400 hover:text-slate-700 hover:bg-slate-50 cursor-pointer disabled:cursor-not-allowed"
                >
                  <ChevronDown className="w-3 h-3" />
                </button>
              </div>

              <OverlayPortal id="ribbon-flat-edit-font-size-menu" open={sizeOpen}>
                {({ zIndex, bringToFront }) => (
                  <div
                    ref={sizeMenuRef}
                    data-ribbon-popover="true"
                    onMouseDownCapture={onToolbarMouseDownCapture}
                    onPointerDownCapture={bringToFront}
                    style={{ top: sizePos.top, left: sizePos.left, zIndex }}
                    className="fixed w-24 max-h-60 overflow-y-auto bg-white border border-slate-200 rounded-md shadow-xl py-1"
                  >
                    {FONT_SIZE_OPTIONS.filter((sz) => sz >= 6 && sz <= 144).map((sz) => (
                      <button
                        key={sz}
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          setSizeDraft(String(sz));
                          setSizeOpen(false);
                          void onApplyTextStyle?.({ fontSizePt: sz });
                        }}
                        className={`w-full px-2.5 py-1 text-left text-xs font-mono tabular-nums hover:bg-blue-50 hover:text-blue-700 cursor-pointer ${
                          !isSizeMixed && hasActiveTextTarget && Math.abs(activeFontSizePt - sz) < 0.2
                            ? 'bg-blue-50 text-blue-700 font-semibold'
                            : 'text-slate-700'
                        }`}
                      >
                        {sz} pt
                      </button>
                    ))}
                  </div>
                )}
              </OverlayPortal>
            </div>
              );
            })()}
          </div>

          {/* Bottom Row: Bold, Italic, Text Color Swatch, Letter Spacing */}
          <div className="flex items-center gap-1">
            <IconToggleBtn
              icon={<Bold className="w-3.5 h-3.5" />}
              title={isBoldMixed ? 'Bold (Mixed — some selected lines are bold)' : 'Bold'}
              disabled={textControlsDisabled}
              active={allBold}
              mixed={isBoldMixed}
              onClick={() => {
                if (!hasActiveTextTarget) return;
                void onApplyTextStyle?.({ bold: !allBold });
              }}
            />
            <IconToggleBtn
              icon={<Italic className="w-3.5 h-3.5" />}
              title={isItalicMixed ? 'Italic (Mixed — some selected lines are italic)' : 'Italic'}
              disabled={textControlsDisabled}
              active={allItalic}
              mixed={isItalicMixed}
              onClick={() => {
                if (!hasActiveTextTarget) return;
                void onApplyTextStyle?.({ italic: !allItalic });
              }}
            />

            {/* Text Color Picker */}
            <div ref={colorTriggerRef} className="relative">
              <button
                type="button"
                disabled={textControlsDisabled}
                onClick={(e) => {
                  setColorPos(computeFixedPos(e.currentTarget, 196));
                  setColorOpen((v) => !v);
                }}
                title={
                  isTextColorMixed
                    ? `Mixed text colors: ${formatMixedListTooltip(uniqueTextColors)}`
                    : `Text Color: ${activeColorHex}`
                }
                className={`flex items-center gap-0.5 px-1.5 h-[24px] rounded border transition-colors ${
                  textControlsDisabled
                    ? 'bg-slate-50 border-slate-200 text-slate-400 cursor-not-allowed'
                    : colorOpen
                    ? 'bg-blue-50 border-blue-400 text-blue-700 cursor-pointer'
                    : 'bg-white border-slate-200 hover:bg-slate-100 text-slate-800 cursor-pointer'
                }`}
              >
                <span className="relative flex flex-col items-center justify-center">
                  <Baseline className="w-3.5 h-3.5" />
                  <span
                    className={`w-3.5 h-[3px] rounded-full -mt-0.5 ${
                      isTextColorMixed ? 'flat-mixed-swatch' : ''
                    }`}
                    style={
                      isTextColorMixed ? undefined : { backgroundColor: activeColorHex }
                    }
                  />
                </span>
                <ChevronDown className="w-2.5 h-2.5 text-slate-400" />
              </button>

              <OverlayPortal id="ribbon-flat-edit-text-color-popover" open={colorOpen}>
                {({ zIndex, bringToFront }) => (
                  <div
                    ref={colorMenuRef}
                    data-ribbon-popover="true"
                    onMouseDownCapture={onToolbarMouseDownCapture}
                    onPointerDownCapture={bringToFront}
                    style={{ top: colorPos.top, left: colorPos.left, zIndex }}
                    className="fixed w-48 bg-white border border-slate-200 rounded-md shadow-2xl p-3 space-y-2"
                  >
                    <span className="block text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                      Flat Text Color
                    </span>
                    <div className="grid grid-cols-4 gap-1.5">
                      {QUICK_TEXT_COLORS.map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          onClick={() => {
                            setColorOpen(false);
                            void onApplyTextStyle?.({ fillColorHex: hex });
                          }}
                          style={{ backgroundColor: hex }}
                          className={`w-6 h-6 rounded border cursor-pointer ${
                            !isTextColorMixed && activeColorHex === hex
                              ? 'ring-2 ring-blue-600 ring-offset-1'
                              : 'border-slate-300'
                          }`}
                        />
                      ))}
                    </div>
                    <input
                      type="color"
                      aria-label="Custom Flat Text Color"
                      value={/^#[0-9A-F]{6}$/i.test(activeColorHex) ? activeColorHex : '#000000'}
                      onChange={(e) =>
                        void onApplyTextStyle?.({ fillColorHex: e.target.value.toUpperCase() })
                      }
                      className="w-full h-6 rounded border border-slate-300 cursor-pointer p-0 bg-white"
                    />
                  </div>
                )}
              </OverlayPortal>
            </div>

            {/* Letter Spacing Combobox (-10..40 pt, up to 3 decimal places) */}
            {(() => {
              const letterSpacingTitle = isFlatLetterSpacingMixed
                ? `Mixed letter spacing: ${flatLetterSpacingSummary.tooltipList}`
                : isFlatLetterSpacingUnavailable
                ? 'Letter spacing varies or unavailable for this line — enter a value to apply (pt)'
                : 'Letter Spacing (pt, −10 to 40, up to 3 decimals)';
              return (
                <div
                  ref={letterSpacingTriggerRef}
                  className="relative flex items-center gap-1 ml-0.5"
                  title={letterSpacingTitle}
                >
                  <span
                    className={`text-[9.5px] font-semibold uppercase tracking-tight select-none ${
                      textControlsDisabled ? 'text-slate-400' : 'text-slate-500'
                    }`}
                  >
                    AV
                  </span>
                  <div
                    title={letterSpacingTitle}
                    className={`flex items-center h-[24px] w-[62px] rounded border overflow-hidden ${
                      textControlsDisabled
                        ? 'bg-slate-50 border-slate-200 text-slate-400'
                        : letterSpacingOpen
                        ? 'bg-white border-blue-400 text-slate-800'
                        : 'bg-white border-slate-300 text-slate-800 hover:border-slate-400'
                    }`}
                  >
                    <input
                      type="text"
                      inputMode="decimal"
                      aria-label="Letter Spacing (pt)"
                      disabled={textControlsDisabled}
                      value={letterSpacingDraft}
                      placeholder="—"
                      onFocus={() => {
                        letterSpacingDirtyRef.current = false;
                        letterSpacingCancelBlurRef.current = false;
                      }}
                      onChange={(e) => {
                        letterSpacingDirtyRef.current = true;
                        setLetterSpacingDraft(e.target.value);
                      }}
                      onBlur={commitLetterSpacingDraft}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          commitLetterSpacingDraft();
                          setLetterSpacingOpen(false);
                          letterSpacingCancelBlurRef.current = true;
                          e.currentTarget.blur();
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          letterSpacingCancelBlurRef.current = true;
                          letterSpacingDirtyRef.current = false;
                          setLetterSpacingDraft(
                            uniformFlatLetterSpacingPt !== null
                              ? formatTrimmedNumber(uniformFlatLetterSpacingPt, 3)
                              : ''
                          );
                          setLetterSpacingOpen(false);
                          e.currentTarget.blur();
                        }
                      }}
                      title={letterSpacingTitle}
                      className="ribbon-seamless-input w-full h-full px-1.5 text-[11px] font-mono tabular-nums bg-transparent placeholder:text-slate-400 focus:outline-none disabled:cursor-not-allowed"
                    />
                    <button
                      type="button"
                      disabled={textControlsDisabled}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={(e) => {
                        setLetterSpacingPos(
                          computeFixedPos(e.currentTarget.parentElement ?? e.currentTarget, 88)
                        );
                        setLetterSpacingOpen((v) => !v);
                      }}
                      aria-label="Letter spacing presets"
                      className="h-full px-1 border-l border-slate-200 text-slate-400 hover:text-slate-700 hover:bg-slate-50 cursor-pointer disabled:cursor-not-allowed"
                    >
                      <ChevronDown className="w-3 h-3" />
                    </button>
                  </div>

                  <OverlayPortal
                    id="ribbon-flat-edit-letter-spacing-menu"
                    open={letterSpacingOpen}
                  >
                    {({ zIndex, bringToFront }) => (
                      <div
                        ref={letterSpacingMenuRef}
                        data-ribbon-popover="true"
                        onMouseDownCapture={onToolbarMouseDownCapture}
                        onPointerDownCapture={bringToFront}
                        style={{
                          top: letterSpacingPos.top,
                          left: letterSpacingPos.left,
                          zIndex,
                        }}
                        className="fixed w-24 max-h-60 overflow-y-auto bg-white border border-slate-200 rounded-md shadow-xl py-1"
                      >
                        {FLAT_LETTER_SPACING_PRESETS.map((preset) => {
                          const isSelected =
                            !isFlatLetterSpacingMixed &&
                            !isFlatLetterSpacingUnavailable &&
                            hasActiveTextTarget &&
                            uniformFlatLetterSpacingPt !== null &&
                            Math.abs(uniformFlatLetterSpacingPt - preset) < 0.0005;
                          return (
                            <button
                              key={preset}
                              type="button"
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => {
                                letterSpacingDirtyRef.current = false;
                                letterSpacingCancelBlurRef.current = false;
                                setLetterSpacingDraft(formatTrimmedNumber(preset, 3));
                                setLetterSpacingOpen(false);
                                void onApplyTextStyle?.({ letterSpacingPt: preset });
                              }}
                              className={`w-full px-2.5 py-1 text-left text-xs font-mono tabular-nums hover:bg-blue-50 hover:text-blue-700 cursor-pointer ${
                                isSelected
                                  ? 'bg-blue-50 text-blue-700 font-semibold'
                                  : 'text-slate-700'
                              }`}
                            >
                              {formatTrimmedNumber(preset, 3)} pt
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </OverlayPortal>
                </div>
              );
            })()}
          </div>
        </div>
      </RibbonGroup>

      {/* Group 3: Paragraph */}
      <RibbonGroup label="Paragraph">
        <div className="flex flex-col justify-center gap-1 h-[54px] px-0.5">
          {/* Top Row: Left / Center / Right Alignment + Line Height (pt) */}
          <div className="flex items-center gap-1">
            <div className="flex items-center gap-0.5">
              {(() => {
                const mixedAlignTooltip = isAlignMixed
                  ? `Mixed alignments: ${formatMixedListTooltip(
                      representedAligns.map((a) => FLAT_ALIGN_LABELS[a])
                    )}`
                  : null;
                return (
                  <>
                    <IconToggleBtn
                      icon={<AlignLeft className="w-3.5 h-3.5" />}
                      title={mixedAlignTooltip ?? 'Align Left'}
                      disabled={textControlsDisabled}
                      active={!isAlignMixed && activeAlign === 'left'}
                      mixed={isAlignMixed && representedAligns.includes('left')}
                      onClick={() => void onApplyTextStyle?.({ align: 'left' })}
                    />
                    <IconToggleBtn
                      icon={<AlignCenter className="w-3.5 h-3.5" />}
                      title={mixedAlignTooltip ?? 'Align Center'}
                      disabled={textControlsDisabled}
                      active={!isAlignMixed && activeAlign === 'center'}
                      mixed={isAlignMixed && representedAligns.includes('center')}
                      onClick={() => void onApplyTextStyle?.({ align: 'center' })}
                    />
                    <IconToggleBtn
                      icon={<AlignRight className="w-3.5 h-3.5" />}
                      title={mixedAlignTooltip ?? 'Align Right'}
                      disabled={textControlsDisabled}
                      active={!isAlignMixed && activeAlign === 'right'}
                      mixed={isAlignMixed && representedAligns.includes('right')}
                      onClick={() => void onApplyTextStyle?.({ align: 'right' })}
                    />
                  </>
                );
              })()}
            </div>

            <div
              title={
                isParagraphEditing
                  ? 'Line Height (pt) — live preview for joined paragraph'
                  : isLineHeightNotApplicable
                  ? 'Line Height — Select 2+ lines or join into a paragraph to adjust line height'
                  : 'Line Height (pt) — measured line spacing preview; join into a paragraph to edit'
              }
              className={`flex items-center h-[24px] rounded border px-1 gap-1 ${
                isParagraphEditing
                  ? 'border-blue-300 bg-blue-50/40 text-slate-700'
                  : isLineHeightNotApplicable
                  ? 'ribbon-na-control border-slate-200 bg-slate-100 text-slate-400 opacity-50 cursor-not-allowed'
                  : 'border-slate-200 bg-slate-50 text-slate-500'
              }`}
            >
              <span
                className={`text-[9.5px] font-semibold uppercase tracking-tight select-none ${
                  isParagraphEditing ? 'text-blue-700' : 'text-slate-400'
                }`}
              >
                LH
              </span>
              <input
                type="number"
                disabled={isBusy || !isParagraphEditing}
                step={0.5}
                min={6}
                max={200}
                value={isLineHeightNotApplicable ? '' : lineHeightDraft}
                placeholder="—"
                onChange={(e) => {
                  const nextVal = e.target.value;
                  setLineHeightDraft(nextVal);
                  const parsed = Number.parseFloat(nextVal);
                  if (Number.isFinite(parsed) && parsed >= 6 && parsed <= 200) {
                    onUpdateParagraphLineHeight?.(Math.round(parsed * 10) / 10);
                  }
                }}
                onBlur={commitLineHeightDraft}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitLineHeightDraft();
                  }
                }}
                className="ribbon-seamless-input w-11 h-full text-[11px] font-mono tabular-nums bg-transparent placeholder:text-slate-400 focus:outline-none disabled:cursor-not-allowed"
              />
              <span className="text-[9.5px] text-slate-400 select-none">pt</span>
            </div>
          </div>

          {/* Bottom Row: Commit Paragraph, Ungroup joined paragraph, or Join into Paragraph */}
          {isParagraphEditing ? (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void onCommitParagraph?.({ exitToHand: false })}
              title="Commit joined paragraph into the flat PDF (or click outside the text box)"
              className="inline-flex items-center justify-center gap-1 h-[24px] px-2.5 rounded border border-blue-500 bg-blue-600 text-white hover:bg-blue-700 text-[10.5px] font-semibold leading-none transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
            >
              <Check className="w-3 h-3 shrink-0" />
              <span>Commit Paragraph</span>
            </button>
          ) : canUngroupParagraph && onUngroupParagraph ? (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onUngroupParagraph()}
              title="Ungroup this joined paragraph so individual lines can be selected and edited separately"
              className={`inline-flex items-center justify-center gap-1 h-[24px] px-2.5 rounded border text-[10.5px] font-semibold leading-none transition-colors whitespace-nowrap ${
                isBusy
                  ? 'bg-slate-50 border-slate-200 text-slate-400 cursor-not-allowed'
                  : 'bg-white border-slate-300 text-slate-700 hover:bg-amber-50 hover:border-amber-300 hover:text-amber-800 cursor-pointer'
              }`}
            >
              <Unlink className="w-3 h-3 shrink-0" />
              <span>Ungroup</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={isBusy || !hasMultiTextSelection}
              onClick={() => onOpenJoinParagraph?.()}
              title={
                hasMultiTextSelection
                  ? `Join ${selectedTextLines.length} selected text lines into a reflowable paragraph`
                  : 'Select 2 or more flat PDF text lines on the same page to join into a paragraph'
              }
              className={`inline-flex items-center gap-1 h-[24px] px-2 rounded border text-[10.5px] font-semibold leading-none transition-colors whitespace-nowrap ${
                isBusy || !hasMultiTextSelection
                  ? 'bg-slate-50 border-slate-200 text-slate-400 cursor-not-allowed'
                  : 'bg-white border-slate-300 text-slate-700 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 cursor-pointer'
              }`}
            >
              <Pilcrow className="w-3 h-3 shrink-0" />
              <span>Join into Paragraph</span>
            </button>
          )}
        </div>
      </RibbonGroup>

      {/* Group 4: Auto Grow (matches Textbox Auto Grow group styling) */}
      <RibbonGroup label="Auto Grow">
        <div className="flex flex-col justify-center gap-1 h-[54px] px-0.5">
          <button
            type="button"
            disabled={isBusy}
            aria-pressed={autoGrowRight}
            title="Auto Grow Sides — Expands width based on horizontal text alignment while typing inline"
            onClick={() => onToggleAutoGrowRight?.()}
            className={`flex items-center gap-1.5 h-[24px] px-2 rounded border text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              autoGrowRight
                ? 'bg-blue-50 border-blue-500 text-blue-700 font-semibold shadow-2xs'
                : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50 hover:border-slate-400'
            }`}
          >
            <span
              className={`w-3.5 h-3.5 rounded-[3px] border flex items-center justify-center shrink-0 ${
                autoGrowRight
                  ? 'bg-blue-600 border-blue-600 text-white'
                  : 'bg-white border-slate-400'
              }`}
            >
              {autoGrowRight && <Check className="w-2.5 h-2.5 stroke-[3]" />}
            </span>
            <MoveHorizontal className="w-3.5 h-3.5 shrink-0" />
            <span>Auto Grow Sides</span>
          </button>

          <button
            type="button"
            data-flat-edit-auto-grow-height="true"
            disabled={isBusy}
            aria-pressed={autoGrowDown}
            title="Auto Grow Height — Expands height automatically to fit wrapped lines or Enter newlines"
            onClick={() => onToggleAutoGrowDown?.()}
            className={`flex items-center gap-1.5 h-[24px] px-2 rounded border text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              autoGrowDown
                ? 'bg-blue-50 border-blue-500 text-blue-700 font-semibold shadow-2xs'
                : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50 hover:border-slate-400'
            }`}
          >
            <span
              className={`w-3.5 h-3.5 rounded-[3px] border flex items-center justify-center shrink-0 ${
                autoGrowDown
                  ? 'bg-blue-600 border-blue-600 text-white'
                  : 'bg-white border-slate-400'
              }`}
            >
              {autoGrowDown && <Check className="w-2.5 h-2.5 stroke-[3]" />}
            </span>
            <ArrowUpDown className="w-3.5 h-3.5 shrink-0" />
            <span>Auto Grow Height</span>
          </button>
        </div>
      </RibbonGroup>

      {/* Group 5: Convert */}
      <RibbonGroup label="Convert" isLast={!showArrangeGroup}>
        <div className="flex flex-col justify-center gap-1 h-[54px] px-0.5">
          <button
            type="button"
            disabled={isBusy || isParagraphEditing || !hasTextSelection || selectionPageNumber === null}
            onClick={() => {
              if (selectionPageNumber !== null && selectedTextLines.length > 0) {
                void onConvertLinesToAnnotation?.(
                  'typewriter',
                  selectionPageNumber,
                  selectedTextLines
                );
              }
            }}
            title="Convert selected flat PDF text line(s) into a Typewriter annotation (1-step Ctrl+Z)"
            className={`inline-flex items-center gap-1.5 h-[24px] px-2 rounded border text-[10.5px] font-semibold leading-none transition-colors whitespace-nowrap ${
              isBusy || isParagraphEditing || !hasTextSelection || selectionPageNumber === null
                ? 'bg-slate-50 border-slate-200 text-slate-400 cursor-not-allowed'
                : 'bg-white border-slate-300 text-slate-700 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 cursor-pointer'
            }`}
          >
            <TextCursorInput className="w-3 h-3 shrink-0" />
            <span>To Typewriter</span>
          </button>
          <button
            type="button"
            disabled={isBusy || isParagraphEditing || !hasTextSelection || selectionPageNumber === null}
            onClick={() => {
              if (selectionPageNumber !== null && selectedTextLines.length > 0) {
                void onConvertLinesToAnnotation?.(
                  'textbox',
                  selectionPageNumber,
                  selectedTextLines
                );
              }
            }}
            title="Convert selected flat PDF text line(s) into a Rich Textbox annotation (1-step Ctrl+Z)"
            className={`inline-flex items-center gap-1.5 h-[24px] px-2 rounded border text-[10.5px] font-semibold leading-none transition-colors whitespace-nowrap ${
              isBusy || isParagraphEditing || !hasTextSelection || selectionPageNumber === null
                ? 'bg-slate-50 border-slate-200 text-slate-400 cursor-not-allowed'
                : 'bg-white border-slate-300 text-slate-700 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 cursor-pointer'
            }`}
          >
            <SquarePen className="w-3 h-3 shrink-0" />
            <span>To Textbox</span>
          </button>
        </div>
      </RibbonGroup>
        </>
      )}

      {/* Contextual Shape Group: Shape Style */}
      {showShapeGroup && (
        <RibbonGroup label="Shape Style" isLast={!showArrangeGroup}>
          <div className="flex flex-col justify-center gap-1 h-[54px] px-0.5">
            {/* Top Row: Stroke Color, Fill Color, Stroke Width (pt) */}
            <div className="flex items-center gap-1">
              {/* Stroke Color Picker */}
              <div ref={strokeColorTriggerRef} className="relative">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={(e) => {
                    setStrokeColorPos(computeFixedPos(e.currentTarget, 196));
                    setStrokeColorOpen((v) => !v);
                  }}
                  title={
                    isStrokeColorMixed
                      ? `Mixed stroke colors: ${formatMixedListTooltip(uniqueStrokeColorLabels)}`
                      : activeStrokeColorHex
                      ? `Stroke Color: ${activeStrokeColorHex}`
                      : 'Stroke Color: None'
                  }
                  className={`flex items-center gap-1 h-[24px] px-1.5 rounded border text-[10.5px] font-semibold transition-colors cursor-pointer ${
                    strokeColorOpen
                      ? 'bg-blue-50 border-blue-400 text-blue-700'
                      : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <PenTool className="w-3 h-3 text-slate-500 shrink-0" />
                  <span
                    className={`w-3.5 h-3.5 rounded-[2px] border border-slate-300 shrink-0 relative overflow-hidden ${
                      isStrokeColorMixed ? 'flat-mixed-swatch' : ''
                    }`}
                    style={
                      isStrokeColorMixed
                        ? undefined
                        : { backgroundColor: activeStrokeColorHex || '#FFFFFF' }
                    }
                  >
                    {!isStrokeColorMixed && !activeStrokeColorHex && (
                      <span className="absolute inset-0 bg-[linear-gradient(135deg,transparent_44%,#ef4444_45%,#ef4444_55%,transparent_56%)]" />
                    )}
                  </span>
                  <ChevronDown className="w-2.5 h-2.5 text-slate-400" />
                </button>

                <OverlayPortal id="ribbon-flat-edit-stroke-color-popover" open={strokeColorOpen}>
                  {({ zIndex, bringToFront }) => (
                    <div
                      ref={strokeColorMenuRef}
                      data-ribbon-popover="true"
                      onMouseDownCapture={onToolbarMouseDownCapture}
                      onPointerDownCapture={bringToFront}
                      style={{ top: strokeColorPos.top, left: strokeColorPos.left, zIndex }}
                      className="fixed w-48 bg-white border border-slate-200 rounded-md shadow-2xl p-3 space-y-2"
                    >
                      <span className="block text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                        Stroke Color
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setStrokeColorOpen(false);
                          void onApplyPathStyle?.({ strokeColorHex: 'none' });
                        }}
                        className={`w-full h-7 px-2 rounded border text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${
                          !isStrokeColorMixed && activeStrokeColorHex === null
                            ? 'bg-blue-50 border-blue-400 text-blue-700'
                            : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        No Stroke
                      </button>
                      <div className="grid grid-cols-4 gap-1.5">
                        {FLAT_SHAPE_QUICK_COLORS.map((hex) => (
                          <button
                            key={hex}
                            type="button"
                            onClick={() => {
                              setStrokeColorOpen(false);
                              void onApplyPathStyle?.({ strokeColorHex: hex });
                            }}
                            style={{ backgroundColor: hex }}
                            className={`w-6 h-6 rounded border cursor-pointer ${
                              !isStrokeColorMixed && activeStrokeColorHex === hex
                                ? 'ring-2 ring-blue-600 ring-offset-1'
                                : 'border-slate-300'
                            }`}
                          />
                        ))}
                      </div>
                      <input
                        type="color"
                        aria-label="Custom Shape Stroke Color"
                        value={
                          activeStrokeColorHex && /^#[0-9A-F]{6}$/i.test(activeStrokeColorHex)
                            ? activeStrokeColorHex
                            : '#000000'
                        }
                        onChange={(e) =>
                          void onApplyPathStyle?.({
                            strokeColorHex: e.target.value.toUpperCase(),
                          })
                        }
                        className="w-full h-6 rounded border border-slate-300 cursor-pointer p-0 bg-white"
                      />
                    </div>
                  )}
                </OverlayPortal>
              </div>

              {/* Fill Color Picker */}
              <div ref={fillColorTriggerRef} className="relative">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={(e) => {
                    setFillColorPos(computeFixedPos(e.currentTarget, 196));
                    setFillColorOpen((v) => !v);
                  }}
                  title={
                    isFillColorMixed
                      ? `Mixed fill colors: ${formatMixedListTooltip(uniqueFillColorLabels)}`
                      : activeFillColorHex
                      ? `Fill Color: ${activeFillColorHex}`
                      : 'Fill Color: None'
                  }
                  className={`flex items-center gap-1 h-[24px] px-1.5 rounded border text-[10.5px] font-semibold transition-colors cursor-pointer ${
                    fillColorOpen
                      ? 'bg-blue-50 border-blue-400 text-blue-700'
                      : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <PaintBucket className="w-3 h-3 text-slate-500 shrink-0" />
                  <span
                    className={`w-3.5 h-3.5 rounded-[2px] border border-slate-300 shrink-0 relative overflow-hidden ${
                      isFillColorMixed ? 'flat-mixed-swatch' : ''
                    }`}
                    style={
                      isFillColorMixed
                        ? undefined
                        : { backgroundColor: activeFillColorHex || '#FFFFFF' }
                    }
                  >
                    {!isFillColorMixed && !activeFillColorHex && (
                      <span className="absolute inset-0 bg-[linear-gradient(135deg,transparent_44%,#ef4444_45%,#ef4444_55%,transparent_56%)]" />
                    )}
                  </span>
                  <ChevronDown className="w-2.5 h-2.5 text-slate-400" />
                </button>

                <OverlayPortal id="ribbon-flat-edit-fill-color-popover" open={fillColorOpen}>
                  {({ zIndex, bringToFront }) => (
                    <div
                      ref={fillColorMenuRef}
                      data-ribbon-popover="true"
                      onMouseDownCapture={onToolbarMouseDownCapture}
                      onPointerDownCapture={bringToFront}
                      style={{ top: fillColorPos.top, left: fillColorPos.left, zIndex }}
                      className="fixed w-48 bg-white border border-slate-200 rounded-md shadow-2xl p-3 space-y-2"
                    >
                      <span className="block text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                        Fill Color
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setFillColorOpen(false);
                          void onApplyPathStyle?.({ fillColorHex: 'none' });
                        }}
                        className={`w-full h-7 px-2 rounded border text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${
                          !isFillColorMixed && activeFillColorHex === null
                            ? 'bg-blue-50 border-blue-400 text-blue-700'
                            : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        No Fill
                      </button>
                      <div className="grid grid-cols-4 gap-1.5">
                        {FLAT_SHAPE_QUICK_COLORS.map((hex) => (
                          <button
                            key={hex}
                            type="button"
                            onClick={() => {
                              setFillColorOpen(false);
                              void onApplyPathStyle?.({ fillColorHex: hex });
                            }}
                            style={{ backgroundColor: hex }}
                            className={`w-6 h-6 rounded border cursor-pointer ${
                              !isFillColorMixed && activeFillColorHex === hex
                                ? 'ring-2 ring-blue-600 ring-offset-1'
                                : 'border-slate-300'
                            }`}
                          />
                        ))}
                      </div>
                      <input
                        type="color"
                        aria-label="Custom Shape Fill Color"
                        value={
                          activeFillColorHex && /^#[0-9A-F]{6}$/i.test(activeFillColorHex)
                            ? activeFillColorHex
                            : '#3B82F6'
                        }
                        onChange={(e) =>
                          void onApplyPathStyle?.({
                            fillColorHex: e.target.value.toUpperCase(),
                          })
                        }
                        className="w-full h-6 rounded border border-slate-300 cursor-pointer p-0 bg-white"
                      />
                    </div>
                  )}
                </OverlayPortal>
              </div>

              {/* Stroke Width (pt) Combobox */}
              <div ref={strokeWidthTriggerRef} className="relative">
                <div
                  title={
                    isStrokePropsNotApplicable
                      ? 'Stroke Width — Not applicable (no selected shape has a stroke)'
                      : isStrokeWidthMixed
                      ? `Mixed stroke widths: ${formatMixedListTooltip(
                          uniqueStrokeWidths.map(String)
                        )} pt`
                      : 'Stroke Width (pt)'
                  }
                  className={`flex items-center h-[24px] w-[68px] rounded border overflow-hidden ${
                    isStrokePropsNotApplicable
                      ? 'ribbon-na-control bg-slate-100 border-slate-200 text-slate-400 opacity-50 cursor-not-allowed'
                      : strokeWidthOpen
                      ? 'bg-white border-blue-400 text-slate-800'
                      : 'bg-white border-slate-300 text-slate-800 hover:border-slate-400'
                  }`}
                >
                  <input
                    type="text"
                    disabled={isBusy || isStrokePropsNotApplicable}
                    value={isStrokePropsNotApplicable ? '' : strokeWidthDraft}
                    placeholder="—"
                    onFocus={() => {
                      strokeWidthDirtyRef.current = false;
                      strokeWidthCancelBlurRef.current = false;
                    }}
                    onChange={(e) => {
                      strokeWidthDirtyRef.current = true;
                      setStrokeWidthDraft(e.target.value);
                    }}
                    onBlur={commitStrokeWidthDraft}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        commitStrokeWidthDraft();
                        strokeWidthCancelBlurRef.current = true;
                        setStrokeWidthOpen(false);
                        e.currentTarget.blur();
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        strokeWidthCancelBlurRef.current = true;
                        strokeWidthDirtyRef.current = false;
                        setStrokeWidthDraft(
                          isStrokePropsNotApplicable ||
                            isStrokeWidthMixed ||
                            uniformStrokeWidthPt === null
                            ? ''
                            : String(uniformStrokeWidthPt)
                        );
                        setStrokeWidthOpen(false);
                        e.currentTarget.blur();
                      }
                    }}
                    className="ribbon-seamless-input w-full h-full px-1.5 text-[11px] font-mono tabular-nums bg-transparent placeholder:text-slate-400 focus:outline-none disabled:cursor-not-allowed"
                  />
                  <span className="text-[9.5px] text-slate-400 pr-0.5 select-none">pt</span>
                  <button
                    type="button"
                    disabled={isBusy || isStrokePropsNotApplicable}
                    onClick={(e) => {
                      setStrokeWidthPos(
                        computeFixedPos(e.currentTarget.parentElement ?? e.currentTarget, 84)
                      );
                      setStrokeWidthOpen((v) => !v);
                    }}
                    aria-label="Stroke width presets"
                    className="h-full px-1 border-l border-slate-200 text-slate-400 hover:text-slate-700 hover:bg-slate-50 cursor-pointer disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-slate-400"
                  >
                    <ChevronDown className="w-3 h-3" />
                  </button>
                </div>

                <OverlayPortal
                  id="ribbon-flat-edit-stroke-width-menu"
                  open={strokeWidthOpen && !isStrokePropsNotApplicable}
                >
                  {({ zIndex, bringToFront }) => (
                    <div
                      ref={strokeWidthMenuRef}
                      data-ribbon-popover="true"
                      onMouseDownCapture={onToolbarMouseDownCapture}
                      onPointerDownCapture={bringToFront}
                      style={{ top: strokeWidthPos.top, left: strokeWidthPos.left, zIndex }}
                      className="fixed w-24 bg-white border border-slate-200 rounded-md shadow-xl py-1"
                    >
                      {FLAT_SHAPE_STROKE_WIDTH_PRESETS.map((pt) => (
                        <button
                          key={pt}
                          type="button"
                          onClick={() => {
                            setStrokeWidthDraft(String(pt));
                            setStrokeWidthOpen(false);
                            void onApplyPathStyle?.({ strokeWidthPt: pt });
                          }}
                          className={`w-full px-2.5 py-1 text-left text-xs font-mono tabular-nums hover:bg-blue-50 hover:text-blue-700 cursor-pointer ${
                            !isStrokeWidthMixed &&
                            uniformStrokeWidthPt !== null &&
                            Math.abs(uniformStrokeWidthPt - pt) < 0.15
                              ? 'bg-blue-50 text-blue-700 font-semibold'
                              : 'text-slate-700'
                          }`}
                        >
                          {pt} pt
                        </button>
                      ))}
                    </div>
                  )}
                </OverlayPortal>
              </div>
            </div>

            {/* Bottom Row: Line Style segmented toggle + Opacity (%) */}
            <div className="flex items-center gap-1.5">
              <div
                title={
                  isStrokePropsNotApplicable
                    ? 'Line Style — Not applicable (no selected shape has a stroke)'
                    : isLineStyleMixed
                    ? `Mixed line styles: ${formatMixedListTooltip(
                        representedLineStyles.map((s) => FLAT_LINE_STYLE_LABELS[s])
                      )}`
                    : 'Line Style'
                }
                className={`inline-flex h-[24px] rounded border p-0.5 shrink-0 ${
                  isStrokePropsNotApplicable
                    ? 'ribbon-na-control border-slate-200 bg-slate-100 opacity-50 cursor-not-allowed'
                    : 'border-slate-300 bg-slate-100'
                }`}
              >
                {(
                  [
                    { id: 'solid' as const, label: 'Solid' },
                    { id: 'dashed' as const, label: 'Dashed' },
                    { id: 'dotted' as const, label: 'Dotted' },
                  ] as const
                ).map((st) => {
                  const isStyleActive =
                    !isStrokePropsNotApplicable && !isLineStyleMixed && activeLineStyle === st.id;
                  const isStyleMixedBtn =
                    !isStrokePropsNotApplicable &&
                    isLineStyleMixed &&
                    representedLineStyles.includes(st.id);
                  return (
                    <button
                      key={st.id}
                      type="button"
                      disabled={isBusy || isStrokePropsNotApplicable}
                      aria-pressed={isStyleMixedBtn ? 'mixed' : isStyleActive}
                      title={
                        isStrokePropsNotApplicable
                          ? 'Line Style — Not applicable (no selected shape has a stroke)'
                          : isLineStyleMixed
                          ? `Mixed line styles: ${formatMixedListTooltip(
                              representedLineStyles.map((s) => FLAT_LINE_STYLE_LABELS[s])
                            )}`
                          : `Line Style: ${st.label}`
                      }
                      onClick={() => void onApplyPathStyle?.({ lineStyle: st.id })}
                      className={`relative overflow-hidden h-full rounded-[3px] text-[10px] font-semibold leading-none transition-colors ${
                        isStrokePropsNotApplicable || isBusy
                          ? 'text-slate-400 cursor-not-allowed'
                          : isStyleActive
                          ? 'bg-blue-600 text-white shadow-2xs cursor-pointer'
                          : isStyleMixedBtn
                          ? 'ribbon-mixed-toggle border cursor-pointer'
                          : 'text-slate-600 hover:text-slate-900 cursor-pointer'
                      }`}
                    >
                      <MixedDiagonalToggleContent
                        mixed={Boolean(
                          !(isStrokePropsNotApplicable || isBusy) &&
                            !isStyleActive &&
                            isStyleMixedBtn
                        )}
                        className="flex items-center justify-center px-1.5"
                      >
                        {st.label}
                      </MixedDiagonalToggleContent>
                    </button>
                  );
                })}
              </div>

              <div
                title={
                  isShapeOpacityMixed
                    ? `Mixed opacities: ${formatMixedListTooltip(
                        uniqueShapeOpacities.map(String)
                      )}%`
                    : 'Shape Opacity (%)'
                }
                className="flex items-center h-[24px] rounded border border-slate-300 bg-white px-1.5 gap-1 text-slate-700"
              >
                <span className="text-[9.5px] font-semibold uppercase tracking-tight text-slate-500 select-none">
                  Op
                </span>
                <input
                  type="number"
                  disabled={isBusy}
                  min={0}
                  max={100}
                  step={5}
                  value={shapeOpacityDraft}
                  placeholder="—"
                  onFocus={() => {
                    shapeOpacityDirtyRef.current = false;
                    shapeOpacityCancelBlurRef.current = false;
                  }}
                  onChange={(e) => {
                    shapeOpacityDirtyRef.current = true;
                    setShapeOpacityDraft(e.target.value);
                  }}
                  onBlur={commitShapeOpacityDraft}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitShapeOpacityDraft();
                      shapeOpacityCancelBlurRef.current = true;
                      e.currentTarget.blur();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      shapeOpacityCancelBlurRef.current = true;
                      shapeOpacityDirtyRef.current = false;
                      setShapeOpacityDraft(
                        isShapeOpacityMixed || uniformShapeOpacityPct === null
                          ? ''
                          : String(uniformShapeOpacityPct)
                      );
                      e.currentTarget.blur();
                    }
                  }}
                  className="ribbon-seamless-input w-10 h-full text-[11px] font-mono tabular-nums bg-transparent placeholder:text-slate-400 focus:outline-none"
                />
                <span className="text-[9.5px] text-slate-400 select-none">%</span>
              </div>
            </div>
          </div>
        </RibbonGroup>
      )}

      {/* Contextual Image Group */}
      {showImageGroup && (
        <RibbonGroup label="Image" isLast={!showArrangeGroup}>
          <div className="flex flex-col justify-center gap-1 h-[54px] px-0.5">
            {/* Top Row: Rotate 90 CCW, Rotate 90 CW, Flip H, Flip V */}
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void onTransformSelectedImages?.('rotate-ccw')}
                title="Rotate selected image(s) 90° counter-clockwise"
                className="inline-flex items-center gap-1 h-[24px] px-1.5 rounded border border-slate-300 bg-white text-slate-700 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 text-[10px] font-semibold leading-none transition-colors cursor-pointer disabled:opacity-50"
              >
                <RotateCcw className="w-3 h-3 shrink-0" />
                <span>90° CCW</span>
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void onTransformSelectedImages?.('rotate-cw')}
                title="Rotate selected image(s) 90° clockwise"
                className="inline-flex items-center gap-1 h-[24px] px-1.5 rounded border border-slate-300 bg-white text-slate-700 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 text-[10px] font-semibold leading-none transition-colors cursor-pointer disabled:opacity-50"
              >
                <RotateCw className="w-3 h-3 shrink-0" />
                <span>90° CW</span>
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void onTransformSelectedImages?.('flip-h')}
                title="Flip selected image(s) horizontally"
                className="inline-flex items-center gap-1 h-[24px] px-1.5 rounded border border-slate-300 bg-white text-slate-700 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 text-[10px] font-semibold leading-none transition-colors cursor-pointer disabled:opacity-50"
              >
                <FlipHorizontal2 className="w-3 h-3 shrink-0" />
                <span>Flip H</span>
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void onTransformSelectedImages?.('flip-v')}
                title="Flip selected image(s) vertically"
                className="inline-flex items-center gap-1 h-[24px] px-1.5 rounded border border-slate-300 bg-white text-slate-700 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 text-[10px] font-semibold leading-none transition-colors cursor-pointer disabled:opacity-50"
              >
                <FlipVertical2 className="w-3 h-3 shrink-0" />
                <span>Flip V</span>
              </button>
            </div>

            {/* Bottom Row: Replace Image... */}
            <button
              type="button"
              disabled={isBusy || selectedImages.length !== 1}
              onClick={() => void onReplaceSelectedImage?.()}
              title={
                selectedImages.length === 1
                  ? 'Replace the selected PDF image with a new PNG, JPG, WebP, or BMP file'
                  : 'Select exactly 1 image to replace'
              }
              className={`inline-flex items-center justify-center gap-1.5 h-[24px] px-2.5 rounded border text-[10.5px] font-semibold leading-none transition-colors whitespace-nowrap ${
                isBusy || selectedImages.length !== 1
                  ? 'bg-slate-50 border-slate-200 text-slate-400 cursor-not-allowed'
                  : 'bg-white border-slate-300 text-slate-700 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 cursor-pointer'
              }`}
            >
              <ImagePlus className="w-3 h-3 shrink-0 text-blue-600" />
              <span>Replace Image...</span>
            </button>
          </div>
        </RibbonGroup>
      )}

      {/* Contextual Arrange Group (shown whenever any top-level flat object is selected) */}
      {showArrangeGroup && (
        <RibbonGroup label="Arrange" isLast>
          <div className="grid grid-cols-2 gap-1 h-[54px] items-center px-0.5">
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void onReorderSelectedObjects?.('front')}
              title="Bring selected flat object(s) to front"
              className="inline-flex items-center gap-1 h-[24px] px-2 rounded border border-slate-300 bg-white text-slate-700 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 text-[10px] font-semibold leading-none transition-colors cursor-pointer disabled:opacity-50"
            >
              <ArrowUpToLine className="w-3 h-3 shrink-0" />
              <span>Front</span>
            </button>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void onReorderSelectedObjects?.('forward')}
              title="Bring selected flat object(s) forward one layer"
              className="inline-flex items-center gap-1 h-[24px] px-2 rounded border border-slate-300 bg-white text-slate-700 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 text-[10px] font-semibold leading-none transition-colors cursor-pointer disabled:opacity-50"
            >
              <ArrowUp className="w-3 h-3 shrink-0" />
              <span>Forward</span>
            </button>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void onReorderSelectedObjects?.('back')}
              title="Send selected flat object(s) to back"
              className="inline-flex items-center gap-1 h-[24px] px-2 rounded border border-slate-300 bg-white text-slate-700 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 text-[10px] font-semibold leading-none transition-colors cursor-pointer disabled:opacity-50"
            >
              <ArrowDownToLine className="w-3 h-3 shrink-0" />
              <span>Back</span>
            </button>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void onReorderSelectedObjects?.('backward')}
              title="Send selected flat object(s) backward one layer"
              className="inline-flex items-center gap-1 h-[24px] px-2 rounded border border-slate-300 bg-white text-slate-700 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 text-[10px] font-semibold leading-none transition-colors cursor-pointer disabled:opacity-50"
            >
              <ArrowDown className="w-3 h-3 shrink-0" />
              <span>Backward</span>
            </button>
          </div>
        </RibbonGroup>
      )}
    </>
  );
};

export const RibbonToolbar: React.FC<RibbonToolbarProps> = ({
  activeTab,
  onTabChange,
  activeTool,
  lockedTool,
  onSelectTool,
  onLockTool,
  zoomMode,
  onZoomAction,
  onSetZoomScale,
  onRotateCurrent,
  onOpenRotateModal,
  canRevertAutoRotate = false,
  onRevertAutoRotate,
  onOpenInsertModal,
  onOpenDeleteModal,
  onOpenExtractModal,
  onOpenFixScanModal,
  ocrRunning = false,
  deskewRunning = false,
  onToggleSearchBar,
  searchBarOpen,
  onRunFormRecognition,
  onOpenSignaturesModal,
  onOpenStampsModal,
  onOpenClipboardPopover,
  clipboard,
  annotationCount,
  selectedAnnotations,
  activeStyle,
  onUpdateStyle,
  onUpdateFieldName,
  onChangeTextCase,
  onToggleTextList,
  onAdjustTextIndent,
  presets,
  activePresetId,
  onSelectPreset,
  onUpdateActivePreset,
  onOpenPresetModal,
  onAlignSelected,
  treatAlignAsIndividuals,
  onToggleTreatAsIndividuals,
  distanceScale,
  onDistanceScaleChange,
  measureSettings,
  onMeasureSettingsChange,
  onDuplicateSelected,
  onDeleteSelected,
  onReorderSelected,
  currentPage,
  numPages,
  onJumpToPage,
  scale,
  minScale = 0.5,
  onZoomStep,
  inspectZoomSettings = DEFAULT_INSPECT_ZOOM_SETTINGS,
  onUpdateInspectZoomSettings,
  inspectScale = 2,
  onInspectZoom,
  nudgeStepPt,
  onNudgeStepChange,
  globalSnapEnabled,
  onToggleGlobalSnap,
  toolSnapSettings,
  onUpdateToolSnap,
  ctrlPressed,
  shiftPressed,
  lastCreationTool,
  onOpenSnapSettings,
  onOpenCommandPalette,
  isBusy,
  toolCapLinkSettings,
  onUpdateToolCapLinkSettings,
  symbolAlignments,
  onUpdateCapAlignmentForCap,
  toolLineCapLists,
  onOpenCapListModal,
  savedTextCount,
  savedTextWidgetOpen,
  onToggleSavedTextWidget,
  stamps,
  activeSignature,
  onSelectSignature,
  activeStamp,
  onSelectStamp,
  onToggleStampLock,
  lockStampsByDefault = false,
  checkmarkStampId = null,
  resolvedCheckmarkStamp = null,
  onSelectCheckmarkStampId,
  openSignatureDropdownNonce = 0,
  openStampDropdownNonce = 0,
  onOpenAdjustSnapModal,
  onOpenBorderlessOversizeModal,
  insertionMode = false,
  onOpenInsertionModeModal,
  richTextRangeStyle = null,
  richTextMixedKeys = [],
  richTextResolvedRunStyles = null,
  onRestoreRichTextFocus,
  pagesPanelOpen = false,
  onTogglePagesPanel,
  pageQueueModeActive = false,
  pageQueueCount = 0,
  onTogglePageQueueMode,
  quickTagSettings = DEFAULT_QUICK_TAG_SETTINGS,
  onUpdateQuickTagSettings,
  onResetQuickTagSettings,
  onCreateQuickTag,
  showTagInput = true,
  isBlueprintMode = false,
  isFormMode = false,
  onEnterFormMode,
  onExitFormMode,
  onSaveFormForOthers,
  onExitAndFlattenForm,
  onSetFormDefaults,
  onClearFormFields,
  tempFormFieldColor = '#3B82F6',
  onChangeTempFormFieldColor,
  formModeOtherMarkupsMode = 'locked',
  onChangeFormModeOtherMarkupsMode,
  formModeEditTrigger = 'double-click',
  onChangeFormModeEditTrigger,
  activeRadioGroupName = 'RadioGroup_1',
  onStartNewRadioGroup,
  onFutureButtonClick,
  onOpenEmailModal,
  viewHistory = [],
  viewHistoryIndex = -1,
  onPreviousView,
  onNextView,
  onJumpToViewHistoryIndex,
  columnSelectMode = 'none',
  onSelectColumnMode,
  hasActiveColumnSelection = false,
  textSelectIncludeTextAnnots = false,
  onToggleTextSelectIncludeTextAnnots,
  showNearTextAltHint = true,
  onToggleShowNearTextAltHint,
  textSelectCopyFormat = 'plain',
  onChangeTextSelectCopyFormat,
  printMarginSettings = DEFAULT_DOCUMENT_PRINT_MARGIN_SETTINGS,
  onChangePrintMarginSettings,
  usePrintMarginsAsDefault = true,
  onToggleUsePrintMarginsAsDefault,
  activePrinterMarginInfo,
  onOpenPrintMarginSettings,
  allAnnotations = [],
  focusedFillFormField = null,
  onUpdateFormFieldAnnotation,
  onApplyFillFormFieldStyle,
  onOpenFormFieldPropertiesModal,
  onRequestApplyFormTextFormattingToAll,
  toolFormFieldDefaults = {},
  onUpdateToolFormFieldDefault,
  currentPageTabOrderMode = 'R',
  onChangeCurrentPageTabOrderMode,
  onApplyTabOrderModeToAllPages,
  onApplyTabOrderToPages,
  tabOrderToolActive = false,
  onToggleTabOrderTool,
  showTabNumbers = false,
  showTabNumbersAlways = false,
  onToggleShowTabNumbers,
  onSetShowTabNumbersAlways,
  onClearCurrentPageTabOrder,
  calculationOrder,
  onChangeCalculationOrder,
  hasFormFields = false,
  isFixFormApplied = false,
  onOpenFixFormModal,
  isReadOnly = false,
  onHideRibbon,
  canEnterReadingMode = false,
  onEnterReadingMode,
  mainRibbonLayoutPrefs = DEFAULT_FALLBACK_RIBBON_PREFS,
  onOpenCustomizeRibbon,
  flatEditScope = 'flat-only',
  onChangeFlatEditScope,
  flatEditFilters = { text: true, images: true, shapes: true },
  onChangeFlatEditFilters,
  flatEditSelectedObjects = [],
  flatEditSelectionPageNumber = null,
  flatEditSelectionPageHeightPt = null,
  flatEditCurrentPageWarning = null,
  onOpenFlatEditPageWarning,
  flatEditSystemFonts = [],
  onEnsureFlatEditSystemFonts,
  onLoadFlatEditFontFile,
  onApplyFlatTextStyle,
  onOpenFlatJoinParagraphModal,
  flatEditInlineEditing = false,
  flatEditInlineAlign = null,
  flatEditPersistedBoxAlign = null,
  flatEditCanUngroupParagraph = false,
  onUngroupFlatParagraph,
  flatEditParagraphSession = null,
  onUpdateFlatParagraphLineHeight,
  onCommitFlatParagraph,
  flatEditAutoGrowRight = false,
  flatEditAutoGrowDown = true,
  onToggleFlatEditAutoGrowRight,
  onToggleFlatEditAutoGrowDown,
  onConvertFlatLinesToAnnotation,
  onApplyFlatPathStyle,
  onTransformSelectedFlatImages,
  onReplaceSelectedFlatImage,
  onReorderSelectedFlatObjects,
}) => {
  const [nudgeOpen, setNudgeOpen] = useState(false);
  const [nudgePos, setNudgePos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [nudgeStepDraft, setNudgeStepDraft] = useState<string>(() => String(nudgeStepPt));
  const [nudgeInputFocused, setNudgeInputFocused] = useState(false);
  const nudgeSelectOnMouseUpRef = useRef(false);
  const [presetContextMenu, setPresetContextMenu] = useState<{
    presetId: string;
    presetName: string;
    x: number;
    y: number;
  } | null>(null);
  const presetContextMenuRef = useRef<HTMLDivElement | null>(null);
  const [homeContextMenu, setHomeContextMenu] = useState<{ x: number; y: number } | null>(null);
  const homeContextMenuRef = useRef<HTMLDivElement | null>(null);

  const activeHomeMode: MainRibbonMode = isBlueprintMode ? 'blueprint' : 'default';
  const activeHomeEntries = useMemo(
    () => resolveMainRibbonEntries(mainRibbonLayoutPrefs, activeHomeMode, { showTagInput }),
    [mainRibbonLayoutPrefs, activeHomeMode, showTagInput]
  );
  const usedHomeItemIds = useMemo(
    () => getUsedMainRibbonItemIds(activeHomeEntries),
    [activeHomeEntries]
  );
  const effectiveCheckmarkStamp = resolvedCheckmarkStamp ?? BUILTIN_SIMPLE_CHECKMARK_STAMP;
  const isCheckmarkOnActiveRibbon = useMemo(
    () =>
      activeHomeEntries.some(
        (entry) =>
          entry.type === 'item' && (entry.id === 'checkmark' || entry.subItemId === 'checkmark')
      ),
    [activeHomeEntries]
  );
  const hasQuickTagInHome = usedHomeItemIds.has('quick-tag');
  const hasPagesPanelInHome = usedHomeItemIds.has('pages-panel');
  const hasPageQueueInHome = usedHomeItemIds.has('page-queue');

  useEffect(() => {
    if (!presetContextMenu) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (presetContextMenuRef.current?.contains(e.target as Node)) return;
      setPresetContextMenu(null);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setPresetContextMenu(null);
      }
    };
    const dismiss = () => setPresetContextMenu(null);
    window.addEventListener('mousedown', handleMouseDown, true);
    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('scroll', dismiss, true);
    window.addEventListener('blur', dismiss);
    return () => {
      window.removeEventListener('mousedown', handleMouseDown, true);
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('blur', dismiss);
    };
  }, [Boolean(presetContextMenu)]);

  useEffect(() => {
    if (!homeContextMenu) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (homeContextMenuRef.current?.contains(e.target as Node)) return;
      setHomeContextMenu(null);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setHomeContextMenu(null);
      }
    };
    const dismiss = () => setHomeContextMenu(null);
    window.addEventListener('mousedown', handleMouseDown, true);
    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('scroll', dismiss, true);
    window.addEventListener('blur', dismiss);
    return () => {
      window.removeEventListener('mousedown', handleMouseDown, true);
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('blur', dismiss);
    };
  }, [Boolean(homeContextMenu)]);

  const parseNudgeStepInput = useCallback((raw: string): number | null => {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    let val: number;
    if (trimmed.includes('/')) {
      const parts = trimmed.split('/');
      if (parts.length !== 2) return null;
      const num = parseFloat(parts[0].trim());
      const den = parseFloat(parts[1].trim());
      if (!Number.isFinite(num) || !Number.isFinite(den) || den <= 0) return null;
      val = num / den;
    } else {
      val = parseFloat(trimmed);
    }
    if (!Number.isFinite(val) || val <= 0 || val > 200) return null;
    return Math.round(val * 10000) / 10000;
  }, []);

  useEffect(() => {
    if (!nudgeOpen) {
      setNudgeInputFocused(false);
      nudgeSelectOnMouseUpRef.current = false;
    }
  }, [nudgeOpen]);

  useEffect(() => {
    if (!nudgeInputFocused) {
      setNudgeStepDraft(String(nudgeStepPt));
    }
  }, [nudgeStepPt, nudgeOpen, nudgeInputFocused]);
  const [prevViewMenuOpen, setPrevViewMenuOpen] = useState(false);
  const [prevViewMenuPos, setPrevViewMenuPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [nextViewMenuOpen, setNextViewMenuOpen] = useState(false);
  const [nextViewMenuPos, setNextViewMenuPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [zoomMenuOpen, setZoomMenuOpen] = useState(false);
  const [zoomMenuPos, setZoomMenuPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [rotateMenuOpen, setRotateMenuOpen] = useState(false);
  const [rotateMenuPos, setRotateMenuPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });

  // Format & Align Dropdowns
  const [snapDropOpen, setSnapDropOpen] = useState(false);
  const [snapDropPos, setSnapDropPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [fontDropOpen, setFontDropOpen] = useState(false);
  const [fontDropPos, setFontDropPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [annotFontSearch, setAnnotFontSearch] = useState('');
  const [loadingAnnotFonts, setLoadingAnnotFonts] = useState(false);
  const [loadingAnnotFontFile, setLoadingAnnotFontFile] = useState(false);
  const [moreTextOpen, setMoreTextOpen] = useState(false);
  const [moreTextPos, setMoreTextPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [textColorOpen, setTextColorOpen] = useState(false);
  const [textColorPos, setTextColorPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [fieldColorOpen, setFieldColorOpen] = useState(false);
  const [fieldColorPos, setFieldColorPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [formBorderOpen, setFormBorderOpen] = useState(false);
  const [formBorderPos, setFormBorderPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [formChoicesOpen, setFormChoicesOpen] = useState(false);
  const [formChoicesPos, setFormChoicesPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [formFlagsOpen, setFormFlagsOpen] = useState(false);
  const [formFlagsPos, setFormFlagsPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [formFormatOpen, setFormFormatOpen] = useState(false);
  const [formFormatPos, setFormFormatPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [formCalcOpen, setFormCalcOpen] = useState(false);
  const [formCalcPos, setFormCalcPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [formButtonOpen, setFormButtonOpen] = useState(false);
  const [formButtonPos, setFormButtonPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [newChoiceLabelDraft, setNewChoiceLabelDraft] = useState('');
  const [newChoiceExportDraft, setNewChoiceExportDraft] = useState('');
  const [spacingOpen, setSpacingOpen] = useState(false);
  const [spacingPos, setSpacingPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [caseOpen, setCaseOpen] = useState(false);
  const [casePos, setCasePos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [lineWidthOpen, setLineWidthOpen] = useState(false);
  const [lineWidthPos, setLineWidthPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [lineWidthDraft, setLineWidthDraft] = useState<string>('2');
  const [lineWidthFocused, setLineWidthFocused] = useState(false);
  const [lineStyleOpen, setLineStyleOpen] = useState(false);
  const [lineStylePos, setLineStylePos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [twPadOpen, setTwPadOpen] = useState(false);
  const [twPadPos, setTwPadPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [twPadDraft, setTwPadDraft] = useState<string>('2');
  const [twPadFocused, setTwPadFocused] = useState(false);
  const [fontSizeOpen, setFontSizeOpen] = useState(false);
  const [fontSizePos, setFontSizePos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [fontSizeDraft, setFontSizeDraft] = useState<string>('12');
  const [fontSizeFocused, setFontSizeFocused] = useState(false);
  const [lineSpacingDraft, setLineSpacingDraft] = useState<string>('1');
  const [lineSpacingFocused, setLineSpacingFocused] = useState(false);
  const [charScaleDraft, setCharScaleDraft] = useState<string>('100');
  const [charScaleFocused, setCharScaleFocused] = useState(false);
  const charScaleCancelBlurRef = useRef(false);
  const [letterSpacingDraft, setLetterSpacingDraft] = useState<string>('0');
  const [letterSpacingFocused, setLetterSpacingFocused] = useState(false);
  const letterSpacingCancelBlurRef = useRef(false);
  const [wordSpacingDraft, setWordSpacingDraft] = useState<string>('0');
  const [wordSpacingFocused, setWordSpacingFocused] = useState(false);
  const wordSpacingCancelBlurRef = useRef(false);
  const [spaceBeforeDraft, setSpaceBeforeDraft] = useState<string>('0');
  const [spaceBeforeFocused, setSpaceBeforeFocused] = useState(false);
  const spaceBeforeCancelBlurRef = useRef(false);
  const [spaceAfterDraft, setSpaceAfterDraft] = useState<string>('0');
  const [spaceAfterFocused, setSpaceAfterFocused] = useState(false);
  const spaceAfterCancelBlurRef = useRef(false);
  const [formBorderWidthDraft, setFormBorderWidthDraft] = useState<string>('1');
  const [formBorderWidthFocused, setFormBorderWidthFocused] = useState(false);
  const formBorderWidthDirtyRef = useRef(false);
  const [formMaxLenDraft, setFormMaxLenDraft] = useState<string>('');
  const [formMaxLenFocused, setFormMaxLenFocused] = useState(false);
  const formMaxLenDirtyRef = useRef(false);
  const [formBtnCaptionDraft, setFormBtnCaptionDraft] = useState<string>('');
  const [formBtnCaptionFocused, setFormBtnCaptionFocused] = useState(false);
  const formBtnCaptionDirtyRef = useRef(false);
  const [formBtnUrlDraft, setFormBtnUrlDraft] = useState<string>('');
  const [formBtnUrlFocused, setFormBtnUrlFocused] = useState(false);
  const formBtnUrlDirtyRef = useRef(false);
  const [formBtnPageDraft, setFormBtnPageDraft] = useState<string>('1');
  const [formBtnPageFocused, setFormBtnPageFocused] = useState(false);
  const formBtnPageDirtyRef = useRef(false);
  const [measureFontOpen, setMeasureFontOpen] = useState(false);
  const [measureFontPos, setMeasureFontPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [measureFontDraft, setMeasureFontDraft] = useState<string>('12');
  const [measureFontFocused, setMeasureFontFocused] = useState(false);
  const [measureAdvFontOpen, setMeasureAdvFontOpen] = useState(false);
  const [measureAdvFontPos, setMeasureAdvFontPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [measureAdvFontDraft, setMeasureAdvFontDraft] = useState<string>('12');
  const [measureAdvFontFocused, setMeasureAdvFontFocused] = useState(false);
  const [measurePaperValDraft, setMeasurePaperValDraft] = useState<string>('1');
  const [measurePaperValFocused, setMeasurePaperValFocused] = useState(false);
  const measurePaperValDirtyRef = useRef(false);
  const measurePaperValCancelBlurRef = useRef(false);
  const [measureRealValDraft, setMeasureRealValDraft] = useState<string>('1');
  const [measureRealValFocused, setMeasureRealValFocused] = useState(false);
  const measureRealValDirtyRef = useRef(false);
  const measureRealValCancelBlurRef = useRef(false);
  const [startCapOpen, setStartCapOpen] = useState(false);
  const [startCapPos, setStartCapPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [endCapOpen, setEndCapOpen] = useState(false);
  const [endCapPos, setEndCapPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [moreAlignOpen, setMoreAlignOpen] = useState(false);
  const [moreAlignPos, setMoreAlignPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [measureAdvOpen, setMeasureAdvOpen] = useState(false);
  const [measureAdvPos, setMeasureAdvPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [capAdvOpen, setCapAdvOpen] = useState(false);
  const [capAdvPos, setCapAdvPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [autoGrowMarginOpen, setAutoGrowMarginOpen] = useState(false);
  const [autoGrowMarginPos, setAutoGrowMarginPos] = useState<{ top: number; left: number }>({
    top: 0,
    left: 0,
  });
  const [sigDropOpen, setSigDropOpen] = useState(false);
  const [sigDropPos, setSigDropPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [stampDropOpen, setStampDropOpen] = useState(false);
  const [stampDropPos, setStampDropPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [checkmarkPickerOpen, setCheckmarkPickerOpen] = useState(false);
  const [checkmarkPickerPos, setCheckmarkPickerPos] = useState<{ top: number; left: number }>({
    top: 0,
    left: 0,
  });
  const checkmarkPickerWrapRef = useRef<HTMLDivElement | null>(null);
  const checkmarkPickerMenuRef = useRef<HTMLDivElement | null>(null);
  const [quickTagText, setQuickTagText] = useState('');
  const [quickTagOpen, setQuickTagOpen] = useState(false);
  const [quickTagPos, setQuickTagPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [quickTagMarginDraft, setQuickTagMarginDraft] = useState<string>(() =>
    quickTagSettings.unit === 'in'
      ? Number((quickTagSettings.topMarginPt / 72).toFixed(3)).toString()
      : Number(quickTagSettings.topMarginPt.toFixed(1)).toString()
  );
  const [quickTagFontDraft, setQuickTagFontDraft] = useState<string>(() =>
    String(quickTagSettings.fontSize)
  );

  const [pageDraft, setPageDraft] = useState(String(currentPage));
  const [customZoomDraft, setCustomZoomDraft] = useState<string>('');
  const [tabOrderScopeOpen, setTabOrderScopeOpen] = useState(false);
  const [tabOrderScopePos, setTabOrderScopePos] = useState<{ top: number; left: number }>({
    top: 0,
    left: 0,
  });
  const [tabOrderRangeDraft, setTabOrderRangeDraft] = useState('');
  const tabOrderScopeRef = useRef<HTMLDivElement | null>(null);
  const tabOrderScopeMenuRef = useRef<HTMLDivElement | null>(null);
  const [formRecogOptions, setFormRecogOptions] = useState<FormRecognitionOptions>(() => ({
    ...DEFAULT_FORM_RECOGNITION_OPTIONS,
  }));
  const [formRecogMenuOpen, setFormRecogMenuOpen] = useState(false);
  const [formRecogMenuPos, setFormRecogMenuPos] = useState<{ top: number; left: number }>({
    top: 0,
    left: 0,
  });
  const [formRecogRangeDraft, setFormRecogRangeDraft] = useState('');
  const formRecogWrapRef = useRef<HTMLDivElement | null>(null);
  const formRecogMenuRef = useRef<HTMLDivElement | null>(null);

  const pageCounterRef = useRef<HTMLDivElement | null>(null);
  const nudgeWrapRef = useRef<HTMLDivElement | null>(null);
  const nudgeMenuRef = useRef<HTMLDivElement | null>(null);
  const prevViewWrapRef = useRef<HTMLDivElement | null>(null);
  const prevViewMenuRef = useRef<HTMLDivElement | null>(null);
  const nextViewWrapRef = useRef<HTMLDivElement | null>(null);
  const nextViewMenuRef = useRef<HTMLDivElement | null>(null);
  const zoomWrapRef = useRef<HTMLDivElement | null>(null);
  const zoomMenuRef = useRef<HTMLDivElement | null>(null);
  const rotateWrapRef = useRef<HTMLDivElement | null>(null);
  const rotateMenuRef = useRef<HTMLDivElement | null>(null);
  const snapWrapRef = useRef<HTMLDivElement | null>(null);
  const snapMenuRef = useRef<HTMLDivElement | null>(null);
  const sigWrapRef = useRef<HTMLDivElement | null>(null);
  const sigMenuRef = useRef<HTMLDivElement | null>(null);
  const stampWrapRef = useRef<HTMLDivElement | null>(null);
  const stampMenuRef = useRef<HTMLDivElement | null>(null);
  const stampCloseTimerRef = useRef<number | null>(null);
  const clearStampCloseTimer = useCallback(() => {
    if (stampCloseTimerRef.current !== null) {
      window.clearTimeout(stampCloseTimerRef.current);
      stampCloseTimerRef.current = null;
    }
  }, []);
  useEffect(() => clearStampCloseTimer, [clearStampCloseTimer]);
  const quickTagWrapRef = useRef<HTMLDivElement | null>(null);
  const quickTagBtnRef = useRef<HTMLButtonElement | null>(null);
  const quickTagMenuRef = useRef<HTMLDivElement | null>(null);
  const fontMenuRef = useRef<HTMLDivElement | null>(null);
  const fontDropListRef = useRef<HTMLDivElement | null>(null);
  const moreTextRef = useRef<HTMLDivElement | null>(null);
  const moreTextMenuRef = useRef<HTMLDivElement | null>(null);
  const textColorRef = useRef<HTMLDivElement | null>(null);
  const textColorMenuRef = useRef<HTMLDivElement | null>(null);
  const fieldColorRef = useRef<HTMLDivElement | null>(null);
  const fieldColorMenuRef = useRef<HTMLDivElement | null>(null);
  const formBorderRef = useRef<HTMLDivElement | null>(null);
  const formBorderMenuRef = useRef<HTMLDivElement | null>(null);
  const formChoicesRef = useRef<HTMLDivElement | null>(null);
  const formChoicesMenuRef = useRef<HTMLDivElement | null>(null);
  const formFlagsRef = useRef<HTMLDivElement | null>(null);
  const formFlagsMenuRef = useRef<HTMLDivElement | null>(null);
  const formFormatRef = useRef<HTMLDivElement | null>(null);
  const formFormatMenuRef = useRef<HTMLDivElement | null>(null);
  const formCalcRef = useRef<HTMLDivElement | null>(null);
  const formCalcMenuRef = useRef<HTMLDivElement | null>(null);
  const formButtonRef = useRef<HTMLDivElement | null>(null);
  const formButtonMenuRef = useRef<HTMLDivElement | null>(null);
  const spacingRef = useRef<HTMLDivElement | null>(null);
  const spacingMenuRef = useRef<HTMLDivElement | null>(null);
  const caseRef = useRef<HTMLDivElement | null>(null);
  const caseMenuRef = useRef<HTMLDivElement | null>(null);
  const lineWidthRef = useRef<HTMLDivElement | null>(null);
  const lineWidthInputRef = useRef<HTMLInputElement | null>(null);
  const lineWidthCancelBlurRef = useRef(false);
  const lineWidthMenuRef = useRef<HTMLDivElement | null>(null);
  const lineStyleRef = useRef<HTMLDivElement | null>(null);
  const lineStyleMenuRef = useRef<HTMLDivElement | null>(null);
  const twPadRef = useRef<HTMLDivElement | null>(null);
  const twPadInputRef = useRef<HTMLInputElement | null>(null);
  const twPadCancelBlurRef = useRef(false);
  const twPadMenuRef = useRef<HTMLDivElement | null>(null);
  const fontSizeRef = useRef<HTMLDivElement | null>(null);
  const fontSizeInputRef = useRef<HTMLInputElement | null>(null);
  const fontSizeCancelBlurRef = useRef(false);
  const fontSizeDirtyRef = useRef(false);
  const fontSizeMenuRef = useRef<HTMLDivElement | null>(null);
  const lineSpacingInputRef = useRef<HTMLInputElement | null>(null);
  const lineSpacingCancelBlurRef = useRef(false);
  const measureFontRef = useRef<HTMLDivElement | null>(null);
  const measureFontInputRef = useRef<HTMLInputElement | null>(null);
  const measureFontCancelBlurRef = useRef(false);
  const measureFontMenuRef = useRef<HTMLDivElement | null>(null);
  const measureAdvFontRef = useRef<HTMLDivElement | null>(null);
  const measureAdvFontInputRef = useRef<HTMLInputElement | null>(null);
  const measureAdvFontCancelBlurRef = useRef(false);
  const measureAdvFontMenuRef = useRef<HTMLDivElement | null>(null);
  const startCapRef = useRef<HTMLDivElement | null>(null);
  const startCapMenuRef = useRef<HTMLDivElement | null>(null);
  const endCapRef = useRef<HTMLDivElement | null>(null);
  const endCapMenuRef = useRef<HTMLDivElement | null>(null);
  const moreAlignRef = useRef<HTMLDivElement | null>(null);
  const moreAlignMenuRef = useRef<HTMLDivElement | null>(null);
  const measureAdvMenuRef = useRef<HTMLDivElement | null>(null);
  const capAdvMenuRef = useRef<HTMLDivElement | null>(null);
  const autoGrowMarginMenuRef = useRef<HTMLDivElement | null>(null);
  const typewriterSplitRef = useRef<HTMLDivElement | null>(null);
  const pagesSplitRef = useRef<HTMLDivElement | null>(null);
  const homeSavedTextBtnRef = useRef<HTMLButtonElement | null>(null);
  const homeSavedTextProbeRef = useRef<HTMLSpanElement | null>(null);
  const savedTextFullLabel = savedTextCount === 0 ? 'Add Text' : 'Saved Text';
  const savedTextShortLabel = savedTextCount === 0 ? 'Add' : 'Saved';
  const [homeSavedBtnLabel, setHomeSavedBtnLabel] = useState<string>(savedTextFullLabel);

  // Horizontal ribbon overflow scroll state (hidden native scrollbar + smooth wheel + edge arrows)
  const ribbonScrollRef = useRef<HTMLDivElement | null>(null);
  const ribbonWheelTargetRef = useRef<number | null>(null);
  const ribbonWheelRafRef = useRef<number | null>(null);
  const [canScrollRibbonLeft, setCanScrollRibbonLeft] = useState(false);
  const [canScrollRibbonRight, setCanScrollRibbonRight] = useState(false);

  const updateRibbonScrollArrows = useCallback(() => {
    const el = ribbonScrollRef.current;
    if (!el) {
      setCanScrollRibbonLeft(false);
      setCanScrollRibbonRight(false);
      return;
    }
    const maxScroll = el.scrollWidth - el.clientWidth;
    const nextLeft = el.scrollLeft > 2;
    const nextRight = maxScroll > 2 && el.scrollLeft < maxScroll - 2;
    setCanScrollRibbonLeft((prev) => (prev === nextLeft ? prev : nextLeft));
    setCanScrollRibbonRight((prev) => (prev === nextRight ? prev : nextRight));
  }, []);

  const stopRibbonWheelAnim = useCallback(() => {
    if (ribbonWheelRafRef.current !== null) {
      window.cancelAnimationFrame(ribbonWheelRafRef.current);
      ribbonWheelRafRef.current = null;
    }
    ribbonWheelTargetRef.current = null;
  }, []);

  const scrollRibbonBy = useCallback(
    (delta: number) => {
      const el = ribbonScrollRef.current;
      if (!el) return;
      stopRibbonWheelAnim();
      el.scrollBy({ left: delta, behavior: 'smooth' });
    },
    [stopRibbonWheelAnim]
  );

  // Reset horizontal ribbon scroll when switching tabs
  useLayoutEffect(() => {
    stopRibbonWheelAnim();
    const el = ribbonScrollRef.current;
    if (el) {
      el.scrollLeft = 0;
    }
    updateRibbonScrollArrows();
  }, [activeTab, stopRibbonWheelAnim, updateRibbonScrollArrows]);

  // Keep overflow scroll arrows synced with layout, content changes, and viewport resizing
  useLayoutEffect(() => {
    const el = ribbonScrollRef.current;
    if (!el) return;
    updateRibbonScrollArrows();
    const rafId = window.requestAnimationFrame(updateRibbonScrollArrows);

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => updateRibbonScrollArrows())
        : null;
    resizeObserver?.observe(el);

    const mutationObserver =
      typeof MutationObserver !== 'undefined'
        ? new MutationObserver(() => updateRibbonScrollArrows())
        : null;
    mutationObserver?.observe(el, { childList: true, subtree: true });

    window.addEventListener('resize', updateRibbonScrollArrows);
    return () => {
      window.cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      window.removeEventListener('resize', updateRibbonScrollArrows);
    };
  }, [
    activeTab,
    activeTool,
    selectedAnnotations.length,
    showTagInput,
    activeHomeEntries,
    presets.length,
    updateRibbonScrollArrows,
  ]);

  // Smooth horizontal mouse-wheel scrolling on the ribbon strip when tools overflow
  useEffect(() => {
    const el = ribbonScrollRef.current;
    if (!el) return;

    const handleWheel = (e: WheelEvent) => {
      const maxScroll = el.scrollWidth - el.clientWidth;
      if (maxScroll <= 2) return;

      // Preserve native horizontal trackpad swipes
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      if (e.deltaY === 0) return;

      e.preventDefault();

      const scaleFactor =
        e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? el.clientWidth * 0.85 : 1;
      const deltaPx = e.deltaY * scaleFactor;

      const base =
        ribbonWheelTargetRef.current !== null ? ribbonWheelTargetRef.current : el.scrollLeft;
      const nextTarget = Math.max(0, Math.min(maxScroll, base + deltaPx));
      ribbonWheelTargetRef.current = nextTarget;

      if (ribbonWheelRafRef.current === null) {
        const step = () => {
          const target = ribbonWheelTargetRef.current;
          if (target === null) {
            ribbonWheelRafRef.current = null;
            return;
          }
          const diff = target - el.scrollLeft;
          if (Math.abs(diff) <= 0.75) {
            el.scrollLeft = target;
            ribbonWheelTargetRef.current = null;
            ribbonWheelRafRef.current = null;
            updateRibbonScrollArrows();
            return;
          }
          el.scrollLeft += diff * 0.28;
          updateRibbonScrollArrows();
          ribbonWheelRafRef.current = window.requestAnimationFrame(step);
        };
        ribbonWheelRafRef.current = window.requestAnimationFrame(step);
      }
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', handleWheel);
      stopRibbonWheelAnim();
    };
  }, [stopRibbonWheelAnim, updateRibbonScrollArrows]);

  useEffect(() => {
    setQuickTagMarginDraft(
      quickTagSettings.unit === 'in'
        ? Number((quickTagSettings.topMarginPt / 72).toFixed(3)).toString()
        : Number(quickTagSettings.topMarginPt.toFixed(1)).toString()
    );
  }, [quickTagSettings.topMarginPt, quickTagSettings.unit, quickTagOpen]);

  useEffect(() => {
    setQuickTagFontDraft(String(quickTagSettings.fontSize));
  }, [quickTagSettings.fontSize, quickTagOpen]);

  useEffect(() => {
    if (!hasQuickTagInHome) {
      setQuickTagOpen(false);
    }
  }, [hasQuickTagInHome]);

  useLayoutEffect(() => {
    const measure = () => {
      const btn = homeSavedTextBtnRef.current;
      const probe = homeSavedTextProbeRef.current;
      if (!btn || !probe) {
        setHomeSavedBtnLabel(savedTextFullLabel);
        return;
      }
      const textW = probe.getBoundingClientRect().width;
      const fits = textW + 20 <= btn.clientWidth;
      setHomeSavedBtnLabel(fits ? savedTextFullLabel : savedTextShortLabel);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [activeTab, activeTool, selectedAnnotations.length, savedTextFullLabel, savedTextShortLabel]);

  useEffect(() => {
    setPageDraft(String(currentPage));
  }, [currentPage]);

  const canGoBack = viewHistoryIndex > 0 && viewHistory.length > 0;
  const canGoForward = viewHistoryIndex >= 0 && viewHistoryIndex < viewHistory.length - 1;

  useEffect(() => {
    if (!canGoBack) setPrevViewMenuOpen(false);
  }, [canGoBack]);

  useEffect(() => {
    if (!canGoForward) setNextViewMenuOpen(false);
  }, [canGoForward]);

  // Close standard popovers on outside click / Escape
  const anyStandardMenuOpen =
    nudgeOpen ||
    prevViewMenuOpen ||
    nextViewMenuOpen ||
    zoomMenuOpen ||
    rotateMenuOpen ||
    fontDropOpen ||
    moreTextOpen ||
    textColorOpen ||
    fieldColorOpen ||
    formBorderOpen ||
    formChoicesOpen ||
    formFlagsOpen ||
    formFormatOpen ||
    formCalcOpen ||
    formButtonOpen ||
    spacingOpen ||
    caseOpen ||
    lineWidthOpen ||
    lineStyleOpen ||
    twPadOpen ||
    fontSizeOpen ||
    measureFontOpen ||
    measureAdvFontOpen ||
    startCapOpen ||
    endCapOpen ||
    moreAlignOpen ||
    measureAdvOpen ||
    capAdvOpen ||
    autoGrowMarginOpen ||
    sigDropOpen ||
    stampDropOpen ||
    checkmarkPickerOpen ||
    quickTagOpen ||
    tabOrderScopeOpen ||
    formRecogMenuOpen;

  useEffect(() => {
    if (!anyStandardMenuOpen && !snapDropOpen) return;

    const handleOutside = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      if (
        nudgeOpen &&
        !nudgeWrapRef.current?.contains(target) &&
        !nudgeMenuRef.current?.contains(target)
      ) {
        setNudgeOpen(false);
      }
      if (
        prevViewMenuOpen &&
        !prevViewWrapRef.current?.contains(target) &&
        !prevViewMenuRef.current?.contains(target)
      ) {
        setPrevViewMenuOpen(false);
      }
      if (
        nextViewMenuOpen &&
        !nextViewWrapRef.current?.contains(target) &&
        !nextViewMenuRef.current?.contains(target)
      ) {
        setNextViewMenuOpen(false);
      }
      if (
        zoomMenuOpen &&
        !zoomWrapRef.current?.contains(target) &&
        !zoomMenuRef.current?.contains(target)
      ) {
        setZoomMenuOpen(false);
      }
      if (
        rotateMenuOpen &&
        !rotateWrapRef.current?.contains(target) &&
        !rotateMenuRef.current?.contains(target)
      ) {
        setRotateMenuOpen(false);
      }
      if (
        fontDropOpen &&
        !fontMenuRef.current?.contains(target) &&
        !fontDropListRef.current?.contains(target)
      ) {
        setFontDropOpen(false);
      }
      if (
        moreTextOpen &&
        !moreTextRef.current?.contains(target) &&
        !moreTextMenuRef.current?.contains(target)
      ) {
        setMoreTextOpen(false);
      }
      if (
        textColorOpen &&
        !textColorRef.current?.contains(target) &&
        !textColorMenuRef.current?.contains(target)
      ) {
        setTextColorOpen(false);
      }
      if (
        fieldColorOpen &&
        !fieldColorRef.current?.contains(target) &&
        !fieldColorMenuRef.current?.contains(target)
      ) {
        setFieldColorOpen(false);
      }
      if (
        tabOrderScopeOpen &&
        !tabOrderScopeRef.current?.contains(target) &&
        !tabOrderScopeMenuRef.current?.contains(target)
      ) {
        setTabOrderScopeOpen(false);
      }
      if (
        formRecogMenuOpen &&
        !formRecogWrapRef.current?.contains(target) &&
        !formRecogMenuRef.current?.contains(target)
      ) {
        setFormRecogMenuOpen(false);
      }
      if (
        formBorderOpen &&
        !formBorderRef.current?.contains(target) &&
        !formBorderMenuRef.current?.contains(target)
      ) {
        setFormBorderOpen(false);
      }
      if (
        formChoicesOpen &&
        !formChoicesRef.current?.contains(target) &&
        !formChoicesMenuRef.current?.contains(target)
      ) {
        setFormChoicesOpen(false);
      }
      if (
        formFlagsOpen &&
        !formFlagsRef.current?.contains(target) &&
        !formFlagsMenuRef.current?.contains(target)
      ) {
        setFormFlagsOpen(false);
      }
      if (
        formFormatOpen &&
        !formFormatRef.current?.contains(target) &&
        !formFormatMenuRef.current?.contains(target)
      ) {
        setFormFormatOpen(false);
      }
      if (
        formCalcOpen &&
        !formCalcRef.current?.contains(target) &&
        !formCalcMenuRef.current?.contains(target)
      ) {
        setFormCalcOpen(false);
      }
      if (
        formButtonOpen &&
        !formButtonRef.current?.contains(target) &&
        !formButtonMenuRef.current?.contains(target)
      ) {
        setFormButtonOpen(false);
      }
      if (
        spacingOpen &&
        !spacingRef.current?.contains(target) &&
        !spacingMenuRef.current?.contains(target)
      ) {
        setSpacingOpen(false);
      }
      if (
        caseOpen &&
        !caseRef.current?.contains(target) &&
        !caseMenuRef.current?.contains(target)
      ) {
        setCaseOpen(false);
      }
      if (
        lineWidthOpen &&
        !lineWidthRef.current?.contains(target) &&
        !lineWidthMenuRef.current?.contains(target)
      ) {
        setLineWidthOpen(false);
      }
      if (
        lineStyleOpen &&
        !lineStyleRef.current?.contains(target) &&
        !lineStyleMenuRef.current?.contains(target)
      ) {
        setLineStyleOpen(false);
      }
      if (
        twPadOpen &&
        !twPadRef.current?.contains(target) &&
        !twPadMenuRef.current?.contains(target)
      ) {
        setTwPadOpen(false);
      }
      if (
        fontSizeOpen &&
        !fontSizeRef.current?.contains(target) &&
        !fontSizeMenuRef.current?.contains(target)
      ) {
        setFontSizeOpen(false);
      }
      if (
        measureFontOpen &&
        !measureFontRef.current?.contains(target) &&
        !measureFontMenuRef.current?.contains(target)
      ) {
        setMeasureFontOpen(false);
      }
      if (
        measureAdvFontOpen &&
        !measureAdvFontRef.current?.contains(target) &&
        !measureAdvFontMenuRef.current?.contains(target)
      ) {
        setMeasureAdvFontOpen(false);
      }
      if (
        startCapOpen &&
        !startCapRef.current?.contains(target) &&
        !startCapMenuRef.current?.contains(target)
      ) {
        setStartCapOpen(false);
      }
      if (
        endCapOpen &&
        !endCapRef.current?.contains(target) &&
        !endCapMenuRef.current?.contains(target)
      ) {
        setEndCapOpen(false);
      }
      if (
        moreAlignOpen &&
        !moreAlignRef.current?.contains(target) &&
        !moreAlignMenuRef.current?.contains(target)
      ) {
        setMoreAlignOpen(false);
      }
      if (
        measureAdvOpen &&
        !measureAdvMenuRef.current?.contains(target) &&
        !measureAdvFontMenuRef.current?.contains(target) &&
        !target.closest('[data-measure-adv-trigger="true"]')
      ) {
        setMeasureAdvOpen(false);
      }
      if (
        quickTagOpen &&
        !quickTagWrapRef.current?.contains(target) &&
        !quickTagMenuRef.current?.contains(target)
      ) {
        setQuickTagOpen(false);
      }
      if (
        capAdvOpen &&
        !capAdvMenuRef.current?.contains(target) &&
        !target.closest('[data-cap-adv-trigger="true"]')
      ) {
        setCapAdvOpen(false);
      }
      if (
        autoGrowMarginOpen &&
        !autoGrowMarginMenuRef.current?.contains(target) &&
        !target.closest('[data-autogrow-margin-trigger="true"]')
      ) {
        setAutoGrowMarginOpen(false);
      }
      if (
        sigDropOpen &&
        !sigWrapRef.current?.contains(target) &&
        !sigMenuRef.current?.contains(target)
      ) {
        setSigDropOpen(false);
      }
      if (
        stampDropOpen &&
        !stampWrapRef.current?.contains(target) &&
        !stampMenuRef.current?.contains(target)
      ) {
        setStampDropOpen(false);
      }
      if (
        checkmarkPickerOpen &&
        !checkmarkPickerWrapRef.current?.contains(target) &&
        !checkmarkPickerMenuRef.current?.contains(target)
      ) {
        setCheckmarkPickerOpen(false);
      }

      // Snap dropdown special rule:
      // Stays open until user clicks the snap button again or chooses another tool/setting;
      // clicks in the viewport/PDF or inside floating/pinned widgets MUST NOT close this menu!
      if (snapDropOpen) {
        const insideSnapTrigger = snapWrapRef.current?.contains(target);
        const insideSnapMenu = snapMenuRef.current?.contains(target);
        const insidePdfViewport = Boolean(target.closest('[data-pdf-viewport="true"]'));
        const insidePersistentFloat = Boolean(
          target.closest('[data-saved-text-widget="true"], [data-overlay-floating="true"]')
        );
        if (!insideSnapTrigger && !insideSnapMenu && !insidePdfViewport && !insidePersistentFloat) {
          setSnapDropOpen(false);
        }
      }
    };

    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setNudgeOpen(false);
        setPrevViewMenuOpen(false);
        setNextViewMenuOpen(false);
        setZoomMenuOpen(false);
        setRotateMenuOpen(false);
        setFontDropOpen(false);
        setMoreTextOpen(false);
        setTextColorOpen(false);
        setFieldColorOpen(false);
        setFormBorderOpen(false);
        setFormChoicesOpen(false);
        setFormFlagsOpen(false);
        setFormFormatOpen(false);
        setFormCalcOpen(false);
        setFormButtonOpen(false);
        setSpacingOpen(false);
        setCaseOpen(false);
        setLineWidthOpen(false);
        setLineStyleOpen(false);
        setTwPadOpen(false);
        setFontSizeOpen(false);
        setMeasureFontOpen(false);
        setMeasureAdvFontOpen(false);
        setStartCapOpen(false);
        setEndCapOpen(false);
        setMoreAlignOpen(false);
        setMeasureAdvOpen(false);
        setCapAdvOpen(false);
        setAutoGrowMarginOpen(false);
        setSigDropOpen(false);
        setStampDropOpen(false);
        setCheckmarkPickerOpen(false);
        setQuickTagOpen(false);
        setTabOrderScopeOpen(false);
        setFormRecogMenuOpen(false);
      }
    };

    window.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      window.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [
    anyStandardMenuOpen,
    snapDropOpen,
    nudgeOpen,
    prevViewMenuOpen,
    nextViewMenuOpen,
    zoomMenuOpen,
    rotateMenuOpen,
    fontDropOpen,
    moreTextOpen,
    textColorOpen,
    fieldColorOpen,
    tabOrderScopeOpen,
    formRecogMenuOpen,
    formBorderOpen,
    formChoicesOpen,
    formFlagsOpen,
    formFormatOpen,
    formCalcOpen,
    formButtonOpen,
    spacingOpen,
    caseOpen,
    lineWidthOpen,
    lineStyleOpen,
    twPadOpen,
    fontSizeOpen,
    measureFontOpen,
    measureAdvFontOpen,
    startCapOpen,
    endCapOpen,
    moreAlignOpen,
    measureAdvOpen,
    capAdvOpen,
    autoGrowMarginOpen,
    sigDropOpen,
    stampDropOpen,
    checkmarkPickerOpen,
    quickTagOpen,
  ]);

  // Close snap and advanced menus when switching tabs or switching active tool
  const handledSigDropNonceRef = useRef(0);
  const skipNextSigDropCloseRef = useRef(false);
  const handledStampDropNonceRef = useRef(0);
  const skipNextStampDropCloseRef = useRef(false);
  useEffect(() => {
    setPrevViewMenuOpen(false);
    setNextViewMenuOpen(false);
    setSnapDropOpen(false);
    setMeasureAdvOpen(false);
    setCapAdvOpen(false);
    setAutoGrowMarginOpen(false);
    setFieldColorOpen(false);
    setTabOrderScopeOpen(false);
    setFormRecogMenuOpen(false);
    setFormBorderOpen(false);
    setFormChoicesOpen(false);
    setFormFlagsOpen(false);
    setFormFormatOpen(false);
    setFormCalcOpen(false);
    setFormButtonOpen(false);
    setTwPadOpen(false);
    setCheckmarkPickerOpen(false);
    if (skipNextStampDropCloseRef.current) {
      skipNextStampDropCloseRef.current = false;
    } else {
      setStampDropOpen(false);
    }
    if (skipNextSigDropCloseRef.current) {
      skipNextSigDropCloseRef.current = false;
    } else {
      setSigDropOpen(false);
    }
  }, [activeTab, activeTool]);

  useEffect(() => {
    if (!openSignatureDropdownNonce || openSignatureDropdownNonce === handledSigDropNonceRef.current) {
      return;
    }
    handledSigDropNonceRef.current = openSignatureDropdownNonce;
    skipNextSigDropCloseRef.current = true;
    const raf = window.requestAnimationFrame(() => {
      skipNextSigDropCloseRef.current = false;
      const btn = sigWrapRef.current?.querySelector('button') as HTMLElement | null;
      const btnRect = btn?.getBoundingClientRect();
      if (btn && btnRect && btnRect.width > 0 && btnRect.height > 0) {
        setSigDropPos(computeFixedPos(btn, 268));
      } else {
        setSigDropPos({ top: 108, left: 160 });
      }
      setStampDropOpen(false);
      setSigDropOpen(true);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [openSignatureDropdownNonce, activeTab]);

  useEffect(() => {
    if (!openStampDropdownNonce || openStampDropdownNonce === handledStampDropNonceRef.current) {
      return;
    }
    handledStampDropNonceRef.current = openStampDropdownNonce;
    skipNextStampDropCloseRef.current = true;
    const raf = window.requestAnimationFrame(() => {
      skipNextStampDropCloseRef.current = false;
      const btn = stampWrapRef.current?.querySelector('button') as HTMLElement | null;
      const btnRect = btn?.getBoundingClientRect();
      if (btn && btnRect && btnRect.width > 0 && btnRect.height > 0) {
        setStampDropPos(computeFixedPos(btn, 268));
      } else {
        setStampDropPos({ top: 108, left: 160 });
      }
      setSigDropOpen(false);
      setStampDropOpen(true);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [openStampDropdownNonce, activeTab]);

  const computeFixedPos = (el: HTMLElement, widthEst = 220) => {
    const rect = el.getBoundingClientRect();
    return {
      top: rect.bottom + 4,
      left: Math.max(8, Math.min(rect.left, window.innerWidth - widthEst - 8)),
    };
  };

  const computeFixedRightPos = (el: HTMLElement, widthEst = 220) => {
    const rect = el.getBoundingClientRect();
    return {
      top: rect.bottom + 4,
      left: Math.max(8, Math.min(rect.right - widthEst, window.innerWidth - widthEst - 8)),
    };
  };

  const activeFillFormField =
    !isFormMode &&
    selectedAnnotations.length === 0 &&
    focusedFillFormField &&
    isTextCapableFormFieldType(focusedFillFormField.type) &&
    focusedFillFormField.type !== 'form-button'
      ? focusedFillFormField
      : null;

  const effectiveSelectedAnnotations = activeFillFormField
    ? [activeFillFormField]
    : selectedAnnotations;

  const ctx = getContextRelevance(effectiveSelectedAnnotations, activeTool);
  const singleSelected = selectedAnnotations.length === 1 ? selectedAnnotations[0] : null;
  const selectedCapAnnotations = selectedAnnotations.filter((a) => isLineCapToolOrType(a.type));
  const capScopeTools: ToolId[] =
    selectedAnnotations.length > 0
      ? Array.from(new Set(selectedCapAnnotations.map((a) => a.type as ToolId)))
      : isLineCapToolOrType(activeTool)
      ? [activeTool]
      : [];

  const firstStrokeAnnot = selectedAnnotations.find((a) =>
    isStylePropertyValidForType(a.type, 'strokeWidth')
  );
  const firstTextAnnot = effectiveSelectedAnnotations.find((a) => isTextCapableToolOrType(a.type));
  const firstCapAnnot = selectedCapAnnotations[0];

  const effectiveStyle: AnnotationStyle = {
    ...DEFAULT_STYLE,
    ...(activeFillFormField
      ? activeFillFormField.style
      : singleSelected
      ? singleSelected.style
      : selectedAnnotations.length > 1
      ? {
          ...(selectedAnnotations[0]?.style || {}),
          ...(firstStrokeAnnot
            ? {
                strokeWidth: firstStrokeAnnot.style.strokeWidth,
                lineStyle: firstStrokeAnnot.style.lineStyle,
              }
            : {}),
          ...(firstTextAnnot
            ? {
                fontFamily: firstTextAnnot.style.fontFamily,
                fontSize: firstTextAnnot.style.fontSize,
                fontWeight: firstTextAnnot.style.fontWeight,
                fontStyle: firstTextAnnot.style.fontStyle,
                underline: firstTextAnnot.style.underline,
                strikethrough: firstTextAnnot.style.strikethrough,
                textScript: firstTextAnnot.style.textScript,
                textColor: firstTextAnnot.style.textColor,
                textHighlightColor: firstTextAnnot.style.textHighlightColor,
                textAlign: firstTextAnnot.style.textAlign,
                verticalAlign: firstTextAnnot.style.verticalAlign,
                listType: firstTextAnnot.style.listType,
                lineHeight: firstTextAnnot.style.lineHeight,
                spaceBefore: firstTextAnnot.style.spaceBefore,
                spaceAfter: firstTextAnnot.style.spaceAfter,
              }
            : {}),
          ...(firstCapAnnot
            ? {
                lineStartCap: getEffectiveAnnotStartCap(firstCapAnnot),
                lineEndCap: getEffectiveAnnotEndCap(firstCapAnnot),
                lineStartCapAlign: firstCapAnnot.style.lineStartCapAlign,
                lineEndCapAlign: firstCapAnnot.style.lineEndCapAlign,
              }
            : {}),
        }
      : activeStyle),
    ...(selectedAnnotations.length <= 1 && richTextRangeStyle ? richTextRangeStyle : {}),
  };

  const applyRibbonStylePatch = (
    patch: Partial<AnnotationStyle>,
    formFieldPatch?: Partial<FormFieldConfig>,
    styleOptions?: { skipPresetSync?: boolean }
  ) => {
    if (activeFillFormField) {
      if (onApplyFillFormFieldStyle) {
        onApplyFillFormFieldStyle(activeFillFormField.id, patch, formFieldPatch);
        return;
      }
      if (onUpdateFormFieldAnnotation) {
        onUpdateFormFieldAnnotation(activeFillFormField.id, {
          style: { ...activeFillFormField.style, ...patch },
          ...(formFieldPatch
            ? { formField: { ...(activeFillFormField.formField || {}), ...formFieldPatch } }
            : {}),
        });
        return;
      }
    }
    const hasInlineRichTextRange = Boolean(
      richTextRangeStyle || (richTextResolvedRunStyles && richTextResolvedRunStyles.length > 0)
    );
    if (
      singleSelected &&
      isFormFieldType(singleSelected.type) &&
      formFieldPatch &&
      onUpdateFormFieldAnnotation &&
      !hasInlineRichTextRange
    ) {
      onUpdateFormFieldAnnotation(singleSelected.id, {
        style: { ...singleSelected.style, ...patch },
        formField: { ...(singleSelected.formField || {}), ...formFieldPatch },
      });
      return;
    }
    onUpdateStyle(patch, styleOptions);
    if (formFieldPatch && selectedAnnotations.length > 0 && onUpdateFormFieldAnnotation) {
      for (const a of selectedAnnotations) {
        if (isFormFieldType(a.type)) {
          onUpdateFormFieldAnnotation(a.id, {
            formField: { ...(a.formField || {}), ...formFieldPatch },
          });
        }
      }
    } else if (
      formFieldPatch &&
      selectedAnnotations.length === 0 &&
      !activeFillFormField &&
      onUpdateToolFormFieldDefault &&
      formatTool &&
      isFormFieldType(formatTool)
    ) {
      onUpdateToolFormFieldDefault(formatTool as FormFieldToolId, formFieldPatch);
    }
  };

  const selectedMeasureAnnots = selectedAnnotations.filter((a) => a.type === 'distance');
  const selectedMeasureAnnot = selectedMeasureAnnots[0];
  const effectiveDistanceScale = selectedMeasureAnnot?.distanceScale || distanceScale;
  const effectiveMeasureSettings: MeasureSettings = {
    ...DEFAULT_MEASURE_SETTINGS,
    ...measureSettings,
    ...(selectedMeasureAnnot?.measureSettings || {}),
    fontSize:
      selectedMeasureAnnot?.style.fontSize ??
      selectedMeasureAnnot?.measureSettings?.fontSize ??
      measureSettings.fontSize ??
      12,
  };

  const measurePaperValSummary = summarizeValues(
    selectedMeasureAnnots,
    (a) => (a.distanceScale || distanceScale).paperValue,
    { formatLabel: (v) => String(Math.round(v * 1000) / 1000), sort: (a, b) => a - b }
  );
  const measurePaperUnitSummary = summarizeValues(
    selectedMeasureAnnots,
    (a) => (a.distanceScale || distanceScale).paperUnit
  );
  const measureRealValSummary = summarizeValues(
    selectedMeasureAnnots,
    (a) => (a.distanceScale || distanceScale).realValue,
    { formatLabel: (v) => String(Math.round(v * 1000) / 1000), sort: (a, b) => a - b }
  );
  const measureRealUnitSummary = summarizeValues(
    selectedMeasureAnnots,
    (a) => (a.distanceScale || distanceScale).realUnit
  );
  const isMeasureScaleMixed =
    measurePaperValSummary.isMixed ||
    measurePaperUnitSummary.isMixed ||
    measureRealValSummary.isMixed ||
    measureRealUnitSummary.isMixed;
  const measureScaleMixedTooltip = isMeasureScaleMixed
    ? `Mixed scales: ${formatMixedListTooltip(
        selectedMeasureAnnots.map((a) => {
          const s = a.distanceScale || distanceScale;
          return `${Math.round(s.paperValue * 1000) / 1000} ${s.paperUnit} = ${Math.round(s.realValue * 1000) / 1000} ${s.realUnit}`;
        })
      )}`
    : '';
  const measureDisplayModeSummary = summarizeValues(
    selectedMeasureAnnots,
    (a) => a.measureSettings?.displayMode ?? measureSettings.displayMode ?? DEFAULT_MEASURE_SETTINGS.displayMode,
    { formatLabel: (v) => (v === 'fraction' ? 'Fraction' : 'Decimal') }
  );
  const selectedFractionMeasureAnnots = selectedMeasureAnnots.filter(
    (a) =>
      (a.measureSettings?.displayMode ??
        measureSettings.displayMode ??
        DEFAULT_MEASURE_SETTINGS.displayMode) === 'fraction'
  );
  const measureFractionPrecSummary = summarizeValues(
    selectedFractionMeasureAnnots,
    (a) =>
      a.measureSettings?.fractionPrecision ??
      measureSettings.fractionPrecision ??
      DEFAULT_MEASURE_SETTINGS.fractionPrecision,
    {
      formatLabel: (v) => (v === 'none' ? 'None' : `1/${v}`),
      sort: (a, b) => (a === 'none' ? 0 : Number(a)) - (b === 'none' ? 0 : Number(b)),
    }
  );
  const showMeasureFractionSelect =
    selectedMeasureAnnots.length > 0
      ? selectedFractionMeasureAnnots.length > 0
      : effectiveMeasureSettings.displayMode === 'fraction';
  const measureFontSizeSummary = summarizeValues(
    selectedMeasureAnnots,
    (a) =>
      Math.round(
        (a.style.fontSize ??
          a.measureSettings?.fontSize ??
          measureSettings.fontSize ??
          12) * 10
      ) / 10,
    { formatLabel: (v) => String(v), sort: (a, b) => a - b }
  );
  const measureScaleWithZoomToggle = summarizeToggle(
    selectedMeasureAnnots,
    (a) =>
      (a.measureSettings?.scaleWithZoom ??
        measureSettings.scaleWithZoom ??
        DEFAULT_MEASURE_SETTINGS.scaleWithZoom) !== false
  );
  const measureRotateWithLineToggle = summarizeToggle(
    selectedMeasureAnnots,
    (a) =>
      (a.measureSettings?.textRotationMode ??
        measureSettings.textRotationMode ??
        DEFAULT_MEASURE_SETTINGS.textRotationMode) === 'line'
  );
  const measureRecalcOnRotateToggle = summarizeToggle(
    selectedMeasureAnnots,
    (a) =>
      (a.measureSettings?.recalculateOnRotate ??
        measureSettings.recalculateOnRotate ??
        DEFAULT_MEASURE_SETTINGS.recalculateOnRotate) !== false
  );

  const capLinkList = capScopeTools.map((t) =>
    getCapLinkSettingsForTool(toolCapLinkSettings, t)
  );
  const capTypeLinkToggle = summarizeToggle(capLinkList, (s) => s.linkCapType);
  const capAlignLinkToggle = summarizeToggle(capLinkList, (s) => s.linkCapAlign);
  const allCapTypeLinked = capTypeLinkToggle.allOn;
  const someCapTypeLinked = capTypeLinkToggle.someOn;
  const allCapAlignLinked = capAlignLinkToggle.allOn;
  const someCapAlignLinked = capAlignLinkToggle.someOn;
  const capActionSummary = summarizeValues(
    capLinkList,
    (s) => s.ribbonButtonAction ?? 'both',
    {
      formatLabel: (v) =>
        v === 'type-only'
          ? 'Cap Symbol Only'
          : v === 'align-only'
          ? 'Edge / Center Only'
          : 'Both Symbol & Edge/Center',
    }
  );
  const isCapActionMixed = capActionSummary.isMixed;
  const primaryCapAction = isCapActionMixed ? 'both' : capActionSummary.value ?? 'both';
  const isMixedCapTools = capScopeTools.length > 1;

  const isAreaSelectFormatActive =
    selectedAnnotations.length === 0 &&
    !activeFillFormField &&
    activeTool === 'text-select' &&
    (columnSelectMode !== 'none' || Boolean(hasActiveColumnSelection));

  const snapToolKey: ToolId = (() => {
    if (selectedAnnotations.length > 0) {
      const primary =
        selectedAnnotations.find((a) => a.type !== 'signature' && a.type !== 'image-stamp') ||
        selectedAnnotations[0];
      const t = primary.type;
      if (t === 'signature') return 'signature';
      if (t === 'image-stamp') return 'stamp';
      if (t === 'ink') return 'rect';
      return t as ToolId;
    }
    if (isAreaSelectFormatActive) {
      return 'area-select';
    }
    return activeTool;
  })();
  const showSnapSettingsGroup = !activeFillFormField && isSnapEligibleTool(snapToolKey);
  const rawSnapSettings = toolSnapSettings[snapToolKey] || DEFAULT_TOOL_SNAP;
  const effectiveSnap = resolveEffectiveSnapConfig({
    tool: snapToolKey,
    settingsMap: toolSnapSettings,
    globalSnapEnabled,
    ctrlPressed,
    shiftPressed,
  });
  const canUseWritingLine = allowsWritingLineTarget(snapToolKey);
  const supportsAngleSnap = isAngleSnapTool(snapToolKey);

  const allSelectedSigOrStamp =
    selectedAnnotations.length > 0 &&
    selectedAnnotations.every((a) => a.type === 'signature' || a.type === 'image-stamp');

  const formatTool: ToolId | null = (() => {
    if (activeFillFormField) {
      return activeFillFormField.type as ToolId;
    }
    if (selectedAnnotations.length > 0) {
      const primary =
        selectedAnnotations.find((a) => a.type !== 'signature' && a.type !== 'image-stamp') ||
        selectedAnnotations[0];
      const t = primary.type;
      if (t === 'signature') return 'signature';
      if (t === 'image-stamp') return 'stamp';
      if (t === 'ink') return lastCreationTool;
      return t as ToolId;
    }
    if (isCreationToolId(activeTool)) return activeTool;
    return null;
  })();

  const showFixFormInHomeTab = !isFormMode && hasFormFields;
  const showFixFormInFormatTab =
    !isFormMode && hasFormFields && Boolean(formatTool && isFormFieldType(formatTool));

  useEffect(() => {
    if (!isReadOnly) return;
    setRotateMenuOpen(false);
    setNudgeOpen(false);
    setSigDropOpen(false);
    setStampDropOpen(false);
    setCheckmarkPickerOpen(false);
    setQuickTagOpen(false);
    setFormRecogMenuOpen(false);
    if (activeTab !== 'home') {
      onTabChange('home');
    }
  }, [isReadOnly, activeTab, onTabChange]);

  const renderFixFormGroup = () => {
    const fixFormDisabled = isBusy || isReadOnly;
    return (
      <RibbonGroup label="Fix Form" isLast>
        <button
          type="button"
          data-search-target="ribbon-fix-form"
          disabled={fixFormDisabled}
          title={
            isReadOnly
              ? 'Disabled in Read-Only mode'
              : isFixFormApplied
              ? 'Form layout adjusted — click to view changes or restore original'
              : 'Fix Form — Adjust single-line text field alignment, height, and font size to match the printed form'
          }
          onClick={() => {
            if (fixFormDisabled) return;
            onOpenFixFormModal?.();
          }}
          className={`relative group flex flex-col items-center justify-center gap-1 px-2 py-1.5 min-w-[54px] h-[64px] rounded-md text-[11px] font-medium leading-tight transition-colors select-none whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-blue-600 ${
            fixFormDisabled
              ? 'opacity-40 cursor-not-allowed text-slate-400'
              : isFixFormApplied
              ? 'cursor-pointer bg-emerald-50/90 text-emerald-800 ring-1 ring-emerald-300 hover:bg-emerald-100/80'
              : 'cursor-pointer text-slate-700 hover:bg-slate-100 hover:text-slate-950'
          }`}
        >
          {isFixFormApplied && !isReadOnly && (
            <span
              aria-hidden="true"
              className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-emerald-500 ring-2 ring-white pointer-events-none"
            />
          )}
          <Wand2
            className={`w-[18px] h-[18px] shrink-0 ${
              isFixFormApplied && !isReadOnly ? 'text-emerald-600' : ''
            }`}
          />
          <span>Fix Form</span>
        </button>
      </RibbonGroup>
    );
  };

  const getToolButtonMeta = (
    tool: ToolId
  ): { icon: React.ReactNode; label: string; title: string } | null => {
    switch (tool) {
      case 'distance':
        return {
          icon: <Ruler className="w-[17px] h-[17px]" />,
          label: 'Measure',
          title: 'Measure Tool — Click to activate, double-click to lock sticky mode',
        };
      case 'typewriter':
        return {
          icon: <Keyboard className="w-[17px] h-[17px]" />,
          label: 'Typewriter',
          title: 'Typewriter — Click to activate, double-click to lock sticky mode',
        };
      case 'highlight':
        return {
          icon: <Highlighter className="w-[17px] h-[17px]" />,
          label: 'Highlight',
          title: 'Text Highlight — Click to activate, double-click to lock sticky mode',
        };
      case 'area-highlight':
        return {
          icon: <SquareDashed className="w-[17px] h-[17px]" />,
          label: 'Area HL',
          title: 'Area Highlight — Click to activate, double-click to lock sticky mode',
        };
      case 'rect':
        return {
          icon: <Square className="w-[17px] h-[17px]" />,
          label: 'Rectangle',
          title: 'Rectangle — Click to activate, double-click to lock sticky mode',
        };
      case 'arrow':
        return {
          icon: <ArrowUpRight className="w-[17px] h-[17px]" />,
          label: 'Arrow',
          title: 'Arrow — Click to activate, double-click to lock sticky mode',
        };
      case 'line':
        return {
          icon: <Minus className="w-[17px] h-[17px]" />,
          label: 'Line',
          title: 'Line — Click to activate, double-click to lock sticky mode',
        };
      case 'oval':
        return {
          icon: <Circle className="w-[17px] h-[17px]" />,
          label: 'Oval',
          title: 'Oval / Circle — Click to activate, double-click to lock sticky mode',
        };
      case 'cloud':
        return {
          icon: <Cloud className="w-[17px] h-[17px]" />,
          label: 'Cloud',
          title: 'Revision Cloud — Click to activate, double-click to lock sticky mode',
        };
      case 'callout':
        return {
          icon: <MessageSquare className="w-[17px] h-[17px]" />,
          label: 'Callout',
          title: 'Callout — Click to activate, double-click to lock sticky mode',
        };
      case 'textbox':
        return {
          icon: <TextCursorInput className="w-[17px] h-[17px]" />,
          label: 'Textbox',
          title: 'Textbox — Click to activate, double-click to lock sticky mode',
        };
      case 'form-textfield':
        return {
          icon: <FormInput className="w-[17px] h-[17px]" />,
          label: 'Text Field',
          title: 'Form Text Field — Click to activate, double-click to lock sticky mode',
        };
      case 'form-checkbox':
        return {
          icon: <CheckSquare className="w-[17px] h-[17px]" />,
          label: 'Checkbox',
          title: 'Form Checkbox — Click to activate, double-click to lock sticky mode',
        };
      case 'form-radio':
        return {
          icon: <CircleDot className="w-[17px] h-[17px]" />,
          label: 'Radio Button',
          title: 'Form Radio Button — Click to activate, double-click to lock sticky mode',
        };
      case 'form-dropdown':
        return {
          icon: <ListCollapse className="w-[17px] h-[17px]" />,
          label: 'Dropdown',
          title: 'Form Dropdown — Click to activate, double-click to lock sticky mode',
        };
      case 'form-listbox':
        return {
          icon: <List className="w-[17px] h-[17px]" />,
          label: 'List Box',
          title: 'Form List Box — Click to activate, double-click to lock sticky mode',
        };
      case 'form-button':
        return {
          icon: <MousePointerClick className="w-[17px] h-[17px]" />,
          label: 'Button',
          title: 'Form Pushbutton — Click to activate, double-click to lock sticky mode',
        };
      case 'form-signature':
        return {
          icon: <PenTool className="w-[17px] h-[17px]" />,
          label: 'Signature Field',
          title: 'Form Signature Field — Click to activate, double-click to lock sticky mode',
        };
      case 'signature':
        return {
          icon: <PenTool className="w-[17px] h-[17px]" />,
          label: 'Signatures',
          title: 'Signatures — Click to activate, double-click to lock sticky mode',
        };
      case 'stamp':
        return {
          icon: <Stamp className="w-[17px] h-[17px]" />,
          label: 'Stamps',
          title: 'Stamps — Click to activate, double-click to lock sticky mode',
        };
      default:
        return null;
    }
  };
  const activeFormatToolMeta = formatTool ? getToolButtonMeta(formatTool) : null;

  const isSignatureSelected =
    selectedAnnotations.length > 0
      ? selectedAnnotations.every((a) => a.type === 'signature')
      : formatTool === 'signature';

  const isOnlyFormTextField = activeFillFormField
    ? true
    : selectedAnnotations.length > 0
    ? selectedAnnotations.every((a) => isTextCapableFormFieldType(a.type))
    : Boolean(formatTool && isTextCapableFormFieldType(formatTool));

  const isFormCheckboxOrRadio =
    selectedAnnotations.length > 0
      ? selectedAnnotations.every((a) => a.type === 'form-checkbox' || a.type === 'form-radio')
      : formatTool === 'form-checkbox' || formatTool === 'form-radio';

  const isOnlyFormFieldTarget =
    !activeFillFormField &&
    (selectedAnnotations.length > 0
      ? selectedAnnotations.every((a) => isFormFieldType(a.type))
      : Boolean(formatTool && isFormFieldType(formatTool)));

  const targetFormTextAnnot =
    activeFillFormField ||
    (singleSelected && isTextCapableFormFieldType(singleSelected.type) ? singleSelected : null);

  const selectedFormTextAnnots = activeFillFormField
    ? [activeFillFormField]
    : selectedAnnotations.filter((a) => isTextCapableFormFieldType(a.type));

  const toolDefaultAutoFontSize = Boolean(
    selectedFormTextAnnots.length === 0 &&
      formatTool &&
      isFormFieldType(formatTool) &&
      toolFormFieldDefaults?.[formatTool as FormFieldToolId]?.shrinkToFit
  );

  const formAutoFontToggle = summarizeToggle(
    selectedFormTextAnnots,
    (a) => Boolean(a.formField?.shrinkToFit) || a.style.fontSize === 0
  );
  const isFormAutoFontMixed = isOnlyFormTextField && formAutoFontToggle.isMixed;

  const isAutoFontSize =
    isOnlyFormTextField &&
    (selectedFormTextAnnots.length > 0
      ? formAutoFontToggle.allOn
      : toolDefaultAutoFontSize || effectiveStyle.fontSize === 0);

  const selectedFormTextFieldsOnly =
    selectedFormTextAnnots.length > 0 &&
    selectedFormTextAnnots.every((a) => a.type === 'form-textfield');

  const isSelectedAutoMultiline =
    isAutoFontSize &&
    selectedFormTextAnnots.length > 0 &&
    selectedFormTextAnnots.some(
      (a) => a.type === 'form-textfield' && Boolean(a.formField?.multiline)
    );

  const isToolDefaultAutoTextField =
    isAutoFontSize &&
    selectedFormTextAnnots.length === 0 &&
    formatTool === 'form-textfield';

  const autoFontMetrics = (() => {
    if (!isAutoFontSize) return null;
    if (selectedFormTextAnnots.length === 0) {
      const targetMax =
        effectiveStyle.fontSize && effectiveStyle.fontSize > 0
          ? Math.round(effectiveStyle.fontSize * 10) / 10
          : 11;
      const isToolMulti = Boolean(
        formatTool === 'form-textfield' && toolFormFieldDefaults?.['form-textfield']?.multiline
      );
      return {
        isExistingSelection: false,
        derivedMaxPt: isToolMulti ? Math.min(12, targetMax) : targetMax,
        isMixedDerivedMax: false,
        derivedMaxTooltipList: '',
        derivedMaxUniqueSizes: [isToolMulti ? Math.min(12, targetMax) : targetMax],
        currentRenderedPt: isToolMulti ? Math.min(12, targetMax) : targetMax,
        isMixedRenderedPt: false,
        renderedPtTooltipList: '',
        isMultiline: isToolMulti,
      };
    }

    const derivedSummary = summarizeValues(
      selectedFormTextAnnots,
      (a) => {
        const pSize = getKnownPageSizePt(a.pageNumber);
        const bW = getEffectiveFieldBorderWidthPt(a.style);
        const isMulti = a.type === 'form-textfield' && Boolean(a.formField?.multiline);
        return Math.round(deriveAutoMaxFontSizePt(a.height * pSize.height, bW, isMulti) * 10) / 10;
      },
      { formatLabel: (v) => formatTrimmedNumber(v), sort: (a, b) => a - b }
    );
    const firstMax = derivedSummary.value ?? derivedSummary.uniqueValues[0] ?? 11;
    const isMixedDerivedMax = derivedSummary.isMixed;

    const renderedSummary = summarizeValues(
      selectedFormTextAnnots,
      (a) => {
        const pPage = getKnownPageSizePt(a.pageNumber);
        const pBorderW = getEffectiveFieldBorderWidthPt(a.style);
        const pMulti = a.type === 'form-textfield' && Boolean(a.formField?.multiline);
        const pBoxW = Math.max(
          12,
          a.width * pPage.width - (a.type === 'form-dropdown' ? 14 : a.type === 'form-button' ? 8 : 0)
        );
        const pBoxH = Math.max(4, a.height * pPage.height);
        const pText =
          a.type === 'form-button'
            ? a.formField?.buttonCaption || ''
            : a.text || a.formField?.defaultValue || '';
        const pt = computeFormFieldFontSizePt({
          text: pText,
          boxWidthPt: pBoxW,
          boxHeightPt: pBoxH,
          maxFontSizePt: a.style.fontSize > 0 ? a.style.fontSize : 0,
          shrinkToFit: true,
          multiline: pMulti,
          borderWidthPt: pBorderW,
          lineHeight: pMulti ? 1.12 : 1.15,
          fontFamily: a.style.fontFamily,
          fontWeight: a.style.fontWeight === 'bold' ? 'bold' : 'normal',
          fontStyle: a.style.fontStyle === 'italic' ? 'italic' : 'normal',
        });
        return Math.round(pt * 10) / 10;
      },
      { formatLabel: (v) => `${formatTrimmedNumber(v)}pt`, sort: (a, b) => a - b }
    );
    const currentRenderedPt = renderedSummary.value ?? renderedSummary.uniqueValues[0] ?? firstMax;

    return {
      isExistingSelection: true,
      derivedMaxPt: firstMax,
      isMixedDerivedMax,
      derivedMaxTooltipList: derivedSummary.tooltipList,
      derivedMaxUniqueSizes: derivedSummary.uniqueValues,
      currentRenderedPt,
      isMixedRenderedPt: renderedSummary.isMixed,
      renderedPtTooltipList: renderedSummary.tooltipList,
      isMultiline: isSelectedAutoMultiline,
    };
  })();

  const selectedTypewriterAnnots = selectedAnnotations.filter((a) => a.type === 'typewriter');
  const isTypewriterTarget =
    !isOnlyFormTextField &&
    (selectedAnnotations.length > 0
      ? selectedTypewriterAnnots.length === selectedAnnotations.length
      : formatTool === 'typewriter');
  const typewriterAutoShrinkToggle = summarizeToggle(selectedTypewriterAnnots, (a) =>
    isTypewriterAutoShrinkEnabled(a)
  );
  const isTypewriterAutoShrinkMixed = isTypewriterTarget && typewriterAutoShrinkToggle.isMixed;
  const isTypewriterAutoShrinkOn =
    isTypewriterTarget &&
    (selectedTypewriterAnnots.length > 0
      ? typewriterAutoShrinkToggle.allOn
      : effectiveStyle.autoShrink !== false);
  const typewriterShrinkReadout = (() => {
    if (
      !isTypewriterTarget ||
      !isTypewriterAutoShrinkOn ||
      isTypewriterAutoShrinkMixed ||
      selectedTypewriterAnnots.length === 0
    ) {
      return null;
    }
    const entries = selectedTypewriterAnnots.map((a) => {
      const pSize = getKnownPageSizePt(a.pageNumber);
      const twLocal = resolveTypewriterLocalSizePt(a, pSize.width, pSize.height);
      const fitScale = computeTypewriterFitScale(a, twLocal.localWidthPt, twLocal.localHeightPt);
      const basePt = Math.round((a.style.fontSize || 12) * 10) / 10;
      const renderedPt = Math.round((a.style.fontSize || 12) * fitScale * 10) / 10;
      return { fitScale, basePt, renderedPt };
    });
    if (!entries.some((e) => e.fitScale < 0.995)) return null;
    const summary = summarizeValues(entries, (e) => e.renderedPt, {
      formatLabel: (v) => `${formatTrimmedNumber(v)}pt`,
      sort: (a, b) => a - b,
    });
    const baseSummary = summarizeValues(entries, (e) => e.basePt, {
      formatLabel: (v) => `${formatTrimmedNumber(v)}pt`,
      sort: (a, b) => a - b,
    });
    return {
      isMixed: summary.isMixed,
      tooltipList: summary.tooltipList,
      renderedPt: summary.value ?? entries[0].renderedPt,
      isBaseMixed: baseSummary.isMixed,
      baseTooltipList: baseSummary.tooltipList,
      basePt: baseSummary.value ?? entries[0].basePt,
    };
  })();
  const selectedBoxPaddingAnnots = selectedAnnotations.filter(
    (a) => a.type === 'typewriter' || a.type === 'textbox' || a.type === 'callout'
  );
  const isBoxPaddingTarget =
    !isOnlyFormTextField &&
    (selectedAnnotations.length > 0
      ? selectedBoxPaddingAnnots.length === selectedAnnotations.length
      : formatTool === 'typewriter' || formatTool === 'textbox' || formatTool === 'callout');
  const selectedVisibleBoxPadAnnots = selectedBoxPaddingAnnots.filter((a) =>
    a.type === 'typewriter'
      ? hasTypewriterBoxBackgroundOrBorder(a.style)
      : hasTextboxBoxBackgroundOrBorder(a.style, a.type === 'callout')
  );
  const boxPadHasBorderOrFill =
    isBoxPaddingTarget &&
    (selectedBoxPaddingAnnots.length > 0
      ? selectedVisibleBoxPadAnnots.length > 0
      : formatTool === 'typewriter'
      ? hasTypewriterBoxBackgroundOrBorder(effectiveStyle)
      : hasTextboxBoxBackgroundOrBorder(effectiveStyle, formatTool === 'callout'));
  const normalizeBoxPadPt = (raw: number | undefined, fallbackPt: number): number => {
    const clamped = Math.max(-12, Math.min(72, Number.isFinite(raw ?? NaN) ? (raw as number) : fallbackPt));
    const rounded = Math.round(clamped * 1000) / 1000;
    return rounded === 0 ? 0 : rounded;
  };
  const formatTwPaddingPt = (v: number): string => {
    const clamped = Math.max(-12, Math.min(72, Number.isFinite(v) ? v : 2));
    const rounded = Math.round(clamped * 1000) / 1000;
    return String(rounded === 0 ? 0 : rounded);
  };
  const boxPadSummary = summarizeValues(
    selectedVisibleBoxPadAnnots,
    (a) =>
      normalizeBoxPadPt(
        a.style.paddingPt,
        a.type === 'textbox' || a.type === 'callout' ? TEXTBOX_INNER_PADDING_PT : 2
      ),
    { formatLabel: (v) => formatTwPaddingPt(v), sort: (a, b) => a - b }
  );
  const isBoxPadMixed = boxPadSummary.isMixed;
  const twEffectivePaddingPt = (() => {
    if (selectedVisibleBoxPadAnnots.length > 0 && boxPadSummary.value !== undefined) {
      return boxPadSummary.value;
    }
    const primary = selectedVisibleBoxPadAnnots[0] || selectedBoxPaddingAnnots[0];
    const fallbackPt =
      primary && (primary.type === 'textbox' || primary.type === 'callout')
        ? TEXTBOX_INNER_PADDING_PT
        : 2;
    return normalizeBoxPadPt(
      primary ? primary.style.paddingPt : effectiveStyle.paddingPt,
      fallbackPt
    );
  })();
  useEffect(() => {
    if (!twPadFocused) {
      setTwPadDraft(!boxPadHasBorderOrFill || isBoxPadMixed ? '' : formatTwPaddingPt(twEffectivePaddingPt));
    }
  }, [twEffectivePaddingPt, twPadFocused, boxPadHasBorderOrFill, isBoxPadMixed]);
  useEffect(() => {
    if (!boxPadHasBorderOrFill && twPadOpen) {
      setTwPadOpen(false);
    }
  }, [boxPadHasBorderOrFill, twPadOpen]);
  const commitTwPaddingDraft = (raw: string) => {
    const cleaned = raw.trim().replace(/\s*pt$/i, '').trim();
    if (cleaned === '') {
      setTwPadDraft(!boxPadHasBorderOrFill || isBoxPadMixed ? '' : formatTwPaddingPt(twEffectivePaddingPt));
      return;
    }
    const parsed = Number(cleaned);
    if (Number.isFinite(parsed)) {
      const clamped = Math.max(-12, Math.min(72, parsed));
      const rounded = Math.round(clamped * 1000) / 1000;
      const normalized = rounded === 0 ? 0 : rounded;
      onUpdateStyle({ paddingPt: normalized });
      setTwPadDraft(String(normalized));
    } else {
      setTwPadDraft(!boxPadHasBorderOrFill || isBoxPadMixed ? '' : formatTwPaddingPt(twEffectivePaddingPt));
    }
  };

  const selectedStrokeCapableAnnots = selectedAnnotations.filter((a) =>
    isStylePropertyValidForType(a.type, 'strokeWidth')
  );
  const selectedVisibleStrokeAnnots = selectedStrokeCapableAnnots.filter((a) => {
    const sc = (a.style.strokeColor || '').trim().toLowerCase();
    const op = a.style.borderOpacity ?? 1;
    const sw = a.style.strokeWidth ?? 0;
    return Boolean(sc && sc !== 'transparent' && sc !== 'none' && op > 0.005 && sw > 0);
  });
  const isStrokeStyleNA =
    selectedAnnotations.length > 0 && selectedVisibleStrokeAnnots.length === 0;
  const lineWidthSummary = summarizeValues(
    selectedVisibleStrokeAnnots,
    (a) => {
      const raw = a.style.strokeWidth ?? 2;
      const clamped = Math.max(0, Math.min(72, Number.isFinite(raw) ? raw : 2));
      return Math.round(clamped * 1000) / 1000;
    },
    { formatLabel: (v) => formatTrimmedNumber(v), sort: (a, b) => a - b }
  );
  const isLineWidthMixed = lineWidthSummary.isMixed;
  const lineStyleSummary = summarizeValues(
    selectedVisibleStrokeAnnots,
    (a) => a.style.lineStyle || 'solid',
    { formatLabel: (v) => LINE_STYLE_OPTIONS.find((o) => o.value === v)?.label || v }
  );
  const isLineStyleMixed = lineStyleSummary.isMixed;
  const effectiveLineStyleVal =
    selectedVisibleStrokeAnnots.length > 0
      ? lineStyleSummary.value ?? 'solid'
      : effectiveStyle.lineStyle || 'solid';

  const effectiveStrokeWidthPt = (() => {
    if (selectedVisibleStrokeAnnots.length > 0 && lineWidthSummary.value !== undefined) {
      return lineWidthSummary.value;
    }
    const raw = effectiveStyle.strokeWidth ?? 2;
    const clamped = Math.max(0, Math.min(72, Number.isFinite(raw) ? raw : 2));
    return Math.round(clamped * 1000) / 1000;
  })();
  useEffect(() => {
    if (!lineWidthFocused) {
      setLineWidthDraft(
        isStrokeStyleNA || isLineWidthMixed ? '' : formatTrimmedNumber(effectiveStrokeWidthPt)
      );
    }
  }, [effectiveStrokeWidthPt, lineWidthFocused, isStrokeStyleNA, isLineWidthMixed]);
  useEffect(() => {
    if (isStrokeStyleNA && lineWidthOpen) setLineWidthOpen(false);
    if (isStrokeStyleNA && lineStyleOpen) setLineStyleOpen(false);
  }, [isStrokeStyleNA, lineWidthOpen, lineStyleOpen]);
  const commitLineWidthDraft = (raw: string) => {
    const cleaned = raw.trim().replace(/\s*pt$/i, '').trim();
    if (cleaned === '') {
      setLineWidthDraft(
        isStrokeStyleNA || isLineWidthMixed ? '' : formatTrimmedNumber(effectiveStrokeWidthPt)
      );
      return;
    }
    const parsed = Number(cleaned);
    if (Number.isFinite(parsed)) {
      const clamped = Math.max(0.1, Math.min(72, parsed));
      const rounded = Math.round(clamped * 1000) / 1000;
      onUpdateStyle({ strokeWidth: rounded });
      setLineWidthDraft(formatTrimmedNumber(rounded));
    } else {
      setLineWidthDraft(
        isStrokeStyleNA || isLineWidthMixed ? '' : formatTrimmedNumber(effectiveStrokeWidthPt)
      );
    }
  };

  const selectedTextAnnots = effectiveSelectedAnnotations.filter((a) =>
    isTextCapableToolOrType(a.type)
  );
  const hasActiveRichTextRuns =
    selectedAnnotations.length <= 1 &&
    Boolean(richTextResolvedRunStyles && richTextResolvedRunStyles.length > 0);
  const effectiveInlineStyleItems: AnnotationStyle[] = hasActiveRichTextRuns
    ? richTextResolvedRunStyles!
    : selectedTextAnnots.flatMap((a) => collectResolvedRunStyles(a));

  const lineSpacingSummary = summarizeValues(
    selectedTextAnnots,
    (a) => {
      const raw = a.style.lineHeight ?? 1;
      const clamped = Math.max(1, Math.min(5, Number.isFinite(raw) ? raw : 1));
      return Math.round(clamped * 1000) / 1000;
    },
    { formatLabel: (v) => `${formatTrimmedNumber(v)}x`, sort: (a, b) => a - b }
  );
  const isLineSpacingMixed = lineSpacingSummary.isMixed;
  const effectiveLineSpacingVal = (() => {
    if (selectedTextAnnots.length > 0 && lineSpacingSummary.value !== undefined) {
      return lineSpacingSummary.value;
    }
    const raw = effectiveStyle.lineHeight ?? 1;
    const clamped = Math.max(1, Math.min(5, Number.isFinite(raw) ? raw : 1));
    return Math.round(clamped * 1000) / 1000;
  })();
  useEffect(() => {
    if (!lineSpacingFocused) {
      setLineSpacingDraft(isLineSpacingMixed ? '' : formatTrimmedNumber(effectiveLineSpacingVal));
    }
  }, [effectiveLineSpacingVal, lineSpacingFocused, isLineSpacingMixed]);
  const commitLineSpacingDraft = (raw: string) => {
    const cleaned = raw.trim().replace(/\s*x$/i, '').trim();
    if (cleaned === '') {
      setLineSpacingDraft(isLineSpacingMixed ? '' : formatTrimmedNumber(effectiveLineSpacingVal));
      return;
    }
    const parsed = Number(cleaned);
    if (Number.isFinite(parsed)) {
      const clamped = Math.max(1, Math.min(5, parsed));
      const rounded = Math.round(clamped * 1000) / 1000;
      onUpdateStyle({ lineHeight: rounded });
      setLineSpacingDraft(formatTrimmedNumber(rounded));
    } else {
      setLineSpacingDraft(isLineSpacingMixed ? '' : formatTrimmedNumber(effectiveLineSpacingVal));
    }
  };

  const charScaleSummary = summarizeValues(
    effectiveInlineStyleItems,
    (s) => Math.round(Math.max(50, Math.min(200, s.charScaleX ?? 100)) * 100) / 100,
    { formatLabel: (v) => `${formatTrimmedNumber(v)}%`, sort: (a, b) => a - b }
  );
  const isCharScaleMixed = charScaleSummary.isMixed || richTextMixedKeys.includes('charScaleX');
  const effectiveCharScaleVal =
    effectiveInlineStyleItems.length > 0 && charScaleSummary.value !== undefined
      ? charScaleSummary.value
      : Math.round(Math.max(50, Math.min(200, effectiveStyle.charScaleX ?? 100)) * 100) / 100;
  useEffect(() => {
    if (!charScaleFocused) {
      setCharScaleDraft(isCharScaleMixed ? '' : formatTrimmedNumber(effectiveCharScaleVal));
    }
  }, [effectiveCharScaleVal, charScaleFocused, isCharScaleMixed]);
  const commitCharScaleDraft = (raw: string) => {
    const cleaned = raw.trim().replace(/%$/, '').trim();
    if (cleaned === '') {
      setCharScaleDraft(isCharScaleMixed ? '' : formatTrimmedNumber(effectiveCharScaleVal));
      return;
    }
    const parsed = Number(cleaned);
    if (Number.isFinite(parsed)) {
      const clamped = Math.max(50, Math.min(200, parsed));
      const rounded = Math.round(clamped * 100) / 100;
      onUpdateStyle({ charScaleX: rounded });
      setCharScaleDraft(formatTrimmedNumber(rounded));
    } else {
      setCharScaleDraft(isCharScaleMixed ? '' : formatTrimmedNumber(effectiveCharScaleVal));
    }
  };

  const letterSpacingSummary = summarizeValues(
    effectiveInlineStyleItems,
    (s) => Math.round((s.letterSpacing ?? 0) * 100) / 100,
    { formatLabel: (v) => `${formatTrimmedNumber(v)}pt`, sort: (a, b) => a - b }
  );
  const isLetterSpacingMixed =
    letterSpacingSummary.isMixed || richTextMixedKeys.includes('letterSpacing');
  const effectiveLetterSpacingVal =
    effectiveInlineStyleItems.length > 0 && letterSpacingSummary.value !== undefined
      ? letterSpacingSummary.value
      : Math.round((effectiveStyle.letterSpacing ?? 0) * 100) / 100;
  useEffect(() => {
    if (!letterSpacingFocused) {
      setLetterSpacingDraft(
        isLetterSpacingMixed ? '' : formatTrimmedNumber(effectiveLetterSpacingVal)
      );
    }
  }, [effectiveLetterSpacingVal, letterSpacingFocused, isLetterSpacingMixed]);
  const commitLetterSpacingDraft = (raw: string) => {
    const cleaned = raw.trim().replace(/\s*pt$/i, '').trim();
    if (cleaned === '') {
      setLetterSpacingDraft(
        isLetterSpacingMixed ? '' : formatTrimmedNumber(effectiveLetterSpacingVal)
      );
      return;
    }
    const parsed = Number(cleaned);
    if (Number.isFinite(parsed)) {
      const clamped = Math.max(-2, Math.min(12, parsed));
      const rounded = Math.round(clamped * 100) / 100;
      onUpdateStyle({ letterSpacing: rounded });
      setLetterSpacingDraft(formatTrimmedNumber(rounded));
    } else {
      setLetterSpacingDraft(
        isLetterSpacingMixed ? '' : formatTrimmedNumber(effectiveLetterSpacingVal)
      );
    }
  };

  const wordSpacingSummary = summarizeValues(
    effectiveInlineStyleItems,
    (s) => Math.round((s.wordSpacing ?? 0) * 100) / 100,
    { formatLabel: (v) => `${formatTrimmedNumber(v)}pt`, sort: (a, b) => a - b }
  );
  const isWordSpacingMixed =
    wordSpacingSummary.isMixed || richTextMixedKeys.includes('wordSpacing');
  const effectiveWordSpacingVal =
    effectiveInlineStyleItems.length > 0 && wordSpacingSummary.value !== undefined
      ? wordSpacingSummary.value
      : Math.round((effectiveStyle.wordSpacing ?? 0) * 100) / 100;
  useEffect(() => {
    if (!wordSpacingFocused) {
      setWordSpacingDraft(isWordSpacingMixed ? '' : formatTrimmedNumber(effectiveWordSpacingVal));
    }
  }, [effectiveWordSpacingVal, wordSpacingFocused, isWordSpacingMixed]);
  const commitWordSpacingDraft = (raw: string) => {
    const cleaned = raw.trim().replace(/\s*pt$/i, '').trim();
    if (cleaned === '') {
      setWordSpacingDraft(isWordSpacingMixed ? '' : formatTrimmedNumber(effectiveWordSpacingVal));
      return;
    }
    const parsed = Number(cleaned);
    if (Number.isFinite(parsed)) {
      const clamped = Math.max(-2, Math.min(24, parsed));
      const rounded = Math.round(clamped * 100) / 100;
      onUpdateStyle({ wordSpacing: rounded });
      setWordSpacingDraft(formatTrimmedNumber(rounded));
    } else {
      setWordSpacingDraft(isWordSpacingMixed ? '' : formatTrimmedNumber(effectiveWordSpacingVal));
    }
  };

  const spaceBeforeSummary = summarizeValues(
    selectedTextAnnots,
    (a) => Math.round(Math.max(0, a.style.spaceBefore ?? 0) * 100) / 100,
    { formatLabel: (v) => `${formatTrimmedNumber(v)}pt`, sort: (a, b) => a - b }
  );
  const isSpaceBeforeMixed = spaceBeforeSummary.isMixed;
  const effectiveSpaceBeforeVal =
    selectedTextAnnots.length > 0 && spaceBeforeSummary.value !== undefined
      ? spaceBeforeSummary.value
      : Math.round(Math.max(0, effectiveStyle.spaceBefore ?? 0) * 100) / 100;
  useEffect(() => {
    if (!spaceBeforeFocused) {
      setSpaceBeforeDraft(isSpaceBeforeMixed ? '' : formatTrimmedNumber(effectiveSpaceBeforeVal));
    }
  }, [effectiveSpaceBeforeVal, spaceBeforeFocused, isSpaceBeforeMixed]);
  const commitSpaceBeforeDraft = (raw: string) => {
    const cleaned = raw.trim().replace(/\s*pt$/i, '').trim();
    if (cleaned === '') {
      setSpaceBeforeDraft(isSpaceBeforeMixed ? '' : formatTrimmedNumber(effectiveSpaceBeforeVal));
      return;
    }
    const parsed = Number(cleaned);
    if (Number.isFinite(parsed)) {
      const clamped = Math.max(0, Math.min(48, parsed));
      const rounded = Math.round(clamped * 100) / 100;
      onUpdateStyle({ spaceBefore: rounded });
      setSpaceBeforeDraft(formatTrimmedNumber(rounded));
    } else {
      setSpaceBeforeDraft(isSpaceBeforeMixed ? '' : formatTrimmedNumber(effectiveSpaceBeforeVal));
    }
  };

  const spaceAfterSummary = summarizeValues(
    selectedTextAnnots,
    (a) => Math.round(Math.max(0, a.style.spaceAfter ?? 0) * 100) / 100,
    { formatLabel: (v) => `${formatTrimmedNumber(v)}pt`, sort: (a, b) => a - b }
  );
  const isSpaceAfterMixed = spaceAfterSummary.isMixed;
  const effectiveSpaceAfterVal =
    selectedTextAnnots.length > 0 && spaceAfterSummary.value !== undefined
      ? spaceAfterSummary.value
      : Math.round(Math.max(0, effectiveStyle.spaceAfter ?? 0) * 100) / 100;
  useEffect(() => {
    if (!spaceAfterFocused) {
      setSpaceAfterDraft(isSpaceAfterMixed ? '' : formatTrimmedNumber(effectiveSpaceAfterVal));
    }
  }, [effectiveSpaceAfterVal, spaceAfterFocused, isSpaceAfterMixed]);
  const commitSpaceAfterDraft = (raw: string) => {
    const cleaned = raw.trim().replace(/\s*pt$/i, '').trim();
    if (cleaned === '') {
      setSpaceAfterDraft(isSpaceAfterMixed ? '' : formatTrimmedNumber(effectiveSpaceAfterVal));
      return;
    }
    const parsed = Number(cleaned);
    if (Number.isFinite(parsed)) {
      const clamped = Math.max(0, Math.min(48, parsed));
      const rounded = Math.round(clamped * 100) / 100;
      onUpdateStyle({ spaceAfter: rounded });
      setSpaceAfterDraft(formatTrimmedNumber(rounded));
    } else {
      setSpaceAfterDraft(isSpaceAfterMixed ? '' : formatTrimmedNumber(effectiveSpaceAfterVal));
    }
  };

  const isMeasureFontMixed = measureFontSizeSummary.isMixed;
  const effectiveMeasureFontSizePt = (() => {
    if (selectedMeasureAnnots.length > 0 && measureFontSizeSummary.value !== undefined) {
      return measureFontSizeSummary.value;
    }
    const raw = effectiveMeasureSettings.fontSize ?? 12;
    const clamped = Math.max(4, Math.min(200, Number.isFinite(raw) ? raw : 12));
    return Math.round(clamped * 1000) / 1000;
  })();
  useEffect(() => {
    if (!measureFontFocused) {
      setMeasureFontDraft(isMeasureFontMixed ? '' : formatTrimmedNumber(effectiveMeasureFontSizePt));
    }
  }, [effectiveMeasureFontSizePt, measureFontFocused, isMeasureFontMixed]);
  useEffect(() => {
    if (!measureAdvFontFocused) {
      setMeasureAdvFontDraft(
        isMeasureFontMixed ? '' : formatTrimmedNumber(effectiveMeasureFontSizePt)
      );
    }
  }, [effectiveMeasureFontSizePt, measureAdvFontFocused, isMeasureFontMixed]);
  useEffect(() => {
    if (!measurePaperValFocused) {
      setMeasurePaperValDraft(
        measurePaperValSummary.isMixed ? '' : formatTrimmedNumber(effectiveDistanceScale.paperValue)
      );
    }
  }, [effectiveDistanceScale.paperValue, measurePaperValFocused, measurePaperValSummary.isMixed]);
  useEffect(() => {
    if (!measureRealValFocused) {
      setMeasureRealValDraft(
        measureRealValSummary.isMixed ? '' : formatTrimmedNumber(effectiveDistanceScale.realValue)
      );
    }
  }, [effectiveDistanceScale.realValue, measureRealValFocused, measureRealValSummary.isMixed]);
  const commitMeasureFontSizeDraft = (raw: string, setDraft: (s: string) => void) => {
    const cleaned = raw.trim().replace(/\s*pt$/i, '').trim();
    if (cleaned === '') {
      setDraft(isMeasureFontMixed ? '' : formatTrimmedNumber(effectiveMeasureFontSizePt));
      return;
    }
    const parsed = Number(cleaned);
    if (Number.isFinite(parsed)) {
      const clamped = Math.max(4, Math.min(200, parsed));
      const rounded = Math.round(clamped * 1000) / 1000;
      onMeasureSettingsChange({ fontSize: rounded });
      setDraft(formatTrimmedNumber(rounded));
    } else {
      setDraft(isMeasureFontMixed ? '' : formatTrimmedNumber(effectiveMeasureFontSizePt));
    }
  };
  const commitMeasurePaperValDraft = (raw: string) => {
    if (measurePaperValCancelBlurRef.current) {
      measurePaperValCancelBlurRef.current = false;
      measurePaperValDirtyRef.current = false;
      return;
    }
    if (!measurePaperValDirtyRef.current) return;
    measurePaperValDirtyRef.current = false;
    const cleaned = raw.trim();
    if (cleaned === '') {
      setMeasurePaperValDraft(
        measurePaperValSummary.isMixed ? '' : formatTrimmedNumber(effectiveDistanceScale.paperValue)
      );
      return;
    }
    const val = parseFloat(cleaned);
    if (Number.isFinite(val) && val > 0) {
      onDistanceScaleChange({ paperValue: val });
      setMeasurePaperValDraft(formatTrimmedNumber(val));
    } else {
      setMeasurePaperValDraft(
        measurePaperValSummary.isMixed ? '' : formatTrimmedNumber(effectiveDistanceScale.paperValue)
      );
    }
  };
  const commitMeasureRealValDraft = (raw: string) => {
    if (measureRealValCancelBlurRef.current) {
      measureRealValCancelBlurRef.current = false;
      measureRealValDirtyRef.current = false;
      return;
    }
    if (!measureRealValDirtyRef.current) return;
    measureRealValDirtyRef.current = false;
    const cleaned = raw.trim();
    if (cleaned === '') {
      setMeasureRealValDraft(
        measureRealValSummary.isMixed ? '' : formatTrimmedNumber(effectiveDistanceScale.realValue)
      );
      return;
    }
    const val = parseFloat(cleaned);
    if (Number.isFinite(val) && val > 0) {
      onDistanceScaleChange({ realValue: val });
      setMeasureRealValDraft(formatTrimmedNumber(val));
    } else {
      setMeasureRealValDraft(
        measureRealValSummary.isMixed ? '' : formatTrimmedNumber(effectiveDistanceScale.realValue)
      );
    }
  };

  const applyBaselineAnchoredAutoMaxFontSize = (nextMaxPt: number) => {
    const clampedMax = Math.max(4, Math.min(72, Math.round(nextMaxPt * 1000) / 1000));
    if (selectedFormTextAnnots.length === 0) {
      applyRibbonStylePatch({ fontSize: clampedMax }, { shrinkToFit: true });
      return;
    }
    if (!onUpdateFormFieldAnnotation) {
      applyRibbonStylePatch({ fontSize: clampedMax }, { shrinkToFit: true });
      return;
    }
    for (const a of selectedFormTextAnnots) {
      if (a.type === 'form-textfield' && !a.formField?.multiline) {
        const pSize = getKnownPageSizePt(a.pageNumber);
        const bW = getEffectiveFieldBorderWidthPt(a.style);
        const oldTopPt = a.y * pSize.height;
        const oldHeightPt = a.height * pSize.height;
        const newHeightPt = computeBoxHeightPtForAutoMaxFont(clampedMax, bW);
        const resized = resizeSingleLineBoxAroundBaselinePt(
          oldTopPt,
          oldHeightPt,
          newHeightPt,
          bW,
          pSize.height
        );
        onUpdateFormFieldAnnotation(a.id, {
          y: resized.topPt / pSize.height,
          height: resized.heightPt / pSize.height,
          style: { ...a.style, fontSize: clampedMax },
          formField: { ...(a.formField || {}), shrinkToFit: true },
        });
      } else {
        onUpdateFormFieldAnnotation(a.id, {
          style: { ...a.style, fontSize: clampedMax },
          formField: { ...(a.formField || {}), shrinkToFit: true },
        });
      }
    }
  };

  const formatDisabled = !ctx.hasContext && effectiveSelectedAnnotations.length === 0;
  const colorPresetsDisabled = formatDisabled || isSignatureSelected || Boolean(activeFillFormField);
  const selCount = selectedAnnotations.length;
  const canSingleArrange = selCount >= 1;
  const canMultiAlign = selCount >= 2;
  const canDistribute = selCount >= 3;

  const renderSplitTypewriterButton = (keepCurrentTab = false) => (
    <div
      ref={typewriterSplitRef}
      data-search-target="ribbon-typewriter"
      data-saved-text-anchor-container="true"
      className={`relative flex flex-col w-[64px] h-[64px] rounded-md overflow-hidden select-none shrink-0 border transition-colors ${
        isReadOnly
          ? 'opacity-40 border-transparent text-slate-400'
          : lockedTool === 'typewriter'
          ? 'bg-blue-50 text-blue-700 border-amber-400'
          : activeTool === 'typewriter' || savedTextWidgetOpen
          ? 'bg-blue-50 text-blue-700 border-blue-300'
          : 'border-transparent text-slate-700 hover:border-slate-200'
      }`}
    >
      <button
        type="button"
        disabled={isReadOnly}
        title={
          isReadOnly
            ? 'Disabled in Read-Only mode'
            : 'Typewriter — Click to place once, double-click to lock'
        }
        onClick={(e) => {
          if (isReadOnly) return;
          onSelectTool(
            'typewriter',
            e.detail >= 2,
            keepCurrentTab ? { keepCurrentTab: true } : undefined
          );
        }}
        onDoubleClick={() => {
          if (isReadOnly) return;
          onLockTool('typewriter', keepCurrentTab ? { keepCurrentTab: true } : undefined);
        }}
        className={`relative flex-[2] w-full flex flex-col items-center justify-center gap-0.5 px-1 text-[11px] font-medium leading-none transition-colors ${
          isReadOnly
            ? 'cursor-not-allowed text-slate-400'
            : activeTool === 'typewriter' || lockedTool === 'typewriter'
            ? 'bg-blue-50 text-blue-700'
            : 'hover:bg-slate-100 hover:text-slate-950'
        }`}
      >
        {!isReadOnly && lockedTool === 'typewriter' && (
          <span
            className="absolute top-1 right-1 text-amber-600 pointer-events-none"
            title="Locked in multi-use sticky mode"
          >
            <Lock className="w-2.5 h-2.5" />
          </span>
        )}
        <Keyboard className="w-[17px] h-[17px]" />
        <span className="tracking-[-0.01em]">Typewriter</span>
      </button>
      <button
        ref={homeSavedTextBtnRef}
        type="button"
        disabled={isReadOnly}
        data-saved-text-trigger="true"
        title={
          isReadOnly
            ? 'Disabled in Read-Only mode'
            : savedTextCount === 0
            ? 'Add Text — open Saved Text menu to add reusable text, dates, or addresses'
            : 'Open Saved Text presets dropdown (draggable widget)'
        }
        onClick={() => {
          if (isReadOnly) return;
          const rect = typewriterSplitRef.current?.getBoundingClientRect();
          onToggleSavedTextWidget(
            rect
              ? {
                  left: Math.max(8, Math.min(rect.left, window.innerWidth - 328)),
                  top: rect.bottom + 4,
                }
              : { left: 140, top: 120 }
          );
        }}
        className={`flex-1 w-full border-t flex items-center justify-center gap-0.5 px-1 text-[10px] font-medium leading-none transition-colors whitespace-nowrap ${
          isReadOnly
            ? 'cursor-not-allowed border-slate-200 bg-slate-50/70 text-slate-400'
            : savedTextWidgetOpen
            ? 'bg-blue-600 text-white border-blue-500'
            : activeTool === 'typewriter' || lockedTool === 'typewriter'
            ? 'border-blue-200 bg-blue-100/60 text-blue-700 hover:bg-blue-100'
            : 'border-slate-200 bg-slate-50/90 text-slate-600 hover:bg-slate-200/70 hover:text-slate-900'
        }`}
      >
        <span
          ref={homeSavedTextProbeRef}
          aria-hidden="true"
          className="fixed -top-[9999px] left-0 text-[10px] font-medium leading-none whitespace-nowrap pointer-events-none"
        >
          {savedTextFullLabel}
        </span>
        <span>{homeSavedBtnLabel}</span>
        <ChevronDown className="w-2.5 h-2.5 shrink-0" />
      </button>
    </div>
  );

  const visibleSignatures = stamps.filter(
    (s) => s.kind === 'signature-image' && s.visible !== false
  );
  const visibleStamps = stamps.filter(
    (s) => s.kind !== 'signature-image' && s.visible !== false
  );

  const renderSignaturesDropdown = (
    mode: 'large' | 'stack-2' | 'stack-3' | 'icon' = 'large',
    isFormatTab = false
  ) => {
    const isIcon = mode === 'icon';
    const stacked = mode === 'stack-2' || mode === 'stack-3';
    const compact = mode === 'stack-3';
    const toggleSigDropdown = (anchorEl: HTMLElement) => {
      if (!sigDropOpen) {
        setSigDropPos(computeFixedPos(anchorEl, 268));
        setStampDropOpen(false);
      }
      setSigDropOpen((v) => !v);
    };
    const sigTitle = isReadOnly
      ? 'Disabled in Read-Only mode'
      : activeSignature
      ? `Signatures (${activeSignature.label}) — Click to choose or edit`
      : 'Signatures — Choose or manage signatures';
    return (
      <div
        ref={sigWrapRef}
        data-search-target="ribbon-signatures"
        className={`relative shrink-0 ${
          isIcon
            ? 'w-[21px] h-[21px] flex'
            : compact
            ? 'h-[21px] w-full flex'
            : stacked
            ? 'flex-1 min-h-0 flex'
            : ''
        }`}
      >
        {isIcon ? (
          <button
            type="button"
            disabled={isReadOnly}
            title={sigTitle}
            aria-label="Signatures"
            onClick={(e) => {
              if (isReadOnly) return;
              toggleSigDropdown(e.currentTarget);
            }}
            className={`relative w-[21px] h-[21px] flex items-center justify-center rounded transition-colors select-none focus-visible:outline-2 focus-visible:outline-blue-600 ${
              isReadOnly
                ? 'opacity-40 cursor-not-allowed text-slate-400'
                : lockedTool === 'signature'
                ? 'bg-blue-50 text-blue-700 ring-1 ring-amber-400'
                : activeTool === 'signature' || sigDropOpen
                ? 'bg-blue-50 text-blue-700 ring-1 ring-blue-300/80'
                : 'text-slate-700 hover:bg-slate-100 hover:text-slate-950'
            }`}
          >
            <PenTool className="w-3.5 h-3.5" />
            {!isReadOnly && lockedTool === 'signature' && (
              <span
                aria-hidden="true"
                className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-amber-500 ring-1 ring-white pointer-events-none"
              />
            )}
          </button>
        ) : isFormatTab && !stacked ? (
          <div
            className={`relative flex flex-col w-[66px] h-[64px] rounded-md overflow-hidden select-none shrink-0 border transition-colors ${
              lockedTool === 'signature'
                ? 'bg-blue-50 text-blue-700 border-amber-400'
                : activeTool === 'signature' || sigDropOpen || formatTool === 'signature'
                ? 'bg-blue-50 text-blue-700 border-blue-300'
                : 'border-transparent text-slate-700 hover:border-slate-200'
            }`}
          >
            <button
              type="button"
              title={
                activeTool === 'signature'
                  ? 'Signatures — Click to turn off and return to Hand'
                  : activeSignature
                  ? `Signatures (${activeSignature.label}) — Click to choose or edit`
                  : 'Signatures — Choose or manage signatures'
              }
              onClick={(e) => {
                if (activeTool === 'signature') {
                  setSigDropOpen(false);
                  onSelectTool('signature', e.detail >= 2);
                  return;
                }
                toggleSigDropdown(e.currentTarget);
              }}
              className={`relative flex-[2] w-full flex flex-col items-center justify-center gap-0.5 px-1 text-[11px] font-medium leading-none transition-colors ${
                activeTool === 'signature' || lockedTool === 'signature'
                  ? 'bg-blue-50 text-blue-700'
                  : 'hover:bg-slate-100 hover:text-slate-950'
              }`}
            >
              {lockedTool === 'signature' && (
                <span
                  className="absolute top-1 right-1 text-amber-600 pointer-events-none"
                  title="Locked in multi-use sticky mode"
                >
                  <Lock className="w-2.5 h-2.5" />
                </span>
              )}
              <PenTool className="w-[17px] h-[17px]" />
              <span className="tracking-[-0.01em]">Signatures</span>
            </button>
            <button
              type="button"
              title="Choose or manage signatures"
              onClick={(e) => toggleSigDropdown(e.currentTarget)}
              className={`h-[18px] w-full flex items-center justify-center gap-0.5 px-1 border-t text-[9.5px] font-semibold leading-none transition-colors ${
                sigDropOpen
                  ? 'bg-blue-600 text-white border-blue-600'
                  : 'border-slate-200/80 bg-white/70 text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <span>List</span>
              <ChevronDown className="w-2.5 h-2.5 shrink-0" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={isReadOnly}
            title={sigTitle}
            onClick={(e) => {
              if (isReadOnly) return;
              toggleSigDropdown(e.currentTarget);
            }}
            className={
              stacked
                ? `relative ${
                    compact ? 'h-[21px]' : 'flex-1 min-h-0'
                  } w-full flex items-center justify-between gap-1.5 px-2 min-w-[96px] rounded text-[11px] font-medium leading-none transition-colors select-none border ${
                    isReadOnly
                      ? 'opacity-40 cursor-not-allowed border-transparent text-slate-400'
                      : lockedTool === 'signature'
                      ? 'bg-blue-50 text-blue-700 border-amber-400'
                      : activeTool === 'signature' || sigDropOpen
                      ? 'bg-blue-50 text-blue-700 border-blue-300'
                      : 'border-transparent text-slate-700 hover:bg-slate-100 hover:text-slate-950'
                  }`
                : `relative flex flex-col items-center justify-center gap-0.5 px-2 py-1 min-w-[66px] h-[64px] rounded-md text-[11px] font-medium leading-[1.12] transition-colors select-none shrink-0 border ${
                    isReadOnly
                      ? 'opacity-40 cursor-not-allowed border-transparent text-slate-400'
                      : lockedTool === 'signature'
                      ? 'bg-blue-50 text-blue-700 border-amber-400'
                      : activeTool === 'signature' ||
                        sigDropOpen ||
                        (activeTab === 'format' && formatTool === 'signature')
                      ? 'bg-blue-50 text-blue-700 border-blue-300'
                      : 'border-transparent text-slate-700 hover:bg-slate-100 hover:text-slate-950'
                  }`
            }
          >
            {stacked ? (
              <>
                <span className="flex items-center gap-1.5 min-w-0">
                  <PenTool className="w-3.5 h-3.5 shrink-0" />
                  <span className="tracking-[-0.01em] whitespace-nowrap">Signatures</span>
                </span>
                <span className="flex items-center gap-0.5 shrink-0">
                  {lockedTool === 'signature' && (
                    <span
                      className="text-amber-600 pointer-events-none"
                      title="Locked in multi-use sticky mode"
                    >
                      <Lock className="w-2.5 h-2.5" />
                    </span>
                  )}
                  <ChevronDown className="w-2.5 h-2.5 shrink-0" />
                </span>
              </>
            ) : (
              <>
                {lockedTool === 'signature' && (
                  <span
                    className="absolute top-1 right-1 text-amber-600 pointer-events-none"
                    title="Locked in multi-use sticky mode"
                  >
                    <Lock className="w-2.5 h-2.5" />
                  </span>
                )}
                <span className="flex items-center justify-center w-5 h-5">
                  <PenTool className="w-[17px] h-[17px]" />
                </span>
                <span className="flex items-center gap-0.5 tracking-[-0.01em] whitespace-nowrap">
                  <span>Signatures</span>
                  <ChevronDown className="w-2.5 h-2.5 shrink-0" />
                </span>
              </>
            )}
          </button>
        )}
      </div>
    );
  };

  const stampLockTooltip =
    'Click to place once · Double-click to lock for repeated placement';
  const isStampDropdownFormatTab = activeTab === 'format' && formatTool === 'stamp';
  const handleToggleStampLockFromMenu = (e: React.MouseEvent) => {
    e.stopPropagation();
    clearStampCloseTimer();
    const isStampLocked = lockedTool === 'stamp';
    if (onToggleStampLock) {
      onToggleStampLock({ keepCurrentTab: isStampDropdownFormatTab });
    } else if (isStampLocked) {
      onSelectTool('stamp', false);
    } else {
      const targetStamp = activeStamp || visibleStamps[0] || null;
      if (targetStamp) {
        onSelectStamp(targetStamp, { lock: true, keepCurrentTab: isStampDropdownFormatTab });
      }
    }
  };

  const renderStampsDropdown = (
    mode: 'large' | 'stack-2' | 'stack-3' | 'icon' = 'large',
    isFormatTab = false
  ) => {
    const isIcon = mode === 'icon';
    const stacked = mode === 'stack-2' || mode === 'stack-3';
    const compact = mode === 'stack-3';
    const isStampLocked = lockedTool === 'stamp';
    const openOrToggleStampDropdown = (anchorEl: HTMLElement) => {
      clearStampCloseTimer();
      if (!stampDropOpen) {
        setStampDropPos(computeFixedPos(anchorEl, 268));
        setSigDropOpen(false);
      }
      setStampDropOpen((v) => !v);
    };
    const handleDoubleClickStampButton = () => {
      clearStampCloseTimer();
      setStampDropOpen(false);
      const targetStamp = activeStamp || visibleStamps[0] || null;
      if (targetStamp) {
        onSelectStamp(targetStamp, { lock: true, keepCurrentTab: isFormatTab });
      } else {
        onOpenStampsModal();
      }
    };
    const stampTitle = isReadOnly
      ? 'Disabled in Read-Only mode'
      : activeStamp
      ? `Stamps (${activeStamp.label}) — ${stampLockTooltip}`
      : `Stamps — ${stampLockTooltip}`;

    return (
      <div
        ref={stampWrapRef}
        data-search-target="ribbon-stamps"
        className={`relative shrink-0 ${
          isIcon
            ? 'w-[21px] h-[21px] flex'
            : compact
            ? 'h-[21px] w-full flex'
            : stacked
            ? 'flex-1 min-h-0 flex'
            : ''
        }`}
      >
        {isIcon ? (
          <button
            type="button"
            disabled={isReadOnly}
            title={stampTitle}
            aria-label="Stamps"
            onClick={(e) => {
              if (isReadOnly) return;
              if (e.detail >= 2) return;
              openOrToggleStampDropdown(e.currentTarget);
            }}
            onDoubleClick={() => {
              if (isReadOnly) return;
              handleDoubleClickStampButton();
            }}
            className={`relative w-[21px] h-[21px] flex items-center justify-center rounded transition-colors select-none focus-visible:outline-2 focus-visible:outline-blue-600 ${
              isReadOnly
                ? 'opacity-40 cursor-not-allowed text-slate-400'
                : isStampLocked
                ? 'bg-blue-50 text-blue-700 ring-1 ring-amber-400'
                : activeTool === 'stamp' || stampDropOpen
                ? 'bg-blue-50 text-blue-700 ring-1 ring-blue-300/80'
                : 'text-slate-700 hover:bg-slate-100 hover:text-slate-950'
            }`}
          >
            <Stamp className="w-3.5 h-3.5" />
            {!isReadOnly && isStampLocked && (
              <span
                aria-hidden="true"
                className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-amber-500 ring-1 ring-white pointer-events-none"
              />
            )}
          </button>
        ) : stacked ? (
          <button
            type="button"
            disabled={isReadOnly}
            title={stampTitle}
            onClick={(e) => {
              if (isReadOnly) return;
              if (e.detail >= 2) return;
              openOrToggleStampDropdown(e.currentTarget);
            }}
            onDoubleClick={() => {
              if (isReadOnly) return;
              handleDoubleClickStampButton();
            }}
            className={`relative ${
              compact ? 'h-[21px]' : 'h-full'
            } w-full flex-1 min-w-0 flex items-center justify-between gap-1 px-2 rounded text-[11px] font-medium leading-none transition-colors select-none border ${
              isReadOnly
                ? 'opacity-40 cursor-not-allowed border-transparent text-slate-400'
                : isStampLocked
                ? 'bg-blue-50 text-blue-700 border-amber-400'
                : activeTool === 'stamp' || stampDropOpen
                ? 'bg-blue-50 text-blue-700 border-blue-300'
                : 'border-transparent text-slate-700 hover:bg-slate-100 hover:text-slate-950'
            }`}
          >
            <span className="flex items-center gap-1.5 min-w-0">
              <Stamp className="w-3.5 h-3.5 shrink-0" />
              <span className="tracking-[-0.01em] whitespace-nowrap">Stamps</span>
            </span>
            <span className="flex items-center gap-0.5 shrink-0">
              {!isReadOnly && isStampLocked && (
                <span
                  className="text-amber-600 pointer-events-none"
                  title="Locked in multi-use sticky mode"
                >
                  <Lock className="w-2.5 h-2.5" />
                </span>
              )}
              <ChevronDown className="w-2.5 h-2.5 shrink-0" />
            </span>
          </button>
        ) : (
          <div
            className={`relative flex flex-col w-[64px] h-[64px] rounded-md overflow-hidden select-none shrink-0 border transition-colors ${
              isReadOnly
                ? 'opacity-40 border-transparent text-slate-400'
                : isStampLocked
                ? 'bg-blue-50 text-blue-700 border-amber-400'
                : activeTool === 'stamp' ||
                  stampDropOpen ||
                  (activeTab === 'format' && formatTool === 'stamp')
                ? 'bg-blue-50 text-blue-700 border-blue-300'
                : 'border-transparent text-slate-700 hover:border-slate-200'
            }`}
          >
            <button
              type="button"
              disabled={isReadOnly}
              title={
                isReadOnly
                  ? 'Disabled in Read-Only mode'
                  : isFormatTab && activeTool === 'stamp'
                  ? 'Stamps — Click to turn off and return to Hand · Double-click to lock'
                  : activeStamp
                  ? `Stamps (${activeStamp.label}) — ${stampLockTooltip}`
                  : `Stamps — ${stampLockTooltip}`
              }
              onClick={(e) => {
                if (isReadOnly) return;
                if (e.detail >= 2) return;
                if (isFormatTab && activeTool === 'stamp') {
                  clearStampCloseTimer();
                  setStampDropOpen(false);
                  onSelectTool('stamp', false);
                  return;
                }
                openOrToggleStampDropdown(e.currentTarget);
              }}
              onDoubleClick={() => {
                if (isReadOnly) return;
                handleDoubleClickStampButton();
              }}
              className={`relative flex-[2] w-full flex flex-col items-center justify-center gap-0.5 px-1 text-[11px] font-medium leading-none transition-colors ${
                isReadOnly
                  ? 'cursor-not-allowed text-slate-400'
                  : activeTool === 'stamp' || isStampLocked
                  ? 'bg-blue-50 text-blue-700'
                  : 'hover:bg-slate-100 hover:text-slate-950'
              }`}
            >
              {!isReadOnly && isStampLocked && (
                <span
                  className="absolute top-1 right-1 text-amber-600 pointer-events-none"
                  title="Locked in multi-use sticky mode"
                >
                  <Lock className="w-2.5 h-2.5" />
                </span>
              )}
              <Stamp className="w-[17px] h-[17px]" />
              <span className="tracking-[-0.01em] whitespace-nowrap">Stamps</span>
            </button>
            <div className="h-[18px] w-full flex border-t border-slate-200/80">
              <button
                type="button"
                disabled={isReadOnly}
                title={isReadOnly ? 'Disabled in Read-Only mode' : 'Choose or manage stamps'}
                onClick={(e) => {
                  if (isReadOnly) return;
                  openOrToggleStampDropdown(e.currentTarget);
                }}
                className={`flex-1 min-w-0 w-full h-full flex items-center justify-center gap-0.5 px-1 text-[9.5px] font-semibold leading-none transition-colors ${
                  isReadOnly
                    ? 'cursor-not-allowed bg-slate-50/70 text-slate-400'
                    : stampDropOpen
                    ? 'bg-blue-600 text-white'
                    : 'bg-white/75 text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <ChevronDown className="w-2.5 h-2.5 shrink-0" />
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  const hasFormFieldFontTarget = Boolean(
    activeFillFormField ||
      (effectiveSelectedAnnotations.length > 0
        ? effectiveSelectedAnnotations.some((a) => isFormFieldType(a.type))
        : isFormFieldType(activeTool))
  );
  const allowCustomAnnotationFonts = !hasFormFieldFontTarget;

  const fontFamilySummary = summarizeValues(
    effectiveInlineStyleItems,
    (s) =>
      allowCustomAnnotationFonts
        ? formatFontFamilyDisplayLabel(s.fontFamily)
        : FONT_FAMILY_OPTIONS.find((f) => f.value === normalizeToStandardPdfFontFamily(s.fontFamily))
            ?.label || 'Helvetica',
    { normalizeKey: (v) => v.trim().toLowerCase() }
  );
  const isMixedFontFamily = hasActiveRichTextRuns
    ? fontFamilySummary.isMixed
    : fontFamilySummary.isMixed || richTextMixedKeys.includes('fontFamily');

  const fontSizeEntries: Array<number | 'auto'> = hasActiveRichTextRuns
    ? effectiveInlineStyleItems.map((s) =>
        s.fontSize === 0 ? 'auto' : Math.round((s.fontSize || 12) * 1000) / 1000
      )
    : selectedTextAnnots.flatMap((a): Array<number | 'auto'> => {
        if (
          isTextCapableFormFieldType(a.type) &&
          (Boolean(a.formField?.shrinkToFit) || a.style.fontSize === 0)
        ) {
          return ['auto'];
        }
        return collectResolvedRunStyles(a).map((s) =>
          s.fontSize === 0 ? 'auto' : Math.round((s.fontSize || 12) * 1000) / 1000
        );
      });

  const fontSizeSummary = summarizeValues(fontSizeEntries, (v) => v, {
    normalizeKey: (v) => (v === 'auto' ? '__auto__' : String(v)),
    formatLabel: (v) => (v === 'auto' ? 'Auto' : `${formatTrimmedNumber(v)} pt`),
    sort: (a, b) => {
      if (a === 'auto' && b === 'auto') return 0;
      if (a === 'auto') return -1;
      if (b === 'auto') return 1;
      return a - b;
    },
  });
  const numericUniqueFontSizes = fontSizeSummary.uniqueValues.filter(
    (v): v is number => typeof v === 'number'
  );
  const fontSizeSummaryIncludesAuto = fontSizeSummary.uniqueValues.includes('auto');
  const isMixedFontSize = hasActiveRichTextRuns
    ? fontSizeSummary.isMixed
    : isFormAutoFontMixed || fontSizeSummary.isMixed || richTextMixedKeys.includes('fontSize');
  const fontSizeMixedTooltip = (() => {
    if (fontSizeSummary.isMixed) {
      return `Mixed font sizes: ${fontSizeSummary.tooltipList}`;
    }
    if (isFormAutoFontMixed) {
      const labels = selectedFormTextAnnots.map((a) =>
        Boolean(a.formField?.shrinkToFit) || a.style.fontSize === 0
          ? 'Auto'
          : `${formatTrimmedNumber(Math.round((a.style.fontSize || 12) * 1000) / 1000)} pt`
      );
      return `Mixed font sizes: ${formatMixedListTooltip(labels)}`;
    }
    if (!hasActiveRichTextRuns && richTextMixedKeys.includes('fontSize')) {
      return 'Mixed font sizes';
    }
    return '';
  })();
  const currentFontSizeVal = isMixedFontSize
    ? ''
    : fontSizeEntries.length > 0 && typeof fontSizeSummary.value === 'number'
    ? fontSizeSummary.value
    : Math.round((effectiveStyle.fontSize || 12) * 1000) / 1000;

  const primaryInlineFontFamily =
    effectiveInlineStyleItems.length > 0 && !isMixedFontFamily
      ? effectiveInlineStyleItems[0].fontFamily
      : effectiveStyle.fontFamily;
  const normalizedFontFamily = normalizeToStandardPdfFontFamily(primaryInlineFontFamily);
  const resolvedAnnotationFontFamily = allowCustomAnnotationFonts
    ? resolveAnnotationCssFontFamily(primaryInlineFontFamily)
    : normalizedFontFamily;
  const activeFontLabel = isMixedFontFamily
    ? 'Mixed'
    : fontFamilySummary.value ??
      (allowCustomAnnotationFonts
        ? formatFontFamilyDisplayLabel(primaryInlineFontFamily)
        : FONT_FAMILY_OPTIONS.find((f) => f.value === normalizedFontFamily)?.label || 'Helvetica');

  const boldToggle = summarizeToggle(effectiveInlineStyleItems, (s) => s.fontWeight === 'bold');
  const isBoldMixed = hasActiveRichTextRuns
    ? boldToggle.isMixed
    : boldToggle.isMixed || richTextMixedKeys.includes('fontWeight');
  const isBoldActive =
    effectiveInlineStyleItems.length > 0
      ? !isBoldMixed && boldToggle.allOn
      : effectiveStyle.fontWeight === 'bold';

  const italicToggle = summarizeToggle(effectiveInlineStyleItems, (s) => s.fontStyle === 'italic');
  const isItalicMixed = hasActiveRichTextRuns
    ? italicToggle.isMixed
    : italicToggle.isMixed || richTextMixedKeys.includes('fontStyle');
  const isItalicActive =
    effectiveInlineStyleItems.length > 0
      ? !isItalicMixed && italicToggle.allOn
      : effectiveStyle.fontStyle === 'italic';

  const underlineToggle = summarizeToggle(effectiveInlineStyleItems, (s) => Boolean(s.underline));
  const isUnderlineMixed = hasActiveRichTextRuns
    ? underlineToggle.isMixed
    : underlineToggle.isMixed || richTextMixedKeys.includes('underline');
  const isUnderlineActive =
    effectiveInlineStyleItems.length > 0
      ? !isUnderlineMixed && underlineToggle.allOn
      : Boolean(effectiveStyle.underline);

  const strikeToggle = summarizeToggle(effectiveInlineStyleItems, (s) => Boolean(s.strikethrough));
  const isStrikeMixed = hasActiveRichTextRuns
    ? strikeToggle.isMixed
    : strikeToggle.isMixed || richTextMixedKeys.includes('strikethrough');
  const isStrikeActive =
    effectiveInlineStyleItems.length > 0
      ? !isStrikeMixed && strikeToggle.allOn
      : Boolean(effectiveStyle.strikethrough);

  const supToggle = summarizeToggle(
    effectiveInlineStyleItems,
    (s) => s.textScript === 'superscript'
  );
  const subToggle = summarizeToggle(
    effectiveInlineStyleItems,
    (s) => s.textScript === 'subscript'
  );
  const isSupMixed = supToggle.isMixed;
  const isSubMixed = subToggle.isMixed;
  const isSupActive =
    effectiveInlineStyleItems.length > 0
      ? !isSupMixed && supToggle.allOn
      : effectiveStyle.textScript === 'superscript';
  const isSubActive =
    effectiveInlineStyleItems.length > 0
      ? !isSubMixed && subToggle.allOn
      : effectiveStyle.textScript === 'subscript';

  const textColorSummary = summarizeValues(effectiveInlineStyleItems, (s) =>
    (s.textColor || '#0F172A').trim().toUpperCase()
  );
  const isTextColorMixed = hasActiveRichTextRuns
    ? textColorSummary.isMixed
    : textColorSummary.isMixed || richTextMixedKeys.includes('textColor');
  const effectiveTextColorVal =
    effectiveInlineStyleItems.length > 0 && textColorSummary.value !== undefined
      ? textColorSummary.value
      : (effectiveStyle.textColor || '#0F172A').trim().toUpperCase();

  const textHighlightSummary = summarizeValues(
    effectiveInlineStyleItems,
    (s) => {
      const raw = (s.textHighlightColor || 'transparent').trim();
      return !raw || raw.toLowerCase() === 'transparent' || raw.toLowerCase() === 'none'
        ? 'transparent'
        : raw.toUpperCase();
    },
    { formatLabel: (v) => (v === 'transparent' ? 'None' : v) }
  );
  const isTextHighlightMixed = hasActiveRichTextRuns
    ? textHighlightSummary.isMixed
    : textHighlightSummary.isMixed || richTextMixedKeys.includes('textHighlightColor');
  const effectiveTextHighlightVal =
    effectiveInlineStyleItems.length > 0 && textHighlightSummary.value !== undefined
      ? textHighlightSummary.value
      : effectiveStyle.textHighlightColor || 'transparent';

  const bulletListToggle = summarizeToggle(
    selectedTextAnnots,
    (a) => a.style.listType === 'bullet'
  );
  const numberListToggle = summarizeToggle(
    selectedTextAnnots,
    (a) => a.style.listType === 'number'
  );
  const isBulletListActive =
    selectedTextAnnots.length > 0 ? bulletListToggle.allOn : effectiveStyle.listType === 'bullet';
  const isNumberListActive =
    selectedTextAnnots.length > 0 ? numberListToggle.allOn : effectiveStyle.listType === 'number';
  const canDecreaseIndent =
    selectedTextAnnots.length > 0
      ? selectedTextAnnots.some((a) => (a.style.textIndentLevel ?? 0) > 0)
      : (effectiveStyle.textIndentLevel ?? 0) > 0;
  const canIncreaseIndent =
    selectedTextAnnots.length > 0
      ? selectedTextAnnots.some((a) => (a.style.textIndentLevel ?? 0) < 6)
      : (effectiveStyle.textIndentLevel ?? 0) < 6;

  const hAlignLabels: Record<string, string> = {
    left: 'Left',
    center: 'Center',
    right: 'Right',
    justify: 'Justify',
  };
  const textAlignSummary = summarizeValues(
    selectedTextAnnots,
    (a) => a.style.textAlign || 'left',
    { formatLabel: (v) => hAlignLabels[v] || v }
  );
  const vAlignLabels: Record<string, string> = {
    top: 'Top',
    middle: 'Middle',
    bottom: 'Bottom',
  };
  const verticalAlignSummary = summarizeValues(
    selectedTextAnnots,
    (a) => a.style.verticalAlign || 'top',
    { formatLabel: (v) => vAlignLabels[v] || v }
  );

  const annotSystemFontGroups = useMemo(() => {
    const byKey = new Map<
      string,
      {
        key: string;
        label: string;
        representative: SystemFontEntry;
        customVariants: SystemFontEntry[];
        hasCustom: boolean;
        stretchBadge: string | null;
        searchTerms: string[];
      }
    >();

    for (const font of flatEditSystemFonts) {
      const label = (font.displayName || font.family || '').trim();
      if (!label) continue;
      const key = label.toLowerCase();
      const score = (e: SystemFontEntry) =>
        (e.source === 'custom' ? -10000 : 0) +
        Math.abs((e.weight ?? 400) - 400) +
        (e.italic ? 500 : 0);
      const stretchBadge =
        font.stretch &&
        font.stretch.toLowerCase() !== 'normal' &&
        !label.toLowerCase().includes(font.stretch.toLowerCase())
          ? font.stretch
          : null;
      const terms = [label, font.family, font.stretch || '', font.postScriptName].filter(Boolean);

      const existing = byKey.get(key);
      if (!existing) {
        byKey.set(key, {
          key,
          label,
          representative: font,
          customVariants: font.source === 'custom' ? [font] : [],
          hasCustom: font.source === 'custom',
          stretchBadge,
          searchTerms: terms,
        });
      } else {
        if (font.source === 'custom') {
          existing.hasCustom = true;
          if (!existing.customVariants.some((v) => v.id === font.id)) {
            existing.customVariants.push(font);
          }
        }
        if (!existing.stretchBadge && stretchBadge) existing.stretchBadge = stretchBadge;
        for (const t of terms) {
          if (!existing.searchTerms.includes(t)) existing.searchTerms.push(t);
        }
        if (score(font) < score(existing.representative)) {
          existing.representative = font;
        }
      }
    }

    return Array.from(byKey.values()).sort((a, b) => {
      if (a.hasCustom !== b.hasCustom) return a.hasCustom ? -1 : 1;
      return a.label.localeCompare(b.label);
    });
  }, [flatEditSystemFonts]);

  const filteredAnnotStandardFonts = useMemo(() => {
    const q = annotFontSearch.trim().toLowerCase();
    if (!q) return FONT_FAMILY_OPTIONS;
    const qCompact = q.replace(/\s+/g, '');
    return FONT_FAMILY_OPTIONS.filter((f) => {
      const lower = f.label.toLowerCase();
      return lower.includes(q) || lower.replace(/\s+/g, '').includes(qCompact);
    });
  }, [annotFontSearch]);

  const filteredAnnotSystemFonts = useMemo(() => {
    const q = annotFontSearch.trim().toLowerCase();
    if (!q) return annotSystemFontGroups;
    const qCompact = q.replace(/\s+/g, '');
    return annotSystemFontGroups.filter((group) =>
      group.searchTerms.some((term) => {
        const lower = term.toLowerCase();
        return lower.includes(q) || lower.replace(/\s+/g, '').includes(qCompact);
      })
    );
  }, [annotSystemFontGroups, annotFontSearch]);

  const handleLoadAnnotFontFromDropdown = async () => {
    if (!onLoadFlatEditFontFile || loadingAnnotFontFile) return;
    setLoadingAnnotFontFile(true);
    try {
      const loaded = await onLoadFlatEditFontFile();
      if (loaded) {
        const extraChars = selectedAnnotations
          .flatMap((a) => [
            a.text || '',
            a.formField?.defaultValue || '',
            ...(a.runs ? a.runs.map((r) => r.text || '') : []),
          ])
          .join('');
        await registerCustomFlatEditFontFace(loaded, extraChars);
        const label = (loaded.displayName || loaded.family || '').trim();
        if (label) {
          applyRibbonStylePatch({ fontFamily: resolveAnnotationCssFontFamily(label) });
        }
        setFontDropOpen(false);
        onRestoreRichTextFocus?.();
      }
    } finally {
      setLoadingAnnotFontFile(false);
    }
  };

  const handleToolbarMouseDownCapture = (e: React.MouseEvent<HTMLElement>) => {
    markRibbonPointerInteraction();
    const target = e.target as HTMLElement | null;
    if (!target) return;
    const isNativeInputOrSelect = Boolean(
      target.closest('input, select, textarea, option, [contenteditable="true"]')
    );
    const activeEl = document.activeElement as HTMLElement | null;
    const isInlineTextEditorActive = Boolean(
      activeEl &&
        (activeEl.dataset?.richTextEditor === 'true' ||
          (activeEl.hasAttribute('data-form-field-id') &&
            (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA')))
    );
    if (!isNativeInputOrSelect && isInlineTextEditorActive) {
      e.preventDefault();
    }
  };

  const matchingPresetIdx = isMeasureScaleMixed
    ? -1
    : SCALE_PRESETS.findIndex(
        (p) =>
          p.scale.paperValue === effectiveDistanceScale.paperValue &&
          p.scale.paperUnit === effectiveDistanceScale.paperUnit &&
          p.scale.realValue === effectiveDistanceScale.realValue &&
          p.scale.realUnit === effectiveDistanceScale.realUnit
      );

  const renderDistanceScaleInputs = (compact?: boolean) => (
    <div className={`flex items-center gap-2 ${compact ? 'text-[11px]' : ''}`}>
      <select
        aria-label="Scale preset"
        title={isMeasureScaleMixed ? measureScaleMixedTooltip : 'Scale Preset'}
        value={isMeasureScaleMixed ? '__mixed__' : matchingPresetIdx >= 0 ? String(matchingPresetIdx) : 'custom'}
        onChange={(e) => {
          const idx = Number(e.target.value);
          if (!Number.isNaN(idx) && SCALE_PRESETS[idx]) {
            onDistanceScaleChange({ ...SCALE_PRESETS[idx].scale });
          }
        }}
        className={`px-2 py-1 text-xs bg-slate-50 border border-slate-300 rounded ${
          isMeasureScaleMixed ? 'text-slate-500 italic' : 'text-slate-800'
        }`}
      >
        {isMeasureScaleMixed && (
          <option value="__mixed__" disabled>
            Mixed
          </option>
        )}
        {SCALE_PRESETS.map((p, i) => (
          <option key={p.label} value={String(i)}>
            {p.label}
          </option>
        ))}
        <option value="custom">Custom Scale</option>
      </select>

      <div className="flex items-center gap-1 bg-slate-50 border border-slate-300 rounded px-1.5 py-0.5">
        <input
          type="text"
          inputMode="decimal"
          aria-label="Paper distance value"
          title={
            measurePaperValSummary.isMixed
              ? `Mixed paper values: ${measurePaperValSummary.tooltipList}`
              : 'Paper distance value'
          }
          placeholder="—"
          value={
            measurePaperValFocused
              ? measurePaperValDraft
              : measurePaperValSummary.isMixed
              ? ''
              : formatTrimmedNumber(effectiveDistanceScale.paperValue)
          }
          onFocus={(e) => {
            measurePaperValDirtyRef.current = false;
            measurePaperValCancelBlurRef.current = false;
            setMeasurePaperValDraft(
              measurePaperValSummary.isMixed
                ? ''
                : formatTrimmedNumber(effectiveDistanceScale.paperValue)
            );
            setMeasurePaperValFocused(true);
            const el = e.currentTarget;
            window.requestAnimationFrame(() => {
              if (document.activeElement === el) el.select();
            });
          }}
          onChange={(e) => {
            measurePaperValDirtyRef.current = true;
            setMeasurePaperValDraft(e.target.value);
          }}
          onBlur={() => {
            setMeasurePaperValFocused(false);
            commitMeasurePaperValDraft(measurePaperValDraft);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commitMeasurePaperValDraft(measurePaperValDraft);
              measurePaperValCancelBlurRef.current = true;
              e.currentTarget.blur();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              measurePaperValCancelBlurRef.current = true;
              measurePaperValDirtyRef.current = false;
              setMeasurePaperValDraft(
                measurePaperValSummary.isMixed
                  ? ''
                  : formatTrimmedNumber(effectiveDistanceScale.paperValue)
              );
              setMeasurePaperValFocused(false);
              e.currentTarget.blur();
            }
          }}
          className="w-14 px-1 py-0.5 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-500"
        />
        <select
          aria-label="Paper unit"
          title={
            measurePaperUnitSummary.isMixed
              ? `Mixed paper units: ${measurePaperUnitSummary.tooltipList}`
              : 'Paper unit'
          }
          value={measurePaperUnitSummary.isMixed ? '__mixed__' : effectiveDistanceScale.paperUnit}
          onChange={(e) => {
            if (e.target.value === '__mixed__') return;
            onDistanceScaleChange({
              paperUnit: e.target.value as PaperUnit,
            });
          }}
          className={`text-xs font-mono bg-transparent focus:outline-none ${
            measurePaperUnitSummary.isMixed ? 'text-slate-500 italic' : 'text-slate-700'
          }`}
        >
          {measurePaperUnitSummary.isMixed && (
            <option value="__mixed__" disabled>
              Mixed
            </option>
          )}
          <option value="in">in</option>
          <option value="mm">mm</option>
          <option value="cm">cm</option>
          <option value="pt">pt</option>
        </select>

        <span className="text-slate-400 px-1 font-mono">=</span>

        <input
          type="text"
          inputMode="decimal"
          aria-label="Real-world distance value"
          title={
            measureRealValSummary.isMixed
              ? `Mixed real-world values: ${measureRealValSummary.tooltipList}`
              : 'Real-world distance value'
          }
          placeholder="—"
          value={
            measureRealValFocused
              ? measureRealValDraft
              : measureRealValSummary.isMixed
              ? ''
              : formatTrimmedNumber(effectiveDistanceScale.realValue)
          }
          onFocus={(e) => {
            measureRealValDirtyRef.current = false;
            measureRealValCancelBlurRef.current = false;
            setMeasureRealValDraft(
              measureRealValSummary.isMixed
                ? ''
                : formatTrimmedNumber(effectiveDistanceScale.realValue)
            );
            setMeasureRealValFocused(true);
            const el = e.currentTarget;
            window.requestAnimationFrame(() => {
              if (document.activeElement === el) el.select();
            });
          }}
          onChange={(e) => {
            measureRealValDirtyRef.current = true;
            setMeasureRealValDraft(e.target.value);
          }}
          onBlur={() => {
            setMeasureRealValFocused(false);
            commitMeasureRealValDraft(measureRealValDraft);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commitMeasureRealValDraft(measureRealValDraft);
              measureRealValCancelBlurRef.current = true;
              e.currentTarget.blur();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              measureRealValCancelBlurRef.current = true;
              measureRealValDirtyRef.current = false;
              setMeasureRealValDraft(
                measureRealValSummary.isMixed
                  ? ''
                  : formatTrimmedNumber(effectiveDistanceScale.realValue)
              );
              setMeasureRealValFocused(false);
              e.currentTarget.blur();
            }
          }}
          className="w-14 px-1 py-0.5 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-500"
        />
        <select
          aria-label="Real-world unit"
          title={
            measureRealUnitSummary.isMixed
              ? `Mixed real-world units: ${measureRealUnitSummary.tooltipList}`
              : 'Real-world unit'
          }
          value={measureRealUnitSummary.isMixed ? '__mixed__' : effectiveDistanceScale.realUnit}
          onChange={(e) => {
            if (e.target.value === '__mixed__') return;
            onDistanceScaleChange({
              realUnit: e.target.value as DistanceUnit,
            });
          }}
          className={`text-xs font-mono bg-transparent focus:outline-none ${
            measureRealUnitSummary.isMixed ? 'text-slate-500 italic' : 'text-slate-700'
          }`}
        >
          {measureRealUnitSummary.isMixed && (
            <option value="__mixed__" disabled>
              Mixed
            </option>
          )}
          <option value="in">in</option>
          <option value="ft">ft</option>
          <option value="mm">mm</option>
          <option value="cm">cm</option>
          <option value="m">m</option>
          <option value="pt">pt</option>
        </select>
      </div>
    </div>
  );

  const renderQuickTagMedium = () => (
    <div
      ref={quickTagWrapRef}
      className="min-w-[108px] w-full flex items-center gap-0.5 h-[21px]"
    >
      <input
        type="text"
        value={quickTagText}
        onChange={(e) => setQuickTagText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            const created = onCreateQuickTag?.(quickTagText);
            if (created) {
              setQuickTagText('');
            }
          } else if (e.key === 'Escape') {
            e.currentTarget.blur();
          }
        }}
        disabled={numPages === 0 || isReadOnly}
        placeholder="Tag..."
        title={
          isReadOnly
            ? 'Disabled in Read-Only mode'
            : 'Type short tag text and press Enter to place centered at top of current page'
        }
        aria-label="Quick tag input"
        className="w-0 min-w-0 flex-1 h-full px-1.5 text-[11px] bg-white border border-slate-300 rounded text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-400/50 disabled:opacity-45 disabled:cursor-not-allowed disabled:bg-slate-100"
      />
      <button
        ref={quickTagBtnRef}
        type="button"
        data-search-target="ribbon-quick-tag-settings"
        disabled={isReadOnly}
        onClick={() => {
          if (isReadOnly) return;
          if (!quickTagOpen && quickTagBtnRef.current) {
            setQuickTagPos(computeFixedPos(quickTagBtnRef.current, 268));
          }
          setQuickTagOpen((v) => !v);
        }}
        title={
          isReadOnly
            ? 'Disabled in Read-Only mode'
            : 'Quick Tag Settings (top margin, font size, color, background)'
        }
        aria-label="Quick Tag settings"
        aria-expanded={quickTagOpen}
        className={`h-full w-[20px] flex items-center justify-center rounded border transition-colors shrink-0 ${
          isReadOnly
            ? 'opacity-40 cursor-not-allowed bg-white text-slate-400 border-slate-200'
            : quickTagOpen
            ? 'bg-blue-50 text-blue-700 border-blue-300'
            : 'bg-white text-slate-600 border-slate-300 hover:text-slate-900 hover:bg-slate-100'
        }`}
      >
        <SlidersHorizontal className="w-3 h-3" />
      </button>
    </div>
  );

  const packedHomeColumns = useMemo(
    () =>
      packMainRibbonEntries(activeHomeEntries, {
        showFixForm: showFixFormInHomeTab,
      }),
    [activeHomeEntries, showFixFormInHomeTab]
  );

  const openPagesPanelFromRibbonEl = (el: HTMLElement | null) => {
    const rect = el?.getBoundingClientRect();
    const panelWidth = 312;
    const left = rect
      ? Math.max(8, Math.min(rect.left, window.innerWidth - panelWidth - 8))
      : 24;
    const top = rect
      ? Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 64))
      : 120;
    onTogglePagesPanel?.({ left, top }, 'ribbon-pages-btn');
  };

  const buildHomeItemSpec = (
    id: MainRibbonItemId,
    role: 'large' | 'split-top' | 'split-sub' | 'medium' | 'icon'
  ): LargeSplitSlotConfig | null => {
    const iconCls =
      role === 'large'
        ? 'w-[18px] h-[18px]'
        : role === 'split-top'
        ? 'w-[17px] h-[17px]'
        : 'w-3.5 h-3.5';

    const openSavedTextFromEl = (el: HTMLElement) => {
      if (isReadOnly) return;
      const anchorEl =
        el.closest<HTMLElement>('[data-saved-text-anchor-container="true"]') || el;
      const rect = anchorEl.getBoundingClientRect();
      onToggleSavedTextWidget({
        left: Math.max(8, Math.min(rect.left, window.innerWidth - 328)),
        top: rect.bottom + 4,
      });
    };

    const toggleSignatureDropdownFromEl = (el: HTMLElement) => {
      if (isReadOnly) return;
      if (!sigDropOpen) {
        setSigDropPos(computeFixedPos(el, 268));
        setStampDropOpen(false);
      }
      setSigDropOpen((v) => !v);
    };

    const toggleStampDropdownFromEl = (el: HTMLElement) => {
      if (isReadOnly) return;
      if (!stampDropOpen) {
        setStampDropPos(computeFixedPos(el, 268));
        setSigDropOpen(false);
      }
      setStampDropOpen((v) => !v);
    };

    switch (id) {
      case 'typewriter':
        return {
          icon: <Keyboard className={iconCls} />,
          label: 'Typewriter',
          subLabel: 'Typewriter',
          subShortLabel: 'Type',
          searchTarget: 'ribbon-typewriter',
          title: isReadOnly
            ? 'Disabled in Read-Only mode'
            : 'Typewriter — Click to place once, double-click to lock',
          disabled: isReadOnly,
          active: !isReadOnly && activeTool === 'typewriter',
          locked: !isReadOnly && lockedTool === 'typewriter',
          onClick: (e) => onSelectTool('typewriter', e.detail >= 2),
          onDoubleClick: () => onLockTool('typewriter'),
        };

      case 'signature':
        return {
          icon: <PenTool className={iconCls} />,
          label: 'Signatures',
          subLabel: 'Signatures',
          subShortLabel: 'Sign',
          searchTarget: 'ribbon-signatures',
          hasChevron: true,
          title: isReadOnly
            ? 'Disabled in Read-Only mode'
            : activeSignature
            ? `Signatures (${activeSignature.label}) — Click to choose or edit`
            : 'Signatures — Choose or manage signatures',
          disabled: isReadOnly,
          active: !isReadOnly && (activeTool === 'signature' || sigDropOpen),
          locked: !isReadOnly && lockedTool === 'signature',
          wrapRef: sigWrapRef,
          onClick: (e) => toggleSignatureDropdownFromEl(e.currentTarget),
        };

      case 'stamp':
        return {
          icon: <Stamp className={iconCls} />,
          label: 'Stamps',
          subLabel: 'Stamps',
          subShortLabel: 'Stamp',
          searchTarget: 'ribbon-stamps',
          hasChevron: true,
          title: isReadOnly
            ? 'Disabled in Read-Only mode'
            : activeStamp
            ? `Stamps (${activeStamp.label}) — Click to choose or edit`
            : 'Stamps — Choose or manage stamps',
          disabled: isReadOnly,
          active: !isReadOnly && (activeTool === 'stamp' || stampDropOpen),
          locked: !isReadOnly && lockedTool === 'stamp',
          wrapRef: stampWrapRef,
          onClick: (e) => toggleStampDropdownFromEl(e.currentTarget),
        };

      case 'highlight':
        return {
          icon: <Highlighter className={iconCls} />,
          label: role === 'large' || role === 'split-top' ? 'Highlight' : 'Text Highlight',
          subLabel: 'Highlight',
          subShortLabel: 'Text HL',
          searchTarget: 'ribbon-text-highlight',
          title: isReadOnly
            ? 'Disabled in Read-Only mode'
            : 'Text Highlight — Highlight selected text, or drag over text (double-click to lock)',
          disabled: isReadOnly,
          active: !isReadOnly && activeTool === 'highlight',
          locked: !isReadOnly && lockedTool === 'highlight',
          onMouseDown: (e) => e.preventDefault(),
          onClick: (e) => onSelectTool('highlight', e.detail >= 2),
          onDoubleClick: () => onLockTool('highlight'),
        };

      case 'area-highlight':
        return {
          icon: <SquareDashed className={iconCls} />,
          label: role === 'large' || role === 'split-top' ? 'Area HL' : 'Area Highlight',
          subLabel: 'Area HL',
          subShortLabel: 'Area',
          searchTarget: 'ribbon-area-highlight',
          title: isReadOnly
            ? 'Disabled in Read-Only mode'
            : 'Area Highlight — Box selected text, or drag translucent box (double-click to lock)',
          disabled: isReadOnly,
          active: !isReadOnly && activeTool === 'area-highlight',
          locked: !isReadOnly && lockedTool === 'area-highlight',
          onMouseDown: (e) => e.preventDefault(),
          onClick: (e) => onSelectTool('area-highlight', e.detail >= 2),
          onDoubleClick: () => onLockTool('area-highlight'),
        };

      case 'search-highlight':
        return {
          icon: <SearchCheck className={iconCls} />,
          label: role === 'large' || role === 'split-top' ? 'Search HL' : 'Search & Highlight',
          subLabel: 'Search HL',
          subShortLabel: 'Search',
          searchTarget: 'ribbon-search-highlight',
          title: 'Search text and highlight matches (Ctrl+F)',
          active: searchBarOpen,
          onClick: onToggleSearchBar,
        };

      case 'rect':
        return {
          icon: <Square className={iconCls} />,
          label: 'Rectangle',
          subLabel: 'Rectangle',
          subShortLabel: 'Rect',
          searchTarget: 'ribbon-rect',
          title: isReadOnly
            ? 'Disabled in Read-Only mode'
            : 'Draw Rectangle (double-click to lock)',
          disabled: isReadOnly,
          active: !isReadOnly && activeTool === 'rect',
          locked: !isReadOnly && lockedTool === 'rect',
          onClick: (e) => onSelectTool('rect', e.detail >= 2),
          onDoubleClick: () => onLockTool('rect'),
        };

      case 'arrow':
        return {
          icon: <ArrowUpRight className={iconCls} />,
          label: 'Arrow',
          subLabel: 'Arrow',
          subShortLabel: 'Arrow',
          searchTarget: 'ribbon-arrow',
          title: isReadOnly
            ? 'Disabled in Read-Only mode'
            : 'Draw Arrow (double-click to lock)',
          disabled: isReadOnly,
          active: !isReadOnly && activeTool === 'arrow',
          locked: !isReadOnly && lockedTool === 'arrow',
          onClick: (e) => onSelectTool('arrow', e.detail >= 2),
          onDoubleClick: () => onLockTool('arrow'),
        };

      case 'line':
        return {
          icon: <Minus className={iconCls} />,
          label: 'Line',
          subLabel: 'Line',
          subShortLabel: 'Line',
          searchTarget: 'ribbon-line',
          title: isReadOnly
            ? 'Disabled in Read-Only mode'
            : 'Draw Line (double-click to lock)',
          disabled: isReadOnly,
          active: !isReadOnly && activeTool === 'line',
          locked: !isReadOnly && lockedTool === 'line',
          onClick: (e) => onSelectTool('line', e.detail >= 2),
          onDoubleClick: () => onLockTool('line'),
        };

      case 'oval':
        return {
          icon: <Circle className={iconCls} />,
          label: 'Oval',
          subLabel: 'Oval',
          subShortLabel: 'Oval',
          searchTarget: 'ribbon-oval',
          title: isReadOnly
            ? 'Disabled in Read-Only mode'
            : 'Draw Oval / Ellipse (double-click to lock)',
          disabled: isReadOnly,
          active: !isReadOnly && activeTool === 'oval',
          locked: !isReadOnly && lockedTool === 'oval',
          onClick: (e) => onSelectTool('oval', e.detail >= 2),
          onDoubleClick: () => onLockTool('oval'),
        };

      case 'cloud':
        return {
          icon: <Cloud className={iconCls} />,
          label: 'Cloud',
          subLabel: 'Cloud',
          subShortLabel: 'Cloud',
          searchTarget: 'ribbon-cloud',
          title: isReadOnly
            ? 'Disabled in Read-Only mode'
            : 'Draw Revision Cloud (double-click to lock)',
          disabled: isReadOnly,
          active: !isReadOnly && activeTool === 'cloud',
          locked: !isReadOnly && lockedTool === 'cloud',
          onClick: (e) => onSelectTool('cloud', e.detail >= 2),
          onDoubleClick: () => onLockTool('cloud'),
        };

      case 'callout':
        return {
          icon: <MessageSquare className={iconCls} />,
          label: 'Callout',
          subLabel: 'Callout',
          subShortLabel: 'Callout',
          searchTarget: 'ribbon-callout',
          title: isReadOnly
            ? 'Disabled in Read-Only mode'
            : 'Place Callout with Leader Arrow (double-click to lock)',
          disabled: isReadOnly,
          active: !isReadOnly && activeTool === 'callout',
          locked: !isReadOnly && lockedTool === 'callout',
          onClick: (e) => onSelectTool('callout', e.detail >= 2),
          onDoubleClick: () => onLockTool('callout'),
        };

      case 'textbox':
        return {
          icon: <TextCursorInput className={iconCls} />,
          label: 'Textbox',
          subLabel: 'Textbox',
          subShortLabel: 'Text',
          searchTarget: 'ribbon-textbox',
          title: isReadOnly
            ? 'Disabled in Read-Only mode'
            : 'Draw Bordered Textbox (double-click to lock)',
          disabled: isReadOnly,
          active: !isReadOnly && activeTool === 'textbox',
          locked: !isReadOnly && lockedTool === 'textbox',
          onClick: (e) => onSelectTool('textbox', e.detail >= 2),
          onDoubleClick: () => onLockTool('textbox'),
        };

      case 'fix-scan':
        return {
          icon: <ScanText className={iconCls} />,
          label: ocrRunning || deskewRunning ? 'Fixing Scan' : 'Fix Scan',
          subLabel: ocrRunning || deskewRunning ? 'Fixing' : 'Fix Scan',
          subShortLabel: 'Scan',
          searchTarget: 'ribbon-fix-scan',
          title: isReadOnly
            ? 'Disabled in Read-Only mode'
            : 'Fix Scan — Run or revert orientation, deskew, and OCR on selected or all pages',
          disabled: isReadOnly,
          active: !isReadOnly && (ocrRunning || deskewRunning),
          onClick: onOpenFixScanModal,
        };

      case 'distance':
        return {
          icon: <Ruler className={iconCls} />,
          label: 'Measure',
          subLabel: 'Measure',
          subShortLabel: 'Meas',
          searchTarget: 'ribbon-measure',
          title: isReadOnly
            ? 'Disabled in Read-Only mode'
            : 'Measure Tool — Click to place once, double-click to lock',
          disabled: isReadOnly,
          active: !isReadOnly && activeTool === 'distance',
          locked: !isReadOnly && lockedTool === 'distance',
          onClick: (e) => onSelectTool('distance', e.detail >= 2),
          onDoubleClick: () => onLockTool('distance'),
        };

      case 'insert-pages':
        return {
          icon: <FilePlus2 className={iconCls} />,
          label: insertionMode ? 'Inserting' : 'Insert',
          subLabel: insertionMode ? 'Inserting' : 'Insert',
          subShortLabel: 'Insert',
          searchTarget: 'ribbon-insert-pages',
          dangerGlow: !isReadOnly && insertionMode,
          active: !isReadOnly && insertionMode,
          title: isReadOnly
            ? 'Disabled in Read-Only mode'
            : insertionMode
            ? 'Insertion Mode Active — Click to Import or Turn Off'
            : 'Insert Blank Page or Merge PDF',
          disabled: isBusy || isReadOnly,
          onClick: () =>
            insertionMode && onOpenInsertionModeModal
              ? onOpenInsertionModeModal()
              : onOpenInsertModal(),
        };

      case 'delete-pages':
        return {
          icon: <Trash2 className={iconCls} />,
          label: 'Delete',
          subLabel: 'Delete',
          subShortLabel: 'Del',
          searchTarget: 'ribbon-delete-pages',
          title: isReadOnly
            ? 'Disabled in Read-Only mode'
            : 'Delete Pages from Document',
          disabled: isBusy || isReadOnly,
          onClick: onOpenDeleteModal,
        };

      case 'extract-pages':
        return {
          icon: <FileOutput className={iconCls} />,
          label: 'Extract',
          subLabel: 'Extract',
          subShortLabel: 'Ext',
          searchTarget: 'ribbon-extract-pages',
          title: 'Extract Pages as New PDF',
          disabled: isBusy,
          onClick: onOpenExtractModal,
        };

      case 'snapshot':
        return {
          icon: <Camera className={iconCls} />,
          label: 'Snapshot',
          subLabel: 'Snapshot',
          subShortLabel: 'Snap',
          searchTarget: 'ribbon-snapshot',
          title: 'Snapshot Tool — Drag region to capture 1:1 PNG (double-click to lock)',
          active: activeTool === 'snapshot',
          locked: lockedTool === 'snapshot',
          onClick: (e) => onSelectTool('snapshot', e.detail >= 2),
          onDoubleClick: () => onLockTool('snapshot'),
        };

      case 'clipboard':
        return {
          icon: <Clipboard className={iconCls} />,
          label: 'Clipboard',
          subLabel: 'Clipboard',
          subShortLabel: 'Clip',
          searchTarget: 'ribbon-clipboard',
          title: clipboard
            ? 'Clipboard Controls — Has items (View history, copy, or paste)'
            : 'Clipboard Controls — View history, copy, or paste items',
          active: Boolean(clipboard),
          indicatorDot: Boolean(clipboard),
          indicatorDotTitle: 'Clipboard has items',
          onClick: onOpenClipboardPopover,
        };

      case 'email-compress':
        return {
          icon: <Mail className={iconCls} />,
          label: 'Email PDF',
          subLabel: 'Email PDF',
          subShortLabel: 'Email',
          searchTarget: 'ribbon-email-compress',
          title: 'Email & Compress PDF — Save, attach, compress, and copy or drag into email',
          disabled: isBusy || numPages === 0,
          onClick: () => onOpenEmailModal?.(),
        };

      case 'create-forms':
        return {
          icon: <FormInput className={iconCls} />,
          label: 'Create Forms',
          subLabel: 'Create Forms',
          subShortLabel: 'Forms',
          searchTarget: 'ribbon-create-forms',
          title: isReadOnly
            ? 'Disabled in Read-Only mode'
            : isFormMode
            ? 'Form Mode active — Switch to Form Fields tab'
            : 'Enter Form Mode to create, move & configure interactive form fields',
          active: !isReadOnly && isFormMode,
          disabled: isBusy || isReadOnly,
          onClick: () => onEnterFormMode?.(),
        };

      case 'flat-edit': {
        const flatEditDisabled = isBusy || isReadOnly || isFormMode;
        return {
          icon: <FilePenLine className={iconCls} />,
          label: 'Edit Flat PDF',
          subLabel: 'Edit Flat PDF',
          subShortLabel: 'Edit PDF',
          searchTarget: 'ribbon-flat-edit',
          title: isReadOnly
            ? 'Disabled in Read-Only mode'
            : isFormMode
            ? 'Unavailable in Form Mode — exit Form Mode to edit flat PDF objects'
            : 'Edit Flat PDF — Click to select, move, resize, delete, or edit native PDF text, images & shapes',
          active: !flatEditDisabled && activeTool === 'flat-edit',
          disabled: flatEditDisabled,
          onClick: () => {
            if (flatEditDisabled) return;
            onSelectTool('flat-edit');
          },
        };
      }

      case 'fix-form': {
        const fixFormDisabled = isBusy || isReadOnly;
        return {
          icon: (
            <Wand2
              className={`${iconCls} ${
                isFixFormApplied && !isReadOnly ? 'text-emerald-600' : ''
              }`}
            />
          ),
          label: 'Fix Form',
          subLabel: 'Fix Form',
          subShortLabel: 'Fix',
          searchTarget: 'ribbon-fix-form',
          title: isReadOnly
            ? 'Disabled in Read-Only mode'
            : isFixFormApplied
            ? 'Form layout adjusted — click to view changes or restore original'
            : 'Fix Form — Adjust single-line text field alignment, height, and font size to match the printed form',
          disabled: fixFormDisabled,
          active: !isReadOnly && isFixFormApplied,
          emeraldActive: !isReadOnly && isFixFormApplied,
          indicatorDot: !isReadOnly && isFixFormApplied,
          indicatorDotColorClass: 'bg-emerald-500',
          indicatorDotTitle: 'Form layout adjusted',
          onClick: () => {
            if (fixFormDisabled) return;
            onOpenFixFormModal?.();
          },
        };
      }

      case 'checkmark': {
        const isCheckmarkShortcutActive =
          !isReadOnly &&
          activeTool === 'stamp' &&
          activeStamp?.id === effectiveCheckmarkStamp.id;
        const isCheckmarkShortcutLocked =
          !isReadOnly &&
          lockedTool === 'stamp' &&
          activeStamp?.id === effectiveCheckmarkStamp.id;
        return {
          icon: <Check className={iconCls} />,
          label: 'Checkmark',
          subLabel: 'Checkmark',
          subShortLabel: 'Check',
          searchTarget: 'ribbon-checkmark',
          title: isReadOnly
            ? 'Disabled in Read-Only mode'
            : `Checkmark (${effectiveCheckmarkStamp.label}) — Click to place once, double-click to lock sticky mode`,
          disabled: isReadOnly,
          active: isCheckmarkShortcutActive,
          locked: isCheckmarkShortcutLocked,
          onClick: (e) => {
            if (isReadOnly) return;
            if (e.detail >= 2) {
              onSelectStamp(effectiveCheckmarkStamp, { lock: true });
            } else {
              onSelectStamp(effectiveCheckmarkStamp);
            }
          },
          onDoubleClick: () => {
            if (isReadOnly) return;
            onSelectStamp(effectiveCheckmarkStamp, { lock: true });
          },
        };
      }

      case 'ink': {
        const inkToolId = 'ink' as unknown as ToolId;
        return {
          icon: <Pencil className={iconCls} />,
          label: 'Pen Draw',
          subLabel: 'Pen Draw',
          subShortLabel: 'Pen',
          searchTarget: 'ribbon-ink',
          title: isReadOnly
            ? 'Disabled in Read-Only mode'
            : 'Pen / Freehand Draw (not yet available for interactive drawing)',
          disabled: true,
          active: !isReadOnly && activeTool === inkToolId,
          onClick: () => {},
        };
      }

      case 'pages-panel':
        return {
          icon: <Layers className={iconCls} />,
          label: 'Pages',
          subLabel: 'Pages',
          subShortLabel: 'Pages',
          searchTarget: 'ribbon-pages-panel',
          title: 'Open floating Pages panel to inspect, jump to, and reorder pages',
          disabled: numPages === 0,
          active: pagesPanelOpen,
          dataAttrs:
            role === 'split-top'
              ? undefined
              : {
                  'data-pages-panel-trigger': 'true',
                  'data-pages-panel-trigger-id': 'ribbon-pages-btn',
                },
          onClick: (e) => {
            if (role === 'split-top') {
              openPagesPanelFromRibbonEl(pagesSplitRef.current || e.currentTarget);
            } else {
              openPagesPanelFromRibbonEl(e.currentTarget);
            }
          },
        };

      case 'page-queue':
        return {
          icon: <ListOrdered className={iconCls} />,
          label:
            role === 'medium' && !pageQueueModeActive && pageQueueCount > 0
              ? `Queue (${pageQueueCount})`
              : 'Queue',
          subLabel: 'Queue',
          subShortLabel: 'Queue',
          searchTarget: 'ribbon-page-queue',
          title: isReadOnly
            ? 'Disabled in Read-Only mode'
            : 'Page Queue — Counts pages; useful for printing, extracting, deleting, rotating, or handing off sheet sets',
          disabled: numPages === 0 || isReadOnly,
          active: !isReadOnly && pageQueueModeActive,
          dangerGlow: !isReadOnly && pageQueueModeActive,
          badgeCount:
            role !== 'medium' && !pageQueueModeActive && pageQueueCount > 0
              ? pageQueueCount
              : undefined,
          badgeTitle:
            pageQueueCount > 0
              ? `${pageQueueCount} saved page ${pageQueueCount === 1 ? 'queue' : 'queues'} on this PDF`
              : undefined,
          indicatorDot: role === 'medium' || role === 'icon'
            ? !isReadOnly && !pageQueueModeActive && pageQueueCount > 0
            : false,
          dataAttrs: {
            'data-page-queue-trigger': 'true',
          },
          onClick: () => {
            if (isReadOnly) return;
            onTogglePageQueueMode?.();
          },
        };

      case 'saved-text':
        return {
          icon: <FileText className={iconCls} />,
          label: savedTextFullLabel,
          subLabel: savedTextFullLabel,
          subShortLabel: savedTextShortLabel,
          searchTarget: 'ribbon-saved-text',
          hasChevron: true,
          title: isReadOnly
            ? 'Disabled in Read-Only mode'
            : savedTextCount === 0
            ? 'Add Text — open Saved Text menu to add reusable text, dates, or addresses'
            : 'Open Saved Text presets dropdown (draggable widget)',
          disabled: isReadOnly,
          active: !isReadOnly && savedTextWidgetOpen,
          dataAttrs: { 'data-saved-text-trigger': 'true' },
          onClick: (e) => openSavedTextFromEl(e.currentTarget),
        };

      case 'rotate-left':
        return {
          icon: <RotateCcw className={iconCls} />,
          label: role === 'large' || role === 'split-top' ? 'Rotate L' : 'Rotate Left',
          subLabel: 'Rotate L',
          subShortLabel: 'Rot L',
          searchTarget: 'ribbon-rotate-left',
          title: isReadOnly
            ? 'Disabled in Read-Only mode'
            : 'Rotate current page 90° counter-clockwise',
          disabled: isBusy || isReadOnly || numPages === 0,
          onClick: () => onRotateCurrent(-90),
        };

      case 'rotate-right':
        return {
          icon: <RotateCw className={iconCls} />,
          label: role === 'large' || role === 'split-top' ? 'Rotate R' : 'Rotate Right',
          subLabel: 'Rotate R',
          subShortLabel: 'Rot R',
          searchTarget: 'ribbon-rotate-right',
          title: isReadOnly
            ? 'Disabled in Read-Only mode'
            : 'Rotate current page 90° clockwise',
          disabled: isBusy || isReadOnly || numPages === 0,
          onClick: () => onRotateCurrent(90),
        };

      default:
        return null;
    }
  };

  const toggleCheckmarkPickerFromEl = (el: HTMLElement) => {
    if (isReadOnly) return;
    if (!checkmarkPickerOpen) {
      setCheckmarkPickerPos(computeFixedPos(el, 272));
      setSigDropOpen(false);
      setStampDropOpen(false);
      setQuickTagOpen(false);
    }
    setCheckmarkPickerOpen((v) => !v);
  };

  const renderHomeRibbonItem = (
    id: MainRibbonItemId,
    size: MainRibbonItemSize,
    subItemId?: MainRibbonItemId | null
  ): React.ReactNode => {
    if (id === 'quick-tag') {
      return renderQuickTagMedium();
    }

    // Unified Large Split-Button when any Large item has a valid subItemId
    if (size === 'large' && subItemId && subItemId !== 'quick-tag' && subItemId !== id) {
      const parentSpec = buildHomeItemSpec(id, 'split-top');
      const subSpec = buildHomeItemSpec(subItemId, 'split-sub');
      if (parentSpec && subSpec) {
        const containerDataAttrs: Record<string, string | undefined> = {};
        if (id === 'saved-text' || subItemId === 'saved-text') {
          containerDataAttrs['data-saved-text-anchor-container'] = 'true';
        }
        if (id === 'pages-panel') {
          containerDataAttrs['data-pages-panel-trigger'] = 'true';
          containerDataAttrs['data-pages-panel-trigger-id'] = 'ribbon-pages-btn';
        }
        return (
          <LargeSplitRibbonButton
            parent={parentSpec}
            sub={subSpec}
            containerDataAttrs={
              Object.keys(containerDataAttrs).length > 0 ? containerDataAttrs : undefined
            }
            containerRef={id === 'pages-panel' ? pagesSplitRef : undefined}
          />
        );
      }
    }

    // Standard full-height Large button (64px) without sub-button
    if (size === 'large') {
      const spec = buildHomeItemSpec(id, 'large');
      if (!spec) return null;
      const btn = (
        <LargeRibbonButton
          icon={spec.icon}
          label={spec.label}
          searchTarget={spec.searchTarget}
          title={spec.title}
          disabled={spec.disabled}
          active={spec.active}
          locked={spec.locked}
          dangerGlow={spec.dangerGlow}
          emeraldActive={spec.emeraldActive}
          hasChevron={spec.hasChevron}
          badgeCount={spec.badgeCount}
          badgeTitle={spec.badgeTitle}
          indicatorDot={spec.indicatorDot}
          indicatorDotTitle={spec.indicatorDotTitle}
          indicatorDotColorClass={spec.indicatorDotColorClass}
          dataAttrs={spec.dataAttrs}
          onMouseDown={spec.onMouseDown}
          onClick={spec.onClick}
          onDoubleClick={spec.onDoubleClick}
        />
      );
      if (spec.wrapRef) {
        return (
          <div ref={spec.wrapRef} className="relative shrink-0 flex">
            {btn}
          </div>
        );
      }
      return btn;
    }

    // Signatures & Stamps retain their compact dropdown button layout in medium / icon modes
    if (id === 'signature') {
      return renderSignaturesDropdown(size === 'icon' ? 'icon' : 'stack-3', false);
    }
    if (id === 'stamp') {
      return renderStampsDropdown(size === 'icon' ? 'icon' : 'stack-3', false);
    }

    // Icon size (21x21 square)
    if (size === 'icon') {
      const spec = buildHomeItemSpec(id, 'icon');
      if (!spec) return null;
      return (
        <IconRibbonButton
          icon={spec.icon}
          label={spec.label}
          searchTarget={spec.searchTarget}
          title={spec.title}
          disabled={spec.disabled}
          active={spec.active}
          locked={spec.locked}
          dangerGlow={spec.dangerGlow}
          indicatorDot={spec.indicatorDot}
          indicatorDotColorClass={spec.indicatorDotColorClass}
          dataAttrs={spec.dataAttrs}
          onMouseDown={spec.onMouseDown}
          onClick={spec.onClick}
          onDoubleClick={spec.onDoubleClick}
          onContextMenu={spec.onContextMenu}
        />
      );
    }

    // Medium size (21px tall stretched row)
    if (id === 'saved-text') {
      const spec = buildHomeItemSpec('saved-text', 'medium');
      if (!spec) return null;
      return (
        <button
          type="button"
          disabled={spec.disabled}
          data-saved-text-trigger="true"
          data-search-target={spec.searchTarget}
          title={spec.title}
          onClick={spec.onClick}
          className={`relative flex items-center justify-between gap-1.5 px-2 h-[21px] w-full rounded text-[11px] font-medium transition-colors select-none whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-blue-600 ${
            spec.disabled
              ? 'opacity-40 cursor-not-allowed text-slate-400'
              : spec.active
              ? 'bg-blue-50 text-blue-700 ring-1 ring-blue-300/80'
              : 'text-slate-700 hover:bg-slate-100 hover:text-slate-950'
          }`}
        >
          <span className="flex items-center gap-1.5 min-w-0">
            <FileText className="w-3.5 h-3.5 shrink-0" />
            <span>{spec.label}</span>
          </span>
          <ChevronDown className="w-2.5 h-2.5 shrink-0" />
        </button>
      );
    }

    const spec = buildHomeItemSpec(id, 'medium');
    if (!spec) return null;
    return (
      <SmallRibbonButton
        icon={spec.icon}
        label={spec.label}
        searchTarget={spec.searchTarget}
        title={spec.title}
        disabled={spec.disabled}
        active={spec.active}
        locked={spec.locked}
        dangerGlow={spec.dangerGlow}
        indicatorDot={spec.indicatorDot}
        indicatorDotTitle={spec.indicatorDotTitle}
        fullWidth
        dataAttrs={spec.dataAttrs}
        onMouseDown={spec.onMouseDown}
        onClick={spec.onClick}
        onDoubleClick={spec.onDoubleClick}
      />
    );
  };

  return (
    <div
      data-ribbon-toolbar="true"
      data-ui-snap-ribbon="true"
      onMouseDownCapture={handleToolbarMouseDownCapture}
      style={{ zIndex: TOOLBAR_TIER_Z.RIBBON }}
      className="relative bg-white border-b border-slate-200 select-none shrink-0"
    >
      {/* Ribbon Category Tabs — Home, Tool Format, and Arrange / Align are ALWAYS visible */}
      <div
        data-hezpdf-ribbon-tab-row="true"
        data-hezpdf-ribbon-mode={isBlueprintMode ? 'blueprint' : isFormMode ? 'form' : 'default'}
        className={`flex items-center justify-between px-1.5 h-8 border-b border-slate-200/80 ${
          isBlueprintMode
            ? 'bg-gradient-to-b from-sky-100 via-sky-50/70 to-white'
            : isFormMode
            ? 'bg-gradient-to-b from-indigo-100 via-indigo-50/70 to-white'
            : 'bg-slate-50'
        }`}
      >
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onTabChange('home')}
            className={`px-3.5 h-7 text-xs font-semibold rounded-t-md transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'home'
                ? 'bg-white text-blue-700 border-t border-x border-slate-200 -mb-[5px] pb-[5px]'
                : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/50'
            }`}
          >
            Home
          </button>
          <button
            type="button"
            disabled={isReadOnly}
            title={isReadOnly ? 'Disabled in Read-Only mode' : undefined}
            onClick={() => {
              if (isReadOnly) return;
              onTabChange('format');
            }}
            className={`px-3.5 h-7 text-xs font-semibold rounded-t-md transition-colors whitespace-nowrap shrink-0 ${
              isReadOnly
                ? 'opacity-40 cursor-not-allowed text-slate-400'
                : activeTab === 'format'
                ? 'bg-white text-blue-700 border-t border-x border-slate-200 -mb-[5px] pb-[5px]'
                : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/50'
            }`}
          >
            Tool Format
          </button>
          <button
            type="button"
            disabled={isReadOnly}
            title={isReadOnly ? 'Disabled in Read-Only mode' : undefined}
            onClick={() => {
              if (isReadOnly) return;
              onTabChange('align');
            }}
            className={`px-3.5 h-7 text-xs font-semibold rounded-t-md transition-colors whitespace-nowrap shrink-0 ${
              isReadOnly
                ? 'opacity-40 cursor-not-allowed text-slate-400'
                : activeTab === 'align'
                ? 'bg-white text-blue-700 border-t border-x border-slate-200 -mb-[5px] pb-[5px]'
                : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/50'
            }`}
          >
            Arrange / Align
          </button>
          {isFormMode && (
            <button
              type="button"
              disabled={isReadOnly}
              title={isReadOnly ? 'Disabled in Read-Only mode' : undefined}
              onClick={() => {
                if (isReadOnly) return;
                onTabChange('forms');
              }}
              className={`px-3.5 h-7 text-xs font-semibold rounded-t-md transition-colors whitespace-nowrap shrink-0 ${
                isReadOnly
                  ? 'opacity-40 cursor-not-allowed text-slate-400'
                  : activeTab === 'forms'
                  ? 'bg-white text-indigo-700 border-t border-x border-slate-200 -mb-[5px] pb-[5px]'
                  : 'text-indigo-700/85 hover:text-indigo-900 hover:bg-indigo-100/60'
              }`}
            >
              Form Fields
            </button>
          )}
        </div>

        <div className="flex items-center gap-0.5 text-[11px] text-slate-600 whitespace-nowrap shrink-0">
          {/* Previous View / Next View Split Buttons */}
          <div
            data-search-target="ribbon-view-history"
            className="flex items-center rounded h-6 overflow-hidden"
          >
            <div
              ref={prevViewWrapRef}
              data-previous-view-button="true"
              className="flex items-center h-full"
            >
              <button
                type="button"
                data-ribbon-util-btn="true"
                disabled={!canGoBack}
                title="Previous View (Alt+Left)"
                aria-label="Previous View"
                onClick={() => {
                  setPrevViewMenuOpen(false);
                  setNextViewMenuOpen(false);
                  onPreviousView?.();
                }}
                className="flex items-center justify-center w-6 h-6 p-0 rounded-l bg-transparent text-slate-700 hover:bg-slate-900/8 disabled:opacity-35 disabled:cursor-not-allowed disabled:hover:bg-transparent transition-colors"
              >
                <PreviousViewIcon />
              </button>
              <button
                type="button"
                data-ribbon-util-btn="true"
                data-ribbon-util-active={prevViewMenuOpen ? 'true' : undefined}
                disabled={!canGoBack}
                title="Previous Views History"
                aria-label="Previous Views History"
                aria-expanded={prevViewMenuOpen}
                onClick={(e) => {
                  if (!prevViewMenuOpen) {
                    setPrevViewMenuPos(
                      computeFixedPos(prevViewWrapRef.current || e.currentTarget, 240)
                    );
                  }
                  setNextViewMenuOpen(false);
                  setPrevViewMenuOpen((v) => !v);
                }}
                className={`flex items-center justify-center w-3.5 h-6 p-0 transition-colors disabled:opacity-35 disabled:cursor-not-allowed disabled:hover:bg-transparent ${
                  prevViewMenuOpen
                    ? 'bg-blue-50 text-blue-700'
                    : 'bg-transparent text-slate-500 hover:bg-slate-900/8 hover:text-slate-800'
                }`}
              >
                <ChevronDown className="w-2.5 h-2.5" />
              </button>

              <OverlayPortal id="ribbon-prev-view-menu" open={prevViewMenuOpen && canGoBack}>
                {({ zIndex, bringToFront }) => (
                  <div
                    ref={prevViewMenuRef}
                    onPointerDownCapture={bringToFront}
                    style={{ top: prevViewMenuPos.top, left: prevViewMenuPos.left, zIndex }}
                    className="fixed w-60 max-h-64 overflow-y-auto bg-white border border-slate-200 rounded-md shadow-xl py-1 text-left text-xs text-slate-700"
                  >
                    <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                      Previous Views
                    </div>
                    {Array.from({ length: Math.max(0, viewHistoryIndex) }, (_, offset) => {
                      const targetIndex = viewHistoryIndex - 1 - offset;
                      const entry = viewHistory[targetIndex];
                      if (!entry) return null;
                      return (
                        <button
                          key={entry.id}
                          type="button"
                          onClick={() => {
                            onJumpToViewHistoryIndex?.(targetIndex);
                            setPrevViewMenuOpen(false);
                          }}
                          className="w-full px-2.5 py-1.5 flex items-center gap-1.5 hover:bg-blue-50 hover:text-blue-700 text-left transition-colors"
                        >
                          <span className="flex items-center gap-1.5 min-w-0 flex-1">
                            {isBlueprintMode && entry.sheetNumber ? (
                              <>
                                <span className="font-semibold text-slate-800 truncate">
                                  {entry.sheetNumber}
                                </span>
                                <span className="text-[10px] text-slate-400 shrink-0 tabular-nums">
                                  p{entry.pageNumber}
                                </span>
                              </>
                            ) : (
                              <span className="font-medium text-slate-800 shrink-0 tabular-nums">
                                Page {entry.pageNumber}
                              </span>
                            )}
                            {entry.label && (
                              <span className="text-[10px] text-slate-400 truncate">
                                · {entry.label}
                              </span>
                            )}
                          </span>
                          <span className="ml-auto font-mono tabular-nums text-[10px] text-slate-500 bg-slate-100 px-1 py-0.5 rounded shrink-0">
                            {Math.round(entry.scale * 100)}%
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </OverlayPortal>
            </div>

            <div data-ribbon-util-divider="true" className="w-px h-3.5 bg-slate-400/35 shrink-0" />

            <div ref={nextViewWrapRef} className="flex items-center h-full">
              <button
                type="button"
                data-ribbon-util-btn="true"
                disabled={!canGoForward}
                title="Next View (Alt+Right)"
                aria-label="Next View"
                onClick={() => {
                  setPrevViewMenuOpen(false);
                  setNextViewMenuOpen(false);
                  onNextView?.();
                }}
                className="flex items-center justify-center w-6 h-6 p-0 bg-transparent text-slate-700 hover:bg-slate-900/8 disabled:opacity-35 disabled:cursor-not-allowed disabled:hover:bg-transparent transition-colors"
              >
                <NextViewIcon />
              </button>
              <button
                type="button"
                data-ribbon-util-btn="true"
                data-ribbon-util-active={nextViewMenuOpen ? 'true' : undefined}
                disabled={!canGoForward}
                title="Next Views History"
                aria-label="Next Views History"
                aria-expanded={nextViewMenuOpen}
                onClick={(e) => {
                  if (!nextViewMenuOpen) {
                    setNextViewMenuPos(
                      computeFixedPos(nextViewWrapRef.current || e.currentTarget, 240)
                    );
                  }
                  setPrevViewMenuOpen(false);
                  setNextViewMenuOpen((v) => !v);
                }}
                className={`flex items-center justify-center w-3.5 h-6 p-0 rounded-r transition-colors disabled:opacity-35 disabled:cursor-not-allowed disabled:hover:bg-transparent ${
                  nextViewMenuOpen
                    ? 'bg-blue-50 text-blue-700'
                    : 'bg-transparent text-slate-500 hover:bg-slate-900/8 hover:text-slate-800'
                }`}
              >
                <ChevronDown className="w-2.5 h-2.5" />
              </button>

              <OverlayPortal id="ribbon-next-view-menu" open={nextViewMenuOpen && canGoForward}>
                {({ zIndex, bringToFront }) => (
                  <div
                    ref={nextViewMenuRef}
                    onPointerDownCapture={bringToFront}
                    style={{ top: nextViewMenuPos.top, left: nextViewMenuPos.left, zIndex }}
                    className="fixed w-60 max-h-64 overflow-y-auto bg-white border border-slate-200 rounded-md shadow-xl py-1 text-left text-xs text-slate-700"
                  >
                    <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                      Next Views
                    </div>
                    {Array.from(
                      { length: Math.max(0, viewHistory.length - 1 - viewHistoryIndex) },
                      (_, offset) => {
                        const targetIndex = viewHistoryIndex + 1 + offset;
                        const entry = viewHistory[targetIndex];
                        if (!entry) return null;
                        return (
                          <button
                            key={entry.id}
                            type="button"
                            onClick={() => {
                              onJumpToViewHistoryIndex?.(targetIndex);
                              setNextViewMenuOpen(false);
                            }}
                            className="w-full px-2.5 py-1.5 flex items-center gap-1.5 hover:bg-blue-50 hover:text-blue-700 text-left transition-colors"
                          >
                            <span className="flex items-center gap-1.5 min-w-0 flex-1">
                              {isBlueprintMode && entry.sheetNumber ? (
                                <>
                                  <span className="font-semibold text-slate-800 truncate">
                                    {entry.sheetNumber}
                                  </span>
                                  <span className="text-[10px] text-slate-400 shrink-0 tabular-nums">
                                    p{entry.pageNumber}
                                  </span>
                                </>
                              ) : (
                                <span className="font-medium text-slate-800 shrink-0 tabular-nums">
                                  Page {entry.pageNumber}
                                </span>
                              )}
                              {entry.label && (
                                <span className="text-[10px] text-slate-400 truncate">
                                  · {entry.label}
                                </span>
                              )}
                            </span>
                            <span className="ml-auto font-mono tabular-nums text-[10px] text-slate-500 bg-slate-100 px-1 py-0.5 rounded shrink-0">
                              {Math.round(entry.scale * 100)}%
                            </span>
                          </button>
                        );
                      }
                    )}
                  </div>
                )}
              </OverlayPortal>
            </div>
          </div>

          {/* Page Selector with Pages Panel popdown caret */}
          {(() => {
            const pageInputChars = Math.max(1, String(pageDraft).length);
            return (
          <div
            ref={pageCounterRef}
            data-pages-button-target="true"
            data-pages-panel-trigger="true"
            data-pages-panel-trigger-id="tabrow-pages-pill"
            data-search-target={!hasPagesPanelInHome ? 'ribbon-pages-panel' : undefined}
            data-ribbon-readout-pill="true"
            data-ribbon-pill-active={pagesPanelOpen ? 'true' : undefined}
            title="Open Pages panel"
            onClick={(e) => {
              if (numPages === 0) return;
              const rect = (pageCounterRef.current || e.currentTarget).getBoundingClientRect();
              const panelWidth = 312;
              const left = Math.max(8, Math.min(rect.left, window.innerWidth - panelWidth - 8));
              const top = Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 64));
              onTogglePagesPanel?.({ left, top }, 'tabrow-pages-pill');
            }}
            className={`group/pages-pill flex items-center gap-0 font-mono tabular-nums border rounded px-0.5 h-6 transition-colors ${
              numPages === 0
                ? 'bg-white/60 border-slate-300/60 cursor-not-allowed'
                : pagesPanelOpen
                ? 'bg-blue-50/90 border-blue-300 cursor-pointer hover:bg-blue-100/80'
                : 'bg-white/60 border-slate-300/60 cursor-pointer hover:bg-white/85'
            }`}
          >
            <button
              type="button"
              disabled={currentPage <= 1}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onJumpToPage(currentPage - 1);
              }}
              className="flex items-center justify-center w-4 h-6 p-0 rounded hover:bg-slate-900/8 disabled:opacity-30 text-slate-700"
              title="Previous Page"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <span
              title="Open Pages panel"
              className={`text-[11px] px-0.5 select-none transition-colors ${
                pagesPanelOpen
                  ? 'text-blue-700 font-semibold'
                  : 'text-slate-600 group-hover/pages-pill:text-slate-900'
              }`}
            >
              Page
            </span>
            <input
              type="text"
              inputMode="numeric"
              aria-label="Current page number"
              data-ribbon-pill-input="true"
              value={pageDraft}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => setPageDraft(e.target.value)}
              onFocus={(e) => e.currentTarget.select()}
              onMouseUp={(e) => {
                if (document.activeElement === e.currentTarget) {
                  e.preventDefault();
                }
              }}
              onBlur={() => {
                const parsed = parseInt(pageDraft, 10);
                if (!Number.isNaN(parsed) && parsed >= 1 && parsed <= (numPages || 1)) {
                  onJumpToPage(parsed);
                } else {
                  setPageDraft(String(currentPage));
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  (e.currentTarget as HTMLInputElement).blur();
                }
              }}
              style={{ width: `${pageInputChars === 1 ? 1.7 : pageInputChars + 0.55}ch` }}
              className="min-w-[18px] px-0.5 text-center font-mono tabular-nums text-[11px] font-semibold text-slate-800 bg-transparent focus:outline-none focus:bg-blue-50 rounded"
            />
            <span
              title="Open Pages panel"
              className={`text-[11px] pr-0.5 select-none transition-colors ${
                pagesPanelOpen
                  ? 'text-blue-700 font-medium'
                  : 'text-slate-500 group-hover/pages-pill:text-slate-800'
              }`}
            >
              / {numPages || 1}
            </span>
            <button
              type="button"
              disabled={numPages === 0}
              aria-expanded={pagesPanelOpen}
              title="Open Pages panel"
              aria-label="Open Pages panel"
              onClick={(e) => {
                e.stopPropagation();
                if (numPages === 0) return;
                const rect = (pageCounterRef.current || e.currentTarget).getBoundingClientRect();
                const panelWidth = 312;
                const left = Math.max(8, Math.min(rect.left, window.innerWidth - panelWidth - 8));
                const top = Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 64));
                onTogglePagesPanel?.({ left, top }, 'tabrow-pages-pill');
              }}
              className={`flex items-center justify-center w-4 h-6 p-0 rounded transition-colors disabled:opacity-30 disabled:cursor-not-allowed ${
                pagesPanelOpen
                  ? 'bg-blue-100 text-blue-700'
                  : 'text-slate-500 group-hover/pages-pill:text-slate-800 hover:bg-slate-900/8'
              }`}
            >
              <ChevronDown className="w-3 h-3" />
            </button>
            <button
              type="button"
              disabled={currentPage >= numPages}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onJumpToPage(currentPage + 1);
              }}
              className="flex items-center justify-center w-4 h-6 p-0 rounded hover:bg-slate-900/8 disabled:opacity-30 text-slate-700"
              title="Next Page"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
            );
          })()}

          {/* Compact Queue Button right next to Page Counter */}
          <button
            type="button"
            data-page-queue-trigger="true"
            data-search-target={!hasPageQueueInHome ? 'ribbon-page-queue' : undefined}
            data-ribbon-readout-pill={pageQueueModeActive ? undefined : 'true'}
            disabled={numPages === 0 || isReadOnly}
            aria-pressed={pageQueueModeActive}
            title={
              isReadOnly
                ? 'Disabled in Read-Only mode'
                : 'Page Queue — Counts pages; useful for printing, extracting, deleting, rotating, or handing off sheet sets'
            }
            onClick={() => {
              if (isReadOnly) return;
              onTogglePageQueueMode?.();
            }}
            className={`flex items-center gap-1 px-1.5 h-6 rounded border text-[11px] font-medium leading-none transition-colors whitespace-nowrap shrink-0 ${
              numPages === 0 || isReadOnly
                ? 'cursor-not-allowed border-slate-300/60 bg-white/60 text-slate-400 opacity-40'
                : pageQueueModeActive
                ? 'bg-red-600 text-white border-red-500 shadow-[0_0_12px_rgba(220,38,38,0.75)] ring-2 ring-red-400/60 hover:bg-red-700'
                : 'bg-white/60 border-slate-300/60 text-slate-700 hover:bg-white/85 hover:text-slate-900'
            }`}
          >
            <span>Queue</span>
            {!pageQueueModeActive && pageQueueCount > 0 && (
              <span
                title={`${pageQueueCount} saved page ${pageQueueCount === 1 ? 'queue' : 'queues'} on this PDF`}
                className="inline-flex items-center justify-center min-w-[14px] h-[14px] px-1 rounded-full bg-slate-600 text-white text-[9px] font-bold leading-none tabular-nums"
              >
                {pageQueueCount}
              </span>
            )}
          </button>

          {/* Zoom Controls with Dropdown */}
          <div ref={zoomWrapRef} data-search-target="ribbon-zoom" className="relative">
            <div
              data-ribbon-readout-pill="true"
              className="flex items-center gap-0 font-mono tabular-nums bg-white/60 border border-slate-300/60 hover:bg-white/85 rounded px-0 h-6 overflow-hidden transition-colors"
            >
              <button
                type="button"
                disabled={scale <= minScale + 0.001}
                onClick={() => onZoomStep(-0.15)}
                className="flex items-center justify-center w-5 h-6 p-0 hover:bg-slate-900/8 text-slate-700 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent transition-colors"
                title="Zoom Out"
                aria-label="Zoom Out"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={(e) => {
                  if (!zoomMenuOpen) {
                    setZoomMenuPos(
                      computeFixedRightPos(zoomWrapRef.current || e.currentTarget, 224)
                    );
                    setCustomZoomDraft(String(Math.round(scale * 100)));
                  }
                  setZoomMenuOpen((v) => !v);
                }}
                onDoubleClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setZoomMenuOpen(false);
                  onZoomAction('fit-width');
                }}
                title="Zoom & Fit Options (Double-click for Fit Width)"
                className={`flex items-center gap-0.5 px-1 h-full text-[11px] font-semibold justify-center transition-colors ${
                  zoomMenuOpen
                    ? 'bg-blue-50 text-blue-700'
                    : 'hover:bg-slate-900/8 text-slate-800'
                }`}
              >
                <span className="font-mono tabular-nums">{Math.round(scale * 100)}%</span>
                <ChevronDown className="w-2.5 h-2.5 text-slate-400" />
              </button>
              <button
                type="button"
                onClick={() => {
                  if (scale < inspectScale - 0.01) {
                    onInspectZoom();
                  } else {
                    onZoomStep(0.15);
                  }
                }}
                data-search-target="ribbon-inspect-zoom"
                className="flex items-center justify-center w-5 h-6 p-0 hover:bg-slate-900/8 text-slate-700 transition-colors"
                title={
                  scale < inspectScale - 0.01
                    ? `Inspect Zoom (${Math.round(inspectScale * 100)}%) — Tap Z to lock · Hold Z to peek`
                    : 'Zoom In (Tap Z to toggle Inspect Zoom · Hold Z to peek)'
                }
                aria-label={
                  scale < inspectScale - 0.01
                    ? `Inspect Zoom (${Math.round(inspectScale * 100)}%) — Tap Z to lock · Hold Z to peek`
                    : 'Zoom In (Tap Z to toggle Inspect Zoom · Hold Z to peek)'
                }
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
            </div>

            <OverlayPortal id="ribbon-zoom-menu" open={zoomMenuOpen}>
              {({ zIndex, bringToFront }) => (
                <div
                  ref={zoomMenuRef}
                  onPointerDownCapture={bringToFront}
                  style={{ top: zoomMenuPos.top, left: zoomMenuPos.left, zIndex }}
                  className="fixed w-56 bg-white border border-slate-200 rounded-md shadow-xl py-1 text-left text-xs text-slate-700"
                >
                <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                  Page Fit
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onZoomAction('actual');
                    setZoomMenuOpen(false);
                  }}
                  className={`w-full px-2.5 py-1.5 flex items-center gap-2 hover:bg-blue-50 hover:text-blue-700 ${
                    zoomMode === 'actual' ? 'bg-blue-50/70 text-blue-700 font-semibold' : ''
                  }`}
                >
                  <Maximize2 className="w-3.5 h-3.5 shrink-0" />
                  <span>Actual Size</span>
                  <span className="ml-auto font-mono text-[10px] text-slate-400">100%</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onZoomAction('fit-page');
                    setZoomMenuOpen(false);
                  }}
                  className={`w-full px-2.5 py-1.5 flex items-center gap-2 hover:bg-blue-50 hover:text-blue-700 ${
                    zoomMode === 'fit-page' ? 'bg-blue-50/70 text-blue-700 font-semibold' : ''
                  }`}
                >
                  <FileText className="w-3.5 h-3.5 shrink-0" />
                  <span>Fit Page</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onZoomAction('fit-width');
                    setZoomMenuOpen(false);
                  }}
                  className={`w-full px-2.5 py-1.5 flex items-center gap-2 hover:bg-blue-50 hover:text-blue-700 ${
                    zoomMode === 'fit-width' ? 'bg-blue-50/70 text-blue-700 font-semibold' : ''
                  }`}
                >
                  <MoveHorizontal className="w-3.5 h-3.5 shrink-0" />
                  <span>Fit Width</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onZoomAction('fit-visible');
                    setZoomMenuOpen(false);
                  }}
                  className={`w-full px-2.5 py-1.5 flex items-center gap-2 hover:bg-blue-50 hover:text-blue-700 ${
                    zoomMode === 'fit-visible' ? 'bg-blue-50/70 text-blue-700 font-semibold' : ''
                  }`}
                >
                  <Scan className="w-3.5 h-3.5 shrink-0" />
                  <span>Fit Visible</span>
                </button>

                <div className="my-1 border-t border-slate-100" />
                <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                  Presets (up to 3200%)
                </div>
                <div className="grid grid-cols-2 gap-1 px-2 pb-1">
                  {[50, 75, 100, 125, 150, 200, 400, 800, 1600, 3200].map((pct) => (
                    <button
                      key={pct}
                      type="button"
                      onClick={() => {
                        onSetZoomScale(pct / 100);
                        setZoomMenuOpen(false);
                      }}
                      className={`px-2 py-1 rounded text-[11px] font-mono tabular-nums text-left hover:bg-blue-50 hover:text-blue-700 ${
                        Math.round(scale * 100) === pct
                          ? 'bg-blue-50 text-blue-700 font-semibold'
                          : 'text-slate-700'
                      }`}
                    >
                      {pct}%
                    </button>
                  ))}
                </div>

                <div className="my-1 border-t border-slate-100" />
                <div className="px-2 pt-0.5 pb-1">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                      Inspect Zoom
                    </span>
                    <span className="text-[10px] font-medium text-slate-400">
                      12pt size
                    </span>
                  </div>
                  <div className="text-[9.5px] font-medium text-slate-400 mb-1">
                    Tap Z: lock · Hold Z: peek
                  </div>
                  {(() => {
                    const defPx = Math.max(
                      12,
                      Math.min(48, Math.round(inspectZoomSettings.default12ptPx || 24))
                    );
                    const bpPx = Math.max(
                      12,
                      Math.min(48, Math.round(inspectZoomSettings.blueprint12ptPx || 24))
                    );
                    const isLinked = Boolean(inspectZoomSettings.linked);

                    const commitRowPx = (mode: 'default' | 'blueprint', rawPx: number) => {
                      if (!Number.isFinite(rawPx)) return;
                      const clamped = Math.max(12, Math.min(48, Math.round(rawPx)));
                      if (isLinked) {
                        onUpdateInspectZoomSettings({
                          default12ptPx: clamped,
                          blueprint12ptPx: clamped,
                        });
                      } else if (mode === 'default') {
                        onUpdateInspectZoomSettings({ default12ptPx: clamped });
                      } else {
                        onUpdateInspectZoomSettings({ blueprint12ptPx: clamped });
                      }
                    };

                    const handleToggleInspectLink = () => {
                      if (isLinked) {
                        onUpdateInspectZoomSettings({ linked: false });
                      } else {
                        const activePx = isBlueprintMode ? bpPx : defPx;
                        onUpdateInspectZoomSettings({
                          linked: true,
                          default12ptPx: activePx,
                          blueprint12ptPx: activePx,
                        });
                      }
                    };

                    return (
                      <div className="flex items-center gap-0.5">
                        <div className="flex flex-col justify-center gap-1 flex-1 min-w-0">
                          {/* Row 1: Default */}
                          <div className="flex items-center justify-between gap-1 h-[22px]">
                            <span
                              className={`text-[10px] w-11 truncate ${
                                !isBlueprintMode
                                  ? 'text-blue-700 font-semibold'
                                  : 'text-slate-500 font-medium'
                              }`}
                            >
                              Default
                            </span>
                            <div className="flex items-center border border-slate-300 rounded bg-white overflow-hidden h-[20px]">
                              <button
                                type="button"
                                disabled={defPx <= 12}
                                onClick={() => commitRowPx('default', defPx - 1)}
                                title="Decrease Default Inspect 12pt size"
                                className="w-4 h-full flex items-center justify-center text-[11px] font-bold text-slate-600 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed"
                              >
                                -
                              </button>
                              <input
                                type="number"
                                min={12}
                                max={48}
                                step={1}
                                aria-label="Default Inspect 12pt pixel size"
                                value={defPx}
                                onMouseDown={(e) => e.stopPropagation()}
                                onChange={(e) => {
                                  const v = parseInt(e.target.value, 10);
                                  if (Number.isFinite(v)) {
                                    commitRowPx('default', v);
                                  }
                                }}
                                className="w-7 h-full text-center text-[11px] font-mono tabular-nums text-slate-900 bg-transparent border-x border-slate-200 focus:outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                              />
                              <button
                                type="button"
                                disabled={defPx >= 48}
                                onClick={() => commitRowPx('default', defPx + 1)}
                                title="Increase Default Inspect 12pt size"
                                className="w-4 h-full flex items-center justify-center text-[11px] font-bold text-slate-600 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed"
                              >
                                +
                              </button>
                            </div>
                            <span className="w-9 text-right text-[10px] font-mono tabular-nums text-slate-500">
                              {Math.round((defPx / 12) * 100)}%
                            </span>
                          </div>

                          {/* Row 2: Blueprint */}
                          <div className="flex items-center justify-between gap-1 h-[22px]">
                            <span
                              className={`text-[10px] w-11 truncate ${
                                isBlueprintMode
                                  ? 'text-blue-700 font-semibold'
                                  : 'text-slate-500 font-medium'
                              }`}
                            >
                              Blueprint
                            </span>
                            <div className="flex items-center border border-slate-300 rounded bg-white overflow-hidden h-[20px]">
                              <button
                                type="button"
                                disabled={bpPx <= 12}
                                onClick={() => commitRowPx('blueprint', bpPx - 1)}
                                title="Decrease Blueprint Inspect 12pt size"
                                className="w-4 h-full flex items-center justify-center text-[11px] font-bold text-slate-600 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed"
                              >
                                -
                              </button>
                              <input
                                type="number"
                                min={12}
                                max={48}
                                step={1}
                                aria-label="Blueprint Inspect 12pt pixel size"
                                value={bpPx}
                                onMouseDown={(e) => e.stopPropagation()}
                                onChange={(e) => {
                                  const v = parseInt(e.target.value, 10);
                                  if (Number.isFinite(v)) {
                                    commitRowPx('blueprint', v);
                                  }
                                }}
                                className="w-7 h-full text-center text-[11px] font-mono tabular-nums text-slate-900 bg-transparent border-x border-slate-200 focus:outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                              />
                              <button
                                type="button"
                                disabled={bpPx >= 48}
                                onClick={() => commitRowPx('blueprint', bpPx + 1)}
                                title="Increase Blueprint Inspect 12pt size"
                                className="w-4 h-full flex items-center justify-center text-[11px] font-bold text-slate-600 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed"
                              >
                                +
                              </button>
                            </div>
                            <span className="w-9 text-right text-[10px] font-mono tabular-nums text-slate-500">
                              {Math.round((bpPx / 12) * 100)}%
                            </span>
                          </div>
                        </div>

                        {/* Vertical SVG Bracket & Circular Link/Unlink Button */}
                        <div className="relative flex items-center justify-center w-[24px] h-[52px] shrink-0">
                          <svg
                            width="24"
                            height="52"
                            viewBox="0 0 24 52"
                            fill="none"
                            className="absolute inset-0 pointer-events-none"
                          >
                            {isLinked ? (
                              <path
                                d="M 1 12 L 12 12 L 12 40 L 1 40"
                                stroke="#2563EB"
                                strokeWidth="1.6"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                              />
                            ) : (
                              <>
                                <path
                                  d="M 1 12 L 12 12 L 12 17"
                                  stroke="#94A3B8"
                                  strokeWidth="1.4"
                                  strokeDasharray="2.5 2"
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                />
                                <path
                                  d="M 12 35 L 12 40 L 1 40"
                                  stroke="#94A3B8"
                                  strokeWidth="1.4"
                                  strokeDasharray="2.5 2"
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                />
                              </>
                            )}
                          </svg>
                          <button
                            type="button"
                            onClick={handleToggleInspectLink}
                            title={
                              isLinked
                                ? 'Default & Blueprint Inspect Zoom linked (click to unlink)'
                                : 'Default & Blueprint Inspect Zoom unlinked (click to link)'
                            }
                            aria-pressed={isLinked}
                            style={{ zIndex: TOOLBAR_TIER_Z.LOCAL_CONTROL }}
                            className={`relative w-[20px] h-[20px] rounded-full flex items-center justify-center border transition-colors shadow-sm ${
                              isLinked
                                ? 'bg-blue-50 border-blue-500 text-blue-700 hover:bg-blue-100'
                                : 'bg-white border-slate-300 text-slate-400 hover:text-slate-700 hover:bg-slate-50'
                            }`}
                          >
                            {isLinked ? (
                              <Link className="w-3 h-3" />
                            ) : (
                              <Unlink className="w-3 h-3" />
                            )}
                          </button>
                        </div>
                      </div>
                    );
                  })()}
                </div>

                <div className="my-1 border-t border-slate-100" />
                <div className="px-2 pt-0.5 pb-1">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400 mb-1">
                    Custom %
                  </div>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const cleaned = customZoomDraft.trim().replace(/%$/, '');
                      const parsed = parseFloat(cleaned);
                      if (!Number.isFinite(parsed) || parsed <= 0) return;
                      const clampedPct = Math.max(1, Math.min(3200, parsed));
                      onSetZoomScale(clampedPct / 100);
                      setZoomMenuOpen(false);
                    }}
                    className="flex items-center gap-1"
                  >
                    <div className="relative flex-1 min-w-0">
                      <input
                        type="text"
                        inputMode="decimal"
                        aria-label="Custom zoom percentage"
                        value={customZoomDraft}
                        onChange={(e) => setCustomZoomDraft(e.target.value)}
                        onFocus={(e) => e.currentTarget.select()}
                        onMouseDown={(e) => e.stopPropagation()}
                        placeholder="135"
                        className="w-full pl-2 pr-5 py-1 text-[11px] font-mono tabular-nums bg-white border border-slate-300 rounded text-slate-900 focus:outline-none focus:border-blue-500"
                      />
                      <span className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-[10px] font-mono text-slate-400">
                        %
                      </span>
                    </div>
                    <button
                      type="submit"
                      className="px-2 py-1 text-[11px] font-medium bg-blue-600 text-white rounded hover:bg-blue-700 transition-colors shrink-0"
                    >
                      Apply
                    </button>
                  </form>
                </div>
              </div>
              )}
            </OverlayPortal>
          </div>

          {/* Rotate Dropdown Button (icon + chevron only) */}
          <div ref={rotateWrapRef} data-search-target="ribbon-rotate" className="relative">
            <button
              type="button"
              data-ribbon-util-btn="true"
              data-ribbon-util-active={rotateMenuOpen ? 'true' : undefined}
              disabled={isBusy || isReadOnly}
              onClick={(e) => {
                if (isReadOnly) return;
                if (!rotateMenuOpen) {
                  setRotateMenuPos(computeFixedRightPos(e.currentTarget, 208));
                }
                setRotateMenuOpen((v) => !v);
              }}
              title={isReadOnly ? 'Disabled in Read-Only mode' : 'Rotate Page Options'}
              aria-label="Rotate Page Options"
              className={`flex items-center gap-0.5 px-1 h-6 rounded border text-[11px] font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                rotateMenuOpen
                  ? 'bg-blue-50 border-blue-400 text-blue-700'
                  : 'bg-transparent border-transparent text-slate-700 hover:bg-slate-900/8'
              }`}
            >
              <RotateCw className="w-3.5 h-3.5" />
              <ChevronDown className="w-2.5 h-2.5 text-slate-400" />
            </button>

            <OverlayPortal id="ribbon-rotate-menu" open={rotateMenuOpen}>
              {({ zIndex, bringToFront }) => (
                <div
                  ref={rotateMenuRef}
                  onPointerDownCapture={bringToFront}
                  style={{ top: rotateMenuPos.top, left: rotateMenuPos.left, zIndex }}
                  className="fixed w-52 bg-white border border-slate-200 rounded-md shadow-xl py-1 text-left text-xs text-slate-700"
                >
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => {
                    onRotateCurrent(-90);
                    setRotateMenuOpen(false);
                  }}
                  className="w-full px-2.5 py-1.5 flex items-center gap-2 hover:bg-blue-50 hover:text-blue-700 disabled:opacity-40 whitespace-nowrap"
                >
                  <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                  <span>Rotate Left</span>
                  <span className="ml-auto font-mono text-[10px] text-slate-400">90°</span>
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => {
                    onRotateCurrent(90);
                    setRotateMenuOpen(false);
                  }}
                  className="w-full px-2.5 py-1.5 flex items-center gap-2 hover:bg-blue-50 hover:text-blue-700 disabled:opacity-40 whitespace-nowrap"
                >
                  <RotateCw className="w-3.5 h-3.5 shrink-0" />
                  <span>Rotate Right</span>
                  <span className="ml-auto font-mono text-[10px] text-slate-400">90°</span>
                </button>
                <div className="my-1 border-t border-slate-100" />
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => {
                    onOpenRotateModal();
                    setRotateMenuOpen(false);
                  }}
                  className="w-full px-2.5 py-1.5 flex items-center gap-2 hover:bg-blue-50 hover:text-blue-700 disabled:opacity-40 whitespace-nowrap"
                >
                  <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                  <span>Rotate More...</span>
                </button>
                {canRevertAutoRotate && onRevertAutoRotate && (
                  <>
                    <div className="my-1 border-t border-slate-100" />
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => {
                        onRevertAutoRotate();
                        setRotateMenuOpen(false);
                      }}
                      className="w-full px-2.5 py-1.5 flex items-center gap-2 text-amber-700 hover:bg-amber-50 hover:text-amber-800 disabled:opacity-40 whitespace-nowrap"
                    >
                      <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                      <span>Revert Auto-Rotate</span>
                    </button>
                  </>
                )}
              </div>
              )}
            </OverlayPortal>
          </div>

          {/* Document, Page Groups & Snapping Settings Gear Button */}
          <button
            type="button"
            data-search-target="ribbon-settings"
            data-ribbon-util-btn="true"
            onClick={onOpenSnapSettings}
            title="Document Page Groups, Snapping & Diagnostics Settings"
            aria-label="Document Page Groups, Snapping and Diagnostics Settings"
            className="flex items-center justify-center w-6 h-6 p-0 rounded border border-transparent bg-transparent text-slate-600 hover:bg-slate-900/8 hover:text-slate-900 transition-colors shrink-0"
          >
            <Settings className="w-4 h-4" />
          </button>

          {/* Search Tools & Settings Command Palette Trigger (Ctrl+K) */}
          {onOpenCommandPalette && (
            <button
              type="button"
              data-ribbon-util-btn="true"
              onClick={onOpenCommandPalette}
              title="Search Tools & Settings (Ctrl+K)"
              aria-label="Search Tools & Settings"
              className="flex items-center justify-center w-6 h-6 p-0 rounded border border-transparent bg-transparent text-slate-600 hover:bg-slate-900/8 hover:text-slate-900 transition-colors shrink-0"
            >
              <Search className="w-3.5 h-3.5" />
            </button>
          )}

          {/* Nudge Settings Popover Button */}
          <div ref={nudgeWrapRef} className="relative">
            <button
              type="button"
              data-search-target="ribbon-nudge-step"
              data-ribbon-util-btn="true"
              data-ribbon-util-active={nudgeOpen ? 'true' : undefined}
              disabled={isReadOnly}
              onClick={(e) => {
                if (isReadOnly) return;
                if (!nudgeOpen) {
                  setNudgePos(computeFixedRightPos(e.currentTarget, 240));
                }
                setNudgeOpen((v) => !v);
              }}
              title={
                isReadOnly
                  ? 'Disabled in Read-Only mode'
                  : `Nudge Step Settings (Current: ${nudgeStepPt} pt)`
              }
              className={`flex items-center gap-0.5 px-1 h-6 rounded border text-[11px] font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                nudgeOpen
                  ? 'bg-blue-50 border-blue-400 text-blue-700'
                  : 'bg-transparent border-transparent text-slate-700 hover:bg-slate-900/8'
              }`}
            >
              <Move className="w-3.5 h-3.5" />
              <span className="font-mono tabular-nums text-[10px]">{nudgeStepPt}pt</span>
            </button>

            <OverlayPortal id="ribbon-nudge-popover" open={nudgeOpen}>
              {({ zIndex, bringToFront }) => (
                <div
                  ref={nudgeMenuRef}
                  onPointerDownCapture={bringToFront}
                  style={{ top: nudgePos.top, left: nudgePos.left, zIndex }}
                  className="fixed w-60 bg-white border border-slate-200 rounded-md shadow-xl p-3 space-y-2.5 text-left whitespace-normal"
                >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-900">Arrow Key Nudge Step</span>
                  <span className="text-[10px] font-mono text-slate-400">pt (1/72 in)</span>
                </div>
                <div className="space-y-1">
                  <div className="grid grid-cols-4 gap-1">
                    {[1, 2, 5, 10].map((val) => (
                      <button
                        key={val}
                        type="button"
                        onClick={() => {
                          onNudgeStepChange(val);
                          setNudgeStepDraft(String(val));
                        }}
                        className={`py-1 rounded text-[11px] font-mono tabular-nums border transition-colors ${
                          Math.abs(nudgeStepPt - val) < 1e-6
                            ? 'bg-blue-50 border-blue-500 text-blue-700 font-semibold'
                            : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        {val} pt
                      </button>
                    ))}
                  </div>
                  <div className="grid grid-cols-3 gap-1">
                    {[
                      { label: '1/8 pt', value: 0.125 },
                      { label: '1/4 pt', value: 0.25 },
                      { label: '1/2 pt', value: 0.5 },
                    ].map((preset) => (
                      <button
                        key={preset.value}
                        type="button"
                        title={`${preset.value} pt`}
                        onClick={() => {
                          onNudgeStepChange(preset.value);
                          setNudgeStepDraft(String(preset.value));
                        }}
                        className={`py-1 rounded text-[11px] font-mono tabular-nums border transition-colors ${
                          Math.abs(nudgeStepPt - preset.value) < 1e-6
                            ? 'bg-blue-50 border-blue-500 text-blue-700 font-semibold'
                            : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>
                <label className="flex items-center justify-between gap-2 text-[11px] text-slate-600 pt-0.5">
                  <span>Custom step (pt):</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={nudgeStepDraft}
                    placeholder={String(nudgeStepPt)}
                    onMouseDown={(e) => {
                      if (document.activeElement !== e.currentTarget) {
                        nudgeSelectOnMouseUpRef.current = true;
                      }
                    }}
                    onFocus={(e) => {
                      setNudgeInputFocused(true);
                      e.currentTarget.select();
                    }}
                    onMouseUp={(e) => {
                      if (nudgeSelectOnMouseUpRef.current) {
                        e.preventDefault();
                        e.currentTarget.select();
                        nudgeSelectOnMouseUpRef.current = false;
                      }
                    }}
                    onChange={(e) => {
                      const raw = e.target.value;
                      if (!/^[0-9./\s]*$/.test(raw)) return;
                      setNudgeStepDraft(raw);
                      const parsed = parseNudgeStepInput(raw);
                      if (parsed !== null) {
                        onNudgeStepChange(parsed);
                      }
                    }}
                    onBlur={() => {
                      setNudgeInputFocused(false);
                      nudgeSelectOnMouseUpRef.current = false;
                      const parsed = parseNudgeStepInput(nudgeStepDraft);
                      if (parsed !== null) {
                        onNudgeStepChange(parsed);
                        setNudgeStepDraft(String(parsed));
                      } else {
                        setNudgeStepDraft(String(nudgeStepPt));
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        const parsed = parseNudgeStepInput(nudgeStepDraft);
                        if (parsed !== null) {
                          onNudgeStepChange(parsed);
                          setNudgeStepDraft(String(parsed));
                        } else {
                          setNudgeStepDraft(String(nudgeStepPt));
                        }
                        e.currentTarget.blur();
                      }
                    }}
                    className="w-20 px-2 py-1 text-xs font-mono tabular-nums border border-slate-300 rounded focus:outline-none focus:border-blue-500 text-slate-900"
                  />
                </label>
                <p className="text-[10px] text-slate-400 leading-snug border-t border-slate-100 pt-1.5">
                  Use Arrow keys to nudge selected annotations. Hold Shift for 5× step.
                </p>
              </div>
              )}
            </OverlayPortal>
          </div>

          <div className="hidden lg:flex items-center gap-2 text-[11px] text-slate-500 pl-0.5">
            <span>
              Active Tool:{' '}
              <strong className="font-semibold text-slate-700 capitalize">
                {formatToolOrTypeLabel(activeTool)}
              </strong>
            </span>
            {selectedAnnotations.length > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-blue-700 font-medium capitalize">
                  Selected: {ctx.contextLabel}
                </span>
              </>
            )}
          </div>
          {isReadOnly && onHideRibbon && (
            <button
              type="button"
              data-search-target="ribbon-hide-readonly"
              data-ribbon-util-btn="true"
              onClick={onHideRibbon}
              title="Collapse the toolbar ribbon (hover top-left for Hand / Text / Annot tools)"
              className="ml-1 inline-flex items-center gap-1 px-2 h-6 rounded border border-transparent bg-transparent hover:bg-slate-900/8 text-[11px] font-medium text-slate-700 hover:text-slate-950 transition-colors whitespace-nowrap shrink-0"
            >
              <PanelTopClose className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              <span>Hide ribbon</span>
            </button>
          )}
        </div>
      </div>

      {/* Ribbon Groups Strip */}
      <div data-hezpdf-ribbon-body="true" className="relative bg-white">
        {canScrollRibbonLeft && (
          <div className="pointer-events-none absolute inset-y-0 left-0 z-10 flex items-center pl-1 pr-4 bg-gradient-to-r from-white via-white/95 to-transparent">
            <button
              type="button"
              aria-label="Scroll ribbon left"
              title="Scroll ribbon left"
              onClick={() => scrollRibbonBy(-240)}
              className="pointer-events-auto flex items-center justify-center w-6 h-10 rounded-md bg-white/95 border border-slate-200/90 shadow-sm text-slate-600 hover:text-blue-700 hover:bg-blue-50 hover:border-blue-300 transition-colors cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
          </div>
        )}
        <div
          ref={ribbonScrollRef}
          data-ribbon-scroll="true"
          onScroll={updateRibbonScrollArrows}
          onContextMenu={(e) => {
            if (activeTab !== 'home' || !onOpenCustomizeRibbon) return;
            const target = e.target as HTMLElement | null;
            if (target?.closest('input, textarea, [contenteditable="true"]')) return;
            e.preventDefault();
            setPresetContextMenu(null);
            setHomeContextMenu({ x: e.clientX, y: e.clientY });
          }}
          className="flex items-stretch px-1.5 pr-6 py-1 overflow-x-auto overflow-y-hidden bg-white [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden"
        >
        {/* Permanently Fixed Vertical 3-Button Navigation Stack (Hand, Text, Annot) */}
        <RibbonGroup label="Mode" compact>
          <ModeToolStack
            activeTool={activeTool}
            onSelectTool={onSelectTool}
            columnSelectMode={columnSelectMode}
            onSelectColumnMode={onSelectColumnMode}
            textSelectCopyFormat={textSelectCopyFormat}
            onChangeTextSelectCopyFormat={onChangeTextSelectCopyFormat}
            textSelectIncludeTextAnnots={textSelectIncludeTextAnnots}
            onToggleTextSelectIncludeTextAnnots={onToggleTextSelectIncludeTextAnnots}
            showNearTextAltHint={showNearTextAltHint}
            onToggleShowNearTextAltHint={onToggleShowNearTextAltHint}
            isReadOnly={isReadOnly}
          />
        </RibbonGroup>

        {/* =================================================================== */}
        {/* TAB 1: HOME (Registry-Driven Auto-Packing Layout)                   */}
        {/* =================================================================== */}
        {activeTab === 'home' && (
          <div
            data-home-ribbon-items="true"
            className="flex items-center gap-1 h-[66px] px-2 shrink-0 flex-1"
          >
            {packedHomeColumns.map((col, colIdx) => {
              if (col.kind === 'divider') {
                return (
                  <div
                    key={`home-div-${colIdx}`}
                    role="separator"
                    aria-orientation="vertical"
                    className="self-stretch my-0.5 mx-1.5 border-r border-slate-200 shrink-0"
                  />
                );
              }
              if (col.kind === 'large') {
                return (
                  <React.Fragment
                    key={`home-lg-${col.entry.id}-${col.entry.subItemId ?? 'none'}`}
                  >
                    {renderHomeRibbonItem(col.entry.id, 'large', col.entry.subItemId)}
                  </React.Fragment>
                );
              }
              if (col.kind === 'medium-stack') {
                return (
                  <div
                    key={`home-med-${colIdx}-${col.entries.map((e) => e.id).join('-')}`}
                    className="flex flex-col justify-center items-stretch gap-0.5 shrink-0"
                  >
                    {col.entries.map((entry) => (
                      <React.Fragment key={entry.id}>
                        {renderHomeRibbonItem(entry.id, 'medium')}
                      </React.Fragment>
                    ))}
                  </div>
                );
              }
              return (
                <div
                  key={`home-ico-${colIdx}-${col.entries.map((e) => e.id).join('-')}`}
                  className="flex flex-col justify-center items-center gap-0.5 shrink-0"
                >
                  {col.entries.map((entry) => (
                    <React.Fragment key={entry.id}>
                      {renderHomeRibbonItem(entry.id, 'icon')}
                    </React.Fragment>
                  ))}
                </div>
              );
            })}
          </div>
        )}

        {/* =================================================================== */}
        {/* TAB 2: TOOL FORMAT                                                  */}
        {/* =================================================================== */}
        {activeTab === 'format' && activeTool === 'flat-edit' && !isFormMode && (
          <FlatEditToolFormatBar
            isBusy={isBusy}
            scope={flatEditScope}
            onChangeScope={onChangeFlatEditScope}
            filters={flatEditFilters}
            onChangeFilters={onChangeFlatEditFilters}
            selectedObjects={flatEditSelectedObjects}
            selectionPageNumber={flatEditSelectionPageNumber}
            selectionPageHeightPt={flatEditSelectionPageHeightPt}
            currentPageWarning={flatEditCurrentPageWarning}
            onOpenPageWarning={onOpenFlatEditPageWarning}
            systemFonts={flatEditSystemFonts}
            onEnsureSystemFonts={onEnsureFlatEditSystemFonts}
            onLoadFontFile={onLoadFlatEditFontFile}
            onApplyTextStyle={onApplyFlatTextStyle}
            onOpenJoinParagraph={onOpenFlatJoinParagraphModal}
            isInlineTextEditing={flatEditInlineEditing}
            inlineEditAlign={flatEditInlineAlign}
            persistedBoxAlign={flatEditPersistedBoxAlign}
            canUngroupParagraph={flatEditCanUngroupParagraph}
            onUngroupParagraph={onUngroupFlatParagraph}
            paragraphSession={flatEditParagraphSession}
            onUpdateParagraphLineHeight={onUpdateFlatParagraphLineHeight}
            onCommitParagraph={onCommitFlatParagraph}
            autoGrowRight={flatEditAutoGrowRight}
            autoGrowDown={flatEditAutoGrowDown}
            onToggleAutoGrowRight={onToggleFlatEditAutoGrowRight}
            onToggleAutoGrowDown={onToggleFlatEditAutoGrowDown}
            onConvertLinesToAnnotation={onConvertFlatLinesToAnnotation}
            onApplyPathStyle={onApplyFlatPathStyle}
            onTransformSelectedImages={onTransformSelectedFlatImages}
            onReplaceSelectedImage={onReplaceSelectedFlatImage}
            onReorderSelectedObjects={onReorderSelectedFlatObjects}
            computeFixedPos={computeFixedPos}
            onToolbarMouseDownCapture={handleToolbarMouseDownCapture}
          />
        )}

        {activeTab === 'format' && isFormMode && tabOrderToolActive && (
          <>
            <RibbonGroup label="Tab Order">
              <LargeRibbonButton
                icon={<ListOrdered className="w-[18px] h-[18px]" />}
                label="Tab Order"
                title="Tab Order tool is active — click fields or drag a box to number them. Click to exit."
                active
                disabled={isBusy}
                onClick={() => onToggleTabOrderTool?.()}
              />
              <button
                type="button"
                disabled={isBusy}
                title="Finish Tab Order editing and return to Create Form"
                onClick={() => onToggleTabOrderTool?.()}
                className="flex flex-col items-center justify-center gap-1 px-2.5 h-[56px] rounded-md border border-indigo-300 bg-indigo-600 text-white hover:bg-indigo-700 active:bg-indigo-800 shadow-xs transition-colors cursor-pointer shrink-0"
              >
                <Check className="w-4 h-4 shrink-0" />
                <span className="text-[10.5px] font-semibold leading-none whitespace-nowrap">
                  Done
                </span>
              </button>
            </RibbonGroup>

            <RibbonGroup
              label="This Page"
              title="Page tab order mode (/Tabs). Editing any field manually auto-switches this page to Manual."
            >
              <div className="flex items-center gap-2.5 h-[62px]">
                <div
                  role="radiogroup"
                  aria-label="This Page tab order mode"
                  className="flex flex-col justify-center gap-[2px]"
                  title="Page tab order mode (/Tabs). Editing any field manually auto-switches this page to Manual."
                >
                  <span className="text-[9.5px] font-semibold uppercase tracking-wide text-slate-400 leading-none mb-[1px]">
                    This Page
                  </span>
                  {(
                    [
                      {
                        id: 'R' as const,
                        label: 'Row',
                        title: 'Order fields left-to-right, top-to-bottom. Editing any field auto-switches this page to Manual.',
                      },
                      {
                        id: 'C' as const,
                        label: 'Column',
                        title: 'Order fields top-to-bottom, left-to-right. Editing any field auto-switches this page to Manual.',
                      },
                      {
                        id: 'manual' as const,
                        label: 'Manual',
                        title: 'Use custom manual tab order for this page. Editing any field auto-switches this page to Manual.',
                      },
                    ] as Array<{ id: PageTabOrderMode; label: string; title: string }>
                  ).map((opt) => {
                    const checked = currentPageTabOrderMode === opt.id;
                    return (
                      <label
                        key={opt.id}
                        title={opt.title}
                        className={`flex items-center gap-1.5 text-[10.5px] leading-tight whitespace-nowrap select-none ${
                          isBusy ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer'
                        } ${checked ? 'font-semibold text-indigo-700' : 'font-medium text-slate-700 hover:text-slate-950'}`}
                      >
                        <input
                          type="radio"
                          name="ribbon-tab-order-page-mode"
                          value={opt.id}
                          checked={checked}
                          disabled={isBusy}
                          onChange={() => onChangeCurrentPageTabOrderMode?.(opt.id)}
                          className="w-3 h-3 m-0 accent-indigo-600 cursor-pointer shrink-0"
                        />
                        <span>{opt.label}</span>
                      </label>
                    );
                  })}
                </div>
                <button
                  type="button"
                  disabled={isBusy}
                  title="Switch current page to Manual mode and clear all fields on this page to End so you can number cleanly from 1"
                  onClick={() => onClearCurrentPageTabOrder?.()}
                  className="flex flex-col items-center justify-center gap-1 px-2 h-[54px] rounded border border-slate-200 bg-white hover:bg-rose-50 hover:border-rose-300 hover:text-rose-700 text-[10px] font-medium text-slate-700 transition-colors cursor-pointer whitespace-nowrap disabled:opacity-40"
                >
                  <Eraser className="w-3.5 h-3.5 shrink-0" />
                  <span>Clear Page</span>
                </button>
              </div>
            </RibbonGroup>

            <RibbonGroup label="Multi-Page Tab Order">
              {(() => {
                const isManualMode = currentPageTabOrderMode === 'manual';
                const totalPagesSafe = Math.max(1, numPages || 1);
                const mainActionLabel = isManualMode
                  ? 'Match to All Pages'
                  : 'Apply to All Pages';
                const modeLabel =
                  currentPageTabOrderMode === 'R'
                    ? 'Row'
                    : currentPageTabOrderMode === 'C'
                    ? 'Column'
                    : 'Manual';
                const mainTooltip = isManualMode
                  ? `Match Page ${currentPage}'s manual tab order onto all other pages by nearest field position`
                  : `Apply ${modeLabel} tab order mode to all ${totalPagesSafe} pages`;

                const submitSpecificRange = () => {
                  const parsed = parseTabOrderPageRange(tabOrderRangeDraft, totalPagesSafe);
                  if (onApplyTabOrderToPages) {
                    onApplyTabOrderToPages(currentPageTabOrderMode, 'specific', parsed);
                  }
                  if (parsed.length > 0) {
                    setTabOrderScopeOpen(false);
                  }
                };

                return (
                  <div ref={tabOrderScopeRef} className="relative flex flex-col justify-center gap-1 h-[62px]">
                    <div className="inline-flex items-stretch rounded-md border border-slate-300 bg-white shadow-2xs overflow-hidden">
                      <button
                        type="button"
                        disabled={isBusy}
                        title={mainTooltip}
                        onClick={() => {
                          if (onApplyTabOrderToPages) {
                            onApplyTabOrderToPages(currentPageTabOrderMode, 'all');
                          } else {
                            onApplyTabOrderModeToAllPages?.(currentPageTabOrderMode);
                          }
                        }}
                        className="px-2.5 h-[28px] text-[11px] font-semibold text-slate-700 hover:bg-indigo-50 hover:text-indigo-700 transition-colors cursor-pointer whitespace-nowrap disabled:opacity-40"
                      >
                        {mainActionLabel}
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        aria-label="Choose pages to apply tab order"
                        title="Choose page scope (All Pages, Following Pages, or Specific Pages)"
                        onClick={(e) => {
                          setTabOrderScopePos(computeFixedPos(e.currentTarget, 240));
                          setTabOrderScopeOpen((v) => !v);
                        }}
                        className={`px-1.5 h-[28px] border-l border-slate-200 flex items-center justify-center transition-colors cursor-pointer disabled:opacity-40 ${
                          tabOrderScopeOpen
                            ? 'bg-indigo-50 text-indigo-700'
                            : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800'
                        }`}
                      >
                        <ChevronDown className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <span className="text-[9.5px] text-slate-500 leading-none">
                      {isManualMode
                        ? 'Matches fields by position (1-to-1)'
                        : `Copies ${modeLabel} mode to chosen pages`}
                    </span>

                    <OverlayPortal id="ribbon-tab-order-scope-popover" open={tabOrderScopeOpen}>
                      {({ zIndex, bringToFront }) => (
                        <div
                          ref={tabOrderScopeMenuRef}
                          data-ribbon-popover="true"
                          onMouseDownCapture={handleToolbarMouseDownCapture}
                          onPointerDownCapture={bringToFront}
                          style={{
                            top: tabOrderScopePos.top,
                            left: tabOrderScopePos.left,
                            zIndex,
                          }}
                          className="fixed w-60 bg-white border border-slate-200 rounded-md shadow-2xl p-2 space-y-1.5"
                        >
                          <div className="px-1.5 pt-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                            {isManualMode
                              ? `Match Page ${currentPage} Order To`
                              : `Apply ${modeLabel} Order To`}
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              if (onApplyTabOrderToPages) {
                                onApplyTabOrderToPages(currentPageTabOrderMode, 'all');
                              } else {
                                onApplyTabOrderModeToAllPages?.(currentPageTabOrderMode);
                              }
                              setTabOrderScopeOpen(false);
                            }}
                            className="w-full flex items-center justify-between px-2 py-1.5 rounded text-[11px] font-medium text-slate-700 hover:bg-indigo-50 hover:text-indigo-700 transition-colors cursor-pointer"
                          >
                            <span>All Pages</span>
                            <span className="text-[10px] text-slate-400">
                              1–{totalPagesSafe}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onApplyTabOrderToPages?.(currentPageTabOrderMode, 'following');
                              setTabOrderScopeOpen(false);
                            }}
                            className="w-full flex items-center justify-between px-2 py-1.5 rounded text-[11px] font-medium text-slate-700 hover:bg-indigo-50 hover:text-indigo-700 transition-colors cursor-pointer"
                          >
                            <span>Following Pages</span>
                            <span className="text-[10px] text-slate-400">
                              Pages {currentPage}–{totalPagesSafe}
                            </span>
                          </button>
                          <div className="pt-1.5 border-t border-slate-100 space-y-1.5 px-1">
                            <div className="text-[10.5px] font-medium text-slate-600">
                              Specific Pages...
                            </div>
                            <div className="flex items-center gap-1">
                              <input
                                type="text"
                                value={tabOrderRangeDraft}
                                onChange={(e) => setTabOrderRangeDraft(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    submitSpecificRange();
                                  }
                                }}
                                placeholder="e.g. 2-5, 8"
                                className="flex-1 min-w-0 h-[24px] px-2 text-[11px] bg-slate-50 border border-slate-300 rounded text-slate-800 focus:outline-none focus:border-indigo-500 focus:bg-white"
                              />
                              <button
                                type="button"
                                onClick={submitSpecificRange}
                                className="px-2.5 h-[24px] rounded bg-indigo-600 hover:bg-indigo-700 text-white text-[10.5px] font-semibold transition-colors cursor-pointer shrink-0"
                              >
                                Apply
                              </button>
                            </div>
                          </div>
                          {isManualMode && (
                            <p className="px-1 pt-1 text-[10px] leading-snug text-slate-500 border-t border-slate-100">
                              Matches fields 1-to-1 by nearest position (6% tolerance); unmatched fields append in Row order.
                            </p>
                          )}
                        </div>
                      )}
                    </OverlayPortal>
                  </div>
                );
              })()}
            </RibbonGroup>

            <RibbonGroup label="Tab Numbers" isLast>
              <div
                data-search-target="ribbon-tab-numbers"
                role="radiogroup"
                aria-label="Tab Numbers visibility"
                className="flex flex-col justify-center gap-1 h-[62px]"
              >
                <span className="text-[9.5px] font-semibold uppercase tracking-wide text-slate-400 leading-none">
                  Tab Numbers
                </span>
                <div className="flex flex-col gap-1">
                  <label
                    className={`flex items-center gap-1.5 text-[10.5px] leading-tight whitespace-nowrap select-none ${
                      isBusy ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer'
                    } ${!showTabNumbersAlways ? 'font-semibold text-indigo-700' : 'font-medium text-slate-700 hover:text-slate-950'}`}
                  >
                    <input
                      type="radio"
                      name="ribbon-tab-order-numbers-visibility"
                      checked={!showTabNumbersAlways}
                      disabled={isBusy}
                      onChange={() => onSetShowTabNumbersAlways?.(false)}
                      className="w-3 h-3 m-0 accent-indigo-600 cursor-pointer shrink-0"
                    />
                    <span>Only in Tab Order tool</span>
                  </label>
                  <label
                    className={`flex items-center gap-1.5 text-[10.5px] leading-tight whitespace-nowrap select-none ${
                      isBusy ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer'
                    } ${showTabNumbersAlways ? 'font-semibold text-indigo-700' : 'font-medium text-slate-700 hover:text-slate-950'}`}
                  >
                    <input
                      type="radio"
                      name="ribbon-tab-order-numbers-visibility"
                      checked={showTabNumbersAlways}
                      disabled={isBusy}
                      onChange={() => onSetShowTabNumbersAlways?.(true)}
                      className="w-3 h-3 m-0 accent-indigo-600 cursor-pointer shrink-0"
                    />
                    <span>Always in Form mode</span>
                  </label>
                </div>
              </div>
            </RibbonGroup>
          </>
        )}

        {activeTab === 'format' &&
          !(isFormMode && tabOrderToolActive) &&
          !(activeTool === 'flat-edit' && !isFormMode) && (
          <>
            {/* 1. ACTIVE TOOL SECTION — Typewriter stack, Signatures/Stamps + Split Typewriter + Snap, Shape + 1:1 button, or Active Tool + Snap */}
            <div
              aria-label="Tool"
              className={`h-[66px] flex items-center m-0 border-r border-slate-200 shrink-0 ${
                formatTool === 'typewriter' ||
                formatTool === 'signature' ||
                formatTool === 'stamp' ||
                formatTool === 'rect' ||
                formatTool === 'oval' ||
                formatTool === 'textbox'
                  ? 'px-1 mr-1'
                  : 'p-0'
              }`}
            >
              <div className="flex items-center gap-1 h-[66px] p-0 m-0">
                <div
                  className={`${
                    formatTool === 'signature' || formatTool === 'stamp'
                      ? 'flex items-center gap-1 h-[66px] p-0 m-0'
                      : `flex flex-col gap-0.5 h-[66px] p-0 m-0 ${
                          formatTool === 'typewriter'
                            ? 'min-w-[98px]'
                            : isAreaSelectFormatActive
                            ? 'justify-center min-w-[66px]'
                            : 'justify-center min-w-[54px]'
                        }`
                  }`}
                >
                  {formatTool === 'typewriter' ? (
                    <>
                      {/* 1. Top: Typewriter */}
                      <button
                        type="button"
                        title={
                          activeFormatToolMeta?.title ||
                          'Typewriter — Click to activate, double-click to lock sticky mode'
                        }
                        onClick={(e) => onSelectTool('typewriter', e.detail >= 2, { keepCurrentTab: true })}
                        onDoubleClick={() => onLockTool('typewriter', { keepCurrentTab: true })}
                        className={`relative flex-1 min-h-0 w-full flex items-center justify-between gap-1 px-1.5 rounded border text-[10px] font-semibold transition-colors whitespace-nowrap ${
                          lockedTool === 'typewriter'
                            ? 'bg-blue-50 text-blue-700 border-amber-400'
                            : activeTool === 'typewriter'
                            ? 'bg-blue-50 text-blue-700 border-blue-300'
                            : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                        }`}
                      >
                        <span className="flex items-center gap-1 min-w-0">
                          <Keyboard className="w-3 h-3 shrink-0" />
                          <span>Typewriter</span>
                        </span>
                        {lockedTool === 'typewriter' ? (
                          <Lock className="w-2.5 h-2.5 text-amber-600 shrink-0" />
                        ) : (
                          <span className="w-2.5 shrink-0" />
                        )}
                      </button>

                      {/* 2. Middle: Saved Text / Add Text */}
                      <button
                        type="button"
                        data-saved-text-trigger="true"
                        title={
                          savedTextCount === 0
                            ? 'Add Text — open Saved Text menu to add reusable text, dates, or addresses'
                            : 'Open Saved Text presets dropdown (draggable widget)'
                        }
                        onClick={(e) => {
                          const rect = e.currentTarget.getBoundingClientRect();
                          onToggleSavedTextWidget({
                            left: Math.max(8, Math.min(rect.left, window.innerWidth - 328)),
                            top: rect.bottom + 4,
                          });
                        }}
                        className={`flex-1 min-h-0 w-full flex items-center justify-between gap-1 px-1.5 rounded border text-[10px] font-semibold transition-colors whitespace-nowrap ${
                          savedTextWidgetOpen
                            ? 'bg-blue-600 text-white border-blue-600'
                            : 'bg-white text-slate-700 border-slate-200 hover:bg-blue-50 hover:text-blue-700 hover:border-blue-300'
                        }`}
                      >
                        <span className="flex items-center gap-1 min-w-0">
                          <FileText className="w-3 h-3 shrink-0" />
                          <span>{savedTextFullLabel}</span>
                        </span>
                        <ChevronDown className="w-2.5 h-2.5 shrink-0" />
                      </button>
                    </>
                  ) : formatTool === 'signature' ? (
                    <>
                      {renderSplitTypewriterButton(true)}
                      {renderSignaturesDropdown('large', true)}
                    </>
                  ) : formatTool === 'stamp' ? (
                    <>
                      {renderSplitTypewriterButton(true)}
                      {renderStampsDropdown('large', true)}
                    </>
                  ) : isAreaSelectFormatActive ? (
                    <button
                      type="button"
                      title={
                        columnSelectMode === 'multi'
                          ? 'Add Column mode active — drag additional columns on the page (click to switch back to single Area Select)'
                          : 'Add Column — switch to Multi-Column Select to add columns to your selection'
                      }
                      onClick={() =>
                        onSelectColumnMode?.(columnSelectMode === 'multi' ? 'single' : 'multi')
                      }
                      className={`relative flex items-center justify-center h-[42px] px-1.5 m-0 rounded text-[10px] font-semibold transition-colors whitespace-nowrap ${
                        columnSelectMode === 'multi'
                          ? 'bg-blue-50 text-blue-700 ring-1 ring-blue-300'
                          : 'text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <span className="flex flex-col items-center leading-none gap-0.5 p-0 m-0">
                        <Columns3 className="w-4 h-4 shrink-0" />
                        <span className="text-[10px] tracking-tight leading-none">
                          Add Column
                        </span>
                      </span>
                    </button>
                  ) : (
                    /* Top: Active Tool Button (zero internal padding/margin overhead) */
                    <button
                      type="button"
                      disabled={!formatTool || !activeFormatToolMeta}
                      title={activeFormatToolMeta?.title || 'No creation tool or annotation active'}
                      onClick={(e) => {
                        if (formatTool) onSelectTool(formatTool, e.detail >= 2, { keepCurrentTab: true });
                      }}
                      onDoubleClick={() => {
                        if (formatTool) onLockTool(formatTool, { keepCurrentTab: true });
                      }}
                      className={`relative flex items-center justify-center h-[42px] p-0 m-0 rounded text-[10px] font-semibold transition-colors whitespace-nowrap ${
                        !formatTool || !activeFormatToolMeta
                          ? 'opacity-40 cursor-not-allowed text-slate-400 bg-slate-50'
                          : lockedTool === formatTool
                          ? 'bg-blue-50 text-blue-700 ring-1 ring-amber-400'
                          : activeTool === formatTool
                          ? 'bg-blue-50 text-blue-700 ring-1 ring-blue-300'
                          : 'text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      {lockedTool && lockedTool === formatTool && (
                        <Lock className="w-2.5 h-2.5 text-amber-600 absolute top-0.5 right-0.5" />
                      )}
                      <span className="flex flex-col items-center leading-none gap-0.5 p-0 m-0">
                        <span>{activeFormatToolMeta ? activeFormatToolMeta.icon : <Square className="w-4 h-4" />}</span>
                        <span className="text-[10px] tracking-tight leading-none">
                          {activeFormatToolMeta ? activeFormatToolMeta.label : 'No Tool'}
                        </span>
                      </span>
                    </button>
                  )}

                  {/* Bottom or Side: Snap / Snapping Dropdown Button */}
                  <div
                    ref={snapWrapRef}
                    className={`relative ${
                      formatTool === 'typewriter'
                        ? 'flex-1 min-h-0 flex'
                        : formatTool === 'signature' || formatTool === 'stamp'
                        ? 'h-[64px] flex'
                        : ''
                    }`}
                  >
                  <button
                    type="button"
                    data-search-target="ribbon-snap"
                    disabled={!showSnapSettingsGroup}
                    onClick={(e) => {
                      if (!showSnapSettingsGroup) return;
                      if (!snapDropOpen) {
                        setSnapDropPos(computeFixedPos(e.currentTarget, 240));
                      }
                      setSnapDropOpen((v) => !v);
                    }}
                    title="Tool Snapping Options (stays open when clicking PDF)"
                    className={`${
                      formatTool === 'typewriter'
                        ? 'w-full h-full flex items-center justify-between gap-1 px-1.5 rounded border text-[10px] font-semibold transition-colors whitespace-nowrap'
                        : formatTool === 'signature' || formatTool === 'stamp'
                        ? 'w-[50px] h-[64px] flex flex-col items-center justify-center gap-1 px-1 rounded-md border text-[11px] font-medium leading-none transition-colors whitespace-nowrap'
                        : 'w-full flex items-center justify-center gap-1 h-[22px] px-1 rounded border text-[10px] font-semibold transition-colors whitespace-nowrap'
                    } ${
                      !showSnapSettingsGroup
                        ? 'opacity-40 cursor-not-allowed bg-slate-50 border-slate-200 text-slate-400'
                        : snapDropOpen
                        ? 'bg-cyan-100 border-cyan-500 text-cyan-900'
                        : globalSnapEnabled
                        ? 'bg-cyan-50/70 border-cyan-300 text-cyan-800 hover:bg-cyan-100/70'
                        : 'bg-white border-slate-200 text-slate-500 hover:bg-slate-100'
                    }`}
                  >
                    {formatTool === 'typewriter' ? (
                      <>
                        <span className="flex items-center gap-1 min-w-0">
                          <Magnet className="w-3 h-3 shrink-0" />
                          <span>Snapping</span>
                        </span>
                        <ChevronDown className="w-2.5 h-2.5 shrink-0" />
                      </>
                    ) : formatTool === 'signature' || formatTool === 'stamp' ? (
                      <>
                        <Magnet className="w-4 h-4 shrink-0" />
                        <span className="flex items-center gap-0.5 text-[10px]">
                          <span>Snap</span>
                          <ChevronDown className="w-2.5 h-2.5 shrink-0" />
                        </span>
                      </>
                    ) : (
                      <>
                        <Magnet className="w-3 h-3 shrink-0" />
                        <span>Snap</span>
                        <ChevronDown className="w-2.5 h-2.5 shrink-0" />
                      </>
                    )}
                  </button>

                  <OverlayPortal id="ribbon-snap-menu" open={snapDropOpen && showSnapSettingsGroup}>
                    {({ zIndex, bringToFront }) => (
                      <div
                        ref={snapMenuRef}
                        data-overlay-floating="true"
                        onPointerDownCapture={bringToFront}
                        style={{ top: snapDropPos.top, left: snapDropPos.left, zIndex }}
                        className="fixed w-64 bg-white border border-slate-200 rounded-md shadow-2xl p-2.5 space-y-2 text-left whitespace-normal"
                      >
                      <div className="flex items-center justify-between border-b border-slate-100 pb-1.5">
                        <span className="text-[11px] font-semibold text-slate-800 capitalize">
                          {formatToolOrTypeLabel(snapToolKey)} Snapping
                        </span>
                        <button
                          type="button"
                          onClick={onToggleGlobalSnap}
                          className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border ${
                            globalSnapEnabled
                              ? 'bg-cyan-100 border-cyan-400 text-cyan-900'
                              : 'bg-slate-100 border-slate-300 text-slate-500'
                          }`}
                        >
                          {globalSnapEnabled ? 'Master: On' : 'Master: Off'}
                        </button>
                      </div>

                      <div className="space-y-1">
                        {snapToolKey === 'typewriter' ||
                        snapToolKey === 'signature' ||
                        snapToolKey === 'stamp' ||
                        snapToolKey === 'form-textfield' ||
                        snapToolKey === 'form-dropdown' ? (
                          (() => {
                            const isStampSnapKey = snapToolKey === 'stamp';
                            const rawHorzOn = isStampSnapKey
                              ? rawSnapSettings.snapHorizontalLines !== false
                              : Boolean(rawSnapSettings.snapHorizontalLines);
                            const rawCellCenterOn = rawSnapSettings.snapCellCenter !== false;
                            const showHorzWritingTip = Boolean(rawSnapSettings.snapBaseline && rawHorzOn);

                            const cellCenterRow = (
                              <label className="flex items-center justify-between px-1.5 py-1 rounded hover:bg-slate-50 cursor-pointer text-xs">
                                <span className="text-slate-700">Center of Box</span>
                                <input
                                  type="checkbox"
                                  checked={effectiveSnap.snapCellCenter}
                                  onChange={() =>
                                    onUpdateToolSnap(snapToolKey, {
                                      snapCellCenter: !rawCellCenterOn,
                                    })
                                  }
                                  className="w-3.5 h-3.5 accent-cyan-600"
                                />
                              </label>
                            );

                            const writingLineBlock = (
                              <>
                                <label className="flex items-center justify-between px-1.5 py-1 rounded hover:bg-slate-50 cursor-pointer text-xs">
                                  <span className="text-slate-700">Writing Line</span>
                                  <input
                                    type="checkbox"
                                    checked={effectiveSnap.snapBaseline}
                                    onChange={() => {
                                      const nextBaseline = !rawSnapSettings.snapBaseline;
                                      onUpdateToolSnap(snapToolKey, {
                                        snapBaseline: nextBaseline,
                                        ...(!nextBaseline ? { smartAlignEnabled: false } : {}),
                                      });
                                    }}
                                    className="w-3.5 h-3.5 accent-cyan-600"
                                  />
                                </label>
                                <label
                                  className={`ml-3 pl-2.5 border-l-2 border-slate-200 flex items-center justify-between px-1.5 py-1 rounded text-xs ${
                                    rawSnapSettings.snapBaseline
                                      ? 'hover:bg-slate-50 cursor-pointer text-slate-700'
                                      : 'opacity-45 cursor-not-allowed text-slate-400'
                                  }`}
                                  title={
                                    rawSnapSettings.snapBaseline
                                      ? 'Automatically align to left, tab, center, or right of writing lines'
                                      : 'Enable Writing Line above to toggle Smart Alignment'
                                  }
                                >
                                  <span>Smart Alignment</span>
                                  <input
                                    type="checkbox"
                                    disabled={!rawSnapSettings.snapBaseline}
                                    checked={effectiveSnap.smartAlign}
                                    onChange={() => {
                                      if (!rawSnapSettings.snapBaseline) return;
                                      onUpdateToolSnap(snapToolKey, {
                                        smartAlignEnabled: !(rawSnapSettings.smartAlignEnabled !== false),
                                      });
                                    }}
                                    className="w-3.5 h-3.5 accent-cyan-600 disabled:opacity-50"
                                  />
                                </label>
                              </>
                            );

                            const lineTogglesBlock = (
                              <>
                                <label className="flex items-center justify-between px-1.5 py-1 rounded hover:bg-slate-50 cursor-pointer text-xs">
                                  <span className="text-slate-700">Vertical Line</span>
                                  <input
                                    type="checkbox"
                                    checked={effectiveSnap.lineSnap}
                                    onChange={() =>
                                      onUpdateToolSnap(snapToolKey, {
                                        lineSnapEnabled: !rawSnapSettings.lineSnapEnabled,
                                      })
                                    }
                                    className="w-3.5 h-3.5 accent-cyan-600"
                                  />
                                </label>
                                <label className="flex items-center justify-between px-1.5 py-1 rounded hover:bg-slate-50 cursor-pointer text-xs">
                                  <span className="text-slate-700">Horizontal Line</span>
                                  <input
                                    type="checkbox"
                                    checked={effectiveSnap.snapHorizontalLines}
                                    onChange={() =>
                                      onUpdateToolSnap(snapToolKey, {
                                        snapHorizontalLines: !rawHorzOn,
                                      })
                                    }
                                    className="w-3.5 h-3.5 accent-cyan-600"
                                  />
                                </label>
                                {showHorzWritingTip && (
                                  <div className="text-[10px] text-amber-700 px-1.5 leading-tight">
                                    Tip: Best off while Writing Line is on
                                  </div>
                                )}
                              </>
                            );

                            return (
                              <>
                                <label className="flex items-center justify-between px-1.5 py-1 rounded hover:bg-slate-50 cursor-pointer text-xs">
                                  <span className="text-slate-700">Below Text</span>
                                  <input
                                    type="checkbox"
                                    checked={effectiveSnap.snapBelowText}
                                    onChange={() =>
                                      onUpdateToolSnap(snapToolKey, {
                                        snapBelowText: !rawSnapSettings.snapBelowText,
                                      })
                                    }
                                    className="w-3.5 h-3.5 accent-cyan-600"
                                  />
                                </label>
                                <label className="flex items-center justify-between px-1.5 py-1 rounded hover:bg-slate-50 cursor-pointer text-xs">
                                  <span className="text-slate-700">Top of Text</span>
                                  <input
                                    type="checkbox"
                                    checked={effectiveSnap.snapTopOfText}
                                    onChange={() =>
                                      onUpdateToolSnap(snapToolKey, {
                                        snapTopOfText: !rawSnapSettings.snapTopOfText,
                                      })
                                    }
                                    className="w-3.5 h-3.5 accent-cyan-600"
                                  />
                                </label>
                                {isStampSnapKey ? (
                                  <>
                                    {lineTogglesBlock}
                                    {writingLineBlock}
                                    <div className="pt-1 border-t border-slate-100 space-y-1">
                                      {cellCenterRow}
                                    </div>
                                  </>
                                ) : (
                                  <>
                                    {cellCenterRow}
                                    {lineTogglesBlock}
                                    <div className="pt-1 border-t border-slate-100 space-y-1">
                                      {writingLineBlock}
                                    </div>
                                  </>
                                )}
                              </>
                            );
                          })()
                        ) : snapToolKey === 'form-checkbox' || snapToolKey === 'form-radio' ? (
                          (() => {
                            const rawHorzOn = rawSnapSettings.snapHorizontalLines !== false;
                            const rawCellCenterOn = rawSnapSettings.snapCellCenter !== false;
                            const rawAutoShrinkOn = rawSnapSettings.autoShrink !== false;
                            const rawAutoExpandOn = Boolean(rawSnapSettings.autoExpand);
                            return (
                              <>
                                <label className="flex items-center justify-between px-1.5 py-1 rounded hover:bg-slate-50 cursor-pointer text-xs">
                                  <span className="text-slate-700">Below Text</span>
                                  <input
                                    type="checkbox"
                                    checked={effectiveSnap.snapBelowText}
                                    onChange={() =>
                                      onUpdateToolSnap(snapToolKey, {
                                        snapBelowText: !rawSnapSettings.snapBelowText,
                                      })
                                    }
                                    className="w-3.5 h-3.5 accent-cyan-600"
                                  />
                                </label>
                                <label className="flex items-center justify-between px-1.5 py-1 rounded hover:bg-slate-50 cursor-pointer text-xs">
                                  <span className="text-slate-700">Top of Text</span>
                                  <input
                                    type="checkbox"
                                    checked={effectiveSnap.snapTopOfText}
                                    onChange={() =>
                                      onUpdateToolSnap(snapToolKey, {
                                        snapTopOfText: !rawSnapSettings.snapTopOfText,
                                      })
                                    }
                                    className="w-3.5 h-3.5 accent-cyan-600"
                                  />
                                </label>
                                <label className="flex items-center justify-between px-1.5 py-1 rounded hover:bg-slate-50 cursor-pointer text-xs">
                                  <span className="text-slate-700">Center of Box</span>
                                  <input
                                    type="checkbox"
                                    checked={effectiveSnap.snapCellCenter}
                                    onChange={() =>
                                      onUpdateToolSnap(snapToolKey, {
                                        snapCellCenter: !rawCellCenterOn,
                                      })
                                    }
                                    className="w-3.5 h-3.5 accent-cyan-600"
                                  />
                                </label>
                                <label className="flex items-center justify-between px-1.5 py-1 rounded hover:bg-slate-50 cursor-pointer text-xs">
                                  <span className="text-slate-700">Vertical Line</span>
                                  <input
                                    type="checkbox"
                                    checked={effectiveSnap.lineSnap}
                                    onChange={() =>
                                      onUpdateToolSnap(snapToolKey, {
                                        lineSnapEnabled: !rawSnapSettings.lineSnapEnabled,
                                      })
                                    }
                                    className="w-3.5 h-3.5 accent-cyan-600"
                                  />
                                </label>
                                <label className="flex items-center justify-between px-1.5 py-1 rounded hover:bg-slate-50 cursor-pointer text-xs">
                                  <span className="text-slate-700">Horizontal Line</span>
                                  <input
                                    type="checkbox"
                                    checked={effectiveSnap.snapHorizontalLines}
                                    onChange={() =>
                                      onUpdateToolSnap(snapToolKey, {
                                        snapHorizontalLines: !rawHorzOn,
                                      })
                                    }
                                    className="w-3.5 h-3.5 accent-cyan-600"
                                  />
                                </label>
                                <label className="flex items-center justify-between px-1.5 py-1 rounded hover:bg-slate-50 cursor-pointer text-xs">
                                  <span className="text-slate-700">Writing Line</span>
                                  <input
                                    type="checkbox"
                                    checked={effectiveSnap.snapBaseline}
                                    onChange={() =>
                                      onUpdateToolSnap(snapToolKey, {
                                        snapBaseline: !rawSnapSettings.snapBaseline,
                                      })
                                    }
                                    className="w-3.5 h-3.5 accent-cyan-600"
                                  />
                                </label>
                                <label className="flex items-center justify-between px-1.5 py-1 rounded hover:bg-slate-50 cursor-pointer text-xs border-t border-slate-100 pt-1.5">
                                  <span className="text-slate-700">
                                    {snapToolKey === 'form-radio' ? '1:1 Circle' : '1:1 Square'}
                                  </span>
                                  <input
                                    type="checkbox"
                                    checked={effectiveSnap.circleSnap}
                                    onChange={() =>
                                      onUpdateToolSnap(snapToolKey, {
                                        circleSnapEnabled: !rawSnapSettings.circleSnapEnabled,
                                      })
                                    }
                                    className="w-3.5 h-3.5 accent-cyan-600"
                                  />
                                </label>
                                <div className="pt-1 border-t border-slate-100 space-y-1">
                                  <label
                                    className="flex items-center justify-between px-1.5 py-1 rounded hover:bg-slate-50 cursor-pointer text-xs"
                                    title="Automatically shrink to fit inside smaller PDF checkbox/radio squares"
                                  >
                                    <span className="text-slate-700">Auto-Shrink</span>
                                    <input
                                      type="checkbox"
                                      checked={rawAutoShrinkOn}
                                      onChange={() =>
                                        onUpdateToolSnap(snapToolKey, {
                                          autoShrink: !rawAutoShrinkOn,
                                        })
                                      }
                                      className="w-3.5 h-3.5 accent-cyan-600"
                                    />
                                  </label>
                                  <label
                                    className="flex items-center justify-between px-1.5 py-1 rounded hover:bg-slate-50 cursor-pointer text-xs"
                                    title="Automatically grow to fill larger PDF checkbox/radio squares"
                                  >
                                    <span className="text-slate-700">Auto-Grow</span>
                                    <input
                                      type="checkbox"
                                      checked={rawAutoExpandOn}
                                      onChange={() =>
                                        onUpdateToolSnap(snapToolKey, {
                                          autoExpand: !rawAutoExpandOn,
                                        })
                                      }
                                      className="w-3.5 h-3.5 accent-cyan-600"
                                    />
                                  </label>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      onOpenBorderlessOversizeModal?.(snapToolKey);
                                      setSnapDropOpen(false);
                                    }}
                                    className="w-full flex items-center justify-between px-1.5 py-1 rounded text-left text-[11px] font-medium text-cyan-700 hover:bg-cyan-50/80 transition-colors"
                                  >
                                    <span>Borderless Auto-Fit Oversize:</span>
                                    <span className="font-mono font-semibold">
                                      {effectiveSnap.borderlessOversizePct}%
                                    </span>
                                  </button>
                                </div>
                              </>
                            );
                          })()
                        ) : (
                          <>
                            {canUseWritingLine && (
                              <label className="flex items-center justify-between px-1.5 py-1 rounded hover:bg-slate-50 cursor-pointer text-xs">
                                <span className="text-slate-700">Writing Line</span>
                                <input
                                  type="checkbox"
                                  checked={effectiveSnap.snapBaseline}
                                  onChange={() =>
                                    onUpdateToolSnap(snapToolKey, {
                                      snapBaseline: !rawSnapSettings.snapBaseline,
                                    })
                                  }
                                  className="w-3.5 h-3.5 accent-cyan-600"
                                />
                              </label>
                            )}
                            <label className="flex items-center justify-between px-1.5 py-1 rounded hover:bg-slate-50 cursor-pointer text-xs">
                              <span className="text-slate-700">Below Text</span>
                              <input
                                type="checkbox"
                                checked={effectiveSnap.snapBelowText}
                                onChange={() =>
                                  onUpdateToolSnap(snapToolKey, {
                                    snapBelowText: !rawSnapSettings.snapBelowText,
                                  })
                                }
                                className="w-3.5 h-3.5 accent-cyan-600"
                              />
                            </label>
                            <label className="flex items-center justify-between px-1.5 py-1 rounded hover:bg-slate-50 cursor-pointer text-xs">
                              <span className="text-slate-700">Top of Text</span>
                              <input
                                type="checkbox"
                                checked={effectiveSnap.snapTopOfText}
                                onChange={() =>
                                  onUpdateToolSnap(snapToolKey, {
                                    snapTopOfText: !rawSnapSettings.snapTopOfText,
                                  })
                                }
                                className="w-3.5 h-3.5 accent-cyan-600"
                              />
                            </label>
                            <label className="flex items-center justify-between px-1.5 py-1 rounded hover:bg-slate-50 cursor-pointer text-xs">
                              <span className="text-slate-700">Line Snap</span>
                              <input
                                type="checkbox"
                                checked={effectiveSnap.lineSnap}
                                onChange={() =>
                                  onUpdateToolSnap(snapToolKey, {
                                    lineSnapEnabled: !rawSnapSettings.lineSnapEnabled,
                                  })
                                }
                                className="w-3.5 h-3.5 accent-cyan-600"
                              />
                            </label>
                            <label
                              className="flex items-center justify-between px-1.5 py-1 rounded hover:bg-slate-50 cursor-pointer text-xs"
                              title="The estimated center of lines made from typing underscores. Center calculation is an approximation."
                            >
                              <span className="text-slate-700">Underscore Lines</span>
                              <input
                                type="checkbox"
                                checked={effectiveSnap.snapUnderscoreLines}
                                onChange={() =>
                                  onUpdateToolSnap(snapToolKey, {
                                    snapUnderscoreLines: rawSnapSettings.snapUnderscoreLines === false,
                                  })
                                }
                                className="w-3.5 h-3.5 accent-cyan-600"
                              />
                            </label>

                            {supportsAngleSnap && (
                              <div className="pt-1 border-t border-slate-100 space-y-1.5">
                                <label className="flex items-center justify-between px-1.5 py-1 rounded hover:bg-slate-50 cursor-pointer text-xs">
                                  <span className="text-slate-700">
                                    Angle Snap {shiftPressed ? '(Shift)' : ''}
                                  </span>
                                  <input
                                    type="checkbox"
                                    checked={effectiveSnap.angleSnap}
                                    onChange={() =>
                                      onUpdateToolSnap(snapToolKey, {
                                        angleSnapEnabled: !rawSnapSettings.angleSnapEnabled,
                                      })
                                    }
                                    className="w-3.5 h-3.5 accent-cyan-600"
                                  />
                                </label>
                                <div className="flex items-center gap-1 px-1.5">
                                  <span className="text-[11px] text-slate-500 mr-auto">Step:</span>
                                  {([45, 22.5] as const).map((step) => (
                                    <button
                                      key={step}
                                      type="button"
                                      onClick={() => onUpdateToolSnap(snapToolKey, { angleStep: step })}
                                      className={`px-2 py-0.5 rounded text-[11px] font-mono border ${
                                        effectiveSnap.angleStep === step
                                          ? 'bg-cyan-50 border-cyan-500 text-cyan-800 font-semibold'
                                          : 'bg-white border-slate-200 text-slate-600'
                                      }`}
                                    >
                                      {step}°
                                    </button>
                                  ))}
                                </div>
                              </div>
                            )}

                            {(snapToolKey === 'oval' ||
                              snapToolKey === 'rect' ||
                              snapToolKey === 'textbox') && (
                              <label className="flex items-center justify-between px-1.5 py-1 rounded hover:bg-slate-50 cursor-pointer text-xs border-t border-slate-100 pt-1.5">
                                <span className="text-slate-700">
                                  {snapToolKey === 'oval' ? 'Circle' : 'Square'}
                                </span>
                                <input
                                  type="checkbox"
                                  checked={effectiveSnap.circleSnap}
                                  onChange={() =>
                                    onUpdateToolSnap(snapToolKey, {
                                      circleSnapEnabled: !rawSnapSettings.circleSnapEnabled,
                                    })
                                  }
                                  className="w-3.5 h-3.5 accent-cyan-600"
                                />
                              </label>
                            )}
                          </>
                        )}
                      </div>

                      <div className="pt-1.5 border-t border-slate-100 space-y-1">
                        <div className="text-[10px] text-slate-400 leading-tight">
                          {snapToolKey === 'typewriter' ||
                          snapToolKey === 'signature' ||
                          snapToolKey === 'form-textfield' ||
                          snapToolKey === 'form-dropdown'
                            ? 'Ctrl: Main · Shift: Smart Align · Both: All'
                            : snapToolKey === 'stamp'
                            ? 'Ctrl: Main · Shift: Cell Center · Both: All'
                            : snapToolKey === 'oval' ||
                              snapToolKey === 'rect' ||
                              snapToolKey === 'textbox' ||
                              snapToolKey === 'form-checkbox' ||
                              snapToolKey === 'form-radio'
                            ? 'Ctrl: Snaps · Shift: 1:1'
                            : ctrlPressed
                            ? 'Ctrl inverted'
                            : 'Hold Ctrl to invert'}
                        </div>
                        <div className="flex items-center justify-end gap-2">
                          {(snapToolKey === 'typewriter' ||
                            snapToolKey === 'signature') && (
                            <button
                              type="button"
                              onClick={() => {
                                onOpenAdjustSnapModal(
                                  snapToolKey === 'signature'
                                    ? 'signature'
                                    : 'typewriter'
                                );
                                setSnapDropOpen(false);
                              }}
                              className="text-[11px] font-medium text-cyan-700 hover:underline"
                            >
                              Adjust Snap...
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              onOpenSnapSettings();
                              setSnapDropOpen(false);
                            }}
                            className="text-[11px] font-medium text-blue-600 hover:underline"
                          >
                            Proximity...
                          </button>
                        </div>
                      </div>
                    </div>
                    )}
                  </OverlayPortal>
                </div>
                </div>
                {(formatTool === 'typewriter' ||
                  formatTool === 'signature') && (
                  <button
                    type="button"
                    onClick={() =>
                      onOpenAdjustSnapModal(
                        formatTool === 'signature'
                          ? 'signature'
                          : 'typewriter'
                      )
                    }
                    title="Adjust global snap offsets for Text Underscores and Vector Lines"
                    className="h-[64px] w-[54px] flex flex-col items-center justify-center gap-1 px-1 rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-cyan-50 hover:border-cyan-300 hover:text-cyan-900 text-[10px] font-semibold leading-tight transition-colors text-center shrink-0"
                  >
                    <SlidersHorizontal className="w-4 h-4 shrink-0" />
                    <span className="leading-[1.1]">Adjust Snap</span>
                  </button>
                )}
                {(formatTool === 'rect' || formatTool === 'oval' || formatTool === 'textbox') && (
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateToolSnap(formatTool, {
                        circleSnapEnabled: !rawSnapSettings.circleSnapEnabled,
                      })
                    }
                    title={
                      formatTool === 'oval'
                        ? 'Perfect Circle (1:1 aspect ratio) — synced with Circle in Snap menu'
                        : 'Perfect Square (1:1 aspect ratio) — synced with Square in Snap menu'
                    }
                    className={`h-[64px] w-[54px] flex flex-col items-center justify-center gap-1 px-1 rounded-md border text-[10px] font-semibold leading-tight transition-colors text-center shrink-0 ${
                      effectiveSnap.circleSnap
                        ? 'bg-cyan-100 border-cyan-500 text-cyan-900 shadow-2xs'
                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {formatTool === 'oval' ? (
                      <Circle className="w-4 h-4 shrink-0" />
                    ) : (
                      <Square className="w-4 h-4 shrink-0" />
                    )}
                    <span className="leading-[1.1]">
                      {formatTool === 'oval' ? 'Perfect Circle' : 'Perfect Square'}
                    </span>
                  </button>
                )}
              </div>
            </div>

            {/* CHECKMARK BUTTON PICKER — shown in Stamps Tool Format tab only when Checkmark is on the active Home ribbon */}
            {!activeFillFormField &&
              !isAreaSelectFormatActive &&
              formatTool === 'stamp' &&
              isCheckmarkOnActiveRibbon && (() => {
                const symDef = effectiveCheckmarkStamp.symbolId
                  ? getStampSymbolById(effectiveCheckmarkStamp.symbolId)
                  : undefined;
                const triggerLabel =
                  effectiveCheckmarkStamp.id === BUILTIN_SIMPLE_CHECKMARK_STAMP.id
                    ? 'Simple Checkmark'
                    : effectiveCheckmarkStamp.label;
                return (
                  <RibbonGroup label="Checkmark Button">
                    <div
                      ref={checkmarkPickerWrapRef}
                      className="flex flex-col justify-center gap-1 h-[62px] min-w-[146px] max-w-[196px]"
                    >
                      <span className="text-[10px] font-semibold text-slate-500 leading-none tracking-tight select-none">
                        Checkmark Button
                      </span>
                      <button
                        type="button"
                        disabled={isReadOnly}
                        data-search-target="ribbon-checkmark-button-picker"
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => toggleCheckmarkPickerFromEl(e.currentTarget)}
                        title="Choose which stamp the Checkmark button on the Home ribbon places"
                        aria-label="Checkmark Button stamp"
                        aria-expanded={checkmarkPickerOpen}
                        className={`h-[28px] w-full px-1.5 rounded border flex items-center gap-1.5 text-left transition-colors ${
                          isReadOnly
                            ? 'opacity-40 cursor-not-allowed bg-white text-slate-400 border-slate-200'
                            : checkmarkPickerOpen
                            ? 'bg-blue-50 border-blue-400 text-blue-800 shadow-2xs'
                            : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50 hover:border-slate-300'
                        }`}
                      >
                        <span
                          data-pdf-paper="true"
                          className="w-6 h-5 rounded-[3px] border border-slate-200 bg-white flex items-center justify-center overflow-hidden shrink-0 px-0.5"
                        >
                          {symDef ? (
                            <StampSymbolSvg
                              symbol={symDef}
                              color={
                                effectiveCheckmarkStamp.textColor ||
                                effectiveCheckmarkStamp.color ||
                                '#0F172A'
                              }
                              opacity={effectiveCheckmarkStamp.textOpacity ?? 1}
                              className="w-3.5 h-3.5 block"
                            />
                          ) : effectiveCheckmarkStamp.imageDataUrl ? (
                            <img
                              src={effectiveCheckmarkStamp.imageDataUrl}
                              alt={effectiveCheckmarkStamp.label}
                              className="max-w-full max-h-full object-contain pointer-events-none"
                            />
                          ) : (
                            (() => {
                              const bCol =
                                effectiveCheckmarkStamp.borderColor ??
                                effectiveCheckmarkStamp.color ??
                                '#DC2626';
                              const fCol = effectiveCheckmarkStamp.fillColor ?? 'transparent';
                              const tCol =
                                effectiveCheckmarkStamp.textColor ??
                                effectiveCheckmarkStamp.color ??
                                '#DC2626';
                              return (
                                <span
                                  style={{
                                    color: stampColorToRgba(
                                      tCol,
                                      effectiveCheckmarkStamp.textOpacity ?? 1,
                                      '#DC2626'
                                    ),
                                    borderColor: stampColorToRgba(
                                      bCol,
                                      effectiveCheckmarkStamp.borderOpacity ?? 1,
                                      '#DC2626'
                                    ),
                                    borderWidth:
                                      bCol === 'transparent' ||
                                      (effectiveCheckmarkStamp.borderOpacity ?? 1) <= 0
                                        ? 0
                                        : 1,
                                    backgroundColor: stampColorToRgba(
                                      fCol,
                                      effectiveCheckmarkStamp.fillOpacity ?? 1,
                                      'transparent'
                                    ),
                                  }}
                                  className="px-0.5 rounded-[2px] text-[7px] font-bold uppercase tracking-tight truncate max-w-full leading-tight"
                                >
                                  {effectiveCheckmarkStamp.text || effectiveCheckmarkStamp.label}
                                </span>
                              );
                            })()
                          )}
                        </span>
                        <span className="flex-1 min-w-0 truncate text-[11px] font-medium">
                          {triggerLabel}
                        </span>
                        <ChevronDown className="w-3 h-3 text-slate-400 shrink-0" />
                      </button>
                    </div>
                  </RibbonGroup>
                );
              })()}

            {/* 2. BORDER & FILL SECTION — Dense 2-High Tool-Specific Presets + Color Palette Modal Trigger */}
            {!activeFillFormField &&
              !isAreaSelectFormatActive &&
              !allSelectedSigOrStamp &&
              (selectedAnnotations.length > 0 || (formatTool !== 'signature' && formatTool !== 'stamp')) && (
              <RibbonGroup label="Border & Fill" compact>
                <div
                  className={`flex items-center gap-1 ${
                    colorPresetsDisabled ? 'opacity-40 pointer-events-none grayscale' : ''
                  }`}
                >
                  <div className="grid grid-rows-2 grid-flow-col gap-1 h-[62px] content-center">
                    {presets.map((preset) => {
                      const isActive = activePresetId === preset.id;
                      const hasExtraOverrides =
                        !preset.isLocked &&
                        preset.saveMoreOptions &&
                        preset.overrideKeys.some(
                          (k) => !PRESET_TOP_LEVEL_COLOR_OPACITY_KEYS.has(k)
                        );
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          disabled={colorPresetsDisabled}
                          onClick={() => onSelectPreset(preset.id)}
                          onDoubleClick={(e) => {
                            if (colorPresetsDisabled) return;
                            e.preventDefault();
                            e.stopPropagation();
                            onOpenPresetModal(undefined, preset.id);
                          }}
                          onContextMenu={(e) => {
                            if (colorPresetsDisabled) return;
                            e.preventDefault();
                            e.stopPropagation();
                            setPresetContextMenu({
                              presetId: preset.id,
                              presetName: preset.name,
                              x: e.clientX,
                              y: e.clientY,
                            });
                          }}
                          data-pdf-paper="true"
                          title={`${preset.name}${
                            preset.isLocked
                              ? ' (Locked Default)'
                              : hasExtraOverrides
                              ? ' (Includes saved tool options)'
                              : ''
                          } — Double-click or right-click to edit`}
                          className={`pdf-preset-checkerboard relative w-[30px] h-[29px] p-0 rounded border flex items-center justify-center transition-all shrink-0 ${
                            isActive && !colorPresetsDisabled
                              ? 'ring-2 ring-blue-600 border-blue-500'
                              : 'border-slate-300 hover:border-slate-400'
                          }`}
                        >
                          <PresetShapePreview preset={preset} tool={formatTool} />
                          {preset.isLocked && (
                            <span
                              title="Locked Preset 1"
                              className="absolute -top-1 -right-1 w-3.5 h-3.5 rounded-full bg-amber-500 text-white flex items-center justify-center shadow-xs"
                            >
                              <Lock className="w-2 h-2" />
                            </span>
                          )}
                          {hasExtraOverrides && (
                            <span
                              title="Custom tool settings attached to this preset"
                              className="absolute -top-1 -right-1 w-3.5 h-3.5 rounded-full bg-blue-600 text-white flex items-center justify-center shadow-xs"
                            >
                              <SlidersHorizontal className="w-2 h-2" />
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>

                  {/* Color Wheel / Palette Icon Button -> Opens Color & Preset Studio Modal */}
                  <button
                    type="button"
                    data-preset-studio-button="true"
                    disabled={colorPresetsDisabled}
                    onClick={() => onOpenPresetModal()}
                    title="Border & Fill Color Studio / Opacity / Manage Presets"
                    className="flex flex-col items-center justify-center gap-0.5 w-[32px] h-[62px] rounded border border-slate-300 bg-slate-50 hover:bg-blue-50 hover:border-blue-400 hover:text-blue-700 text-slate-700 transition-colors shrink-0"
                  >
                    <Palette className="w-4 h-4" />
                    <span className="text-[9px] font-medium leading-none">Colors</span>
                  </button>

                  {/* Explicit "Update Preset" Button — shown ONLY for unlocked presets with extra format overrides */}
                  {(() => {
                    if (!activePresetId || colorPresetsDisabled) return null;
                    const activePreset = presets.find((p) => p.id === activePresetId) ?? null;
                    if (!activePreset || activePreset.isLocked || !activePreset.saveMoreOptions) {
                      return null;
                    }
                    const hasExtraOverrides = activePreset.overrideKeys.some(
                      (k) => !PRESET_TOP_LEVEL_COLOR_OPACITY_KEYS.has(k)
                    );
                    if (!hasExtraOverrides) return null;
                    return (
                      <button
                        type="button"
                        onClick={() => onUpdateActivePreset?.(activePreset.id)}
                        title={`Save current colors and overridden format settings to "${activePreset.name}"`}
                        className="flex flex-col items-center justify-center gap-0.5 px-1.5 min-w-[46px] h-[62px] rounded border border-blue-300 bg-blue-50/90 hover:bg-blue-100 hover:border-blue-400 text-blue-700 transition-colors shrink-0 text-center"
                      >
                        <Save className="w-3.5 h-3.5 shrink-0" />
                        <span className="text-[9px] font-semibold leading-[1.1]">
                          Update
                          <br />
                          Preset
                        </span>
                      </button>
                    );
                  })()}
                </div>
              </RibbonGroup>
            )}

            {/* 3B. COMPACT FORM FIELD BORDER DROPDOWN (Width + Style + Preset Border Color Link) */}
            {!activeFillFormField &&
              isFormMode &&
              isOnlyFormFieldTarget &&
              (() => {
                const selectedFormBorderFields = selectedAnnotations.filter((a) =>
                  isFormFieldType(a.type)
                );
                const primaryFfAnnot = selectedFormBorderFields[0] || null;
                const isRadioOnlyTarget =
                  selectedFormBorderFields.length > 0
                    ? selectedFormBorderFields.every((a) => a.type === 'form-radio')
                    : formatTool === 'form-radio';
                const styleOptions: Array<{ value: FormBorderStyle; label: string }> = [
                  { value: 'solid', label: 'Solid' },
                  { value: 'dashed', label: 'Dashed' },
                  { value: 'beveled', label: 'Beveled' },
                  { value: 'inset', label: 'Inset' },
                  ...(!isRadioOnlyTarget
                    ? [{ value: 'underline' as FormBorderStyle, label: 'Underline' }]
                    : []),
                ];
                const getFieldBorderWidth = (a: PdfAnnotation): number => {
                  const raw = a.formField?.borderWidth ?? a.style.strokeWidth ?? 1;
                  return Math.round(Math.max(0, Math.min(20, Number.isFinite(raw) ? raw : 1)) * 100) / 100;
                };
                const getFieldBorderStyle = (a: PdfAnnotation): FormBorderStyle =>
                  a.formField?.borderStyle ??
                  a.style.formBorderStyle ??
                  (a.style.lineStyle === 'dashed' ? 'dashed' : 'solid');
                const fieldHasVisibleBorder = (a: PdfAnnotation): boolean => {
                  const sc = (a.style.strokeColor || '').trim().toLowerCase();
                  const op = a.style.borderOpacity ?? (sc === 'transparent' ? 0 : 1);
                  const bw = getFieldBorderWidth(a);
                  return Boolean(sc && sc !== 'transparent' && sc !== 'none' && op > 0 && bw > 0);
                };

                const visibleBorderFields = selectedFormBorderFields.filter(fieldHasVisibleBorder);
                const curBorderColor = effectiveStyle.strokeColor || 'transparent';
                const curBorderOpacity =
                  effectiveStyle.borderOpacity ?? (curBorderColor === 'transparent' ? 0 : 1);
                const defaultBorderWidth =
                  Math.round(
                    Math.max(0, Math.min(20, Number(effectiveStyle.strokeWidth ?? 1))) * 100
                  ) / 100;
                const hasVisibleBorder =
                  selectedFormBorderFields.length > 0
                    ? visibleBorderFields.length > 0
                    : Boolean(
                        curBorderColor &&
                          curBorderColor !== 'transparent' &&
                          curBorderOpacity > 0 &&
                          defaultBorderWidth > 0
                      );

                const formBorderWidthSummary = summarizeValues(
                  selectedFormBorderFields,
                  (a) => (fieldHasVisibleBorder(a) ? getFieldBorderWidth(a) : 0),
                  {
                    formatLabel: (v) => (v === 0 ? 'None (0pt)' : `${formatTrimmedNumber(v)}pt`),
                    sort: (a, b) => a - b,
                  }
                );
                const formBorderStyleSummary = summarizeValues(
                  selectedFormBorderFields,
                  (a): FormBorderStyle | 'none' =>
                    fieldHasVisibleBorder(a) ? getFieldBorderStyle(a) : 'none',
                  {
                    formatLabel: (s) =>
                      s === 'none'
                        ? 'None'
                        : styleOptions.find((o) => o.value === s)?.label || s,
                  }
                );
                const formBorderColorSummary = summarizeValues(
                  selectedFormBorderFields,
                  (a) =>
                    fieldHasVisibleBorder(a)
                      ? (a.style.strokeColor || '').trim().toUpperCase()
                      : 'none',
                  { formatLabel: (c) => (c === 'none' ? 'None' : c) }
                );
                const isFormBorderWidthMixed = formBorderWidthSummary.isMixed;
                const isFormBorderStyleMixed = formBorderStyleSummary.isMixed;
                const isFormBorderColorMixed = formBorderColorSummary.isMixed;
                const isFormBorderPreviewMixed =
                  isFormBorderWidthMixed || isFormBorderStyleMixed || isFormBorderColorMixed;

                const curBorderWidth =
                  selectedFormBorderFields.length > 0 && formBorderWidthSummary.value !== undefined
                    ? formBorderWidthSummary.value
                    : primaryFfAnnot
                    ? fieldHasVisibleBorder(primaryFfAnnot)
                      ? getFieldBorderWidth(primaryFfAnnot)
                      : 0
                    : defaultBorderWidth;
                const curBorderStyleRaw: FormBorderStyle | 'none' =
                  selectedFormBorderFields.length > 0 && formBorderStyleSummary.value !== undefined
                    ? formBorderStyleSummary.value
                    : primaryFfAnnot
                    ? fieldHasVisibleBorder(primaryFfAnnot)
                      ? getFieldBorderStyle(primaryFfAnnot)
                      : 'none'
                    : effectiveStyle.formBorderStyle ??
                      (effectiveStyle.lineStyle === 'dashed' ? 'dashed' : 'solid');
                const curBorderStyle: FormBorderStyle =
                  curBorderStyleRaw === 'none' ? 'solid' : curBorderStyleRaw;
                const curStyleLabel =
                  curBorderStyleRaw === 'none'
                    ? 'None'
                    : styleOptions.find((o) => o.value === curBorderStyle)?.label || 'Solid';

                const borderBadgeText = !hasVisibleBorder
                  ? 'None'
                  : isFormBorderWidthMixed && isFormBorderStyleMixed
                  ? 'Mixed'
                  : isFormBorderWidthMixed
                  ? `Mixed · ${curStyleLabel}`
                  : isFormBorderStyleMixed
                  ? `${formatTrimmedNumber(curBorderWidth)}pt · Mixed`
                  : `${formatTrimmedNumber(curBorderWidth)}pt · ${curStyleLabel}`;

                const borderTriggerTooltip = (() => {
                  const mixedParts: string[] = [];
                  if (isFormBorderWidthMixed) {
                    mixedParts.push(`Mixed border widths: ${formBorderWidthSummary.tooltipList}`);
                  }
                  if (isFormBorderStyleMixed) {
                    mixedParts.push(`Mixed border styles: ${formBorderStyleSummary.tooltipList}`);
                  }
                  if (mixedParts.length > 0) return mixedParts.join(' • ');
                  if (!hasVisibleBorder) {
                    return 'No visible border — click to configure border width & style or edit border color';
                  }
                  return `Border Width & Style (${formatTrimmedNumber(curBorderWidth)} pt, ${curStyleLabel})`;
                })();

                const applyFormBorderWidth = (rawW: number) => {
                  if (!Number.isFinite(rawW)) return;
                  const clampedW = Math.max(0, Math.min(20, Math.round(rawW * 100) / 100));
                  applyRibbonStylePatch({ strokeWidth: clampedW }, { borderWidth: clampedW });
                };
                const applyFormBorderStyle = (nextStyle: FormBorderStyle) => {
                  applyRibbonStylePatch(
                    {
                      formBorderStyle: nextStyle,
                      lineStyle: nextStyle === 'dashed' ? 'dashed' : 'solid',
                    },
                    { borderStyle: nextStyle }
                  );
                };

                return (
                  <RibbonGroup label="Border" compact>
                    <div
                      ref={formBorderRef}
                      className={`relative flex items-center ${
                        formatDisabled ? 'opacity-40 pointer-events-none' : ''
                      }`}
                    >
                      <button
                        type="button"
                        aria-expanded={formBorderOpen}
                        onClick={(e) => {
                          setFormBorderPos(computeFixedPos(e.currentTarget, 248));
                          setFormBorderOpen((v) => !v);
                        }}
                        title={borderTriggerTooltip}
                        className={`flex flex-col items-center justify-center gap-0.5 h-[62px] min-w-[66px] px-2 rounded border transition-colors ${
                          formBorderOpen
                            ? 'bg-blue-600 border-blue-600 text-white'
                            : hasVisibleBorder
                            ? 'bg-white border-slate-300 text-slate-700 hover:bg-blue-50 hover:border-blue-400 hover:text-blue-700'
                            : 'bg-slate-100/80 border-slate-200 text-slate-400 hover:bg-slate-100 hover:border-slate-300 hover:text-slate-600'
                        }`}
                      >
                        <svg
                          data-pdf-paper="true"
                          viewBox="0 0 24 16"
                          className={`w-6 h-4 shrink-0 rounded-[2px] ${
                            formBorderOpen ? '' : 'bg-white border border-slate-200/80'
                          }`}
                          aria-hidden="true"
                        >
                          {isFormBorderPreviewMixed ? (
                            <rect
                              x="2.5"
                              y="2"
                              width="19"
                              height="12"
                              rx={isRadioOnlyTarget ? 6 : 1.5}
                              fill="none"
                              stroke={formBorderOpen ? '#FFFFFF' : '#64748B'}
                              strokeWidth={1.5}
                              strokeDasharray="3 2"
                            />
                          ) : !isFormBorderStyleMixed && curBorderStyle === 'underline' ? (
                            <line
                              x1="2"
                              y1="13"
                              x2="22"
                              y2="13"
                              stroke={
                                formBorderOpen
                                  ? '#FFFFFF'
                                  : hasVisibleBorder
                                  ? curBorderColor
                                  : '#94A3B8'
                              }
                              strokeWidth={Math.max(1.2, Math.min(3, curBorderWidth || 1.2))}
                            />
                          ) : (
                            <rect
                              x="2.5"
                              y="2"
                              width="19"
                              height="12"
                              rx={isRadioOnlyTarget ? 6 : 1.5}
                              fill="none"
                              stroke={
                                formBorderOpen
                                  ? '#FFFFFF'
                                  : hasVisibleBorder
                                  ? curBorderColor
                                  : '#94A3B8'
                              }
                              strokeWidth={Math.max(1.1, Math.min(2.6, curBorderWidth || 1.1))}
                              strokeDasharray={
                                !isFormBorderStyleMixed && curBorderStyle === 'dashed'
                                  ? '3 2'
                                  : undefined
                              }
                            />
                          )}
                        </svg>
                        <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold leading-none">
                          <span>Border</span>
                          <ChevronDown className="w-2.5 h-2.5 shrink-0" />
                        </span>
                        <span
                          className={`text-[9px] font-mono leading-none tabular-nums ${
                            formBorderOpen
                              ? 'text-blue-100'
                              : isFormBorderWidthMixed || isFormBorderStyleMixed
                              ? 'italic text-slate-500'
                              : hasVisibleBorder
                              ? 'text-slate-500'
                              : 'text-slate-400'
                          }`}
                        >
                          {borderBadgeText}
                        </span>
                      </button>

                      <OverlayPortal id="ribbon-form-border-popover" open={formBorderOpen}>
                        {({ zIndex, bringToFront }) => (
                          <div
                            ref={formBorderMenuRef}
                            data-ribbon-popover="true"
                            onMouseDownCapture={handleToolbarMouseDownCapture}
                            onPointerDownCapture={bringToFront}
                            style={{
                              position: 'fixed',
                              top: formBorderPos.top,
                              left: formBorderPos.left,
                              zIndex,
                              width: 248,
                            }}
                            className="bg-white border border-slate-200 rounded-lg shadow-xl p-2.5 space-y-2.5"
                          >
                            {/* Border Width */}
                            <div className="space-y-1.5">
                              <div className="flex items-center justify-between gap-1">
                                <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                                  Border Width (pt)
                                </span>
                                {isFormBorderWidthMixed && (
                                  <span
                                    title={`Mixed border widths: ${formBorderWidthSummary.tooltipList}`}
                                    className="text-[9.5px] italic text-slate-500"
                                  >
                                    Mixed
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-1">
                                {[0, 1, 2, 3].map((w) => {
                                  const active =
                                    !isFormBorderWidthMixed &&
                                    Math.abs(curBorderWidth - w) < 0.001;
                                  return (
                                    <button
                                      key={w}
                                      type="button"
                                      onClick={() => applyFormBorderWidth(w)}
                                      className={`flex-1 h-[24px] rounded border text-[11px] font-mono font-medium transition-colors ${
                                        active
                                          ? 'bg-blue-600 border-blue-600 text-white'
                                          : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                                      }`}
                                    >
                                      {w}
                                    </button>
                                  );
                                })}
                                <div
                                  title={
                                    isFormBorderWidthMixed
                                      ? `Mixed border widths: ${formBorderWidthSummary.tooltipList}`
                                      : 'Custom Border Width (pt)'
                                  }
                                  className="flex items-center gap-0.5 pl-1"
                                >
                                  <input
                                    type="text"
                                    inputMode="decimal"
                                    aria-label="Custom Border Width"
                                    placeholder={isFormBorderWidthMixed ? '—' : undefined}
                                    value={
                                      formBorderWidthFocused
                                        ? formBorderWidthDraft
                                        : isFormBorderWidthMixed
                                        ? ''
                                        : formatTrimmedNumber(curBorderWidth)
                                    }
                                    onFocus={(e) => {
                                      formBorderWidthDirtyRef.current = false;
                                      setFormBorderWidthDraft(
                                        isFormBorderWidthMixed
                                          ? ''
                                          : formatTrimmedNumber(curBorderWidth)
                                      );
                                      setFormBorderWidthFocused(true);
                                      const el = e.currentTarget;
                                      window.requestAnimationFrame(() => {
                                        if (document.activeElement === el) el.select();
                                      });
                                    }}
                                    onChange={(e) => {
                                      formBorderWidthDirtyRef.current = true;
                                      setFormBorderWidthDraft(e.target.value);
                                    }}
                                    onBlur={() => {
                                      setFormBorderWidthFocused(false);
                                      if (!formBorderWidthDirtyRef.current) return;
                                      const cleaned = formBorderWidthDraft
                                        .trim()
                                        .replace(/\s*pt$/i, '')
                                        .trim();
                                      if (!cleaned) return;
                                      const v = Number(cleaned);
                                      if (Number.isFinite(v)) applyFormBorderWidth(v);
                                    }}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') {
                                        e.preventDefault();
                                        (e.currentTarget as HTMLInputElement).blur();
                                      } else if (e.key === 'Escape') {
                                        e.preventDefault();
                                        formBorderWidthDirtyRef.current = false;
                                        setFormBorderWidthDraft(
                                          isFormBorderWidthMixed
                                            ? ''
                                            : formatTrimmedNumber(curBorderWidth)
                                        );
                                        (e.currentTarget as HTMLInputElement).blur();
                                      }
                                    }}
                                    className="w-[54px] h-[24px] px-1.5 text-[11px] font-mono tabular-nums bg-white border border-slate-300 rounded text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-blue-500"
                                  />
                                  <span className="text-[10px] text-slate-500">pt</span>
                                </div>
                              </div>
                            </div>

                            {/* Border Style */}
                            <div className="space-y-1.5">
                              <div className="flex items-center justify-between gap-1">
                                <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                                  Border Style
                                </span>
                                {isFormBorderStyleMixed && (
                                  <span
                                    title={`Mixed border styles: ${formBorderStyleSummary.tooltipList}`}
                                    className="text-[9.5px] italic text-slate-500"
                                  >
                                    Mixed
                                  </span>
                                )}
                              </div>
                              <div className="grid grid-cols-3 gap-1">
                                {styleOptions.map((opt) => {
                                  const active =
                                    !isFormBorderStyleMixed && curBorderStyle === opt.value;
                                  const isRepresentedMixed =
                                    isFormBorderStyleMixed &&
                                    selectedFormBorderFields.some(
                                      (a) => getFieldBorderStyle(a) === opt.value
                                    );
                                  return (
                                    <button
                                      key={opt.value}
                                      type="button"
                                      aria-pressed={isRepresentedMixed ? 'mixed' : active}
                                      title={
                                        isFormBorderStyleMixed
                                          ? `Mixed border styles: ${formBorderStyleSummary.tooltipList}`
                                          : opt.label
                                      }
                                      onClick={() => applyFormBorderStyle(opt.value)}
                                      className={`relative overflow-hidden h-[24px] rounded border text-[10.5px] font-medium transition-colors ${
                                        active
                                          ? 'bg-blue-600 border-blue-600 text-white'
                                          : isRepresentedMixed
                                          ? 'ribbon-mixed-toggle'
                                          : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                                      }`}
                                    >
                                      <MixedDiagonalToggleContent
                                        mixed={Boolean(!active && isRepresentedMixed)}
                                        className="flex items-center justify-center px-1.5"
                                      >
                                        {opt.label}
                                      </MixedDiagonalToggleContent>
                                    </button>
                                  );
                                })}
                              </div>
                            </div>

                            {!hasVisibleBorder && (
                              <div className="text-[10.5px] leading-snug text-slate-500 bg-slate-50 border border-slate-200/80 rounded px-2 py-1.5">
                                Current selection has no visible border — width &amp; style will take effect once a border color and width &gt; 0 are set.
                              </div>
                            )}

                            <div className="pt-1 border-t border-slate-100">
                              <button
                                type="button"
                                onClick={() => {
                                  setFormBorderOpen(false);
                                  onOpenPresetModal('border');
                                }}
                                className="w-full flex items-center justify-between gap-1 px-2 py-1.5 rounded text-[11px] font-medium text-blue-600 hover:text-blue-700 hover:bg-blue-50 transition-colors"
                              >
                                <span>Edit Border Color in Preset</span>
                                <span aria-hidden="true">→</span>
                              </button>
                            </div>
                          </div>
                        )}
                      </OverlayPortal>
                    </div>
                  </RibbonGroup>
                );
              })()}

            {/* 3. LINE STYLE SECTION — Line Thickness (top) + Line Style (bottom) */}
            {!activeFillFormField &&
              !isAreaSelectFormatActive &&
              !isOnlyFormFieldTarget &&
              !allSelectedSigOrStamp &&
              (selectedAnnotations.length > 0 || (formatTool !== 'signature' && formatTool !== 'stamp')) &&
              (!ctx.hasContext || ctx.showLineWidth || ctx.showLineStyle) && (
              <RibbonGroup label="Line Style">
                <div
                  className={`flex items-center gap-1.5 ${
                    formatDisabled ? 'opacity-40 pointer-events-none' : ''
                  }`}
                >
                  <div
                    className={`flex flex-col justify-center w-[98px] ${
                      isBoxPaddingTarget ? 'gap-[2px]' : 'gap-1'
                    }`}
                  >
                    {/* Line Thickness / Width editable combobox */}
                    {(!ctx.hasContext || ctx.showLineWidth) && (
                      <div
                        ref={lineWidthRef}
                        className="relative w-full"
                        title={
                          isStrokeStyleNA
                            ? 'Line Thickness — Not applicable (no selected object has a visible border)'
                            : isLineWidthMixed
                            ? `Mixed line widths: ${lineWidthSummary.tooltipList} pt`
                            : 'Line Thickness / Border Width (click to type or choose a preset)'
                        }
                      >
                        <div
                          onMouseDown={(e) => {
                            if (formatDisabled || !ctx.showLineWidth || isStrokeStyleNA) return;
                            const target = e.target as HTMLElement;
                            if (target.closest('button') || target === lineWidthInputRef.current) return;
                            e.preventDefault();
                            lineWidthInputRef.current?.focus();
                          }}
                          className={`flex items-center justify-between w-full rounded border ${
                            isBoxPaddingTarget
                              ? 'gap-1 h-[17px] px-1.5 text-[10px]'
                              : 'gap-2 h-[24px] px-2 text-[11px]'
                          } ${
                            formatDisabled || !ctx.showLineWidth || isStrokeStyleNA
                              ? 'ribbon-na-control border-slate-200 bg-slate-50 text-slate-400 opacity-55 cursor-not-allowed'
                              : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50 focus-within:border-blue-500 focus-within:ring-1 focus-within:ring-blue-500/30 focus-within:bg-white cursor-text'
                          }`}
                        >
                          <span className="flex items-center gap-1.5 min-w-0 flex-1">
                            {!isStrokeStyleNA && !isLineWidthMixed && (
                              <span
                                className={`${isBoxPaddingTarget ? 'w-4' : 'w-5'} bg-current rounded-full shrink-0 pointer-events-none`}
                                style={{
                                  height: `${Math.max(1, Math.min(isBoxPaddingTarget ? 4 : 5, effectiveStrokeWidthPt))}px`,
                                }}
                              />
                            )}
                            <input
                              ref={lineWidthInputRef}
                              type="text"
                              inputMode="decimal"
                              placeholder="—"
                              disabled={formatDisabled || !ctx.showLineWidth || isStrokeStyleNA}
                              value={
                                isStrokeStyleNA
                                  ? ''
                                  : lineWidthFocused
                                  ? lineWidthDraft
                                  : isLineWidthMixed
                                  ? ''
                                  : `${formatTrimmedNumber(effectiveStrokeWidthPt)}pt`
                              }
                              onFocus={(e) => {
                                const inputEl = e.currentTarget;
                                lineWidthCancelBlurRef.current = false;
                                setLineWidthDraft(
                                  isLineWidthMixed ? '' : formatTrimmedNumber(effectiveStrokeWidthPt)
                                );
                                setLineWidthFocused(true);
                                window.requestAnimationFrame(() => {
                                  if (document.activeElement === inputEl) {
                                    inputEl.select();
                                  }
                                });
                              }}
                              onChange={(e) => setLineWidthDraft(e.target.value)}
                              onBlur={() => {
                                setLineWidthFocused(false);
                                if (lineWidthCancelBlurRef.current) {
                                  lineWidthCancelBlurRef.current = false;
                                  setLineWidthDraft(
                                    isStrokeStyleNA || isLineWidthMixed
                                      ? ''
                                      : formatTrimmedNumber(effectiveStrokeWidthPt)
                                  );
                                  return;
                                }
                                commitLineWidthDraft(lineWidthDraft);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  lineWidthCancelBlurRef.current = false;
                                  commitLineWidthDraft(lineWidthDraft);
                                  setLineWidthOpen(false);
                                  (e.currentTarget as HTMLInputElement).blur();
                                } else if (e.key === 'Escape') {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  lineWidthCancelBlurRef.current = true;
                                  setLineWidthDraft(
                                    isStrokeStyleNA || isLineWidthMixed
                                      ? ''
                                      : formatTrimmedNumber(effectiveStrokeWidthPt)
                                  );
                                  setLineWidthOpen(false);
                                  (e.currentTarget as HTMLInputElement).blur();
                                }
                              }}
                              aria-label="Line Thickness (pt)"
                              className={`ribbon-seamless-input flex-1 min-w-0 w-full bg-transparent border-0 outline-none p-0 m-0 font-mono tabular-nums leading-none text-slate-800 placeholder:text-slate-400 disabled:cursor-not-allowed ${
                                isBoxPaddingTarget ? 'text-[10px]' : 'text-[11px]'
                              }`}
                            />
                          </span>
                          <button
                            type="button"
                            disabled={formatDisabled || !ctx.showLineWidth || isStrokeStyleNA}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={(e) => {
                              if (isStrokeStyleNA) return;
                              setLineWidthPos(
                                computeFixedPos(lineWidthRef.current || e.currentTarget, 150)
                              );
                              setLineWidthOpen((v) => !v);
                            }}
                            aria-label="Line Thickness presets"
                            className="p-0 bg-transparent border-0 flex items-center justify-center text-slate-400 hover:text-slate-600 disabled:pointer-events-none shrink-0"
                          >
                            <ChevronDown
                              className={`${isBoxPaddingTarget ? 'w-2.5 h-2.5' : 'w-3 h-3'}`}
                            />
                          </button>
                        </div>

                        <OverlayPortal id="ribbon-line-width-menu" open={lineWidthOpen && !isStrokeStyleNA}>
                          {({ zIndex, bringToFront }) => (
                            <div
                              ref={lineWidthMenuRef}
                              data-ribbon-popover="true"
                              onMouseDownCapture={handleToolbarMouseDownCapture}
                              onPointerDownCapture={bringToFront}
                              style={{ top: lineWidthPos.top, left: lineWidthPos.left, zIndex }}
                              className="fixed w-36 bg-white border border-slate-200 rounded-md shadow-xl py-1"
                            >
                            {LINE_THICKNESS_OPTIONS.map((w) => (
                              <button
                                key={w}
                                type="button"
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => {
                                  lineWidthCancelBlurRef.current = true;
                                  onUpdateStyle({ strokeWidth: w });
                                  setLineWidthDraft(formatTrimmedNumber(w));
                                  setLineWidthOpen(false);
                                  lineWidthInputRef.current?.blur();
                                }}
                                className={`w-full px-2.5 py-1.5 flex items-center justify-between gap-2 text-xs hover:bg-blue-50 hover:text-blue-700 ${
                                  !isLineWidthMixed && Math.abs(effectiveStrokeWidthPt - w) < 0.0005
                                    ? 'bg-blue-50 text-blue-700 font-semibold'
                                    : 'text-slate-700'
                                }`}
                              >
                                <span
                                  className="flex-1 bg-current rounded-full"
                                  style={{ height: `${Math.max(1, Math.min(6, w))}px` }}
                                />
                                <span className="font-mono tabular-nums text-[11px] w-10 text-right">
                                  {w} pt
                                </span>
                              </button>
                            ))}
                          </div>
                          )}
                        </OverlayPortal>
                      </div>
                    )}

                    {/* Line Style selector (Solid, Dashed, Dotted) */}
                    {(!ctx.hasContext || ctx.showLineStyle) && (
                      <div ref={lineStyleRef} className="relative w-full">
                        <button
                          type="button"
                          disabled={formatDisabled || !ctx.showLineStyle || isStrokeStyleNA}
                          onClick={(e) => {
                            if (isStrokeStyleNA) return;
                            setLineStylePos(computeFixedPos(e.currentTarget, 150));
                            setLineStyleOpen((v) => !v);
                          }}
                          title={
                            isStrokeStyleNA
                              ? 'Line Style — Not applicable (no selected object has a visible border)'
                              : isLineStyleMixed
                              ? `Mixed line styles: ${lineStyleSummary.tooltipList}`
                              : 'Line Style (Solid, Dashed, Dotted)'
                          }
                          className={`flex items-center justify-between w-full rounded border ${
                            isBoxPaddingTarget
                              ? 'gap-1 h-[17px] px-1.5 text-[10px]'
                              : 'gap-1.5 h-[24px] px-2 text-[11px]'
                          } ${
                            formatDisabled || !ctx.showLineStyle || isStrokeStyleNA
                              ? 'ribbon-na-control border-slate-200 bg-slate-50 text-slate-400 opacity-55 cursor-not-allowed'
                              : 'border-slate-300 bg-white hover:bg-slate-50 text-slate-800'
                          }`}
                        >
                          {!isStrokeStyleNA && !isLineStyleMixed && (
                            <svg
                              width={isBoxPaddingTarget ? '26' : '32'}
                              height={isBoxPaddingTarget ? '6' : '8'}
                              viewBox="0 0 32 8"
                              className="shrink-0"
                            >
                              <line
                                x1="0"
                                y1="4"
                                x2="32"
                                y2="4"
                                stroke="currentColor"
                                strokeWidth="2"
                                strokeDasharray={getStrokeDashArray(effectiveLineStyleVal, 2)}
                              />
                            </svg>
                          )}
                          <span
                            className={`truncate text-[10px] leading-none ${
                              isStrokeStyleNA
                                ? 'text-slate-400'
                                : isLineStyleMixed
                                ? 'italic text-slate-500'
                                : 'capitalize'
                            }`}
                          >
                            {isStrokeStyleNA ? '—' : isLineStyleMixed ? 'Mixed' : effectiveLineStyleVal}
                          </span>
                          <ChevronDown
                            className={`${isBoxPaddingTarget ? 'w-2.5 h-2.5' : 'w-3 h-3'} text-slate-400 shrink-0`}
                          />
                        </button>

                        <OverlayPortal id="ribbon-line-style-menu" open={lineStyleOpen && !isStrokeStyleNA}>
                          {({ zIndex, bringToFront }) => (
                            <div
                              ref={lineStyleMenuRef}
                              data-ribbon-popover="true"
                              onMouseDownCapture={handleToolbarMouseDownCapture}
                              onPointerDownCapture={bringToFront}
                              style={{ top: lineStylePos.top, left: lineStylePos.left, zIndex }}
                              className="fixed w-40 bg-white border border-slate-200 rounded-md shadow-xl py-1"
                            >
                            {LINE_STYLE_OPTIONS.map((opt) => (
                              <button
                                key={opt.value}
                                type="button"
                                onClick={() => {
                                  onUpdateStyle({ lineStyle: opt.value });
                                  setLineStyleOpen(false);
                                }}
                                className={`w-full px-2.5 py-1.5 flex items-center gap-2.5 text-xs hover:bg-blue-50 hover:text-blue-700 ${
                                  !isLineStyleMixed && effectiveLineStyleVal === opt.value
                                    ? 'bg-blue-50 text-blue-700 font-semibold'
                                    : 'text-slate-700'
                                }`}
                              >
                                <svg width="42" height="8" viewBox="0 0 42 8" className="shrink-0">
                                  <line
                                    x1="0"
                                    y1="4"
                                    x2="42"
                                    y2="4"
                                    stroke="currentColor"
                                    strokeWidth="2"
                                    strokeDasharray={getStrokeDashArray(opt.value, 2)}
                                  />
                                </svg>
                                <span>{opt.label}</span>
                              </button>
                            ))}
                          </div>
                          )}
                        </OverlayPortal>
                      </div>
                    )}

                    {/* Box Padding editable combobox (3rd row in 3-stack for Typewriter, Textbox & Callout) */}
                    {isBoxPaddingTarget && (
                      <div
                        ref={twPadRef}
                        className="relative w-full"
                        title={
                          !boxPadHasBorderOrFill
                            ? 'Box Padding — Not applicable (add a border or background fill to adjust)'
                            : isBoxPadMixed
                            ? `Mixed box padding: ${boxPadSummary.tooltipList} pt`
                            : 'Box Padding — space between text and border or fill (negative values tighten; click to type or choose a preset)'
                        }
                      >
                        <div
                          onMouseDown={(e) => {
                            if (formatDisabled || !boxPadHasBorderOrFill) return;
                            const target = e.target as HTMLElement;
                            if (target.closest('button') || target === twPadInputRef.current) return;
                            e.preventDefault();
                            twPadInputRef.current?.focus();
                          }}
                          className={`flex items-center justify-between w-full gap-1 h-[17px] px-1.5 rounded border text-[10px] ${
                            !boxPadHasBorderOrFill || formatDisabled
                              ? 'ribbon-na-control border-slate-200 bg-slate-50 text-slate-400 opacity-55 cursor-not-allowed'
                              : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50 focus-within:border-blue-500 focus-within:ring-1 focus-within:ring-blue-500/30 focus-within:bg-white cursor-text'
                          }`}
                        >
                          <span className="flex items-center gap-1.5 min-w-0 flex-1">
                            <svg
                              width="16"
                              height="10"
                              viewBox="0 0 16 10"
                              className="w-4 h-[10px] text-current shrink-0 pointer-events-none"
                              aria-hidden="true"
                            >
                              <rect
                                x="0.75"
                                y="0.75"
                                width="14.5"
                                height="8.5"
                                rx="1"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="1"
                              />
                              <rect
                                x="3.5"
                                y="3.25"
                                width="9"
                                height="3.5"
                                rx="0.5"
                                fill="currentColor"
                                opacity="0.45"
                              />
                            </svg>
                            <input
                              ref={twPadInputRef}
                              type="text"
                              inputMode="decimal"
                              placeholder="—"
                              disabled={formatDisabled || !boxPadHasBorderOrFill}
                              value={
                                !boxPadHasBorderOrFill
                                  ? ''
                                  : twPadFocused
                                  ? twPadDraft
                                  : isBoxPadMixed
                                  ? ''
                                  : `${formatTwPaddingPt(twEffectivePaddingPt)}pt`
                              }
                              onFocus={(e) => {
                                const inputEl = e.currentTarget;
                                twPadCancelBlurRef.current = false;
                                setTwPadDraft(
                                  isBoxPadMixed ? '' : formatTwPaddingPt(twEffectivePaddingPt)
                                );
                                setTwPadFocused(true);
                                window.requestAnimationFrame(() => {
                                  if (document.activeElement === inputEl) {
                                    inputEl.select();
                                  }
                                });
                              }}
                              onChange={(e) => setTwPadDraft(e.target.value)}
                              onBlur={() => {
                                setTwPadFocused(false);
                                if (twPadCancelBlurRef.current) {
                                  twPadCancelBlurRef.current = false;
                                  setTwPadDraft(
                                    !boxPadHasBorderOrFill || isBoxPadMixed
                                      ? ''
                                      : formatTwPaddingPt(twEffectivePaddingPt)
                                  );
                                  return;
                                }
                                commitTwPaddingDraft(twPadDraft);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  twPadCancelBlurRef.current = false;
                                  commitTwPaddingDraft(twPadDraft);
                                  setTwPadOpen(false);
                                  (e.currentTarget as HTMLInputElement).blur();
                                } else if (e.key === 'Escape') {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  twPadCancelBlurRef.current = true;
                                  setTwPadDraft(
                                    !boxPadHasBorderOrFill || isBoxPadMixed
                                      ? ''
                                      : formatTwPaddingPt(twEffectivePaddingPt)
                                  );
                                  setTwPadOpen(false);
                                  (e.currentTarget as HTMLInputElement).blur();
                                }
                              }}
                              aria-label="Box Padding (pt)"
                              className="ribbon-seamless-input flex-1 min-w-0 w-full bg-transparent border-0 outline-none p-0 m-0 font-mono tabular-nums text-[10px] leading-none text-slate-800 placeholder:text-slate-400 disabled:cursor-not-allowed"
                            />
                          </span>
                          <button
                            type="button"
                            disabled={formatDisabled || !boxPadHasBorderOrFill}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={(e) => {
                              if (!boxPadHasBorderOrFill) return;
                              setTwPadPos(
                                computeFixedPos(twPadRef.current || e.currentTarget, 160)
                              );
                              setTwPadOpen((v) => !v);
                            }}
                            className="p-0 bg-transparent border-0 flex items-center justify-center text-slate-400 hover:text-slate-600 disabled:pointer-events-none shrink-0"
                            aria-label="Box Padding presets"
                          >
                            <ChevronDown className="w-2.5 h-2.5" />
                          </button>
                        </div>

                        <OverlayPortal id="ribbon-tw-padding-menu" open={twPadOpen && boxPadHasBorderOrFill}>
                          {({ zIndex, bringToFront }) => (
                            <div
                              ref={twPadMenuRef}
                              data-ribbon-popover="true"
                              onMouseDownCapture={handleToolbarMouseDownCapture}
                              onPointerDownCapture={bringToFront}
                              style={{ top: twPadPos.top, left: twPadPos.left, zIndex }}
                              className="fixed min-w-[156px] bg-white border border-slate-200 rounded-md shadow-xl py-1"
                            >
                              <div className="px-2.5 pt-1 pb-1.5 mb-1 border-b border-slate-100 select-none pointer-events-none">
                                <div className="text-[11px] font-semibold text-slate-800 leading-tight">
                                  Box Padding
                                </div>
                                <div className="text-[10px] text-slate-500 leading-snug mt-0.5">
                                  Space between text and border or fill (negative values tighten)
                                </div>
                              </div>
                              {[0, 2, 4, 6, 8].map((padOpt) => (
                                <button
                                  key={padOpt}
                                  type="button"
                                  onMouseDown={(e) => e.preventDefault()}
                                  onClick={() => {
                                    twPadCancelBlurRef.current = true;
                                    onUpdateStyle({ paddingPt: padOpt });
                                    setTwPadDraft(String(padOpt));
                                    setTwPadOpen(false);
                                    twPadInputRef.current?.blur();
                                  }}
                                  className={`w-full px-2.5 py-1.5 flex items-center gap-2 text-xs hover:bg-blue-50 hover:text-blue-700 ${
                                    !isBoxPadMixed && Math.abs(twEffectivePaddingPt - padOpt) < 0.0005
                                      ? 'bg-blue-50 text-blue-700 font-semibold'
                                      : 'text-slate-700'
                                  }`}
                                >
                                  <span className="font-mono tabular-nums text-[11px]">
                                    {padOpt}pt
                                  </span>
                                </button>
                              ))}
                            </div>
                          )}
                        </OverlayPortal>
                      </div>
                    )}
                  </div>
                </div>
              </RibbonGroup>
            )}

            {/* 4. LINE & ARROW CAPS SECTION (line, arrow, measure) */}
            {ctx.showLineCaps && (() => {
              const isCapRibbonLinked =
                primaryCapAction === 'type-only'
                  ? allCapTypeLinked
                  : primaryCapAction === 'align-only'
                  ? allCapAlignLinked
                  : allCapTypeLinked && allCapAlignLinked;
              const isCapPartiallyLinked =
                primaryCapAction === 'type-only'
                  ? !allCapTypeLinked && someCapTypeLinked
                  : primaryCapAction === 'align-only'
                  ? !allCapAlignLinked && someCapAlignLinked
                  : !isCapRibbonLinked && (someCapTypeLinked || someCapAlignLinked);

              const handleToggleRibbonLink = () => {
                if (capScopeTools.length === 0) return;
                if (primaryCapAction === 'type-only') {
                  onUpdateToolCapLinkSettings(capScopeTools, { linkCapType: !allCapTypeLinked });
                } else if (primaryCapAction === 'align-only') {
                  onUpdateToolCapLinkSettings(capScopeTools, { linkCapAlign: !allCapAlignLinked });
                } else {
                  const next = !(allCapTypeLinked && allCapAlignLinked);
                  onUpdateToolCapLinkSettings(capScopeTools, {
                    linked: next,
                    linkCapType: next,
                    linkCapAlign: next,
                  });
                }
              };

              const capScopeLabel =
                capScopeTools.length === 1
                  ? formatToolOrTypeLabel(capScopeTools[0])
                  : capScopeTools.length > 1
                  ? 'selected tools'
                  : 'line';

              const linkTooltip =
                primaryCapAction === 'type-only'
                  ? `Cap Symbol Link (${capScopeLabel}): ${
                      allCapTypeLinked ? 'Linked' : someCapTypeLinked ? 'Mixed' : 'Decoupled'
                    } (click to toggle)`
                  : primaryCapAction === 'align-only'
                  ? `Edge/Center Link (${capScopeLabel}): ${
                      allCapAlignLinked ? 'Linked' : someCapAlignLinked ? 'Mixed' : 'Decoupled'
                    } (click to toggle)`
                  : isCapRibbonLinked
                  ? `Start & End Caps Linked for ${capScopeLabel} (click to decouple both)`
                  : isCapPartiallyLinked
                  ? isMixedCapTools
                    ? 'Mixed link state across selected line tools (click to link all)'
                    : `${allCapTypeLinked ? 'Cap Symbol' : 'Edge/Center'} Linked Only (click to link both)`
                  : `Start & End Caps Decoupled for ${capScopeLabel} (click to link both)`;

              const startCapSummary = summarizeValues(
                selectedCapAnnotations,
                getEffectiveAnnotStartCap,
                { formatLabel: (v) => LINE_CAP_OPTIONS.find((o) => o.value === v)?.label || 'None' }
              );
              const endCapSummary = summarizeValues(
                selectedCapAnnotations,
                getEffectiveAnnotEndCap,
                { formatLabel: (v) => LINE_CAP_OPTIONS.find((o) => o.value === v)?.label || 'None' }
              );
              const isMixedStartCap = startCapSummary.isMixed;
              const isMixedEndCap = endCapSummary.isMixed;
              const displayStartCap: LineCapStyle =
                selectedCapAnnotations.length > 0
                  ? startCapSummary.value ?? 'none'
                  : effectiveStyle.lineStartCap || 'none';
              const displayEndCap: LineCapStyle =
                selectedCapAnnotations.length > 0
                  ? endCapSummary.value ?? 'none'
                  : effectiveStyle.lineEndCap || 'none';

              return (
                <RibbonGroup label="Line Caps">
                  <div className="relative flex items-center gap-0.5">
                    <div className="flex flex-col justify-center gap-1">
                      {/* Start Cap Picker */}
                      <div ref={startCapRef} className="relative flex items-center gap-1">
                        <span className="text-[10px] font-medium text-slate-500 w-7">Start</span>
                        <button
                          type="button"
                          onClick={(e) => {
                            setStartCapPos(computeFixedPos(e.currentTarget, 264));
                            setStartCapOpen((v) => !v);
                          }}
                          title={
                            isMixedStartCap
                              ? `Mixed start line caps: ${startCapSummary.tooltipList}`
                              : 'Start Line Cap'
                          }
                          className="flex items-center justify-between gap-1.5 w-[96px] h-[24px] px-1.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-800"
                        >
                          {!isMixedStartCap && <LineCapPreviewSvg cap={displayStartCap} side="start" />}
                          <span
                            className={`text-[11px] truncate ${
                              isMixedStartCap ? 'italic text-slate-500' : ''
                            }`}
                          >
                            {isMixedStartCap
                              ? 'Mixed'
                              : LINE_CAP_OPTIONS.find((o) => o.value === displayStartCap)?.label ||
                                'None'}
                          </span>
                          <ChevronDown className="w-3 h-3 text-slate-400 shrink-0" />
                        </button>

                        {startCapOpen && (() => {
                          const capListTool = capScopeTools[0] || formatTool || 'line';
                          const capListCfg = getLineCapListConfigForTool(toolLineCapLists, capListTool);
                          const visibleCapOptions = capListCfg.order
                            .filter((cap) => capListCfg.visible[cap] !== false)
                            .map((cap) => LINE_CAP_OPTIONS.find((o) => o.value === cap))
                            .filter((o): o is (typeof LINE_CAP_OPTIONS)[number] => Boolean(o));

                          return (
                            <OverlayPortal id="ribbon-start-cap-menu" open={startCapOpen}>
                              {({ zIndex, bringToFront }) => (
                                <div
                                  ref={startCapMenuRef}
                                  onPointerDownCapture={bringToFront}
                                  style={{ top: startCapPos.top, left: startCapPos.left, zIndex }}
                                  className="fixed w-64 bg-white border border-slate-200 rounded-md shadow-xl pt-1 max-h-72 overflow-y-auto"
                                >
                              {visibleCapOptions.map((opt) => {
                                const matchingAnnots =
                                  selectedAnnotations.length > 0
                                    ? selectedCapAnnotations.filter(
                                        (a) => getEffectiveAnnotStartCap(a) === opt.value
                                      )
                                    : [];
                                const isSelected =
                                  !isMixedStartCap &&
                                  (selectedAnnotations.length > 0
                                    ? matchingAnnots.length > 0
                                    : (effectiveStyle.lineStartCap || 'none') === opt.value);
                                const startAlignSummary =
                                  selectedAnnotations.length > 0 && matchingAnnots.length > 0
                                    ? summarizeValues(
                                        matchingAnnots,
                                        (a) => resolveCapAlign(opt.value, a.style.lineStartCapAlign),
                                        { formatLabel: (v) => (v === 'center' ? 'Center' : 'Edge') }
                                      )
                                    : null;
                                const isStartAlignMixed = Boolean(startAlignSummary?.isMixed);
                                const prefAlign: LineCapAlign =
                                  selectedAnnotations.length > 0
                                    ? startAlignSummary && startAlignSummary.value !== undefined
                                      ? startAlignSummary.value
                                      : symbolAlignments[opt.value] ||
                                        getDefaultCapAlign(opt.value) ||
                                        'center'
                                    : isSelected
                                    ? resolveCapAlign(opt.value, effectiveStyle.lineStartCapAlign)
                                    : symbolAlignments[opt.value] ||
                                      getDefaultCapAlign(opt.value) ||
                                      'center';
                                return (
                                  <div
                                    key={opt.value}
                                    className={`w-full px-2 py-1 flex items-center justify-between gap-1.5 text-xs hover:bg-blue-50 ${
                                      isSelected
                                        ? 'bg-blue-50 text-blue-700 font-semibold'
                                        : 'text-slate-700'
                                    }`}
                                  >
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const nextAlign =
                                          opt.value === 'none'
                                            ? undefined
                                            : symbolAlignments[opt.value] ||
                                              getDefaultCapAlign(opt.value) ||
                                              'center';
                                        onUpdateStyle({
                                          lineStartCap: opt.value,
                                          lineStartCapAlign: nextAlign,
                                        });
                                        setStartCapOpen(false);
                                      }}
                                      className="flex items-center gap-2 flex-1 min-w-0 text-left py-0.5"
                                    >
                                      <LineCapPreviewSvg cap={opt.value} side="start" />
                                      <span className="truncate">{opt.label}</span>
                                    </button>
                                    {opt.value !== 'none' && (
                                      <button
                                        type="button"
                                        aria-pressed={
                                          isStartAlignMixed ? 'mixed' : prefAlign === 'edge'
                                        }
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          const nextAlign: LineCapAlign = isStartAlignMixed
                                            ? 'edge'
                                            : prefAlign === 'center'
                                            ? 'edge'
                                            : 'center';
                                          onUpdateCapAlignmentForCap('start', opt.value, nextAlign);
                                        }}
                                        title={
                                          isStartAlignMixed
                                            ? `Anchor for ${opt.label}: Mixed (${startAlignSummary?.tooltipList}) — click to set Edge`
                                            : `Anchor for ${opt.label}: ${
                                                prefAlign === 'center' ? 'Center' : 'Edge'
                                              } (click to toggle)`
                                        }
                                        className={`relative overflow-hidden rounded border text-[10px] font-medium transition-colors shrink-0 ${
                                          isStartAlignMixed
                                            ? 'ribbon-mixed-toggle italic'
                                            : prefAlign === 'edge'
                                            ? 'bg-blue-50 border-blue-200 text-blue-700 hover:bg-blue-100'
                                            : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
                                        }`}
                                      >
                                        <MixedDiagonalToggleContent
                                          mixed={isStartAlignMixed}
                                          className="flex items-center gap-1 px-1.5 py-0.5"
                                        >
                                          {!isStartAlignMixed && <CapAlignIcon align={prefAlign} />}
                                          <span>
                                            {isStartAlignMixed
                                              ? 'Mixed'
                                              : prefAlign === 'center'
                                              ? 'Center'
                                              : 'Edge'}
                                          </span>
                                        </MixedDiagonalToggleContent>
                                      </button>
                                    )}
                                  </div>
                                );
                              })}
                              <div className="sticky bottom-0 border-t border-slate-200 bg-slate-50 px-2 py-1 mt-1">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setStartCapOpen(false);
                                    onOpenCapListModal(capListTool);
                                  }}
                                  className="w-full flex items-center justify-center gap-1.5 px-2 py-1 rounded text-xs font-medium text-slate-700 hover:text-blue-700 hover:bg-blue-50 transition-colors"
                                >
                                  <SlidersHorizontal className="w-3 h-3" />
                                  <span>Edit list</span>
                                </button>
                              </div>
                            </div>
                              )}
                            </OverlayPortal>
                          );
                        })()}
                      </div>

                      {/* End Cap Picker */}
                      <div ref={endCapRef} className="relative flex items-center gap-1">
                        <span className="text-[10px] font-medium text-slate-500 w-7">End</span>
                        <button
                          type="button"
                          onClick={(e) => {
                            setEndCapPos(computeFixedPos(e.currentTarget, 264));
                            setEndCapOpen((v) => !v);
                          }}
                          title={
                            isMixedEndCap
                              ? `Mixed end line caps: ${endCapSummary.tooltipList}`
                              : 'End Line Cap'
                          }
                          className="flex items-center justify-between gap-1.5 w-[96px] h-[24px] px-1.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-800"
                        >
                          {!isMixedEndCap && <LineCapPreviewSvg cap={displayEndCap} side="end" />}
                          <span
                            className={`text-[11px] truncate ${
                              isMixedEndCap ? 'italic text-slate-500' : ''
                            }`}
                          >
                            {isMixedEndCap
                              ? 'Mixed'
                              : LINE_CAP_OPTIONS.find((o) => o.value === displayEndCap)?.label ||
                                'None'}
                          </span>
                          <ChevronDown className="w-3 h-3 text-slate-400 shrink-0" />
                        </button>

                        {endCapOpen && (() => {
                          const capListTool = capScopeTools[0] || formatTool || 'line';
                          const capListCfg = getLineCapListConfigForTool(toolLineCapLists, capListTool);
                          const visibleCapOptions = capListCfg.order
                            .filter((cap) => capListCfg.visible[cap] !== false)
                            .map((cap) => LINE_CAP_OPTIONS.find((o) => o.value === cap))
                            .filter((o): o is (typeof LINE_CAP_OPTIONS)[number] => Boolean(o));

                          return (
                            <OverlayPortal id="ribbon-end-cap-menu" open={endCapOpen}>
                              {({ zIndex, bringToFront }) => (
                                <div
                                  ref={endCapMenuRef}
                                  onPointerDownCapture={bringToFront}
                                  style={{ top: endCapPos.top, left: endCapPos.left, zIndex }}
                                  className="fixed w-64 bg-white border border-slate-200 rounded-md shadow-xl pt-1 max-h-72 overflow-y-auto"
                                >
                              {visibleCapOptions.map((opt) => {
                                const matchingAnnots =
                                  selectedAnnotations.length > 0
                                    ? selectedCapAnnotations.filter(
                                        (a) => getEffectiveAnnotEndCap(a) === opt.value
                                      )
                                    : [];
                                const isSelected =
                                  !isMixedEndCap &&
                                  (selectedAnnotations.length > 0
                                    ? matchingAnnots.length > 0
                                    : (effectiveStyle.lineEndCap || 'none') === opt.value);
                                const endAlignSummary =
                                  selectedAnnotations.length > 0 && matchingAnnots.length > 0
                                    ? summarizeValues(
                                        matchingAnnots,
                                        (a) => resolveCapAlign(opt.value, a.style.lineEndCapAlign),
                                        { formatLabel: (v) => (v === 'center' ? 'Center' : 'Edge') }
                                      )
                                    : null;
                                const isEndAlignMixed = Boolean(endAlignSummary?.isMixed);
                                const prefAlign: LineCapAlign =
                                  selectedAnnotations.length > 0
                                    ? endAlignSummary && endAlignSummary.value !== undefined
                                      ? endAlignSummary.value
                                      : symbolAlignments[opt.value] ||
                                        getDefaultCapAlign(opt.value) ||
                                        'center'
                                    : isSelected
                                    ? resolveCapAlign(opt.value, effectiveStyle.lineEndCapAlign)
                                    : symbolAlignments[opt.value] ||
                                      getDefaultCapAlign(opt.value) ||
                                      'center';
                                return (
                                  <div
                                    key={opt.value}
                                    className={`w-full px-2 py-1 flex items-center justify-between gap-1.5 text-xs hover:bg-blue-50 ${
                                      isSelected
                                        ? 'bg-blue-50 text-blue-700 font-semibold'
                                        : 'text-slate-700'
                                    }`}
                                  >
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const nextAlign =
                                          opt.value === 'none'
                                            ? undefined
                                            : symbolAlignments[opt.value] ||
                                              getDefaultCapAlign(opt.value) ||
                                              'center';
                                        onUpdateStyle({
                                          lineEndCap: opt.value,
                                          lineEndCapAlign: nextAlign,
                                        });
                                        setEndCapOpen(false);
                                      }}
                                      className="flex items-center gap-2 flex-1 min-w-0 text-left py-0.5"
                                    >
                                      <LineCapPreviewSvg cap={opt.value} side="end" />
                                      <span className="truncate">{opt.label}</span>
                                    </button>
                                    {opt.value !== 'none' && (
                                      <button
                                        type="button"
                                        aria-pressed={
                                          isEndAlignMixed ? 'mixed' : prefAlign === 'edge'
                                        }
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          const nextAlign: LineCapAlign = isEndAlignMixed
                                            ? 'edge'
                                            : prefAlign === 'center'
                                            ? 'edge'
                                            : 'center';
                                          onUpdateCapAlignmentForCap('end', opt.value, nextAlign);
                                        }}
                                        title={
                                          isEndAlignMixed
                                            ? `Anchor for ${opt.label}: Mixed (${endAlignSummary?.tooltipList}) — click to set Edge`
                                            : `Anchor for ${opt.label}: ${
                                                prefAlign === 'center' ? 'Center' : 'Edge'
                                              } (click to toggle)`
                                        }
                                        className={`relative overflow-hidden rounded border text-[10px] font-medium transition-colors shrink-0 ${
                                          isEndAlignMixed
                                            ? 'ribbon-mixed-toggle italic'
                                            : prefAlign === 'edge'
                                            ? 'bg-blue-50 border-blue-200 text-blue-700 hover:bg-blue-100'
                                            : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
                                        }`}
                                      >
                                        <MixedDiagonalToggleContent
                                          mixed={isEndAlignMixed}
                                          className="flex items-center gap-1 px-1.5 py-0.5"
                                        >
                                          {!isEndAlignMixed && <CapAlignIcon align={prefAlign} />}
                                          <span>
                                            {isEndAlignMixed
                                              ? 'Mixed'
                                              : prefAlign === 'center'
                                              ? 'Center'
                                              : 'Edge'}
                                          </span>
                                        </MixedDiagonalToggleContent>
                                      </button>
                                    )}
                                  </div>
                                );
                              })}
                              <div className="sticky bottom-0 border-t border-slate-200 bg-slate-50 px-2 py-1 mt-1">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEndCapOpen(false);
                                    onOpenCapListModal(capListTool);
                                  }}
                                  className="w-full flex items-center justify-center gap-1.5 px-2 py-1 rounded text-xs font-medium text-slate-700 hover:text-blue-700 hover:bg-blue-50 transition-colors"
                                >
                                  <SlidersHorizontal className="w-3 h-3" />
                                  <span>Edit list</span>
                                </button>
                              </div>
                            </div>
                              )}
                            </OverlayPortal>
                          );
                        })()}
                      </div>
                    </div>

                    {/* Aspect-Ratio Style Vertical Bracket Linking Control */}
                    <div className="relative flex items-center justify-center w-[24px] h-[52px] shrink-0">
                      <svg
                        width="24"
                        height="52"
                        viewBox="0 0 24 52"
                        fill="none"
                        className="absolute inset-0 pointer-events-none"
                      >
                        {isCapRibbonLinked ? (
                          <path
                            d="M 1 12 L 12 12 L 12 40 L 1 40"
                            stroke="#2563EB"
                            strokeWidth="1.6"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        ) : isCapPartiallyLinked ? (
                          <path
                            d="M 1 12 L 12 12 L 12 40 L 1 40"
                            stroke="#D97706"
                            strokeWidth="1.5"
                            strokeDasharray="3 2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        ) : (
                          <>
                            <path
                              d="M 1 12 L 12 12 L 12 17"
                              stroke="#94A3B8"
                              strokeWidth="1.4"
                              strokeDasharray="2.5 2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                            <path
                              d="M 12 35 L 12 40 L 1 40"
                              stroke="#94A3B8"
                              strokeWidth="1.4"
                              strokeDasharray="2.5 2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          </>
                        )}
                      </svg>
                      <button
                        type="button"
                        onClick={handleToggleRibbonLink}
                        title={linkTooltip}
                        aria-pressed={isCapPartiallyLinked ? 'mixed' : isCapRibbonLinked}
                        style={{ zIndex: TOOLBAR_TIER_Z.LOCAL_CONTROL }}
                        className={`relative w-[20px] h-[20px] rounded-full flex items-center justify-center border transition-colors shadow-sm ${
                          isCapRibbonLinked
                            ? 'bg-blue-50 border-blue-500 text-blue-700 hover:bg-blue-100'
                            : isCapPartiallyLinked
                            ? 'bg-amber-50 border-amber-400 text-amber-700 hover:bg-amber-100'
                            : 'bg-white border-slate-300 text-slate-400 hover:text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        {isCapRibbonLinked || isCapPartiallyLinked ? (
                          <Link className="w-3 h-3" />
                        ) : (
                          <Unlink className="w-3 h-3" />
                        )}
                      </button>
                    </div>

                    {/* Line Caps Advanced Settings Button */}
                    <button
                      type="button"
                      data-cap-adv-trigger="true"
                      data-search-target="ribbon-line-cap-link"
                      onClick={(e) => {
                        setCapAdvPos(computeFixedPos(e.currentTarget, 316));
                        setCapAdvOpen((v) => !v);
                      }}
                      title="Line Caps Advanced Settings (Linking & Decoupling)"
                      className={`flex flex-col items-center justify-center gap-0.5 px-1.5 h-[52px] rounded border text-[10px] font-medium transition-colors shrink-0 ${
                        capAdvOpen
                          ? 'bg-blue-600 border-blue-600 text-white'
                          : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                      }`}
                    >
                      <SlidersHorizontal className="w-3.5 h-3.5" />
                      <span>Adv</span>
                    </button>
                  </div>
                </RibbonGroup>
              );
            })()}

            {/* 5. UNIFIED TEXT TOOL SETTINGS (typewriter, textbox, callout, form-textfield, or grayed preview) */}
            {(ctx.showTextControls || formatDisabled) && (
              <>
                <RibbonGroup label="Font">
                  <div
                    className={`flex flex-col justify-center gap-1 ${
                      formatDisabled ? 'opacity-40 pointer-events-none' : ''
                    }`}
                  >
                    {/* Top Row: MS Word-style Font Family Text Dropdown + ALargeSmall + Font Size */}
                    <div className="flex items-center gap-1.5">
                      {/* MS Word-style Font Family Dropdown (Clean text box with font name + arrow, NO icon) */}
                      <div ref={fontMenuRef} className="relative">
                        <button
                          type="button"
                          disabled={formatDisabled}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={(e) => {
                            const widthEst = allowCustomAnnotationFonts ? 256 : 190;
                            setFontDropPos(computeFixedPos(e.currentTarget, widthEst));
                            setFontDropOpen((prev) => {
                              const next = !prev;
                              if (next && allowCustomAnnotationFonts) {
                                setAnnotFontSearch('');
                                if (flatEditSystemFonts.length === 0 && onEnsureFlatEditSystemFonts) {
                                  setLoadingAnnotFonts(true);
                                  void onEnsureFlatEditSystemFonts().finally(() =>
                                    setLoadingAnnotFonts(false)
                                  );
                                }
                              }
                              return next;
                            });
                          }}
                          title={
                            isMixedFontFamily
                              ? fontFamilySummary.tooltipList
                                ? `Mixed fonts: ${fontFamilySummary.tooltipList}`
                                : 'Mixed fonts'
                              : allowCustomAnnotationFonts
                              ? `Font Family (${activeFontLabel})`
                              : `Form Field Font Family (${activeFontLabel} — Standard 14 PDF fonts)`
                          }
                          className="flex items-center justify-between gap-1.5 w-[132px] h-[24px] px-2 bg-white border border-slate-300 rounded text-[11px] text-slate-900 hover:border-slate-400"
                        >
                          <span
                            className={`truncate ${
                              isMixedFontFamily ? 'italic text-slate-500' : ''
                            }`}
                          >
                            {activeFontLabel}
                          </span>
                          <ChevronDown className="w-3 h-3 text-slate-400 shrink-0" />
                        </button>

                        <OverlayPortal id="ribbon-font-menu" open={fontDropOpen}>
                          {({ zIndex, bringToFront }) =>
                            allowCustomAnnotationFonts ? (
                              <div
                                ref={fontDropListRef}
                                data-ribbon-popover="true"
                                onMouseDownCapture={handleToolbarMouseDownCapture}
                                onPointerDownCapture={bringToFront}
                                style={{ top: fontDropPos.top, left: fontDropPos.left, zIndex }}
                                className="fixed w-64 bg-white border border-slate-200 rounded-md shadow-2xl overflow-hidden flex flex-col"
                              >
                                <div className="p-2 border-b border-slate-100">
                                  <div className="relative">
                                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                                    <input
                                      type="text"
                                      value={annotFontSearch}
                                      onChange={(e) => setAnnotFontSearch(e.target.value)}
                                      placeholder="Search fonts..."
                                      autoFocus
                                      className="w-full h-7 pl-7 pr-2 rounded border border-slate-300 bg-white text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-blue-500"
                                    />
                                  </div>
                                </div>

                                <div className="max-h-64 overflow-y-auto">
                                  {filteredAnnotStandardFonts.length > 0 && (
                                    <div className="py-1 border-b border-slate-100">
                                      <div className="px-2.5 py-0.5 text-[9.5px] font-semibold uppercase tracking-wider text-slate-400">
                                        Standard PDF Fonts
                                      </div>
                                      {filteredAnnotStandardFonts.map((f) => {
                                        const isActive =
                                          !isMixedFontFamily &&
                                          resolvedAnnotationFontFamily === f.value;
                                        return (
                                          <button
                                            key={f.label}
                                            type="button"
                                            style={{ fontFamily: f.value }}
                                            onMouseDown={(e) => e.preventDefault()}
                                            onClick={() => {
                                              applyRibbonStylePatch({ fontFamily: f.value });
                                              setFontDropOpen(false);
                                              onRestoreRichTextFocus?.();
                                            }}
                                            className={`w-full px-2.5 py-1.5 text-left text-xs hover:bg-blue-50 hover:text-blue-700 cursor-pointer ${
                                              isActive
                                                ? 'bg-blue-50 text-blue-700 font-semibold'
                                                : 'text-slate-800'
                                            }`}
                                          >
                                            {f.label}
                                          </button>
                                        );
                                      })}
                                    </div>
                                  )}

                                  <div className="py-1">
                                    <div className="px-2.5 py-0.5 text-[9.5px] font-semibold uppercase tracking-wider text-slate-400">
                                      System &amp; Custom Fonts
                                    </div>
                                    {loadingAnnotFonts ? (
                                      <div className="flex items-center justify-center gap-2 py-5 text-xs text-slate-500">
                                        <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
                                        <span>Loading fonts...</span>
                                      </div>
                                    ) : filteredAnnotSystemFonts.length === 0 ? (
                                      <div className="px-3 py-4 text-center text-xs text-slate-500">
                                        {flatEditSystemFonts.length === 0
                                          ? 'No system fonts available'
                                          : 'No matching fonts'}
                                      </div>
                                    ) : (
                                      <div className="divide-y divide-slate-100">
                                        {filteredAnnotSystemFonts.map((group) => {
                                          const cssFamily = resolveAnnotationCssFontFamily(
                                            group.label
                                          );
                                          const isActive =
                                            !isMixedFontFamily &&
                                            resolvedAnnotationFontFamily.toLowerCase() ===
                                              cssFamily.toLowerCase();
                                          return (
                                            <button
                                              key={group.key}
                                              type="button"
                                              onMouseDown={(e) => e.preventDefault()}
                                              onClick={async () => {
                                                if (group.customVariants.length > 0) {
                                                  const extraChars = selectedAnnotations
                                                    .flatMap((a) => [
                                                      a.text || '',
                                                      a.formField?.defaultValue || '',
                                                      ...(a.runs ? a.runs.map((r) => r.text || '') : []),
                                                    ])
                                                    .join('');
                                                  await registerCustomFontFamilyVariants(
                                                    group.customVariants,
                                                    extraChars
                                                  );
                                                }
                                                applyRibbonStylePatch({ fontFamily: cssFamily });
                                                setFontDropOpen(false);
                                                onRestoreRichTextFocus?.();
                                              }}
                                              className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs hover:bg-blue-50 hover:text-blue-700 cursor-pointer ${
                                                isActive
                                                  ? 'bg-blue-50 text-blue-700 font-semibold'
                                                  : 'text-slate-700'
                                              }`}
                                            >
                                              <span
                                                className="truncate font-medium"
                                                style={{ fontFamily: cssFamily }}
                                              >
                                                {group.label}
                                              </span>
                                              <div className="flex items-center gap-1 shrink-0">
                                                {group.stretchBadge && (
                                                  <span className="text-[9.5px] px-1 py-0.5 rounded bg-slate-100 text-slate-600 font-medium">
                                                    {group.stretchBadge}
                                                  </span>
                                                )}
                                                {group.hasCustom && (
                                                  <span className="text-[9px] px-1 py-0.5 rounded bg-indigo-100 text-indigo-700 font-semibold">
                                                    Custom
                                                  </span>
                                                )}
                                              </div>
                                            </button>
                                          );
                                        })}
                                      </div>
                                    )}
                                  </div>
                                </div>

                                {onLoadFlatEditFontFile && (
                                  <div className="p-1.5 border-t border-slate-200 bg-slate-50">
                                    <button
                                      type="button"
                                      disabled={loadingAnnotFontFile}
                                      onMouseDown={(e) => e.preventDefault()}
                                      onClick={() => void handleLoadAnnotFontFromDropdown()}
                                      className="w-full flex items-center justify-center gap-1.5 h-7 px-2 rounded border border-slate-300 bg-white hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 text-xs font-semibold text-slate-700 transition-colors cursor-pointer disabled:opacity-50"
                                    >
                                      {loadingAnnotFontFile ? (
                                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                      ) : (
                                        <FolderOpen className="w-3.5 h-3.5 text-blue-600" />
                                      )}
                                      <span>Load .ttf / .otf File...</span>
                                    </button>
                                  </div>
                                )}
                              </div>
                            ) : (
                              <div
                                ref={fontDropListRef}
                                data-ribbon-popover="true"
                                onMouseDownCapture={handleToolbarMouseDownCapture}
                                onPointerDownCapture={bringToFront}
                                style={{ top: fontDropPos.top, left: fontDropPos.left, zIndex }}
                                className="fixed w-48 bg-white border border-slate-200 rounded-md shadow-xl py-1 max-h-60 overflow-y-auto"
                              >
                                {FONT_FAMILY_OPTIONS.map((f) => (
                                  <button
                                    key={f.label}
                                    type="button"
                                    style={{ fontFamily: f.value }}
                                    onMouseDown={(e) => e.preventDefault()}
                                    onClick={() => {
                                      applyRibbonStylePatch({ fontFamily: f.value });
                                      setFontDropOpen(false);
                                      onRestoreRichTextFocus?.();
                                    }}
                                    className={`w-full px-2.5 py-1.5 text-left text-xs hover:bg-blue-50 hover:text-blue-700 ${
                                      !isMixedFontFamily && normalizedFontFamily === f.value
                                        ? 'bg-blue-50 text-blue-700 font-semibold'
                                        : 'text-slate-800'
                                    }`}
                                  >
                                    {f.label}
                                  </button>
                                ))}
                              </div>
                            )
                          }
                        </OverlayPortal>
                      </div>

                      {/* Font Size: ALargeSmall icon + seamless typable point-size combobox + dedicated Auto (Shrink-to-Fit) toggle & live readout for form fields */}
                      {isAutoFontSize && autoFontMetrics?.isExistingSelection && autoFontMetrics.isMultiline ? (
                        <div
                          title={
                            autoFontMetrics.isMixedDerivedMax
                              ? `Mixed max font sizes: ${autoFontMetrics.derivedMaxTooltipList} pt (Multiline Auto is capped at 12 pt in Chrome and Foxit)`
                              : 'Multiline Auto (0 Tf) is capped at 12 pt in Chrome and Foxit'
                          }
                          className="flex items-center gap-1 bg-slate-100 border border-slate-300 rounded px-1.5 h-[24px] text-[10.5px] font-mono tabular-nums text-slate-600 select-none cursor-not-allowed"
                        >
                          <ALargeSmall className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span>
                            {autoFontMetrics.isMixedDerivedMax
                              ? 'Max —'
                              : `Max ${autoFontMetrics.derivedMaxPt}pt`}
                          </span>
                        </div>
                      ) : (() => {
                        const isAutoSingleLineEdit =
                          isAutoFontSize &&
                          (selectedFormTextFieldsOnly || isToolDefaultAutoTextField) &&
                          !autoFontMetrics?.isMultiline;
                        const autoDisplayMaxNum = autoFontMetrics
                          ? autoFontMetrics.isMixedDerivedMax
                            ? null
                            : autoFontMetrics.derivedMaxPt
                          : 11;
                        const isFontSizeMixed = isAutoSingleLineEdit
                          ? Boolean(autoFontMetrics?.isMixedDerivedMax)
                          : isMixedFontSize;
                        const activeNumericFontPt: number | null = isFontSizeMixed
                          ? null
                          : isAutoSingleLineEdit
                          ? autoDisplayMaxNum
                          : isAutoFontSize
                          ? null
                          : Number(currentFontSizeVal) || 12;
                        const fontSizeDisplayText = isFontSizeMixed
                          ? ''
                          : isAutoFontSize && !isAutoSingleLineEdit
                          ? 'Auto'
                          : `${formatTrimmedNumber(activeNumericFontPt ?? 12)}pt`;
                        const mixedFontSizePlaceholder = isFontSizeMixed
                          ? isAutoSingleLineEdit
                            ? getMixedFontSizePlaceholder(
                                autoFontMetrics?.derivedMaxUniqueSizes ?? [],
                                false
                              )
                            : getMixedFontSizePlaceholder(
                                numericUniqueFontSizes,
                                fontSizeSummaryIncludesAuto || isFormAutoFontMixed || isAutoFontSize
                              )
                          : undefined;
                        const isDualFontSizePlaceholder = Boolean(
                          mixedFontSizePlaceholder && mixedFontSizePlaceholder !== '—'
                        );

                        const applyNumericFontSize = (nextSz: number) => {
                          const clamped = Math.max(4, Math.min(200, nextSz));
                          const rounded = Math.round(clamped * 1000) / 1000;
                          if (isAutoSingleLineEdit) {
                            applyBaselineAnchoredAutoMaxFontSize(rounded);
                          } else if (
                            isTypewriterTarget ||
                            selectedTypewriterAnnots.length > 0
                          ) {
                            applyRibbonStylePatch(
                              { fontSize: rounded, autoShrink: false },
                              isOnlyFormTextField ? { shrinkToFit: false } : undefined
                            );
                          } else {
                            applyRibbonStylePatch(
                              { fontSize: rounded },
                              isOnlyFormTextField ? { shrinkToFit: false } : undefined
                            );
                          }
                        };

                        const commitFontSizeDraft = (raw: string): boolean => {
                          const trimmed = raw.trim();
                          if (!trimmed) return false;
                          if (trimmed.toLowerCase() === 'auto') {
                            if (isOnlyFormTextField && !isAutoSingleLineEdit && !isAutoFontSize) {
                              const nextTarget =
                                autoFontMetrics?.derivedMaxPt ??
                                (effectiveStyle.fontSize && effectiveStyle.fontSize > 0
                                  ? effectiveStyle.fontSize
                                  : 11);
                              applyRibbonStylePatch(
                                { fontSize: nextTarget },
                                { shrinkToFit: true }
                              );
                              return true;
                            }
                            return false;
                          }
                          const cleaned = trimmed.replace(/\s*pt$/i, '').trim();
                          const parsed = cleaned === '' ? NaN : Number(cleaned);
                          if (Number.isFinite(parsed) && parsed > 0) {
                            applyNumericFontSize(parsed);
                            return true;
                          }
                          return false;
                        };

                        return (
                          <div ref={fontSizeRef} className="relative">
                            <div
                              onMouseDown={(e) => {
                                if (formatDisabled) return;
                                const target = e.target as HTMLElement;
                                if (target.closest('button') || target === fontSizeInputRef.current) return;
                                e.preventDefault();
                                fontSizeInputRef.current?.focus();
                              }}
                              title={
                                isAutoSingleLineEdit
                                  ? autoFontMetrics?.isMixedDerivedMax
                                    ? `Mixed max font sizes: ${autoFontMetrics.derivedMaxTooltipList} pt`
                                    : autoFontMetrics?.isExistingSelection
                                    ? 'Max Font Size (pt) — adjusts field height around the writing line while keeping Auto (0 Tf) enabled'
                                    : 'Target Max Font Size (pt) — sizes newly clicked Auto text fields to this max height'
                                  : isFontSizeMixed
                                  ? fontSizeMixedTooltip || 'Mixed font sizes'
                                  : isAutoFontSize
                                  ? 'Auto Font Size active (type or select a point size to switch to fixed size)'
                                  : 'Font Size (pt) — click to type or choose a preset'
                              }
                              className={`flex items-center gap-1 bg-white border border-slate-300 rounded px-1.5 h-[24px] ${
                                formatDisabled
                                  ? 'opacity-40 cursor-not-allowed'
                                  : 'hover:bg-slate-50 focus-within:border-blue-500 focus-within:ring-1 focus-within:ring-blue-500/30 focus-within:bg-white cursor-text'
                              }`}
                            >
                              <ALargeSmall className="w-3.5 h-3.5 text-slate-500 shrink-0 pointer-events-none" />
                              {isAutoFontSize && (selectedFormTextFieldsOnly || isToolDefaultAutoTextField) && (
                                <span className="text-[9.5px] font-semibold uppercase tracking-tight text-slate-400 shrink-0 select-none">
                                  Max
                                </span>
                              )}
                              <input
                                ref={fontSizeInputRef}
                                type="text"
                                inputMode="decimal"
                                aria-label={isAutoFontSize ? 'Max Font Size (pt)' : 'Font Size'}
                                disabled={formatDisabled}
                                placeholder={mixedFontSizePlaceholder}
                                value={fontSizeFocused ? fontSizeDraft : fontSizeDisplayText}
                                onFocus={(e) => {
                                  const inputEl = e.currentTarget;
                                  fontSizeDirtyRef.current = false;
                                  fontSizeCancelBlurRef.current = false;
                                  const initialDraft = isFontSizeMixed
                                    ? ''
                                    : isAutoFontSize && !isAutoSingleLineEdit
                                    ? 'Auto'
                                    : formatTrimmedNumber(activeNumericFontPt ?? 12);
                                  setFontSizeDraft(initialDraft);
                                  setFontSizeFocused(true);
                                  window.requestAnimationFrame(() => {
                                    if (document.activeElement === inputEl) {
                                      inputEl.select();
                                    }
                                  });
                                }}
                                onChange={(e) => {
                                  fontSizeDirtyRef.current = true;
                                  setFontSizeDraft(e.target.value);
                                }}
                                onBlur={() => {
                                  setFontSizeFocused(false);
                                  if (fontSizeCancelBlurRef.current) {
                                    fontSizeCancelBlurRef.current = false;
                                    fontSizeDirtyRef.current = false;
                                    return;
                                  }
                                  if (!fontSizeDirtyRef.current) {
                                    return;
                                  }
                                  fontSizeDirtyRef.current = false;
                                  commitFontSizeDraft(fontSizeDraft);
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    fontSizeCancelBlurRef.current = true;
                                    if (fontSizeDirtyRef.current) {
                                      fontSizeDirtyRef.current = false;
                                      commitFontSizeDraft(fontSizeDraft);
                                    }
                                    setFontSizeOpen(false);
                                    (e.currentTarget as HTMLInputElement).blur();
                                    onRestoreRichTextFocus?.();
                                  } else if (e.key === 'Escape') {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    fontSizeCancelBlurRef.current = true;
                                    fontSizeDirtyRef.current = false;
                                    setFontSizeOpen(false);
                                    (e.currentTarget as HTMLInputElement).blur();
                                    onRestoreRichTextFocus?.();
                                  }
                                }}
                                className={`ribbon-seamless-input w-[46px] min-w-0 bg-transparent border-0 outline-none p-0 m-0 text-[11px] font-mono tabular-nums leading-none text-slate-900 disabled:cursor-not-allowed ${
                                  isDualFontSizePlaceholder
                                    ? 'ribbon-dual-size-placeholder placeholder:text-slate-500'
                                    : 'placeholder:text-slate-400'
                                }`}
                              />
                              <button
                                type="button"
                                disabled={formatDisabled}
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={(e) => {
                                  setFontSizePos(
                                    computeFixedPos(fontSizeRef.current || e.currentTarget, 112)
                                  );
                                  setFontSizeOpen((v) => !v);
                                }}
                                aria-label="Font Size presets"
                                className="p-0 bg-transparent border-0 flex items-center justify-center text-slate-400 hover:text-slate-600 disabled:pointer-events-none shrink-0"
                              >
                                <ChevronDown className="w-3 h-3" />
                              </button>
                            </div>

                            <OverlayPortal id="ribbon-font-size-menu" open={fontSizeOpen}>
                              {({ zIndex, bringToFront }) => (
                                <div
                                  ref={fontSizeMenuRef}
                                  data-ribbon-popover="true"
                                  onMouseDownCapture={handleToolbarMouseDownCapture}
                                  onPointerDownCapture={bringToFront}
                                  style={{ top: fontSizePos.top, left: fontSizePos.left, zIndex }}
                                  className="fixed w-28 max-h-64 overflow-y-auto bg-white border border-slate-200 rounded-md shadow-xl py-1"
                                >
                                  {isOnlyFormTextField && !isAutoSingleLineEdit && (
                                    <button
                                      type="button"
                                      onMouseDown={(e) => e.preventDefault()}
                                      onClick={() => {
                                        fontSizeCancelBlurRef.current = true;
                                        const nextTarget =
                                          autoFontMetrics?.derivedMaxPt ??
                                          (effectiveStyle.fontSize && effectiveStyle.fontSize > 0
                                            ? effectiveStyle.fontSize
                                            : 11);
                                        applyRibbonStylePatch(
                                          { fontSize: nextTarget },
                                          { shrinkToFit: true }
                                        );
                                        setFontSizeOpen(false);
                                        fontSizeInputRef.current?.blur();
                                        onRestoreRichTextFocus?.();
                                      }}
                                      className={`w-full px-2.5 py-1.5 text-left text-xs hover:bg-blue-50 hover:text-blue-700 ${
                                        isAutoFontSize && !isFormAutoFontMixed
                                          ? 'bg-blue-50 text-blue-700 font-semibold'
                                          : 'text-slate-700'
                                      }`}
                                    >
                                      Auto
                                    </button>
                                  )}
                                  {FONT_SIZE_OPTIONS.map((sz) => (
                                    <button
                                      key={sz}
                                      type="button"
                                      onMouseDown={(e) => e.preventDefault()}
                                      onClick={() => {
                                        fontSizeCancelBlurRef.current = true;
                                        applyNumericFontSize(sz);
                                        setFontSizeDraft(formatTrimmedNumber(sz));
                                        setFontSizeOpen(false);
                                        fontSizeInputRef.current?.blur();
                                        onRestoreRichTextFocus?.();
                                      }}
                                      className={`w-full px-2.5 py-1.5 text-left text-xs font-mono tabular-nums hover:bg-blue-50 hover:text-blue-700 ${
                                        !isFontSizeMixed &&
                                        activeNumericFontPt !== null &&
                                        Math.abs(activeNumericFontPt - sz) < 0.0005
                                          ? 'bg-blue-50 text-blue-700 font-semibold'
                                          : 'text-slate-700'
                                      }`}
                                    >
                                      {sz} pt
                                    </button>
                                  ))}
                                </div>
                              )}
                            </OverlayPortal>
                          </div>
                        );
                      })()}

                      {isOnlyFormTextField && (
                        <button
                          type="button"
                          disabled={formatDisabled}
                          aria-pressed={isFormAutoFontMixed ? 'mixed' : isAutoFontSize}
                          onMouseDown={(e) => e.preventDefault()}
                          title={
                            isFormAutoFontMixed
                              ? `Auto Font Size (Mixed — ${formAutoFontToggle.onCount} of ${formAutoFontToggle.totalCount} enabled). Click to enable Auto Font Size for all selected fields.`
                              : isAutoFontSize
                              ? 'Auto Font Size (Shrink-to-Fit) is ON (/DA 0 Tf). Click to switch to a fixed font size.'
                              : 'Enable Auto Font Size (Shrink-to-Fit) — text automatically scales down to fit the field (/DA 0 Tf)'
                          }
                          onClick={() => {
                            if (isAutoFontSize) {
                              const fallbackSize =
                                autoFontMetrics?.derivedMaxPt ??
                                (effectiveStyle.fontSize && effectiveStyle.fontSize > 0
                                  ? effectiveStyle.fontSize
                                  : 11);
                              applyRibbonStylePatch(
                                { fontSize: fallbackSize },
                                { shrinkToFit: false }
                              );
                            } else {
                              const nextTarget =
                                selectedFormTextAnnots.length > 0
                                  ? (() => {
                                      const a = targetFormTextAnnot || selectedFormTextAnnots[0];
                                      const pSize = getKnownPageSizePt(a.pageNumber);
                                      const bW = getEffectiveFieldBorderWidthPt(a.style);
                                      const isMulti =
                                        a.type === 'form-textfield' && Boolean(a.formField?.multiline);
                                      return deriveAutoMaxFontSizePt(
                                        a.height * pSize.height,
                                        bW,
                                        isMulti
                                      );
                                    })()
                                  : effectiveStyle.fontSize && effectiveStyle.fontSize > 0
                                  ? effectiveStyle.fontSize
                                  : 11;
                              applyRibbonStylePatch(
                                { fontSize: nextTarget },
                                { shrinkToFit: true }
                              );
                            }
                            onRestoreRichTextFocus?.();
                          }}
                          className={`relative overflow-hidden h-[24px] rounded border text-[10.5px] font-semibold transition-colors shrink-0 ${
                            isAutoFontSize
                              ? 'bg-blue-600 border-blue-600 text-white shadow-2xs'
                              : isFormAutoFontMixed
                              ? 'ribbon-mixed-toggle'
                              : 'bg-white border-slate-300 text-slate-700 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700'
                          }`}
                        >
                          <MixedDiagonalToggleContent
                            mixed={Boolean(!isAutoFontSize && isFormAutoFontMixed)}
                            className="flex items-center justify-center px-1.5"
                          >
                            Auto
                          </MixedDiagonalToggleContent>
                        </button>
                      )}

                      {isAutoFontSize && !isFormAutoFontMixed && autoFontMetrics?.isExistingSelection && (
                        <span
                          title={
                            autoFontMetrics.isMixedRenderedPt
                              ? `Mixed rendered font sizes: ${autoFontMetrics.renderedPtTooltipList}`
                              : `Live rendered font size: ${autoFontMetrics.currentRenderedPt} pt (Max ${autoFontMetrics.derivedMaxPt} pt)`
                          }
                          className="h-[24px] inline-flex items-center px-1.5 rounded bg-slate-100 border border-slate-200 text-[10px] font-mono tabular-nums text-slate-600 shrink-0 select-none"
                        >
                          {autoFontMetrics.isMixedRenderedPt
                            ? '—'
                            : autoFontMetrics.isMultiline ||
                              autoFontMetrics.currentRenderedPt < autoFontMetrics.derivedMaxPt - 0.05
                            ? `Cur ${autoFontMetrics.currentRenderedPt}pt`
                            : `${autoFontMetrics.currentRenderedPt}pt`}
                        </span>
                      )}

                      {isTypewriterTarget && (
                        <button
                          type="button"
                          disabled={formatDisabled}
                          aria-pressed={isTypewriterAutoShrinkMixed ? 'mixed' : isTypewriterAutoShrinkOn}
                          onMouseDown={(e) => e.preventDefault()}
                          title={
                            isTypewriterAutoShrinkMixed
                              ? `Auto Shrink (Mixed — ${typewriterAutoShrinkToggle.onCount} of ${typewriterAutoShrinkToggle.totalCount} enabled). Click to enable Auto Shrink for all selected text boxes.`
                              : isTypewriterAutoShrinkOn
                              ? 'Auto Shrink is ON — resizing smaller shrinks text to fit. Click to turn OFF and restore full font size without clipping.'
                              : 'Enable Auto Shrink — automatically scales text down when resized smaller than natural text size'
                          }
                          onClick={() => {
                            applyRibbonStylePatch({ autoShrink: !isTypewriterAutoShrinkOn });
                            onRestoreRichTextFocus?.();
                          }}
                          className={`relative overflow-hidden h-[24px] rounded border text-[10.5px] font-semibold transition-colors shrink-0 whitespace-nowrap ${
                            isTypewriterAutoShrinkOn
                              ? 'bg-blue-600 border-blue-600 text-white shadow-2xs'
                              : isTypewriterAutoShrinkMixed
                              ? 'ribbon-mixed-toggle'
                              : 'bg-white border-slate-300 text-slate-700 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700'
                          }`}
                        >
                          <MixedDiagonalToggleContent
                            mixed={Boolean(!isTypewriterAutoShrinkOn && isTypewriterAutoShrinkMixed)}
                            className="flex items-center justify-center px-1.5"
                          >
                            Auto Shrink
                          </MixedDiagonalToggleContent>
                        </button>
                      )}

                      {typewriterShrinkReadout && (
                        <span
                          title={
                            typewriterShrinkReadout.isMixed
                              ? `Mixed shrunk font sizes: ${typewriterShrinkReadout.tooltipList}${
                                  typewriterShrinkReadout.isBaseMixed
                                    ? ` (Base Mixed: ${typewriterShrinkReadout.baseTooltipList})`
                                    : ` (Base ${formatTrimmedNumber(typewriterShrinkReadout.basePt)} pt)`
                                }`
                              : typewriterShrinkReadout.isBaseMixed
                              ? `Live shrunk font size: ${formatTrimmedNumber(typewriterShrinkReadout.renderedPt)} pt (Base Mixed: ${typewriterShrinkReadout.baseTooltipList})`
                              : `Live shrunk font size: ${formatTrimmedNumber(typewriterShrinkReadout.renderedPt)} pt (Base ${formatTrimmedNumber(typewriterShrinkReadout.basePt)} pt)`
                          }
                          className="h-[24px] inline-flex items-center px-1.5 rounded bg-slate-100 border border-slate-200 text-[10px] font-mono tabular-nums text-slate-600 shrink-0 select-none"
                        >
                          {typewriterShrinkReadout.isMixed
                            ? '—'
                            : `${typewriterShrinkReadout.renderedPt}pt`}
                        </span>
                      )}
                    </div>

                    {/* Bottom Row: Bold, Italic, Underline + Change Case + Single-icon More Popover + Color */}
                    <div className="flex items-center gap-0.5">
                      <IconToggleBtn
                        icon={<Bold className="w-3.5 h-3.5" />}
                        title={
                          isBoldMixed
                            ? hasActiveRichTextRuns
                              ? 'Bold (Mixed selection — click to make all Bold)'
                              : `Bold (Mixed — ${boldToggle.onCount} of ${boldToggle.totalCount} bold)`
                            : 'Bold'
                        }
                        disabled={formatDisabled}
                        active={isBoldActive}
                        mixed={isBoldMixed}
                        onClick={() =>
                          applyRibbonStylePatch({
                            fontWeight: isBoldActive ? 'normal' : 'bold',
                          })
                        }
                      />
                      <IconToggleBtn
                        icon={<Italic className="w-3.5 h-3.5" />}
                        title={
                          isItalicMixed
                            ? hasActiveRichTextRuns
                              ? 'Italic (Mixed selection — click to make all Italic)'
                              : `Italic (Mixed — ${italicToggle.onCount} of ${italicToggle.totalCount} italic)`
                            : 'Italic'
                        }
                        disabled={formatDisabled}
                        active={isItalicActive}
                        mixed={isItalicMixed}
                        onClick={() =>
                          applyRibbonStylePatch({
                            fontStyle: isItalicActive ? 'normal' : 'italic',
                          })
                        }
                      />
                      {(!isOnlyFormTextField ||
                        Boolean(
                          activeFillFormField?.type === 'form-textfield' &&
                            activeFillFormField.formField?.richText
                        )) && (
                        <IconToggleBtn
                          icon={<Underline className="w-3.5 h-3.5" />}
                          title={
                            isUnderlineMixed
                              ? hasActiveRichTextRuns
                                ? 'Underline (Mixed selection — click to underline all)'
                                : `Underline (Mixed — ${underlineToggle.onCount} of ${underlineToggle.totalCount} underlined)`
                              : 'Underline'
                          }
                          disabled={formatDisabled}
                          active={isUnderlineActive}
                          mixed={isUnderlineMixed}
                          onClick={() => applyRibbonStylePatch({ underline: !isUnderlineActive })}
                        />
                      )}

                      {/* Change Case Dropdown */}
                      {(!isOnlyFormTextField ||
                        (!activeFillFormField && singleSelected?.type === 'form-textfield')) && (
                        <div ref={caseRef} className="relative">
                          <button
                            type="button"
                            disabled={formatDisabled}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={(e) => {
                              setCasePos(computeFixedPos(e.currentTarget, 170));
                              setCaseOpen((v) => !v);
                            }}
                            title="Change Case"
                            className={`flex items-center justify-center gap-0.5 w-[30px] h-[24px] rounded transition-colors ${
                              caseOpen
                                ? 'bg-blue-100 text-blue-700'
                                : 'text-slate-700 hover:bg-slate-100'
                            }`}
                          >
                            <CaseSensitive className="w-3.5 h-3.5" />
                            <ChevronDown className="w-2.5 h-2.5 text-slate-400" />
                          </button>

                          <OverlayPortal id="ribbon-case-menu" open={caseOpen}>
                            {({ zIndex, bringToFront }) => (
                              <div
                                ref={caseMenuRef}
                                data-ribbon-popover="true"
                                onMouseDownCapture={handleToolbarMouseDownCapture}
                                onPointerDownCapture={bringToFront}
                                style={{ top: casePos.top, left: casePos.left, zIndex }}
                                className="fixed w-44 bg-white border border-slate-200 rounded-md shadow-xl py-1 text-xs"
                              >
                              {(
                                [
                                  { mode: 'sentence', label: 'Sentence case.' },
                                  { mode: 'lower', label: 'lowercase' },
                                  { mode: 'upper', label: 'UPPERCASE' },
                                  { mode: 'title', label: 'Capitalize Each Word' },
                                  { mode: 'toggle', label: 'tOGGLE cASE' },
                                ] as Array<{ mode: TextCaseMode; label: string }>
                              ).map((item) => (
                                <button
                                  key={item.mode}
                                  type="button"
                                  onMouseDown={(e) => e.preventDefault()}
                                  onClick={() => {
                                    onChangeTextCase(item.mode);
                                    setCaseOpen(false);
                                    onRestoreRichTextFocus?.();
                                  }}
                                  className="w-full px-3 py-1.5 text-left text-slate-700 hover:bg-blue-50 hover:text-blue-700"
                                >
                                  {item.label}
                                </button>
                              ))}
                            </div>
                            )}
                          </OverlayPortal>
                        </div>
                      )}

                      {/* "More" Text Styles Popover (compact single-icon button) */}
                      {!isOnlyFormTextField && (
                        <div ref={moreTextRef} className="relative">
                          <button
                            type="button"
                            disabled={formatDisabled}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={(e) => {
                              setMoreTextPos(computeFixedPos(e.currentTarget, 240));
                              setMoreTextOpen((v) => !v);
                            }}
                            title="More Font Options (Strikethrough, Superscript, Subscript, Scale & Spacing)"
                            className={`w-[24px] h-[24px] flex items-center justify-center rounded transition-colors shrink-0 ${
                              moreTextOpen ||
                              isStrikeActive ||
                              isStrikeMixed ||
                              isSupActive ||
                              isSupMixed ||
                              isSubActive ||
                              isSubMixed
                                ? 'bg-blue-100 text-blue-700 ring-1 ring-blue-300'
                                : 'text-slate-700 hover:bg-slate-100 hover:text-slate-950'
                            }`}
                          >
                            <MoreHorizontal className="w-3.5 h-3.5" />
                          </button>

                          <OverlayPortal id="ribbon-more-text-popover" open={moreTextOpen}>
                            {({ zIndex, bringToFront }) => (
                              <div
                                ref={moreTextMenuRef}
                                data-ribbon-popover="true"
                                onMouseDownCapture={handleToolbarMouseDownCapture}
                                onPointerDownCapture={bringToFront}
                                style={{ top: moreTextPos.top, left: moreTextPos.left, zIndex }}
                                className="fixed w-60 bg-white border border-slate-200 rounded-md shadow-2xl p-3 space-y-2.5 text-xs"
                              >
                              <div className="flex items-center gap-1 border-b border-slate-100 pb-2">
                                <IconToggleBtn
                                  icon={<Strikethrough className="w-3.5 h-3.5" />}
                                  title={
                                    isStrikeMixed
                                      ? hasActiveRichTextRuns
                                        ? 'Strikethrough (Mixed selection)'
                                        : `Strikethrough (Mixed — ${strikeToggle.onCount} of ${strikeToggle.totalCount} active)`
                                      : 'Strikethrough'
                                  }
                                  active={isStrikeActive}
                                  mixed={isStrikeMixed}
                                  onClick={() =>
                                    onUpdateStyle({ strikethrough: !isStrikeActive })
                                  }
                                />
                                <IconToggleBtn
                                  icon={<Superscript className="w-3.5 h-3.5" />}
                                  title={
                                    isSupMixed
                                      ? hasActiveRichTextRuns
                                        ? 'Superscript (Mixed selection)'
                                        : `Superscript (Mixed — ${supToggle.onCount} of ${supToggle.totalCount} active)`
                                      : 'Superscript (X²)'
                                  }
                                  active={isSupActive}
                                  mixed={isSupMixed}
                                  onClick={() =>
                                    onUpdateStyle({
                                      textScript: isSupActive ? 'normal' : 'superscript',
                                    })
                                  }
                                />
                                <IconToggleBtn
                                  icon={<Subscript className="w-3.5 h-3.5" />}
                                  title={
                                    isSubMixed
                                      ? hasActiveRichTextRuns
                                        ? 'Subscript (Mixed selection)'
                                        : `Subscript (Mixed — ${subToggle.onCount} of ${subToggle.totalCount} active)`
                                      : 'Subscript (X₂)'
                                  }
                                  active={isSubActive}
                                  mixed={isSubMixed}
                                  onClick={() =>
                                    onUpdateStyle({
                                      textScript: isSubActive ? 'normal' : 'subscript',
                                    })
                                  }
                                />
                              </div>

                              <label
                                title={
                                  isCharScaleMixed
                                    ? `Mixed horizontal scales: ${charScaleSummary.tooltipList || 'Mixed'}`
                                    : 'Horizontal Scale (%)'
                                }
                                className="flex items-center justify-between gap-2 text-[11px] text-slate-700"
                              >
                                <span>Horizontal Scale (%)</span>
                                <input
                                  type="text"
                                  inputMode="decimal"
                                  aria-label="Horizontal Scale (%)"
                                  placeholder={isCharScaleMixed ? '—' : undefined}
                                  value={
                                    charScaleFocused
                                      ? charScaleDraft
                                      : isCharScaleMixed
                                      ? ''
                                      : formatTrimmedNumber(effectiveCharScaleVal)
                                  }
                                  onFocus={(e) => {
                                    charScaleCancelBlurRef.current = false;
                                    setCharScaleDraft(
                                      isCharScaleMixed
                                        ? ''
                                        : formatTrimmedNumber(effectiveCharScaleVal)
                                    );
                                    setCharScaleFocused(true);
                                    const el = e.currentTarget;
                                    window.requestAnimationFrame(() => {
                                      if (document.activeElement === el) el.select();
                                    });
                                  }}
                                  onChange={(e) => setCharScaleDraft(e.target.value)}
                                  onBlur={() => {
                                    setCharScaleFocused(false);
                                    if (charScaleCancelBlurRef.current) {
                                      charScaleCancelBlurRef.current = false;
                                      return;
                                    }
                                    commitCharScaleDraft(charScaleDraft);
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      commitCharScaleDraft(charScaleDraft);
                                      charScaleCancelBlurRef.current = true;
                                      (e.currentTarget as HTMLInputElement).blur();
                                    } else if (e.key === 'Escape') {
                                      e.preventDefault();
                                      charScaleCancelBlurRef.current = true;
                                      setCharScaleDraft(
                                        isCharScaleMixed
                                          ? ''
                                          : formatTrimmedNumber(effectiveCharScaleVal)
                                      );
                                      (e.currentTarget as HTMLInputElement).blur();
                                    }
                                  }}
                                  className="w-16 px-1.5 py-0.5 text-xs font-mono tabular-nums bg-slate-50 border border-slate-300 rounded placeholder:text-slate-400"
                                />
                              </label>

                              <label
                                title={
                                  isLetterSpacingMixed
                                    ? `Mixed character spacings: ${letterSpacingSummary.tooltipList || 'Mixed'}`
                                    : 'Character Spacing (pt)'
                                }
                                className="flex items-center justify-between gap-2 text-[11px] text-slate-700"
                              >
                                <span>Character Spacing (pt)</span>
                                <input
                                  type="text"
                                  inputMode="decimal"
                                  aria-label="Character Spacing (pt)"
                                  placeholder={isLetterSpacingMixed ? '—' : undefined}
                                  value={
                                    letterSpacingFocused
                                      ? letterSpacingDraft
                                      : isLetterSpacingMixed
                                      ? ''
                                      : formatTrimmedNumber(effectiveLetterSpacingVal)
                                  }
                                  onFocus={(e) => {
                                    letterSpacingCancelBlurRef.current = false;
                                    setLetterSpacingDraft(
                                      isLetterSpacingMixed
                                        ? ''
                                        : formatTrimmedNumber(effectiveLetterSpacingVal)
                                    );
                                    setLetterSpacingFocused(true);
                                    const el = e.currentTarget;
                                    window.requestAnimationFrame(() => {
                                      if (document.activeElement === el) el.select();
                                    });
                                  }}
                                  onChange={(e) => setLetterSpacingDraft(e.target.value)}
                                  onBlur={() => {
                                    setLetterSpacingFocused(false);
                                    if (letterSpacingCancelBlurRef.current) {
                                      letterSpacingCancelBlurRef.current = false;
                                      return;
                                    }
                                    commitLetterSpacingDraft(letterSpacingDraft);
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      commitLetterSpacingDraft(letterSpacingDraft);
                                      letterSpacingCancelBlurRef.current = true;
                                      (e.currentTarget as HTMLInputElement).blur();
                                    } else if (e.key === 'Escape') {
                                      e.preventDefault();
                                      letterSpacingCancelBlurRef.current = true;
                                      setLetterSpacingDraft(
                                        isLetterSpacingMixed
                                          ? ''
                                          : formatTrimmedNumber(effectiveLetterSpacingVal)
                                      );
                                      (e.currentTarget as HTMLInputElement).blur();
                                    }
                                  }}
                                  className="w-16 px-1.5 py-0.5 text-xs font-mono tabular-nums bg-slate-50 border border-slate-300 rounded placeholder:text-slate-400"
                                />
                              </label>

                              <label
                                title={
                                  isWordSpacingMixed
                                    ? `Mixed word spacings: ${wordSpacingSummary.tooltipList || 'Mixed'}`
                                    : 'Word Spacing (pt)'
                                }
                                className="flex items-center justify-between gap-2 text-[11px] text-slate-700"
                              >
                                <span>Word Spacing (pt)</span>
                                <input
                                  type="text"
                                  inputMode="decimal"
                                  aria-label="Word Spacing (pt)"
                                  placeholder={isWordSpacingMixed ? '—' : undefined}
                                  value={
                                    wordSpacingFocused
                                      ? wordSpacingDraft
                                      : isWordSpacingMixed
                                      ? ''
                                      : formatTrimmedNumber(effectiveWordSpacingVal)
                                  }
                                  onFocus={(e) => {
                                    wordSpacingCancelBlurRef.current = false;
                                    setWordSpacingDraft(
                                      isWordSpacingMixed
                                        ? ''
                                        : formatTrimmedNumber(effectiveWordSpacingVal)
                                    );
                                    setWordSpacingFocused(true);
                                    const el = e.currentTarget;
                                    window.requestAnimationFrame(() => {
                                      if (document.activeElement === el) el.select();
                                    });
                                  }}
                                  onChange={(e) => setWordSpacingDraft(e.target.value)}
                                  onBlur={() => {
                                    setWordSpacingFocused(false);
                                    if (wordSpacingCancelBlurRef.current) {
                                      wordSpacingCancelBlurRef.current = false;
                                      return;
                                    }
                                    commitWordSpacingDraft(wordSpacingDraft);
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      commitWordSpacingDraft(wordSpacingDraft);
                                      wordSpacingCancelBlurRef.current = true;
                                      (e.currentTarget as HTMLInputElement).blur();
                                    } else if (e.key === 'Escape') {
                                      e.preventDefault();
                                      wordSpacingCancelBlurRef.current = true;
                                      setWordSpacingDraft(
                                        isWordSpacingMixed
                                          ? ''
                                          : formatTrimmedNumber(effectiveWordSpacingVal)
                                      );
                                      (e.currentTarget as HTMLInputElement).blur();
                                    }
                                  }}
                                  className="w-16 px-1.5 py-0.5 text-xs font-mono tabular-nums bg-slate-50 border border-slate-300 rounded placeholder:text-slate-400"
                                />
                              </label>
                            </div>
                            )}
                          </OverlayPortal>
                        </div>
                      )}

                      <div className="w-px h-4 bg-slate-200 mx-0.5" />

                      {/* Gmail-Style Unified Text Color / Highlight Color Popover (Baseline icon) */}
                      <div ref={textColorRef} className="relative">
                        <button
                          type="button"
                          disabled={formatDisabled}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={(e) => {
                            setTextColorPos(computeFixedPos(e.currentTarget, 260));
                            setTextColorOpen((v) => !v);
                          }}
                          title={(() => {
                            const parts: string[] = [];
                            if (isTextColorMixed) {
                              parts.push(
                                `Mixed text colors: ${textColorSummary.tooltipList || 'Mixed'}`
                              );
                            }
                            if (!isOnlyFormTextField && isTextHighlightMixed) {
                              parts.push(
                                `Mixed highlights: ${textHighlightSummary.tooltipList || 'Mixed'}`
                              );
                            }
                            if (parts.length > 0) return parts.join(' • ');
                            return isOnlyFormTextField
                              ? 'Text Color'
                              : 'Text Color & Text Background Highlight';
                          })()}
                          className={`flex items-center gap-0.5 px-1.5 h-[24px] rounded border transition-colors ${
                            textColorOpen
                              ? 'bg-blue-50 border-blue-400 text-blue-700'
                              : 'bg-white border-slate-200 hover:bg-slate-100 text-slate-800'
                          }`}
                        >
                          <span className="relative flex flex-col items-center justify-center">
                            <Baseline className="w-3.5 h-3.5" />
                            <span
                              className="w-3.5 h-[3px] rounded-full -mt-0.5"
                              style={{
                                background: isTextColorMixed
                                  ? MIXED_SWATCH_GRADIENT
                                  : effectiveTextColorVal,
                              }}
                            />
                          </span>
                          <ChevronDown className="w-2.5 h-2.5 text-slate-400" />
                        </button>

                        <OverlayPortal id="ribbon-text-color-popover" open={textColorOpen}>
                          {({ zIndex, bringToFront }) => (
                            <div
                              ref={textColorMenuRef}
                              data-ribbon-popover="true"
                              onMouseDownCapture={handleToolbarMouseDownCapture}
                              onPointerDownCapture={bringToFront}
                              style={{ top: textColorPos.top, left: textColorPos.left, zIndex }}
                              className={`fixed ${
                                isOnlyFormTextField ? 'w-48' : 'w-64'
                              } bg-white border border-slate-200 rounded-md shadow-2xl p-3 space-y-2.5`}
                            >
                            {/* Dual Menu: Text Ink Color + Background Highlight Color */}
                            <div className={isOnlyFormTextField ? 'space-y-1.5' : 'grid grid-cols-2 gap-3'}>
                              {/* Text Color */}
                              <div className="space-y-1.5">
                                <div className="flex items-center justify-between gap-1">
                                  <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                                    Text Color
                                  </span>
                                  {isTextColorMixed && (
                                    <span
                                      title={`Mixed text colors: ${textColorSummary.tooltipList || 'Mixed'}`}
                                      className="text-[9.5px] italic text-slate-500"
                                    >
                                      Mixed
                                    </span>
                                  )}
                                </div>
                                <div className="grid grid-cols-4 gap-1">
                                  {QUICK_TEXT_COLORS.map((hex) => (
                                    <button
                                      key={hex}
                                      type="button"
                                      onMouseDown={(e) => e.preventDefault()}
                                      onClick={() => {
                                        applyRibbonStylePatch(
                                          { textColor: hex },
                                          undefined,
                                          { skipPresetSync: true }
                                        );
                                        onRestoreRichTextFocus?.();
                                      }}
                                      style={{ backgroundColor: hex }}
                                      className={`w-5 h-5 rounded border ${
                                        !isTextColorMixed && effectiveTextColorVal === hex
                                          ? 'ring-2 ring-blue-600 ring-offset-1'
                                          : 'border-slate-300'
                                      }`}
                                    />
                                  ))}
                                </div>
                                <input
                                  type="color"
                                  aria-label="Custom Text Color"
                                  value={
                                    /^#[0-9A-F]{6}$/i.test(effectiveTextColorVal)
                                      ? effectiveTextColorVal
                                      : '#0F172A'
                                  }
                                  onChange={(e) =>
                                    applyRibbonStylePatch(
                                      { textColor: e.target.value.toUpperCase() },
                                      undefined,
                                      { skipPresetSync: true }
                                    )
                                  }
                                  className="w-full h-6 rounded border border-slate-300 cursor-pointer p-0 bg-white"
                                />
                              </div>

                              {/* Text Highlight Color */}
                              {!isOnlyFormTextField && (
                                <div className="space-y-1.5 border-l border-slate-100 pl-3">
                                  <div className="flex items-center justify-between gap-1">
                                    <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                                      Highlight
                                    </span>
                                    {isTextHighlightMixed && (
                                      <span
                                        title={`Mixed highlights: ${textHighlightSummary.tooltipList || 'Mixed'}`}
                                        className="text-[9.5px] italic text-slate-500"
                                      >
                                        Mixed
                                      </span>
                                    )}
                                  </div>
                                  <div className="grid grid-cols-4 gap-1">
                                    {QUICK_HIGHLIGHT_COLORS.map((hex) => (
                                      <button
                                        key={hex}
                                        type="button"
                                        onMouseDown={(e) => e.preventDefault()}
                                        onClick={() => {
                                          applyRibbonStylePatch(
                                            { textHighlightColor: hex },
                                            undefined,
                                            { skipPresetSync: true }
                                          );
                                          onRestoreRichTextFocus?.();
                                        }}
                                        title={hex === 'transparent' ? 'No Highlight' : hex}
                                        style={{
                                          backgroundColor: hex === 'transparent' ? '#FFFFFF' : hex,
                                        }}
                                        className={`w-5 h-5 rounded border text-[9px] flex items-center justify-center ${
                                          !isTextHighlightMixed &&
                                          effectiveTextHighlightVal.toUpperCase() ===
                                            (hex === 'transparent' ? 'TRANSPARENT' : hex.toUpperCase())
                                            ? 'ring-2 ring-blue-600 ring-offset-1'
                                            : 'border-slate-300'
                                        }`}
                                      >
                                        {hex === 'transparent' ? '∅' : ''}
                                      </button>
                                    ))}
                                  </div>
                                  <input
                                    type="color"
                                    aria-label="Custom Text Highlight Color"
                                    value={
                                      !isTextHighlightMixed &&
                                      /^#[0-9A-F]{6}$/i.test(effectiveTextHighlightVal)
                                        ? effectiveTextHighlightVal
                                        : '#FFED00'
                                    }
                                    onChange={(e) =>
                                      applyRibbonStylePatch(
                                        {
                                          textHighlightColor: e.target.value.toUpperCase(),
                                        },
                                        undefined,
                                        { skipPresetSync: true }
                                      )
                                    }
                                    className="w-full h-6 rounded border border-slate-300 cursor-pointer p-0 bg-white"
                                  />
                                </div>
                              )}
                            </div>
                          </div>
                          )}
                        </OverlayPortal>
                      </div>
                    </div>
                  </div>
                </RibbonGroup>

                {/* PARAGRAPH & LISTS GROUP */}
                <RibbonGroup label={isOnlyFormTextField ? 'Alignment' : 'Paragraph'}>
                  <div
                    className={`flex flex-col justify-center gap-1 ${
                      formatDisabled ? 'opacity-40 pointer-events-none' : ''
                    }`}
                  >
                    {/* Top Row: Bulleted List, Numbered List, Indentation, Line Spacing, Change Case */}
                    {!isOnlyFormTextField && (
                      <div className="flex items-center gap-0.5">
                        <IconToggleBtn
                          icon={<List className="w-3.5 h-3.5" />}
                          title={
                            bulletListToggle.isMixed
                              ? `Bulleted List (Mixed — ${bulletListToggle.onCount} of ${bulletListToggle.totalCount} active)`
                              : 'Bulleted List'
                          }
                          disabled={formatDisabled}
                          active={isBulletListActive}
                          mixed={bulletListToggle.isMixed}
                          onClick={() =>
                            onToggleTextList(isBulletListActive ? 'none' : 'bullet')
                          }
                        />
                        <IconToggleBtn
                          icon={<ListOrdered className="w-3.5 h-3.5" />}
                          title={
                            numberListToggle.isMixed
                              ? `Numbered List (Mixed — ${numberListToggle.onCount} of ${numberListToggle.totalCount} active)`
                              : 'Numbered List'
                          }
                          disabled={formatDisabled}
                          active={isNumberListActive}
                          mixed={numberListToggle.isMixed}
                          onClick={() =>
                            onToggleTextList(isNumberListActive ? 'none' : 'number')
                          }
                        />

                        <div className="w-px h-4 bg-slate-200 mx-0.5" />

                        <IconToggleBtn
                          icon={<IndentDecrease className="w-3.5 h-3.5" />}
                          title="Decrease Indent"
                          disabled={formatDisabled || !canDecreaseIndent}
                          onClick={() =>
                            onAdjustTextIndent
                              ? onAdjustTextIndent(-1)
                              : onUpdateStyle({
                                  textIndentLevel: Math.max(
                                    0,
                                    (effectiveStyle.textIndentLevel ?? 0) - 1
                                  ),
                                })
                          }
                        />
                        <IconToggleBtn
                          icon={<IndentIncrease className="w-3.5 h-3.5" />}
                          title="Increase Indent"
                          disabled={formatDisabled || !canIncreaseIndent}
                          onClick={() =>
                            onAdjustTextIndent
                              ? onAdjustTextIndent(1)
                              : onUpdateStyle({
                                  textIndentLevel: Math.min(
                                    6,
                                    (effectiveStyle.textIndentLevel ?? 0) + 1
                                  ),
                                })
                          }
                        />

                        <div className="w-px h-4 bg-slate-200 mx-0.5" />

                        {/* Line & Paragraph Spacing Dropdown (ListCollapse) */}
                        <div ref={spacingRef} className="relative">
                          <button
                            type="button"
                            disabled={formatDisabled}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={(e) => {
                              setSpacingPos(computeFixedPos(e.currentTarget, 210));
                              setSpacingOpen((v) => !v);
                            }}
                            title={
                              isLineSpacingMixed
                                ? `Mixed line spacings: ${lineSpacingSummary.tooltipList}`
                                : 'Line and Paragraph Spacing'
                            }
                            className={`flex items-center gap-0.5 px-1 h-[24px] rounded transition-colors ${
                              spacingOpen
                                ? 'bg-blue-100 text-blue-700'
                                : 'text-slate-700 hover:bg-slate-100'
                            }`}
                          >
                            <ListCollapse className="w-3.5 h-3.5" />
                            <ChevronDown className="w-2.5 h-2.5 text-slate-400" />
                          </button>

                          <OverlayPortal id="ribbon-spacing-popover" open={spacingOpen}>
                            {({ zIndex, bringToFront }) => (
                              <div
                                ref={spacingMenuRef}
                                data-ribbon-popover="true"
                                onMouseDownCapture={handleToolbarMouseDownCapture}
                                onPointerDownCapture={bringToFront}
                                style={{ top: spacingPos.top, left: spacingPos.left, zIndex }}
                                className="fixed w-52 bg-white border border-slate-200 rounded-md shadow-xl p-2.5 space-y-2 text-xs"
                              >
                              <div className="flex items-center justify-between gap-2">
                                <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                                  Line Spacing
                                </div>
                                <div
                                  onMouseDown={(e) => {
                                    if (e.target === lineSpacingInputRef.current) return;
                                    e.preventDefault();
                                    lineSpacingInputRef.current?.focus();
                                  }}
                                  title={
                                    isLineSpacingMixed
                                      ? `Mixed line spacings: ${lineSpacingSummary.tooltipList}`
                                      : 'Custom Line Spacing (1–5x, up to 3 decimal places)'
                                  }
                                  className="flex items-center h-[20px] w-[58px] px-1.5 rounded border border-slate-300 bg-white hover:bg-slate-50 focus-within:border-blue-500 focus-within:ring-1 focus-within:ring-blue-500/30 cursor-text"
                                >
                                  <input
                                    ref={lineSpacingInputRef}
                                    type="text"
                                    inputMode="decimal"
                                    aria-label="Line Spacing"
                                    placeholder={isLineSpacingMixed ? '—' : undefined}
                                    value={
                                      lineSpacingFocused
                                        ? lineSpacingDraft
                                        : isLineSpacingMixed
                                        ? ''
                                        : `${formatTrimmedNumber(effectiveLineSpacingVal)}x`
                                    }
                                    onFocus={(e) => {
                                      const inputEl = e.currentTarget;
                                      lineSpacingCancelBlurRef.current = false;
                                      setLineSpacingDraft(
                                        isLineSpacingMixed
                                          ? ''
                                          : formatTrimmedNumber(effectiveLineSpacingVal)
                                      );
                                      setLineSpacingFocused(true);
                                      window.requestAnimationFrame(() => {
                                        if (document.activeElement === inputEl) {
                                          inputEl.select();
                                        }
                                      });
                                    }}
                                    onChange={(e) => setLineSpacingDraft(e.target.value)}
                                    onBlur={() => {
                                      setLineSpacingFocused(false);
                                      if (lineSpacingCancelBlurRef.current) {
                                        lineSpacingCancelBlurRef.current = false;
                                        setLineSpacingDraft(
                                          isLineSpacingMixed
                                            ? ''
                                            : formatTrimmedNumber(effectiveLineSpacingVal)
                                        );
                                        return;
                                      }
                                      commitLineSpacingDraft(lineSpacingDraft);
                                    }}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        lineSpacingCancelBlurRef.current = false;
                                        commitLineSpacingDraft(lineSpacingDraft);
                                        (e.currentTarget as HTMLInputElement).blur();
                                      } else if (e.key === 'Escape') {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        lineSpacingCancelBlurRef.current = true;
                                        setLineSpacingDraft(
                                          isLineSpacingMixed
                                            ? ''
                                            : formatTrimmedNumber(effectiveLineSpacingVal)
                                        );
                                        (e.currentTarget as HTMLInputElement).blur();
                                      }
                                    }}
                                    className="ribbon-seamless-input w-full min-w-0 bg-transparent border-0 outline-none p-0 m-0 text-right font-mono tabular-nums text-[11px] leading-none text-slate-800 placeholder:text-slate-400"
                                  />
                                </div>
                              </div>
                              <div className="grid grid-cols-3 gap-1">
                                {[1.0, 1.15, 1.25, 1.5, 2.0, 2.5].map((lh) => (
                                  <button
                                    key={lh}
                                    type="button"
                                    onMouseDown={(e) => e.preventDefault()}
                                    onClick={() => {
                                      onUpdateStyle({ lineHeight: lh });
                                      onRestoreRichTextFocus?.();
                                    }}
                                    className={`py-1 rounded border text-[11px] font-mono tabular-nums ${
                                      !isLineSpacingMixed &&
                                      Math.abs(effectiveLineSpacingVal - lh) < 0.0005
                                        ? 'bg-blue-50 border-blue-500 text-blue-700 font-semibold'
                                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                                    }`}
                                  >
                                    {lh}
                                  </button>
                                ))}
                              </div>
                              <div className="border-t border-slate-100 pt-2 space-y-1.5">
                                <label
                                  title={
                                    isSpaceBeforeMixed
                                      ? `Mixed space before: ${spaceBeforeSummary.tooltipList}`
                                      : 'Space Before (pt)'
                                  }
                                  className="flex items-center justify-between text-[11px] text-slate-700"
                                >
                                  <span>Space Before (pt)</span>
                                  <input
                                    type="text"
                                    inputMode="decimal"
                                    aria-label="Space Before (pt)"
                                    placeholder={isSpaceBeforeMixed ? '—' : undefined}
                                    value={
                                      spaceBeforeFocused
                                        ? spaceBeforeDraft
                                        : isSpaceBeforeMixed
                                        ? ''
                                        : formatTrimmedNumber(effectiveSpaceBeforeVal)
                                    }
                                    onFocus={(e) => {
                                      spaceBeforeCancelBlurRef.current = false;
                                      setSpaceBeforeDraft(
                                        isSpaceBeforeMixed
                                          ? ''
                                          : formatTrimmedNumber(effectiveSpaceBeforeVal)
                                      );
                                      setSpaceBeforeFocused(true);
                                      const el = e.currentTarget;
                                      window.requestAnimationFrame(() => {
                                        if (document.activeElement === el) el.select();
                                      });
                                    }}
                                    onChange={(e) => setSpaceBeforeDraft(e.target.value)}
                                    onBlur={() => {
                                      setSpaceBeforeFocused(false);
                                      if (spaceBeforeCancelBlurRef.current) {
                                        spaceBeforeCancelBlurRef.current = false;
                                        return;
                                      }
                                      commitSpaceBeforeDraft(spaceBeforeDraft);
                                    }}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') {
                                        e.preventDefault();
                                        commitSpaceBeforeDraft(spaceBeforeDraft);
                                        spaceBeforeCancelBlurRef.current = true;
                                        (e.currentTarget as HTMLInputElement).blur();
                                      } else if (e.key === 'Escape') {
                                        e.preventDefault();
                                        spaceBeforeCancelBlurRef.current = true;
                                        setSpaceBeforeDraft(
                                          isSpaceBeforeMixed
                                            ? ''
                                            : formatTrimmedNumber(effectiveSpaceBeforeVal)
                                        );
                                        (e.currentTarget as HTMLInputElement).blur();
                                      }
                                    }}
                                    className="w-14 px-1.5 py-0.5 text-xs font-mono tabular-nums bg-slate-50 border border-slate-300 rounded placeholder:text-slate-400"
                                  />
                                </label>
                                <label
                                  title={
                                    isSpaceAfterMixed
                                      ? `Mixed space after: ${spaceAfterSummary.tooltipList}`
                                      : 'Space After (pt)'
                                  }
                                  className="flex items-center justify-between text-[11px] text-slate-700"
                                >
                                  <span>Space After (pt)</span>
                                  <input
                                    type="text"
                                    inputMode="decimal"
                                    aria-label="Space After (pt)"
                                    placeholder={isSpaceAfterMixed ? '—' : undefined}
                                    value={
                                      spaceAfterFocused
                                        ? spaceAfterDraft
                                        : isSpaceAfterMixed
                                        ? ''
                                        : formatTrimmedNumber(effectiveSpaceAfterVal)
                                    }
                                    onFocus={(e) => {
                                      spaceAfterCancelBlurRef.current = false;
                                      setSpaceAfterDraft(
                                        isSpaceAfterMixed
                                          ? ''
                                          : formatTrimmedNumber(effectiveSpaceAfterVal)
                                      );
                                      setSpaceAfterFocused(true);
                                      const el = e.currentTarget;
                                      window.requestAnimationFrame(() => {
                                        if (document.activeElement === el) el.select();
                                      });
                                    }}
                                    onChange={(e) => setSpaceAfterDraft(e.target.value)}
                                    onBlur={() => {
                                      setSpaceAfterFocused(false);
                                      if (spaceAfterCancelBlurRef.current) {
                                        spaceAfterCancelBlurRef.current = false;
                                        return;
                                      }
                                      commitSpaceAfterDraft(spaceAfterDraft);
                                    }}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') {
                                        e.preventDefault();
                                        commitSpaceAfterDraft(spaceAfterDraft);
                                        spaceAfterCancelBlurRef.current = true;
                                        (e.currentTarget as HTMLInputElement).blur();
                                      } else if (e.key === 'Escape') {
                                        e.preventDefault();
                                        spaceAfterCancelBlurRef.current = true;
                                        setSpaceAfterDraft(
                                          isSpaceAfterMixed
                                            ? ''
                                            : formatTrimmedNumber(effectiveSpaceAfterVal)
                                        );
                                        (e.currentTarget as HTMLInputElement).blur();
                                      }
                                    }}
                                    className="w-14 px-1.5 py-0.5 text-xs font-mono tabular-nums bg-slate-50 border border-slate-300 rounded placeholder:text-slate-400"
                                  />
                                </label>
                              </div>
                            </div>
                            )}
                          </OverlayPortal>
                        </div>
                      </div>
                    )}

                    {/* Bottom Row: Horizontal Alignment + Vertical Alignment (Top, Middle, Bottom) */}
                    <div className="flex items-center gap-0.5">
                      <IconToggleBtn
                        icon={<AlignLeft className="w-3.5 h-3.5" />}
                        title={
                          textAlignSummary.isMixed
                            ? `Mixed horizontal alignments: ${textAlignSummary.tooltipList}`
                            : 'Align Text Left'
                        }
                        disabled={formatDisabled}
                        active={
                          selectedTextAnnots.length > 0
                            ? !textAlignSummary.isMixed && textAlignSummary.value === 'left'
                            : (effectiveStyle.textAlign || 'left') === 'left'
                        }
                        mixed={
                          textAlignSummary.isMixed &&
                          selectedTextAnnots.some((a) => (a.style.textAlign || 'left') === 'left')
                        }
                        onClick={() => applyRibbonStylePatch({ textAlign: 'left' })}
                      />
                      <IconToggleBtn
                        icon={<AlignCenter className="w-3.5 h-3.5" />}
                        title={
                          textAlignSummary.isMixed
                            ? `Mixed horizontal alignments: ${textAlignSummary.tooltipList}`
                            : 'Center Text'
                        }
                        disabled={formatDisabled}
                        active={
                          selectedTextAnnots.length > 0
                            ? !textAlignSummary.isMixed && textAlignSummary.value === 'center'
                            : effectiveStyle.textAlign === 'center'
                        }
                        mixed={
                          textAlignSummary.isMixed &&
                          selectedTextAnnots.some((a) => a.style.textAlign === 'center')
                        }
                        onClick={() => applyRibbonStylePatch({ textAlign: 'center' })}
                      />
                      <IconToggleBtn
                        icon={<AlignRight className="w-3.5 h-3.5" />}
                        title={
                          textAlignSummary.isMixed
                            ? `Mixed horizontal alignments: ${textAlignSummary.tooltipList}`
                            : 'Align Text Right'
                        }
                        disabled={formatDisabled}
                        active={
                          selectedTextAnnots.length > 0
                            ? !textAlignSummary.isMixed && textAlignSummary.value === 'right'
                            : effectiveStyle.textAlign === 'right'
                        }
                        mixed={
                          textAlignSummary.isMixed &&
                          selectedTextAnnots.some((a) => a.style.textAlign === 'right')
                        }
                        onClick={() => applyRibbonStylePatch({ textAlign: 'right' })}
                      />
                      {!isOnlyFormTextField && (
                        <>
                          <IconToggleBtn
                            icon={<AlignJustify className="w-3.5 h-3.5" />}
                            title={
                              textAlignSummary.isMixed
                                ? `Mixed horizontal alignments: ${textAlignSummary.tooltipList}`
                                : 'Justify Text'
                            }
                            disabled={formatDisabled}
                            active={
                              selectedTextAnnots.length > 0
                                ? !textAlignSummary.isMixed && textAlignSummary.value === 'justify'
                                : effectiveStyle.textAlign === 'justify'
                            }
                            mixed={
                              textAlignSummary.isMixed &&
                              selectedTextAnnots.some((a) => a.style.textAlign === 'justify')
                            }
                            onClick={() => onUpdateStyle({ textAlign: 'justify' })}
                          />

                          <div className="w-px h-4 bg-slate-200 mx-0.5" />

                          <IconToggleBtn
                            icon={
                              <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
                                <line x1="2" y1="2.2" x2="12" y2="2.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                                <line x1="3.5" y1="5.4" x2="10.5" y2="5.4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                                <line x1="4.5" y1="8.4" x2="9.5" y2="8.4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                              </svg>
                            }
                            title={
                              verticalAlignSummary.isMixed
                                ? `Mixed vertical alignments: ${verticalAlignSummary.tooltipList}`
                                : 'Align Text Top'
                            }
                            disabled={formatDisabled}
                            active={
                              selectedTextAnnots.length > 0
                                ? !verticalAlignSummary.isMixed && verticalAlignSummary.value === 'top'
                                : (effectiveStyle.verticalAlign || 'top') === 'top'
                            }
                            mixed={
                              verticalAlignSummary.isMixed &&
                              selectedTextAnnots.some((a) => (a.style.verticalAlign || 'top') === 'top')
                            }
                            onClick={() => onUpdateStyle({ verticalAlign: 'top' })}
                          />
                          <IconToggleBtn
                            icon={
                              <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
                                <line x1="2" y1="7" x2="12" y2="7" stroke="currentColor" strokeWidth="1.3" strokeOpacity="0.4" strokeLinecap="round" />
                                <line x1="3" y1="4.5" x2="11" y2="4.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                                <line x1="4.5" y1="9.5" x2="9.5" y2="9.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                              </svg>
                            }
                            title={
                              verticalAlignSummary.isMixed
                                ? `Mixed vertical alignments: ${verticalAlignSummary.tooltipList}`
                                : 'Center Text Vertically'
                            }
                            disabled={formatDisabled}
                            active={
                              selectedTextAnnots.length > 0
                                ? !verticalAlignSummary.isMixed &&
                                  verticalAlignSummary.value === 'middle'
                                : effectiveStyle.verticalAlign === 'middle'
                            }
                            mixed={
                              verticalAlignSummary.isMixed &&
                              selectedTextAnnots.some((a) => a.style.verticalAlign === 'middle')
                            }
                            onClick={() => onUpdateStyle({ verticalAlign: 'middle' })}
                          />
                          <IconToggleBtn
                            icon={
                              <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
                                <line x1="4.5" y1="5.6" x2="9.5" y2="5.6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                                <line x1="3.5" y1="8.6" x2="10.5" y2="8.6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                                <line x1="2" y1="11.8" x2="12" y2="11.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                              </svg>
                            }
                            title={
                              verticalAlignSummary.isMixed
                                ? `Mixed vertical alignments: ${verticalAlignSummary.tooltipList}`
                                : 'Align Text Bottom'
                            }
                            disabled={formatDisabled}
                            active={
                              selectedTextAnnots.length > 0
                                ? !verticalAlignSummary.isMixed &&
                                  verticalAlignSummary.value === 'bottom'
                                : effectiveStyle.verticalAlign === 'bottom'
                            }
                            mixed={
                              verticalAlignSummary.isMixed &&
                              selectedTextAnnots.some((a) => a.style.verticalAlign === 'bottom')
                            }
                            onClick={() => onUpdateStyle({ verticalAlign: 'bottom' })}
                          />
                        </>
                      )}
                    </div>
                  </div>
                </RibbonGroup>

                {targetFormTextAnnot && onRequestApplyFormTextFormattingToAll && (
                  <RibbonGroup label="Form Text" isLast={!isFormMode && !showFixFormInFormatTab}>
                    <button
                      type="button"
                      disabled={isBusy}
                      title="Apply this text formatting to all text, dropdown, and list box fields on this form"
                      onClick={() => onRequestApplyFormTextFormattingToAll(targetFormTextAnnot.id)}
                      className="flex flex-col items-center justify-center gap-1 px-2.5 h-[60px] rounded-md border border-amber-300 bg-amber-50/80 hover:bg-amber-100 hover:border-amber-400 text-amber-900 transition-colors cursor-pointer shrink-0"
                    >
                      <Sparkles className="w-[17px] h-[17px] text-amber-600 shrink-0" />
                      <span className="text-[10.5px] font-semibold leading-tight whitespace-nowrap">
                        Apply to All
                      </span>
                    </button>
                  </RibbonGroup>
                )}

                {ctx.showTextboxAutoGrow && (() => {
                  const selectedTextboxes = selectedAnnotations.filter((a) => a.type === 'textbox');
                  const autoGrowRightToggle = summarizeToggle(selectedTextboxes, (a) =>
                    Boolean(a.style.autoGrowRight)
                  );
                  const autoGrowDownToggle = summarizeToggle(selectedTextboxes, (a) =>
                    Boolean(a.style.autoGrowDown)
                  );
                  const autoGrowRightOn =
                    selectedTextboxes.length > 0
                      ? autoGrowRightToggle.allOn
                      : Boolean(effectiveStyle.autoGrowRight);
                  const autoGrowRightMixed = autoGrowRightToggle.isMixed;
                  const autoGrowDownOn =
                    selectedTextboxes.length > 0
                      ? autoGrowDownToggle.allOn
                      : Boolean(effectiveStyle.autoGrowDown);
                  const autoGrowDownMixed = autoGrowDownToggle.isMixed;

                  const toggleAutoGrowMarginPopover = (el: HTMLElement) => {
                    if (autoGrowMarginOpen) {
                      setAutoGrowMarginOpen(false);
                      return;
                    }
                    setAutoGrowMarginPos(computeFixedPos(el, 296));
                    setAutoGrowMarginOpen(true);
                  };

                  return (
                    <RibbonGroup label="Auto Grow">
                      <div
                        data-search-target="ribbon-auto-grow"
                        className={`flex flex-col justify-center gap-1 ${
                          formatDisabled ? 'opacity-40 pointer-events-none' : ''
                        }`}
                      >
                        {/* Split Button: Auto Grow Sides + Margin Caret */}
                        <div className="flex items-stretch shrink-0">
                          <button
                            type="button"
                            disabled={formatDisabled}
                            aria-pressed={autoGrowRightMixed ? 'mixed' : autoGrowRightOn}
                            title={
                              autoGrowRightMixed
                                ? `Auto Grow Sides (Mixed — ${autoGrowRightToggle.onCount} of ${autoGrowRightToggle.totalCount} enabled)`
                                : 'Auto Grow Sides — Expands width based on horizontal text alignment (Left: right, Right: left, Center: both sides equally)'
                            }
                            onClick={() => onUpdateStyle({ autoGrowRight: !autoGrowRightOn })}
                            className={`relative overflow-hidden h-[24px] rounded-l border text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 flex-1 ${
                              autoGrowRightOn
                                ? 'bg-blue-50 border-blue-500 text-blue-700 font-semibold shadow-2xs'
                                : autoGrowRightMixed
                                ? 'ribbon-mixed-toggle'
                                : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50 hover:border-slate-400'
                            }`}
                          >
                            <MixedDiagonalToggleContent
                              mixed={Boolean(!autoGrowRightOn && autoGrowRightMixed)}
                              className="flex items-center gap-1.5 px-2"
                            >
                              <span
                                className={`w-3.5 h-3.5 rounded-[3px] border flex items-center justify-center shrink-0 ${
                                  autoGrowRightOn
                                    ? 'bg-blue-600 border-blue-600 text-white'
                                    : autoGrowRightMixed
                                    ? 'bg-blue-500 border-blue-500 text-white'
                                    : 'bg-white border-slate-400'
                                }`}
                              >
                                {autoGrowRightOn && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                                {!autoGrowRightOn && autoGrowRightMixed && (
                                  <span className="w-1.5 h-0.5 bg-white rounded-full" />
                                )}
                              </span>
                              <MoveHorizontal className="w-3.5 h-3.5 shrink-0" />
                              <span>Auto Grow Sides</span>
                            </MixedDiagonalToggleContent>
                          </button>
                          <button
                            type="button"
                            disabled={formatDisabled}
                            data-autogrow-margin-trigger="true"
                            aria-expanded={autoGrowMarginOpen}
                            title="Print Margin Settings for Auto Grow"
                            onClick={(e) => toggleAutoGrowMarginPopover(e.currentTarget)}
                            className={`relative overflow-hidden h-[24px] w-[19px] rounded-r border border-l-0 transition-colors shrink-0 ${
                              autoGrowMarginOpen
                                ? 'bg-blue-100 border-blue-400 text-blue-800'
                                : autoGrowRightOn
                                ? 'bg-blue-50 border-blue-500 text-blue-700 hover:bg-blue-100'
                                : autoGrowRightMixed
                                ? 'ribbon-mixed-toggle'
                                : 'bg-white border-slate-300 text-slate-500 hover:bg-slate-100 hover:text-slate-700'
                            }`}
                          >
                            <MixedDiagonalToggleContent
                              mixed={Boolean(
                                !autoGrowMarginOpen && !autoGrowRightOn && autoGrowRightMixed
                              )}
                              className="flex items-center justify-center"
                            >
                              <ChevronDown className="w-3 h-3" />
                            </MixedDiagonalToggleContent>
                          </button>
                        </div>

                        {/* Split Button: Auto Grow Height + Margin Caret */}
                        <div className="flex items-stretch shrink-0">
                          <button
                            type="button"
                            disabled={formatDisabled}
                            aria-pressed={autoGrowDownMixed ? 'mixed' : autoGrowDownOn}
                            title={
                              autoGrowDownMixed
                                ? `Auto Grow Height (Mixed — ${autoGrowDownToggle.onCount} of ${autoGrowDownToggle.totalCount} enabled)`
                                : 'Auto Grow Height — Expands height based on vertical text alignment (Top: down, Bottom: up, Middle: up and down equally)'
                            }
                            onClick={() => onUpdateStyle({ autoGrowDown: !autoGrowDownOn })}
                            className={`relative overflow-hidden h-[24px] rounded-l border text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 flex-1 ${
                              autoGrowDownOn
                                ? 'bg-blue-50 border-blue-500 text-blue-700 font-semibold shadow-2xs'
                                : autoGrowDownMixed
                                ? 'ribbon-mixed-toggle'
                                : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50 hover:border-slate-400'
                            }`}
                          >
                            <MixedDiagonalToggleContent
                              mixed={Boolean(!autoGrowDownOn && autoGrowDownMixed)}
                              className="flex items-center gap-1.5 px-2"
                            >
                              <span
                                className={`w-3.5 h-3.5 rounded-[3px] border flex items-center justify-center shrink-0 ${
                                  autoGrowDownOn
                                    ? 'bg-blue-600 border-blue-600 text-white'
                                    : autoGrowDownMixed
                                    ? 'bg-blue-500 border-blue-500 text-white'
                                    : 'bg-white border-slate-400'
                                }`}
                              >
                                {autoGrowDownOn && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                                {!autoGrowDownOn && autoGrowDownMixed && (
                                  <span className="w-1.5 h-0.5 bg-white rounded-full" />
                                )}
                              </span>
                              <ArrowUpDown className="w-3.5 h-3.5 shrink-0" />
                              <span>Auto Grow Height</span>
                            </MixedDiagonalToggleContent>
                          </button>
                          <button
                            type="button"
                            disabled={formatDisabled}
                            data-autogrow-margin-trigger="true"
                            aria-expanded={autoGrowMarginOpen}
                            title="Print Margin Settings for Auto Grow"
                            onClick={(e) => toggleAutoGrowMarginPopover(e.currentTarget)}
                            className={`relative overflow-hidden h-[24px] w-[19px] rounded-r border border-l-0 transition-colors shrink-0 ${
                              autoGrowMarginOpen
                                ? 'bg-blue-100 border-blue-400 text-blue-800'
                                : autoGrowDownOn
                                ? 'bg-blue-50 border-blue-500 text-blue-700 hover:bg-blue-100'
                                : autoGrowDownMixed
                                ? 'ribbon-mixed-toggle'
                                : 'bg-white border-slate-300 text-slate-500 hover:bg-slate-100 hover:text-slate-700'
                            }`}
                          >
                            <MixedDiagonalToggleContent
                              mixed={Boolean(
                                !autoGrowMarginOpen && !autoGrowDownOn && autoGrowDownMixed
                              )}
                              className="flex items-center justify-center"
                            >
                              <ChevronDown className="w-3 h-3" />
                            </MixedDiagonalToggleContent>
                          </button>
                        </div>
                      </div>
                    </RibbonGroup>
                  );
                })()}
              </>
            )}

            {/* 6. MEASUREMENT SCALE & TEXT SETTINGS (when measure tool or measure annotation active) */}
            {ctx.showDistanceScale && (
              <>
                <RibbonGroup label="Measurement Scale">
                  <div data-search-target="ribbon-measure-scale" className="flex flex-col justify-center gap-1 px-1">
                    <span className="text-[10px] font-medium text-slate-500">
                      Blueprint Calibration (Page Unit = Real Unit)
                    </span>
                    {renderDistanceScaleInputs()}
                  </div>
                </RibbonGroup>

                <RibbonGroup label="Measurement Text">
                  <div data-search-target="ribbon-measure-fraction" className="flex flex-col justify-center gap-1 px-1">
                    <div className="flex items-center gap-1.5">
                      <select
                        aria-label="Measurement Display Format"
                        title={
                          measureDisplayModeSummary.isMixed
                            ? `Mixed display formats: ${measureDisplayModeSummary.tooltipList}`
                            : 'Measurement Display Format'
                        }
                        value={
                          measureDisplayModeSummary.isMixed
                            ? '__mixed__'
                            : effectiveMeasureSettings.displayMode
                        }
                        onChange={(e) => {
                          if (e.target.value === '__mixed__') return;
                          onMeasureSettingsChange({
                            displayMode: e.target.value as 'decimal' | 'fraction',
                          });
                        }}
                        className={`px-1.5 h-[24px] text-[11px] bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500 ${
                          measureDisplayModeSummary.isMixed ? 'text-slate-500 italic' : 'text-slate-800'
                        }`}
                      >
                        {measureDisplayModeSummary.isMixed && (
                          <option value="__mixed__" disabled>
                            Mixed
                          </option>
                        )}
                        <option value="decimal">Decimal</option>
                        <option value="fraction">
                          {!measureRealUnitSummary.isMixed && effectiveDistanceScale.realUnit === 'ft'
                            ? "Fractions (ft' in\")"
                            : 'Fractions'}
                        </option>
                      </select>

                      {showMeasureFractionSelect && (
                        <select
                          aria-label="Fraction Rounding"
                          title={
                            measureFractionPrecSummary.isMixed
                              ? `Mixed fraction rounding: ${measureFractionPrecSummary.tooltipList}`
                              : 'Fraction Rounding Precision'
                          }
                          value={
                            measureFractionPrecSummary.isMixed
                              ? '__mixed__'
                              : selectedFractionMeasureAnnots.length > 0 && measureFractionPrecSummary.value
                              ? measureFractionPrecSummary.value
                              : effectiveMeasureSettings.fractionPrecision
                          }
                          onChange={(e) => {
                            if (e.target.value === '__mixed__') return;
                            onMeasureSettingsChange({
                              fractionPrecision: e.target.value as FractionPrecision,
                            });
                          }}
                          className={`px-1.5 h-[24px] text-[11px] bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500 ${
                            measureFractionPrecSummary.isMixed ? 'text-slate-500 italic' : 'text-slate-800'
                          }`}
                        >
                          {measureFractionPrecSummary.isMixed && (
                            <option value="__mixed__" disabled>
                              Mixed
                            </option>
                          )}
                          {FRACTION_PRECISION_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      )}

                      <div ref={measureFontRef} className="relative">
                        <div
                          onMouseDown={(e) => {
                            const target = e.target as HTMLElement;
                            if (target.closest('button') || target === measureFontInputRef.current) return;
                            e.preventDefault();
                            measureFontInputRef.current?.focus();
                          }}
                          title={
                            isMeasureFontMixed
                              ? `Mixed measurement text sizes: ${measureFontSizeSummary.tooltipList} pt`
                              : 'Measurement Text Size (pt) — click to type or choose a preset'
                          }
                          className="flex items-center gap-1 bg-white border border-slate-300 hover:bg-slate-50 focus-within:border-blue-500 focus-within:ring-1 focus-within:ring-blue-500/30 focus-within:bg-white rounded px-1.5 h-[24px] cursor-text"
                        >
                          <ALargeSmall className="w-3.5 h-3.5 text-slate-500 shrink-0 pointer-events-none" />
                          <input
                            ref={measureFontInputRef}
                            type="text"
                            inputMode="decimal"
                            placeholder="—"
                            aria-label="Measurement Text Size"
                            value={
                              measureFontFocused
                                ? measureFontDraft
                                : isMeasureFontMixed
                                ? ''
                                : `${formatTrimmedNumber(effectiveMeasureFontSizePt)}pt`
                            }
                            onFocus={(e) => {
                              const inputEl = e.currentTarget;
                              measureFontCancelBlurRef.current = false;
                              setMeasureFontDraft(
                                isMeasureFontMixed ? '' : formatTrimmedNumber(effectiveMeasureFontSizePt)
                              );
                              setMeasureFontFocused(true);
                              window.requestAnimationFrame(() => {
                                if (document.activeElement === inputEl) {
                                  inputEl.select();
                                }
                              });
                            }}
                            onChange={(e) => setMeasureFontDraft(e.target.value)}
                            onBlur={() => {
                              setMeasureFontFocused(false);
                              if (measureFontCancelBlurRef.current) {
                                measureFontCancelBlurRef.current = false;
                                setMeasureFontDraft(
                                  isMeasureFontMixed ? '' : formatTrimmedNumber(effectiveMeasureFontSizePt)
                                );
                                return;
                              }
                              commitMeasureFontSizeDraft(measureFontDraft, setMeasureFontDraft);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                e.stopPropagation();
                                measureFontCancelBlurRef.current = false;
                                commitMeasureFontSizeDraft(measureFontDraft, setMeasureFontDraft);
                                setMeasureFontOpen(false);
                                (e.currentTarget as HTMLInputElement).blur();
                              } else if (e.key === 'Escape') {
                                e.preventDefault();
                                e.stopPropagation();
                                measureFontCancelBlurRef.current = true;
                                setMeasureFontDraft(
                                  isMeasureFontMixed ? '' : formatTrimmedNumber(effectiveMeasureFontSizePt)
                                );
                                setMeasureFontOpen(false);
                                (e.currentTarget as HTMLInputElement).blur();
                              }
                            }}
                            className="ribbon-seamless-input w-[44px] min-w-0 bg-transparent border-0 outline-none p-0 m-0 text-[11px] font-mono tabular-nums leading-none text-slate-900 placeholder:text-slate-400"
                          />
                          <button
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={(e) => {
                              setMeasureFontPos(
                                computeFixedPos(measureFontRef.current || e.currentTarget, 112)
                              );
                              setMeasureFontOpen((v) => !v);
                            }}
                            aria-label="Measurement Text Size presets"
                            className="p-0 bg-transparent border-0 flex items-center justify-center text-slate-400 hover:text-slate-600 shrink-0"
                          >
                            <ChevronDown className="w-3 h-3" />
                          </button>
                        </div>

                        <OverlayPortal id="ribbon-measure-font-size-menu" open={measureFontOpen}>
                          {({ zIndex, bringToFront }) => (
                            <div
                              ref={measureFontMenuRef}
                              data-ribbon-popover="true"
                              onMouseDownCapture={handleToolbarMouseDownCapture}
                              onPointerDownCapture={bringToFront}
                              style={{ top: measureFontPos.top, left: measureFontPos.left, zIndex }}
                              className="fixed w-28 max-h-64 overflow-y-auto bg-white border border-slate-200 rounded-md shadow-xl py-1"
                            >
                              {FONT_SIZE_OPTIONS.map((sz) => (
                                <button
                                  key={sz}
                                  type="button"
                                  onMouseDown={(e) => e.preventDefault()}
                                  onClick={() => {
                                    measureFontCancelBlurRef.current = true;
                                    onMeasureSettingsChange({ fontSize: sz });
                                    setMeasureFontDraft(formatTrimmedNumber(sz));
                                    setMeasureFontOpen(false);
                                    measureFontInputRef.current?.blur();
                                  }}
                                  className={`w-full px-2.5 py-1.5 text-left text-xs font-mono tabular-nums hover:bg-blue-50 hover:text-blue-700 ${
                                    !isMeasureFontMixed && Math.abs(effectiveMeasureFontSizePt - sz) < 0.0005
                                      ? 'bg-blue-50 text-blue-700 font-semibold'
                                      : 'text-slate-700'
                                  }`}
                                >
                                  {sz} pt
                                </button>
                              ))}
                            </div>
                          )}
                        </OverlayPortal>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {(() => {
                        const zoomOn =
                          selectedMeasureAnnots.length > 0
                            ? measureScaleWithZoomToggle.allOn
                            : Boolean(effectiveMeasureSettings.scaleWithZoom);
                        const zoomMixed = measureScaleWithZoomToggle.isMixed;
                        const rotOn =
                          selectedMeasureAnnots.length > 0
                            ? measureRotateWithLineToggle.allOn
                            : effectiveMeasureSettings.textRotationMode === 'line';
                        const rotMixed = measureRotateWithLineToggle.isMixed;
                        return (
                          <>
                            <button
                              type="button"
                              aria-pressed={zoomMixed ? 'mixed' : zoomOn}
                              onClick={() =>
                                onMeasureSettingsChange({
                                  scaleWithZoom: !zoomOn,
                                })
                              }
                              title={
                                zoomMixed
                                  ? `Fixed to PDF (Mixed — ${measureScaleWithZoomToggle.onCount} of ${measureScaleWithZoomToggle.totalCount} enabled)`
                                  : zoomOn
                                  ? 'Fixed to PDF (Typical for printing) — Scales with PDF zoom (click for Fixed size on screen)'
                                  : 'Fixed size on screen (Not for printing) — Constant screen size regardless of zoom (click for Fixed to PDF)'
                              }
                              className={`relative overflow-hidden h-[22px] rounded border text-[10px] font-medium transition-colors whitespace-nowrap ${
                                zoomOn
                                  ? 'bg-blue-50 border-blue-300 text-blue-700'
                                  : zoomMixed
                                  ? 'ribbon-mixed-toggle'
                                  : 'bg-slate-100 border-slate-300 text-slate-700'
                              }`}
                            >
                              <MixedDiagonalToggleContent
                                mixed={Boolean(!zoomOn && zoomMixed)}
                                className="flex items-center justify-center px-2"
                              >
                                {zoomMixed
                                  ? 'Fixed to PDF'
                                  : zoomOn
                                  ? 'Fixed to PDF'
                                  : 'Fixed size on screen'}
                              </MixedDiagonalToggleContent>
                            </button>

                            <button
                              type="button"
                              aria-pressed={rotMixed ? 'mixed' : rotOn}
                              onClick={() =>
                                onMeasureSettingsChange({
                                  textRotationMode: rotOn ? 'upright' : 'line',
                                })
                              }
                              title={
                                rotMixed
                                  ? `Rotate w/ Line (Mixed — ${measureRotateWithLineToggle.onCount} of ${measureRotateWithLineToggle.totalCount} enabled)`
                                  : rotOn
                                  ? 'Text rotates cleanly along line (click to keep always upright)'
                                  : 'Text stays upright (click to rotate along line)'
                              }
                              className={`relative overflow-hidden h-[22px] rounded border text-[10px] font-medium transition-colors whitespace-nowrap ${
                                rotOn
                                  ? 'bg-blue-50 border-blue-300 text-blue-700'
                                  : rotMixed
                                  ? 'ribbon-mixed-toggle'
                                  : 'bg-slate-100 border-slate-300 text-slate-700'
                              }`}
                            >
                              <MixedDiagonalToggleContent
                                mixed={Boolean(!rotOn && rotMixed)}
                                className="flex items-center justify-center px-2"
                              >
                                {rotMixed
                                  ? 'Rotate w/ Line'
                                  : rotOn
                                  ? 'Rotate w/ Line'
                                  : 'Always Upright'}
                              </MixedDiagonalToggleContent>
                            </button>
                          </>
                        );
                      })()}

                      <button
                        type="button"
                        data-measure-adv-trigger="true"
                        data-search-target="ribbon-measure-advanced"
                        onClick={(e) => {
                          setMeasureAdvPos(computeFixedPos(e.currentTarget, 340));
                          setMeasureAdvOpen((v) => !v);
                        }}
                        title="Open Measure Advanced Settings Submenu"
                        className={`flex items-center gap-1 px-2 h-[22px] rounded border text-[10px] font-semibold transition-colors whitespace-nowrap ${
                          measureAdvOpen
                            ? 'bg-blue-600 border-blue-600 text-white'
                            : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <SlidersHorizontal className="w-3 h-3" />
                        <span>Advanced...</span>
                      </button>
                    </div>
                  </div>
                </RibbonGroup>
              </>
            )}

            {/* 6B. CHECKBOX & RADIO MARK APPEARANCE (when checkbox or radio selected/active) */}
            {isFormCheckboxOrRadio && (() => {
              const selectedMarkFields = selectedAnnotations.filter(
                (a) => a.type === 'form-checkbox' || a.type === 'form-radio'
              );
              const defaultMarkTool: 'form-checkbox' | 'form-radio' | null =
                formatTool === 'form-checkbox' || formatTool === 'form-radio' ? formatTool : null;
              const markStyleLabels: Record<FormCheckMarkStyle, string> = {
                check: 'Check',
                cross: 'Cross',
                circle: 'Circle',
                square: 'Square',
                diamond: 'Diamond',
                star: 'Star',
              };
              const markStyleSummary = summarizeValues(
                selectedMarkFields,
                (a) =>
                  (a.formField?.markStyle ||
                    (a.type === 'form-radio' ? 'circle' : 'check')) as FormCheckMarkStyle,
                { formatLabel: (m) => markStyleLabels[m] || m }
              );
              const markValue: FormCheckMarkStyle =
                selectedMarkFields.length > 0 && markStyleSummary.value
                  ? markStyleSummary.value
                  : selectedMarkFields.length > 0
                  ? selectedMarkFields[0].formField?.markStyle ||
                    (selectedMarkFields[0].type === 'form-radio' ? 'circle' : 'check')
                  : (defaultMarkTool
                      ? toolFormFieldDefaults[defaultMarkTool]?.markStyle
                      : undefined) || (defaultMarkTool === 'form-radio' ? 'circle' : 'check');
              const markDisabled =
                formatDisabled || (selectedMarkFields.length === 0 && !defaultMarkTool);
              return (
                <RibbonGroup label="Mark Style" isLast={!isFormMode && !showFixFormInFormatTab}>
                  <div
                    data-search-target="ribbon-form-mark-style"
                    className={`flex flex-col justify-center gap-1 ${
                      formatDisabled ? 'opacity-40 pointer-events-none' : ''
                    }`}
                  >
                    <div className="flex items-center gap-1">
                      <span className="text-[10px] font-medium text-slate-500 w-9 shrink-0">
                        Symbol
                      </span>
                      <select
                        aria-label="Mark Style"
                        disabled={markDisabled}
                        title={
                          markStyleSummary.isMixed
                            ? `Mixed mark styles: ${markStyleSummary.tooltipList}`
                            : 'Mark Style'
                        }
                        value={markStyleSummary.isMixed ? '__mixed__' : markValue}
                        onChange={(e) => {
                          if (e.target.value === '__mixed__') return;
                          const nextMark = e.target.value as FormCheckMarkStyle;
                          if (selectedMarkFields.length > 0) {
                            if (!onUpdateFormFieldAnnotation) return;
                            selectedMarkFields.forEach((target) => {
                              onUpdateFormFieldAnnotation(target.id, {
                                formField: {
                                  ...(target.formField || {}),
                                  markStyle: nextMark,
                                },
                              });
                            });
                          } else if (defaultMarkTool) {
                            onUpdateToolFormFieldDefault?.(defaultMarkTool, {
                              markStyle: nextMark,
                            });
                          }
                        }}
                        className={`px-1.5 h-[22px] text-[11px] bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500 ${
                          markStyleSummary.isMixed ? 'text-slate-500 italic' : 'text-slate-800'
                        }`}
                      >
                        {markStyleSummary.isMixed && (
                          <option value="__mixed__" disabled>
                            Mixed
                          </option>
                        )}
                        <option value="check">Check (✓)</option>
                        <option value="cross">Cross (✕)</option>
                        <option value="circle">Circle (●)</option>
                        <option value="square">Square (■)</option>
                        <option value="diamond">Diamond (◆)</option>
                        <option value="star">Star (★)</option>
                      </select>
                    </div>
                  </div>
                </RibbonGroup>
              );
            })()}

            {/* 6C. RADIO GROUP CONTROLS (moved from Create Form tab into Radio Tool Format) */}
            {isFormMode &&
              (formatTool === 'form-radio' ||
                selectedAnnotations.some((a) => a.type === 'form-radio')) && (
                <RibbonGroup label="Radio Group" isLast={false}>
                  <button
                    type="button"
                    data-search-target="ribbon-form-radio-group"
                    disabled={isBusy}
                    title={`Active Radio Group: "${activeRadioGroupName}". Click to start a new Radio Group for the next question.`}
                    onClick={() => onStartNewRadioGroup?.()}
                    className="flex flex-col items-center justify-center gap-0.5 px-2.5 h-[54px] rounded border border-slate-200 bg-slate-50/80 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 text-slate-700 transition-colors cursor-pointer shrink-0"
                  >
                    <span className="flex items-center gap-0.5 text-[10.5px] font-semibold leading-none whitespace-nowrap">
                      <Plus className="w-3 h-3 text-blue-600" />
                      <span>New Radio Group</span>
                    </span>
                    <span className="text-[9.5px] font-mono text-slate-500 leading-none truncate max-w-[104px]">
                      {activeRadioGroupName}
                    </span>
                  </button>
                </RibbonGroup>
              )}

            {/* 7. UNGATED FORM FIELD PROPERTIES & COMPACT POPOVERS (All 6 Form Tools in Form Mode) */}
            {isFormMode &&
              !activeFillFormField &&
              (() => {
                const selectedFormFields = selectedAnnotations.filter((a) =>
                  isFormFieldType(a.type)
                );
                const allSelectedAreFormFields =
                  selectedAnnotations.length > 0 &&
                  selectedFormFields.length === selectedAnnotations.length;
                const singleSelectedFormField =
                  allSelectedAreFormFields && selectedFormFields.length === 1
                    ? selectedFormFields[0]
                    : null;
                const selectedUniformFormType: FormFieldToolId | null =
                  allSelectedAreFormFields &&
                  selectedFormFields.every((a) => a.type === selectedFormFields[0].type)
                    ? (selectedFormFields[0].type as FormFieldToolId)
                    : null;
                const activeFormTool: FormFieldToolId | null = allSelectedAreFormFields
                  ? selectedUniformFormType
                  : formatTool && isFormFieldType(formatTool)
                  ? (formatTool as FormFieldToolId)
                  : null;

                if (!allSelectedAreFormFields && !activeFormTool) return null;

                const isSingleFormField = Boolean(singleSelectedFormField);
                const isEditingDefaults = !allSelectedAreFormFields && Boolean(activeFormTool);
                const ff: FormFieldConfig = allSelectedAreFormFields
                  ? selectedFormFields[0].formField || {}
                  : activeFormTool
                  ? toolFormFieldDefaults[activeFormTool] || {}
                  : {};

                const trimmedName = (singleSelectedFormField?.fieldName || '').trim();
                const linkedCount =
                  singleSelectedFormField && trimmedName
                    ? allAnnotations.filter(
                        (a) =>
                          a.type === singleSelectedFormField.type &&
                          (a.fieldName || '').trim() === trimmedName
                      ).length
                    : 0;
                const isAutoSyncMapping = ff.mappingNameAutoSync !== false;
                const choiceOptions: FormChoiceOption[] = ff.options || [];

                const applyRepeatableFormPatch = (
                  formPatchOrBuilder:
                    | Partial<FormFieldConfig>
                    | ((targetFf: FormFieldConfig, target?: PdfAnnotation) => Partial<FormFieldConfig>),
                  annotPatch?: Partial<PdfAnnotation>
                ) => {
                  if (allSelectedAreFormFields) {
                    if (!onUpdateFormFieldAnnotation) return;
                    for (const target of selectedFormFields) {
                      const currentFf = target.formField || {};
                      const resolvedPatch =
                        typeof formPatchOrBuilder === 'function'
                          ? formPatchOrBuilder(currentFf, target)
                          : formPatchOrBuilder;
                      const nextFf: FormFieldConfig = {
                        ...currentFf,
                        ...resolvedPatch,
                      };
                      const nextAnnotPatch: Partial<PdfAnnotation> = {
                        ...(annotPatch || {}),
                        formField: nextFf,
                      };
                      if (
                        typeof resolvedPatch.maxLength === 'number' &&
                        resolvedPatch.maxLength > 0 &&
                        target.type === 'form-textfield' &&
                        nextAnnotPatch.text === undefined &&
                        (target.text || '').length > resolvedPatch.maxLength
                      ) {
                        nextAnnotPatch.text = (target.text || '').slice(0, resolvedPatch.maxLength);
                      }
                      onUpdateFormFieldAnnotation(target.id, nextAnnotPatch);
                    }
                  } else if (activeFormTool) {
                    const resolvedPatch =
                      typeof formPatchOrBuilder === 'function'
                        ? formPatchOrBuilder(ff)
                        : formPatchOrBuilder;
                    onUpdateToolFormFieldDefault?.(activeFormTool, resolvedPatch);
                  }
                };

                const flagTargetTypes = allSelectedAreFormFields
                  ? selectedFormFields.map((a) => a.type)
                  : activeFormTool
                  ? [activeFormTool]
                  : [];
                const allEditableDropdowns = allSelectedAreFormFields
                  ? selectedFormFields.every(
                      (a) => a.type === 'form-dropdown' && Boolean(a.formField?.allowCustomText)
                    )
                  : activeFormTool === 'form-dropdown' && Boolean(ff.allowCustomText);
                const flagGroups = getCategorizedFlagsForTypes(flagTargetTypes, {
                  isEditableDropdown: allEditableDropdowns,
                });
                const activeFlagLabels: string[] = [];
                const mixedFlagLabels: string[] = [];
                let activeFlagCount = 0;
                let mixedFlagCount = 0;
                if (allSelectedAreFormFields) {
                  if (isSingleFormField && singleSelectedFormField) {
                    activeFlagCount = countActiveFormFieldFlags(
                      singleSelectedFormField.type,
                      singleSelectedFormField.formField
                    );
                  } else {
                    for (const group of flagGroups) {
                      for (const def of group.flags) {
                        const evalTargets =
                          def.key === 'comb'
                            ? selectedFormFields.filter(
                                (a) =>
                                  a.type === 'form-textfield' &&
                                  typeof a.formField?.maxLength === 'number' &&
                                  a.formField.maxLength > 0
                              )
                            : selectedFormFields;
                        if (evalTargets.length === 0) continue;
                        const cnt = evalTargets.filter((a) =>
                          getFormFieldFlagChecked(def.key, a.formField)
                        ).length;
                        if (cnt === evalTargets.length) {
                          activeFlagCount += 1;
                          activeFlagLabels.push(def.label);
                        } else if (cnt > 0) {
                          mixedFlagCount += 1;
                          mixedFlagLabels.push(`${def.label} (${cnt}/${evalTargets.length})`);
                        }
                      }
                    }
                  }
                } else if (activeFormTool) {
                  activeFlagCount = countActiveFormFieldFlags(activeFormTool, ff);
                }

                const handleToggleCatalogFlag = (
                  key: Parameters<typeof buildFormFieldFlagPatch>[0],
                  checked: boolean
                ) => {
                  const patch = buildFormFieldFlagPatch(key, checked);
                  if (allSelectedAreFormFields) {
                    if (!onUpdateFormFieldAnnotation) return;
                    for (const target of selectedFormFields) {
                      const currentFf = target.formField || {};
                      if (key === 'comb') {
                        if (target.type !== 'form-textfield') continue;
                        const targetHasMaxLen =
                          typeof currentFf.maxLength === 'number' && currentFf.maxLength > 0;
                        if (checked && !targetHasMaxLen) continue;
                        onUpdateFormFieldAnnotation(target.id, {
                          formField: { ...currentFf, comb: checked },
                        });
                        continue;
                      }
                      const nextFf: FormFieldConfig = {
                        ...currentFf,
                        ...patch,
                      };
                      if (
                        key === 'multiSelect' &&
                        !checked &&
                        target.type === 'form-listbox' &&
                        Array.isArray(currentFf.selectedValues) &&
                        currentFf.selectedValues.length > 1
                      ) {
                        nextFf.selectedValues = [currentFf.selectedValues[0]];
                      }
                      onUpdateFormFieldAnnotation(target.id, { formField: nextFf });
                    }
                  } else if (activeFormTool) {
                    onUpdateToolFormFieldDefault?.(activeFormTool, patch);
                  }
                };

                const isTextTool = activeFormTool === 'form-textfield';
                const isChoiceTool =
                  activeFormTool === 'form-dropdown' || activeFormTool === 'form-listbox';
                const isButtonTool = activeFormTool === 'form-button';
                const isSingleTextField =
                  Boolean(singleSelectedFormField) &&
                  singleSelectedFormField?.type === 'form-textfield';

                const selectedTextFormFields = allSelectedAreFormFields
                  ? selectedFormFields.filter((a) => a.type === 'form-textfield')
                  : [];
                const formatBadgeSummary = summarizeValues(
                  selectedTextFormFields,
                  (a) => getFormatBadgeLabel(a.formField?.formatRule) || 'None'
                );
                const isFormatBadgeMixed = isTextTool && formatBadgeSummary.isMixed;
                const formatBadge = isTextTool
                  ? isFormatBadgeMixed
                    ? 'Mixed'
                    : getFormatBadgeLabel(ff.formatRule)
                  : null;
                const calcBadge = isSingleTextField
                  ? getCalcBadgeLabel(singleSelectedFormField?.formField?.calculationRule)
                  : null;

                const maxLengthSummary = summarizeValues(
                  selectedTextFormFields,
                  (a) =>
                    typeof a.formField?.maxLength === 'number' && a.formField.maxLength > 0
                      ? a.formField.maxLength
                      : undefined,
                  {
                    normalizeKey: (v) => (v === undefined ? '__none__' : String(v)),
                    formatLabel: (v) => (v === undefined ? 'None' : String(v)),
                  }
                );
                const multilineToggle = summarizeToggle(selectedTextFormFields, (a) =>
                  Boolean(a.formField?.multiline)
                );
                const scrollToggle = summarizeToggle(
                  selectedTextFormFields,
                  (a) => a.formField?.scrollLongText !== false
                );
                const eligibleCombTextFields = selectedTextFormFields.filter(
                  (a) => typeof a.formField?.maxLength === 'number' && a.formField.maxLength > 0
                );
                const combToggle = summarizeToggle(eligibleCombTextFields, (a) =>
                  Boolean(a.formField?.comb)
                );
                const passwordToggle = summarizeToggle(selectedTextFormFields, (a) =>
                  Boolean(a.formField?.password)
                );
                const richTextToggle = summarizeToggle(selectedTextFormFields, (a) =>
                  Boolean(a.formField?.richText)
                );
                const spellCheckToggle = summarizeToggle(
                  selectedTextFormFields,
                  (a) => !a.formField?.doNotSpellCheck
                );

                const hasMaxLength = typeof ff.maxLength === 'number' && ff.maxLength > 0;
                const anyTextFieldHasMaxLength =
                  selectedTextFormFields.length > 0
                    ? selectedTextFormFields.some(
                        (a) =>
                          typeof a.formField?.maxLength === 'number' && a.formField.maxLength > 0
                      )
                    : hasMaxLength;
                const textBehaviorCount = isTextTool
                  ? selectedTextFormFields.length > 1
                    ? [
                        anyTextFieldHasMaxLength,
                        multilineToggle.someOn,
                        scrollToggle.onCount < scrollToggle.totalCount,
                        combToggle.someOn,
                        passwordToggle.someOn,
                        richTextToggle.someOn,
                        spellCheckToggle.onCount < spellCheckToggle.totalCount,
                      ].filter(Boolean).length
                    : [
                        hasMaxLength,
                        Boolean(ff.multiline),
                        ff.scrollLongText === false,
                        Boolean(ff.comb) && hasMaxLength,
                        Boolean(ff.password),
                        Boolean(ff.richText),
                        Boolean(ff.doNotSpellCheck),
                      ].filter(Boolean).length
                  : 0;
                const hasActiveTextOptions =
                  Boolean(formatBadge) || isFormatBadgeMixed || textBehaviorCount > 0;

                const selectedChoiceFields = allSelectedAreFormFields
                  ? selectedFormFields.filter(
                      (a) => a.type === 'form-dropdown' || a.type === 'form-listbox'
                    )
                  : [];
                const choiceOptionsSummary = summarizeValues(selectedChoiceFields, (a) =>
                  JSON.stringify(a.formField?.options || [])
                );
                const isChoiceOptionsMixed = choiceOptionsSummary.isMixed;
                const sortOptionsToggle = summarizeToggle(selectedChoiceFields, (a) =>
                  Boolean(a.formField?.sortOptions)
                );
                const allowCustomTextToggle = summarizeToggle(selectedChoiceFields, (a) =>
                  Boolean(a.formField?.allowCustomText)
                );
                const autoWidthToggle = summarizeToggle(
                  selectedChoiceFields,
                  (a) => a.formField?.autoWidth !== false
                );
                const multiSelectToggle = summarizeToggle(selectedChoiceFields, (a) =>
                  Boolean(a.formField?.multiSelect)
                );
                const commitSelToggle = summarizeToggle(selectedChoiceFields, (a) =>
                  Boolean(a.formField?.commitOnSelChange)
                );

                const selectedButtonFields = allSelectedAreFormFields
                  ? selectedFormFields.filter((a) => a.type === 'form-button')
                  : [];
                const btnActionLabels: Record<FormButtonActionType, string> = {
                  none: 'None',
                  reset: 'Reset Form',
                  print: 'Print',
                  uri: 'Open URL',
                  goto: 'Go to Page',
                };
                const btnCaptionSummary = summarizeValues(
                  selectedButtonFields,
                  (a) => a.formField?.buttonCaption ?? '',
                  { formatLabel: (v) => (v.trim() ? v : '(empty)') }
                );
                const btnActionSummary = summarizeValues(
                  selectedButtonFields,
                  (a) => (a.formField?.buttonActionType ?? 'none') as FormButtonActionType,
                  { formatLabel: (v) => btnActionLabels[v] || v }
                );
                const btnUrlSummary = summarizeValues(
                  selectedButtonFields,
                  (a) => a.formField?.buttonActionUrl ?? '',
                  { formatLabel: (v) => (v.trim() ? v : '(empty)') }
                );
                const btnPageSummary = summarizeValues(
                  selectedButtonFields,
                  (a) => a.formField?.buttonActionPage ?? 1,
                  { formatLabel: (v) => `Page ${v}`, sort: (a, b) => a - b }
                );

                const btnActionType: FormButtonActionType =
                  selectedButtonFields.length > 0 && btnActionSummary.value
                    ? btnActionSummary.value
                    : ff.buttonActionType ?? 'none';
                const btnActionShortLabel = btnActionSummary.isMixed
                  ? 'Mixed'
                  : btnActionType === 'reset'
                  ? 'Reset'
                  : btnActionType === 'print'
                  ? 'Print'
                  : btnActionType === 'uri'
                  ? 'URL'
                  : btnActionType === 'goto'
                  ? btnPageSummary.isMixed
                    ? 'Pg Mixed'
                    : `Pg ${btnPageSummary.value ?? ff.buttonActionPage ?? 1}`
                  : null;
                const btnHasConfig =
                  btnActionSummary.isMixed ||
                  btnCaptionSummary.isMixed ||
                  Boolean((ff.buttonCaption || '').trim()) ||
                  btnActionType !== 'none';

                const identityDisabled = !singleSelectedFormField;
                const isMultiFormSelection = selectedFormFields.length > 1;
                const identityDisabledTitle = isMultiFormSelection
                  ? 'Select a single field to edit its name or tooltip'
                  : 'Select a field to edit its name or tooltip';
                const optionsGroupLabel = isTextTool
                  ? 'Text Field'
                  : activeFormTool === 'form-dropdown'
                  ? 'Dropdown'
                  : activeFormTool === 'form-listbox'
                  ? 'List Box'
                  : isButtonTool
                  ? 'Button'
                  : 'Field Options';

                return (
                  <>
                    {/* 7A. FIELD IDENTITY (/T, /TU) — always visible; muted when unselected */}
                    <RibbonGroup label="Field Identity">
                      <div
                        className={`flex flex-col justify-center gap-1 ${
                          identityDisabled ? 'opacity-50' : ''
                        }`}
                        title={identityDisabled ? identityDisabledTitle : undefined}
                      >
                        <div className="flex items-center gap-1.5">
                          <label
                            className="flex items-center gap-1 text-[10px] font-medium text-slate-600"
                            title={
                              identityDisabled
                                ? identityDisabledTitle
                                : 'PDF Field Name (/T) — Matching Field Names link fields together (shared value for text/dropdown/listbox/checkbox, or shared mutually-exclusive group for radio buttons)'
                            }
                          >
                            <span className="shrink-0">Name</span>
                            <input
                              type="text"
                              disabled={identityDisabled}
                              value={singleSelectedFormField?.fieldName || ''}
                              onChange={(e) => {
                                if (!singleSelectedFormField) return;
                                const nextName = e.target.value;
                                if (onUpdateFormFieldAnnotation) {
                                  onUpdateFormFieldAnnotation(singleSelectedFormField.id, {
                                    fieldName: nextName,
                                    formField: {
                                      ...(singleSelectedFormField.formField || {}),
                                      ...(isAutoSyncMapping
                                        ? { mappingName: toExcelSafeMappingName(nextName) }
                                        : {}),
                                    },
                                  });
                                } else {
                                  onUpdateFieldName(nextName);
                                }
                              }}
                              placeholder={
                                isMultiFormSelection
                                  ? 'Multiple selected'
                                  : identityDisabled
                                  ? 'Select field...'
                                  : 'Field_Name'
                              }
                              className="w-28 h-[22px] px-1.5 text-[11px] font-mono bg-white border border-slate-300 rounded text-slate-800 focus:outline-none focus:border-blue-500 disabled:bg-slate-50 disabled:text-slate-400 disabled:cursor-not-allowed"
                            />
                          </label>
                          {singleSelectedFormField && linkedCount > 1 && (
                            <span
                              title={
                                singleSelectedFormField.type === 'form-radio'
                                  ? `${linkedCount} radio buttons share group "${trimmedName}" (mutually exclusive)`
                                  : `${linkedCount} fields share Field Name "${trimmedName}" (values mirror automatically)`
                              }
                              className="inline-flex items-center gap-0.5 px-1.5 h-[18px] rounded-full bg-indigo-100 text-indigo-800 border border-indigo-300 text-[9.5px] font-semibold whitespace-nowrap shrink-0"
                            >
                              <Link className="w-2.5 h-2.5 shrink-0" />
                              <span>
                                {singleSelectedFormField.type === 'form-radio'
                                  ? `Group ×${linkedCount}`
                                  : `Linked ×${linkedCount}`}
                              </span>
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5">
                          <label
                            className="flex items-center gap-1 text-[10px] font-medium text-slate-600 w-full"
                            title={
                              identityDisabled
                                ? identityDisabledTitle
                                : 'Tooltip / User Description (/TU) — Hover help & screen reader description. Does NOT link fields together.'
                            }
                          >
                            <span className="shrink-0">Tooltip</span>
                            <input
                              type="text"
                              disabled={identityDisabled}
                              value={singleSelectedFormField?.formField?.tooltip ?? ''}
                              onChange={(e) => {
                                if (!singleSelectedFormField || !onUpdateFormFieldAnnotation)
                                  return;
                                onUpdateFormFieldAnnotation(singleSelectedFormField.id, {
                                  formField: {
                                    ...(singleSelectedFormField.formField || {}),
                                    tooltip: e.target.value,
                                  },
                                });
                              }}
                              placeholder={
                                isMultiFormSelection
                                  ? 'Multiple selected'
                                  : identityDisabled
                                  ? 'Select a field to edit tooltip...'
                                  : 'Hover help / screen reader description (/TU)...'
                              }
                              className="flex-1 min-w-[152px] h-[22px] px-1.5 text-[11px] bg-white border border-slate-300 rounded text-slate-800 focus:outline-none focus:border-blue-500 disabled:bg-slate-50 disabled:text-slate-400 disabled:cursor-not-allowed"
                            />
                          </label>
                        </div>
                      </div>
                    </RibbonGroup>

                    {/* 7B. COMPACT POPOVERS: Text Options / Calc / Items / Button / Flags / Properties */}
                    <RibbonGroup label={optionsGroupLabel} isLast>
                      <div className="flex items-center gap-1.5">
                        {/* TEXT FIELD: Text Options ▾ (Format + Text Behavior) & Calc ▾ */}
                        {isTextTool && (
                          <>
                            <div ref={formFormatRef} className="relative">
                              <button
                                type="button"
                                data-search-target="ribbon-form-text-options"
                                onClick={(e) => {
                                  setFormFlagsOpen(false);
                                  setFormCalcOpen(false);
                                  setFormChoicesOpen(false);
                                  setFormButtonOpen(false);
                                  setFormFormatPos(computeFixedPos(e.currentTarget, 348));
                                  setFormFormatOpen((v) => !v);
                                }}
                                title={
                                  isFormatBadgeMixed
                                    ? `Mixed formats: ${formatBadgeSummary.tooltipList}`
                                    : isEditingDefaults
                                    ? 'Configure default display format, range validation & text behavior for new text fields'
                                    : 'Configure display format, range validation & text behavior (/AA /F, /K, /V, /MaxLen, /Ff)'
                                }
                                className={`relative overflow-hidden h-[54px] rounded border text-[10px] font-semibold leading-tight transition-colors shrink-0 ${
                                  formFormatOpen
                                    ? 'bg-blue-600 border-blue-600 text-white'
                                    : isFormatBadgeMixed
                                    ? 'ribbon-mixed-toggle'
                                    : hasActiveTextOptions
                                    ? 'bg-blue-50/80 border-blue-300 text-blue-800 hover:bg-blue-100'
                                    : 'border-slate-200 bg-slate-50 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 text-slate-700'
                                }`}
                              >
                                <MixedDiagonalToggleContent
                                  mixed={Boolean(!formFormatOpen && isFormatBadgeMixed)}
                                  className="flex flex-col items-center justify-center gap-1 px-2.5"
                                >
                                  <div className="flex items-center gap-1">
                                    <TextCursorInput className="w-3.5 h-3.5 shrink-0" />
                                    {hasActiveTextOptions && (
                                      <span
                                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                          formFormatOpen ? 'bg-white' : 'bg-blue-600'
                                        }`}
                                      />
                                    )}
                                  </div>
                                  <span className="flex items-center gap-0.5 max-w-[116px]">
                                    <span
                                      className={`truncate ${
                                        isFormatBadgeMixed && !formFormatOpen ? 'italic' : ''
                                      }`}
                                    >
                                      {formatBadge
                                        ? `Text · ${formatBadge}`
                                        : textBehaviorCount > 0
                                        ? `Text Options (${textBehaviorCount})`
                                        : 'Text Options'}
                                    </span>
                                    <ChevronDown className="w-2.5 h-2.5 shrink-0" />
                                  </span>
                                </MixedDiagonalToggleContent>
                              </button>

                              <OverlayPortal id="ribbon-form-format-popover" open={formFormatOpen}>
                                {({ zIndex, bringToFront }) => (
                                  <div
                                    ref={formFormatMenuRef}
                                    data-ribbon-popover="true"
                                    onMouseDownCapture={handleToolbarMouseDownCapture}
                                    onPointerDownCapture={bringToFront}
                                    style={{
                                      top: formFormatPos.top,
                                      left: formFormatPos.left,
                                      zIndex,
                                    }}
                                    className="fixed w-[348px] bg-white border border-slate-200 rounded-md shadow-2xl overflow-hidden text-xs text-slate-800"
                                  >
                                    <div className="flex items-center justify-between px-3 py-2 border-b border-slate-100 bg-slate-50/80">
                                      <span className="text-[11px] font-semibold text-slate-800">
                                        Text Options
                                      </span>
                                      <span className="text-[10px] text-slate-500">
                                        {isEditingDefaults
                                          ? 'New Text Field Defaults'
                                          : selectedFormFields.length > 1
                                          ? `${selectedFormFields.length} Selected`
                                          : 'Format & Behavior'}
                                      </span>
                                    </div>
                                    <div className="max-h-[460px] overflow-y-auto p-3 space-y-3">
                                      {/* Section 1: Format & Validation */}
                                      <FormFormatCalcControls
                                        fieldName={singleSelectedFormField?.fieldName}
                                        formField={ff}
                                        selectedFormFields={
                                          allSelectedAreFormFields
                                            ? selectedTextFormFields
                                            : undefined
                                        }
                                        allAnnotations={allAnnotations}
                                        calculationOrder={calculationOrder}
                                        onChangeCalculationOrder={onChangeCalculationOrder}
                                        onChangeFormField={(patch) =>
                                          applyRepeatableFormPatch(patch)
                                        }
                                        onPatchFormFieldEach={(buildPatch) =>
                                          applyRepeatableFormPatch((targetFf) =>
                                            buildPatch(targetFf)
                                          )
                                        }
                                        section="format"
                                        compact
                                      />

                                      {/* Section 2: Text Behavior */}
                                      <div className="pt-2.5 border-t border-slate-100 space-y-2">
                                        <div className="flex items-center justify-between">
                                          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                                            Text Behavior
                                          </span>
                                          <label
                                            className="flex items-center gap-1.5 text-[10.5px] font-medium text-slate-600"
                                            title={
                                              maxLengthSummary.isMixed
                                                ? `Mixed max lengths: ${maxLengthSummary.tooltipList}`
                                                : 'Maximum character length (/MaxLen)'
                                            }
                                          >
                                            <span>Max Length</span>
                                            <input
                                              type="text"
                                              inputMode="numeric"
                                              aria-label="Max Length"
                                              value={
                                                formMaxLenFocused
                                                  ? formMaxLenDraft
                                                  : maxLengthSummary.isMixed
                                                  ? ''
                                                  : selectedTextFormFields.length > 0
                                                  ? maxLengthSummary.value !== undefined
                                                    ? String(maxLengthSummary.value)
                                                    : ''
                                                  : ff.maxLength ?? ''
                                              }
                                              onFocus={() => {
                                                formMaxLenDirtyRef.current = false;
                                                const initVal = maxLengthSummary.isMixed
                                                  ? ''
                                                  : selectedTextFormFields.length > 0
                                                  ? maxLengthSummary.value !== undefined
                                                    ? String(maxLengthSummary.value)
                                                    : ''
                                                  : ff.maxLength !== undefined
                                                  ? String(ff.maxLength)
                                                  : '';
                                                setFormMaxLenDraft(initVal);
                                                setFormMaxLenFocused(true);
                                              }}
                                              onChange={(e) => {
                                                formMaxLenDirtyRef.current = true;
                                                setFormMaxLenDraft(e.target.value);
                                              }}
                                              onBlur={() => {
                                                setFormMaxLenFocused(false);
                                                if (!formMaxLenDirtyRef.current) return;
                                                const raw = formMaxLenDraft.trim();
                                                if (raw === '') {
                                                  if (!maxLengthSummary.isMixed) {
                                                    applyRepeatableFormPatch({
                                                      maxLength: undefined,
                                                      comb: false,
                                                    });
                                                  }
                                                  return;
                                                }
                                                const parsed = parseInt(raw, 10);
                                                if (Number.isFinite(parsed) && parsed > 0) {
                                                  applyRepeatableFormPatch({
                                                    maxLength: Math.min(9999, parsed),
                                                  });
                                                } else if (parsed === 0) {
                                                  applyRepeatableFormPatch({
                                                    maxLength: undefined,
                                                    comb: false,
                                                  });
                                                }
                                              }}
                                              onKeyDown={(e) => {
                                                if (e.key === 'Enter') {
                                                  e.preventDefault();
                                                  (e.currentTarget as HTMLInputElement).blur();
                                                } else if (e.key === 'Escape') {
                                                  e.preventDefault();
                                                  formMaxLenDirtyRef.current = false;
                                                  (e.currentTarget as HTMLInputElement).blur();
                                                }
                                              }}
                                              placeholder={maxLengthSummary.isMixed ? '—' : '∞'}
                                              className="w-16 h-[22px] px-1.5 text-[11px] font-mono bg-white border border-slate-300 rounded text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-blue-500"
                                            />
                                          </label>
                                        </div>

                                        <div className="grid grid-cols-2 gap-x-2 gap-y-1.5">
                                          <label
                                            title={
                                              multilineToggle.isMixed
                                                ? `Multiline (Mixed — ${multilineToggle.onCount} of ${multilineToggle.totalCount} fields)`
                                                : 'Allow multiple lines of text'
                                            }
                                            className="flex items-center gap-1.5 text-[11px] text-slate-700 cursor-pointer hover:text-slate-950"
                                          >
                                            <input
                                              type="checkbox"
                                              ref={(el) => {
                                                if (el) el.indeterminate = multilineToggle.isMixed;
                                              }}
                                              checked={
                                                selectedTextFormFields.length > 0
                                                  ? multilineToggle.allOn
                                                  : Boolean(ff.multiline)
                                              }
                                              onChange={() => {
                                                const cur =
                                                  selectedTextFormFields.length > 0
                                                    ? multilineToggle.allOn
                                                    : Boolean(ff.multiline);
                                                applyRepeatableFormPatch({ multiline: !cur });
                                              }}
                                              className="w-3.5 h-3.5 accent-blue-600 rounded shrink-0"
                                            />
                                            <span>Multiline</span>
                                          </label>

                                          <label
                                            title={
                                              scrollToggle.isMixed
                                                ? `Scroll long text (Mixed — ${scrollToggle.onCount} of ${scrollToggle.totalCount} fields)`
                                                : 'Allow scrolling when text exceeds field width'
                                            }
                                            className="flex items-center gap-1.5 text-[11px] text-slate-700 cursor-pointer hover:text-slate-950"
                                          >
                                            <input
                                              type="checkbox"
                                              ref={(el) => {
                                                if (el) el.indeterminate = scrollToggle.isMixed;
                                              }}
                                              checked={
                                                selectedTextFormFields.length > 0
                                                  ? scrollToggle.allOn
                                                  : ff.scrollLongText !== false
                                              }
                                              onChange={() => {
                                                const cur =
                                                  selectedTextFormFields.length > 0
                                                    ? scrollToggle.allOn
                                                    : ff.scrollLongText !== false;
                                                applyRepeatableFormPatch({ scrollLongText: !cur });
                                              }}
                                              className="w-3.5 h-3.5 accent-blue-600 rounded shrink-0"
                                            />
                                            <span>Scroll long text</span>
                                          </label>

                                          <label
                                            title={
                                              !anyTextFieldHasMaxLength
                                                ? 'Set a Max Length on at least one selected field to enable Comb of characters'
                                                : combToggle.isMixed
                                                ? `Comb of characters (Mixed — ${combToggle.onCount} of ${combToggle.totalCount} fields)`
                                                : 'Divide field into equally spaced character boxes (/Ff Comb)'
                                            }
                                            className={`flex items-center gap-1.5 text-[11px] ${
                                              anyTextFieldHasMaxLength
                                                ? 'text-slate-700 cursor-pointer hover:text-slate-950'
                                                : 'text-slate-400 opacity-60 cursor-not-allowed'
                                            }`}
                                          >
                                            <input
                                              type="checkbox"
                                              disabled={!anyTextFieldHasMaxLength}
                                              ref={(el) => {
                                                if (el) el.indeterminate = combToggle.isMixed;
                                              }}
                                              checked={
                                                selectedTextFormFields.length > 0
                                                  ? eligibleCombTextFields.length > 0 &&
                                                    combToggle.allOn
                                                  : Boolean(ff.comb) && hasMaxLength
                                              }
                                              onChange={() => {
                                                const cur =
                                                  selectedTextFormFields.length > 0
                                                    ? eligibleCombTextFields.length > 0 &&
                                                      combToggle.allOn
                                                    : Boolean(ff.comb) && hasMaxLength;
                                                const nextComb = !cur;
                                                applyRepeatableFormPatch((targetFf, target) => {
                                                  if (!nextComb) {
                                                    return { comb: false };
                                                  }
                                                  const targetHasMaxLen =
                                                    typeof targetFf.maxLength === 'number' &&
                                                    targetFf.maxLength > 0;
                                                  if (target && target.type !== 'form-textfield') {
                                                    return {};
                                                  }
                                                  return targetHasMaxLen ? { comb: true } : {};
                                                });
                                              }}
                                              className="w-3.5 h-3.5 accent-blue-600 rounded shrink-0"
                                            />
                                            <span>Comb of characters</span>
                                          </label>

                                          <label
                                            title={
                                              passwordToggle.isMixed
                                                ? `Password (Mixed — ${passwordToggle.onCount} of ${passwordToggle.totalCount} fields)`
                                                : 'Mask characters as password dots'
                                            }
                                            className="flex items-center gap-1.5 text-[11px] text-slate-700 cursor-pointer hover:text-slate-950"
                                          >
                                            <input
                                              type="checkbox"
                                              ref={(el) => {
                                                if (el) el.indeterminate = passwordToggle.isMixed;
                                              }}
                                              checked={
                                                selectedTextFormFields.length > 0
                                                  ? passwordToggle.allOn
                                                  : Boolean(ff.password)
                                              }
                                              onChange={() => {
                                                const cur =
                                                  selectedTextFormFields.length > 0
                                                    ? passwordToggle.allOn
                                                    : Boolean(ff.password);
                                                applyRepeatableFormPatch({ password: !cur });
                                              }}
                                              className="w-3.5 h-3.5 accent-blue-600 rounded shrink-0"
                                            />
                                            <span>Password</span>
                                          </label>

                                          <label
                                            title={
                                              richTextToggle.isMixed
                                                ? `Allow Rich Text (Mixed — ${richTextToggle.onCount} of ${richTextToggle.totalCount} fields)`
                                                : 'Allow styled rich text inside field'
                                            }
                                            className="flex items-center gap-1.5 text-[11px] text-slate-700 cursor-pointer hover:text-slate-950"
                                          >
                                            <input
                                              type="checkbox"
                                              ref={(el) => {
                                                if (el) el.indeterminate = richTextToggle.isMixed;
                                              }}
                                              checked={
                                                selectedTextFormFields.length > 0
                                                  ? richTextToggle.allOn
                                                  : Boolean(ff.richText)
                                              }
                                              onChange={() => {
                                                const cur =
                                                  selectedTextFormFields.length > 0
                                                    ? richTextToggle.allOn
                                                    : Boolean(ff.richText);
                                                applyRepeatableFormPatch({ richText: !cur });
                                              }}
                                              className="w-3.5 h-3.5 accent-blue-600 rounded shrink-0"
                                            />
                                            <span>Allow Rich Text</span>
                                          </label>

                                          <label
                                            title={
                                              spellCheckToggle.isMixed
                                                ? `Check Spelling (Mixed — ${spellCheckToggle.onCount} of ${spellCheckToggle.totalCount} fields)`
                                                : 'Enable spell-checking for typed text'
                                            }
                                            className="flex items-center gap-1.5 text-[11px] text-slate-700 cursor-pointer hover:text-slate-950"
                                          >
                                            <input
                                              type="checkbox"
                                              ref={(el) => {
                                                if (el) el.indeterminate = spellCheckToggle.isMixed;
                                              }}
                                              checked={
                                                selectedTextFormFields.length > 0
                                                  ? spellCheckToggle.allOn
                                                  : !ff.doNotSpellCheck
                                              }
                                              onChange={() => {
                                                const cur =
                                                  selectedTextFormFields.length > 0
                                                    ? spellCheckToggle.allOn
                                                    : !ff.doNotSpellCheck;
                                                applyRepeatableFormPatch({ doNotSpellCheck: cur });
                                              }}
                                              className="w-3.5 h-3.5 accent-blue-600 rounded shrink-0"
                                            />
                                            <span>Check Spelling</span>
                                          </label>
                                        </div>
                                      </div>
                                    </div>
                                  </div>
                                )}
                              </OverlayPortal>
                            </div>

                            {/* Calc ▾ Popover (per-instance: muted/disabled when unselected or multi-selected) */}
                            <div ref={formCalcRef} className="relative">
                              <button
                                type="button"
                                data-search-target="ribbon-form-auto-calc"
                                disabled={!isSingleTextField}
                                onClick={(e) => {
                                  if (!isSingleTextField) return;
                                  setFormFlagsOpen(false);
                                  setFormFormatOpen(false);
                                  setFormChoicesOpen(false);
                                  setFormButtonOpen(false);
                                  setFormCalcPos(computeFixedPos(e.currentTarget, 336));
                                  setFormCalcOpen((v) => !v);
                                }}
                                title={
                                  isSingleTextField
                                    ? 'Configure auto-calculation & calculation order (/AA /C, /CO)'
                                    : 'Select a text field to configure calculations'
                                }
                                className={`flex flex-col items-center justify-center gap-1 px-2.5 h-[54px] rounded border text-[10px] font-semibold leading-tight transition-colors shrink-0 ${
                                  !isSingleTextField
                                    ? 'border-slate-200 bg-slate-50 text-slate-400 opacity-45 cursor-not-allowed'
                                    : formCalcOpen
                                    ? 'bg-blue-600 border-blue-600 text-white'
                                    : calcBadge
                                    ? 'bg-emerald-50/80 border-emerald-300 text-emerald-800 hover:bg-emerald-100'
                                    : 'border-slate-200 bg-slate-50 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 text-slate-700'
                                }`}
                              >
                                <div className="flex items-center gap-1">
                                  <Calculator className="w-3.5 h-3.5 shrink-0" />
                                  {calcBadge && (
                                    <span
                                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                        formCalcOpen ? 'bg-white' : 'bg-emerald-600'
                                      }`}
                                    />
                                  )}
                                </div>
                                <span className="flex items-center gap-0.5 max-w-[104px]">
                                  <span className="truncate">
                                    {calcBadge ? `Calc · ${calcBadge}` : 'Calc'}
                                  </span>
                                  <ChevronDown className="w-2.5 h-2.5 shrink-0" />
                                </span>
                              </button>

                              <OverlayPortal
                                id="ribbon-form-calc-popover"
                                open={formCalcOpen && isSingleTextField}
                              >
                                {({ zIndex, bringToFront }) => (
                                  <div
                                    ref={formCalcMenuRef}
                                    data-ribbon-popover="true"
                                    onMouseDownCapture={handleToolbarMouseDownCapture}
                                    onPointerDownCapture={bringToFront}
                                    style={{
                                      top: formCalcPos.top,
                                      left: formCalcPos.left,
                                      zIndex,
                                    }}
                                    className="fixed w-[336px] bg-white border border-slate-200 rounded-md shadow-2xl overflow-hidden text-xs text-slate-800"
                                  >
                                    <div className="flex items-center justify-between px-3 py-2 border-b border-slate-100 bg-slate-50/80">
                                      <span className="text-[11px] font-semibold text-slate-800">
                                        Auto-Calculation
                                      </span>
                                      <span className="text-[10px] font-mono text-slate-500">
                                        /AA /C &amp; /CO
                                      </span>
                                    </div>
                                    <div className="max-h-[400px] overflow-y-auto p-3">
                                      {singleSelectedFormField && (
                                        <FormFormatCalcControls
                                          fieldName={singleSelectedFormField.fieldName}
                                          formField={singleSelectedFormField.formField}
                                          allAnnotations={allAnnotations}
                                          calculationOrder={calculationOrder}
                                          onChangeCalculationOrder={onChangeCalculationOrder}
                                          onChangeFormField={(patch) => {
                                            if (!onUpdateFormFieldAnnotation) return;
                                            onUpdateFormFieldAnnotation(
                                              singleSelectedFormField.id,
                                              {
                                                formField: {
                                                  ...(singleSelectedFormField.formField || {}),
                                                  ...patch,
                                                },
                                              }
                                            );
                                          }}
                                          section="calculate"
                                          compact
                                        />
                                      )}
                                    </div>
                                  </div>
                                )}
                              </OverlayPortal>
                            </div>
                          </>
                        )}

                        {/* DROPDOWN & LIST BOX: Condensed Items ▾ Popover (choices list + choice options) */}
                        {isChoiceTool && (
                          <div ref={formChoicesRef} className="relative">
                            <button
                              type="button"
                              onClick={(e) => {
                                setFormFlagsOpen(false);
                                setFormFormatOpen(false);
                                setFormCalcOpen(false);
                                setFormButtonOpen(false);
                                setFormChoicesPos(computeFixedPos(e.currentTarget, 356));
                                setFormChoicesOpen((v) => !v);
                              }}
                              title={
                                isChoiceOptionsMixed
                                  ? 'Selected fields have different option lists — click to inspect or unify items'
                                  : isEditingDefaults
                                  ? 'Configure default list items & choice options for new fields'
                                  : 'Add, edit, reorder items and configure choice options (/Opt, /Ff)'
                              }
                              className={`relative overflow-hidden h-[54px] rounded border text-[10px] font-semibold leading-tight transition-colors shrink-0 ${
                                formChoicesOpen
                                  ? 'bg-blue-600 border-blue-600 text-white'
                                  : isChoiceOptionsMixed
                                  ? 'ribbon-mixed-toggle'
                                  : choiceOptions.length > 0
                                  ? 'bg-blue-50/80 border-blue-300 text-blue-800 hover:bg-blue-100'
                                  : 'border-slate-200 bg-slate-50 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 text-slate-700'
                              }`}
                            >
                              <MixedDiagonalToggleContent
                                mixed={Boolean(!formChoicesOpen && isChoiceOptionsMixed)}
                                className="flex flex-col items-center justify-center gap-1 px-2.5"
                              >
                                <div className="flex items-center gap-1">
                                  <List className="w-3.5 h-3.5 shrink-0" />
                                  {(isChoiceOptionsMixed || choiceOptions.length > 0) && (
                                    <span
                                      className={`px-1 py-0.2 rounded text-[9px] font-bold leading-none ${
                                        formChoicesOpen
                                          ? 'bg-white/20 text-white'
                                          : isChoiceOptionsMixed
                                          ? 'bg-amber-500 text-white'
                                          : 'bg-blue-600 text-white'
                                      }`}
                                    >
                                      {isChoiceOptionsMixed ? 'Mixed' : choiceOptions.length}
                                    </span>
                                  )}
                                </div>
                                <span className="flex items-center gap-0.5">
                                  <span>Items</span>
                                  <ChevronDown className="w-2.5 h-2.5 shrink-0" />
                                </span>
                              </MixedDiagonalToggleContent>
                            </button>

                            <OverlayPortal id="ribbon-form-choices-popover" open={formChoicesOpen}>
                              {({ zIndex, bringToFront }) => {
                                const curDefaultVals: string[] = Array.isArray(
                                  ff.defaultSelectedValues
                                )
                                  ? ff.defaultSelectedValues
                                  : ff.defaultValue
                                  ? [ff.defaultValue]
                                  : [];
                                const isMultiListbox =
                                  activeFormTool === 'form-listbox' && Boolean(ff.multiSelect);
                                const addNewChoice = () => {
                                  const lbl = newChoiceLabelDraft.trim();
                                  if (!lbl) return;
                                  const exp = newChoiceExportDraft.trim();
                                  const nextOpts: FormChoiceOption[] = [
                                    ...choiceOptions,
                                    exp ? { label: lbl, exportValue: exp } : { label: lbl },
                                  ];
                                  applyRepeatableFormPatch({ options: nextOpts });
                                  setNewChoiceLabelDraft('');
                                  setNewChoiceExportDraft('');
                                };

                                return (
                                  <div
                                    ref={formChoicesMenuRef}
                                    data-ribbon-popover="true"
                                    onMouseDownCapture={handleToolbarMouseDownCapture}
                                    onPointerDownCapture={bringToFront}
                                    style={{
                                      top: formChoicesPos.top,
                                      left: formChoicesPos.left,
                                      zIndex,
                                    }}
                                    className="fixed w-[356px] bg-white border border-slate-200 rounded-md shadow-2xl p-2.5 space-y-2 text-xs text-slate-800"
                                  >
                                    <div className="flex items-center justify-between border-b border-slate-100 pb-1.5">
                                      <span className="text-[11px] font-semibold text-slate-800">
                                        {activeFormTool === 'form-dropdown'
                                          ? 'Dropdown Items (/Opt)'
                                          : 'List Box Items (/Opt)'}
                                      </span>
                                      <div className="flex items-center gap-2">
                                        {singleSelectedFormField?.type === 'form-listbox' &&
                                          (ff.selectedValues?.length || 0) > 0 && (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                applyRepeatableFormPatch(
                                                  { selectedValues: [] },
                                                  { text: '' }
                                                )
                                              }
                                              className="text-[10px] font-semibold text-red-600 hover:text-red-700"
                                            >
                                              Clear Selection
                                            </button>
                                          )}
                                        <span className="text-[10px] text-slate-400">
                                          {isEditingDefaults
                                            ? `Defaults · ${choiceOptions.length}`
                                            : isChoiceOptionsMixed
                                            ? 'Mixed lists'
                                            : `${choiceOptions.length} items`}
                                        </span>
                                      </div>
                                    </div>

                                    {isChoiceOptionsMixed && (
                                      <div className="px-2 py-1.5 rounded bg-amber-50 border border-amber-200 text-[10.5px] text-amber-900 leading-snug">
                                        Selected fields have different option lists — editing here applies to all selected fields.
                                      </div>
                                    )}

                                    {/* Add new choice row */}
                                    <div className="flex items-center gap-1">
                                      <input
                                        type="text"
                                        value={newChoiceLabelDraft}
                                        onChange={(e) => setNewChoiceLabelDraft(e.target.value)}
                                        onKeyDown={(e) => {
                                          if (e.key === 'Enter') {
                                            e.preventDefault();
                                            addNewChoice();
                                          }
                                        }}
                                        placeholder="Display Label..."
                                        className="flex-1 min-w-0 h-[24px] px-1.5 text-[11px] bg-slate-50 border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                                      />
                                      <input
                                        type="text"
                                        value={newChoiceExportDraft}
                                        onChange={(e) => setNewChoiceExportDraft(e.target.value)}
                                        onKeyDown={(e) => {
                                          if (e.key === 'Enter') {
                                            e.preventDefault();
                                            addNewChoice();
                                          }
                                        }}
                                        placeholder="Export (opt)"
                                        title="Optional PDF export value (if different from display label)"
                                        className="w-20 h-[24px] px-1.5 text-[11px] font-mono bg-slate-50 border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                                      />
                                      <button
                                        type="button"
                                        onClick={addNewChoice}
                                        className="px-2 h-[24px] rounded bg-blue-600 text-white text-[11px] font-semibold hover:bg-blue-700 shrink-0"
                                      >
                                        Add
                                      </button>
                                    </div>

                                    {/* Existing choices list */}
                                    <div className="max-h-48 overflow-y-auto space-y-1 pr-0.5">
                                      {choiceOptions.length === 0 ? (
                                        <div className="py-3 text-center text-[11px] text-slate-400">
                                          No options yet. Add an option above.
                                        </div>
                                      ) : (
                                        choiceOptions.map((opt, idx) => {
                                          const optVal = opt.label;
                                          const isDef = curDefaultVals.includes(optVal);
                                          return (
                                            <div
                                              key={idx}
                                              className="flex items-center gap-1 bg-slate-50/80 border border-slate-200 rounded p-1"
                                            >
                                              <input
                                                type="text"
                                                value={opt.label}
                                                onChange={(e) => {
                                                  const nextLabel = e.target.value;
                                                  const nextOpts = choiceOptions.map((o, i) =>
                                                    i === idx ? { ...o, label: nextLabel } : o
                                                  );
                                                  applyRepeatableFormPatch({ options: nextOpts });
                                                }}
                                                title="Display Label"
                                                className="flex-1 min-w-0 h-[22px] px-1.5 text-[11px] bg-white border border-slate-200 rounded focus:outline-none focus:border-blue-500"
                                              />
                                              <input
                                                type="text"
                                                value={opt.exportValue ?? ''}
                                                onChange={(e) => {
                                                  const val = e.target.value;
                                                  const nextOpts = choiceOptions.map((o, i) => {
                                                    if (i !== idx) return o;
                                                    const copy: FormChoiceOption = {
                                                      label: o.label,
                                                    };
                                                    if (val) copy.exportValue = val;
                                                    return copy;
                                                  });
                                                  applyRepeatableFormPatch({ options: nextOpts });
                                                }}
                                                placeholder="Export"
                                                title="Optional Export Value"
                                                className="w-16 h-[22px] px-1 text-[10.5px] font-mono bg-white border border-slate-200 rounded focus:outline-none focus:border-blue-500"
                                              />
                                              <button
                                                type="button"
                                                onClick={() => {
                                                  let nextDef: string[];
                                                  if (isMultiListbox) {
                                                    nextDef = isDef
                                                      ? curDefaultVals.filter((v) => v !== optVal)
                                                      : [...curDefaultVals, optVal];
                                                  } else {
                                                    nextDef = isDef ? [] : [optVal];
                                                  }
                                                  applyRepeatableFormPatch(
                                                    {
                                                      defaultSelectedValues: nextDef,
                                                      defaultValue: nextDef[0] || '',
                                                      ...(allSelectedAreFormFields
                                                        ? { selectedValues: nextDef }
                                                        : {}),
                                                    },
                                                    allSelectedAreFormFields
                                                      ? { text: nextDef[0] || '' }
                                                      : undefined
                                                  );
                                                }}
                                                title={
                                                  isDef
                                                    ? 'Remove as default selection (/DV)'
                                                    : isMultiListbox
                                                    ? 'Include in default multi-selection (/DV)'
                                                    : 'Set as default selection (/DV)'
                                                }
                                                className={`px-1 h-[20px] rounded text-[9.5px] font-semibold border transition-colors shrink-0 ${
                                                  isDef
                                                    ? 'bg-blue-600 border-blue-600 text-white'
                                                    : 'bg-white border-slate-200 text-slate-500 hover:text-blue-700 hover:border-blue-300'
                                                }`}
                                              >
                                                Def
                                              </button>
                                              <button
                                                type="button"
                                                disabled={idx === 0}
                                                onClick={() => {
                                                  if (idx === 0) return;
                                                  const nextOpts = [...choiceOptions];
                                                  const [moved] = nextOpts.splice(idx, 1);
                                                  nextOpts.splice(idx - 1, 0, moved);
                                                  applyRepeatableFormPatch({ options: nextOpts });
                                                }}
                                                title="Move Up"
                                                className="p-0.5 text-slate-500 hover:text-slate-900 disabled:opacity-30"
                                              >
                                                <ArrowUp className="w-3 h-3" />
                                              </button>
                                              <button
                                                type="button"
                                                disabled={idx === choiceOptions.length - 1}
                                                onClick={() => {
                                                  if (idx === choiceOptions.length - 1) return;
                                                  const nextOpts = [...choiceOptions];
                                                  const [moved] = nextOpts.splice(idx, 1);
                                                  nextOpts.splice(idx + 1, 0, moved);
                                                  applyRepeatableFormPatch({ options: nextOpts });
                                                }}
                                                title="Move Down"
                                                className="p-0.5 text-slate-500 hover:text-slate-900 disabled:opacity-30"
                                              >
                                                <ArrowDown className="w-3 h-3" />
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() => {
                                                  const removed = choiceOptions[idx];
                                                  const nextOpts = choiceOptions.filter(
                                                    (_, i) => i !== idx
                                                  );
                                                  const nextSel = (ff.selectedValues || []).filter(
                                                    (v) =>
                                                      v !== removed?.label &&
                                                      v !== removed?.exportValue
                                                  );
                                                  const nextDefSel = (
                                                    ff.defaultSelectedValues || []
                                                  ).filter(
                                                    (v) =>
                                                      v !== removed?.label &&
                                                      v !== removed?.exportValue
                                                  );
                                                  applyRepeatableFormPatch(
                                                    {
                                                      options: nextOpts,
                                                      ...(allSelectedAreFormFields
                                                        ? { selectedValues: nextSel }
                                                        : {}),
                                                      defaultSelectedValues: nextDefSel,
                                                      defaultValue: nextDefSel[0] || '',
                                                    },
                                                    singleSelectedFormField
                                                      ? {
                                                          text:
                                                            singleSelectedFormField.text ===
                                                            removed?.label
                                                              ? nextSel[0] || ''
                                                              : singleSelectedFormField.text,
                                                        }
                                                      : undefined
                                                  );
                                                }}
                                                title="Delete Option"
                                                className="p-0.5 text-red-500 hover:text-red-700"
                                              >
                                                <Trash2 className="w-3 h-3" />
                                              </button>
                                            </div>
                                          );
                                        })
                                      )}
                                    </div>

                                    {singleSelectedFormField?.type === 'form-dropdown' &&
                                      Boolean(ff.allowCustomText) && (
                                        <div className="pt-1.5 border-t border-slate-100 flex items-center gap-1.5">
                                          <span className="text-[10px] font-medium text-slate-500 shrink-0">
                                            Current Val
                                          </span>
                                          <input
                                            type="text"
                                            value={singleSelectedFormField.text || ''}
                                            onChange={(e) =>
                                              applyRepeatableFormPatch(
                                                {
                                                  selectedValues: e.target.value
                                                    ? [e.target.value]
                                                    : [],
                                                },
                                                { text: e.target.value }
                                              )
                                            }
                                            placeholder="Custom editable value..."
                                            className="flex-1 min-w-0 h-[22px] px-1.5 text-[11px] bg-slate-50 border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                                          />
                                        </div>
                                      )}

                                    {/* Choice Options */}
                                    <div className="pt-2 border-t border-slate-100 space-y-1.5">
                                      <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                                        Choice Options
                                      </div>
                                      <div className="grid grid-cols-2 gap-x-2 gap-y-1.5">
                                        <label
                                          title={
                                            sortOptionsToggle.isMixed
                                              ? `Sort items (Mixed — ${sortOptionsToggle.onCount} of ${sortOptionsToggle.totalCount} fields)`
                                              : 'Alphabetically sort options'
                                          }
                                          className="flex items-center gap-1.5 text-[11px] text-slate-700 cursor-pointer hover:text-slate-950"
                                        >
                                          <input
                                            type="checkbox"
                                            ref={(el) => {
                                              if (el) el.indeterminate = sortOptionsToggle.isMixed;
                                            }}
                                            checked={
                                              selectedChoiceFields.length > 0
                                                ? sortOptionsToggle.allOn
                                                : Boolean(ff.sortOptions)
                                            }
                                            onChange={() => {
                                              const cur =
                                                selectedChoiceFields.length > 0
                                                  ? sortOptionsToggle.allOn
                                                  : Boolean(ff.sortOptions);
                                              applyRepeatableFormPatch({ sortOptions: !cur });
                                            }}
                                            className="w-3.5 h-3.5 accent-blue-600 rounded shrink-0"
                                          />
                                          <span>Sort items</span>
                                        </label>

                                        {activeFormTool === 'form-dropdown' && (
                                          <>
                                            <label
                                              title={
                                                allowCustomTextToggle.isMixed
                                                  ? `Allow custom text (Mixed — ${allowCustomTextToggle.onCount} of ${allowCustomTextToggle.totalCount} fields)`
                                                  : 'Allow users to type custom text not in the list'
                                              }
                                              className="flex items-center gap-1.5 text-[11px] text-slate-700 cursor-pointer hover:text-slate-950"
                                            >
                                              <input
                                                type="checkbox"
                                                ref={(el) => {
                                                  if (el)
                                                    el.indeterminate =
                                                      allowCustomTextToggle.isMixed;
                                                }}
                                                checked={
                                                  selectedChoiceFields.length > 0
                                                    ? allowCustomTextToggle.allOn
                                                    : Boolean(ff.allowCustomText)
                                                }
                                                onChange={() => {
                                                  const cur =
                                                    selectedChoiceFields.length > 0
                                                      ? allowCustomTextToggle.allOn
                                                      : Boolean(ff.allowCustomText);
                                                  applyRepeatableFormPatch({
                                                    allowCustomText: !cur,
                                                  });
                                                }}
                                                className="w-3.5 h-3.5 accent-blue-600 rounded shrink-0"
                                              />
                                              <span>Allow custom text</span>
                                            </label>

                                            <label
                                              title={
                                                autoWidthToggle.isMixed
                                                  ? `Auto-Width (Mixed — ${autoWidthToggle.onCount} of ${autoWidthToggle.totalCount} fields)`
                                                  : 'Automatically size dropdown width to fit its longest option and font size'
                                              }
                                              className="flex items-center gap-1.5 text-[11px] text-slate-700 cursor-pointer hover:text-slate-950"
                                            >
                                              <input
                                                type="checkbox"
                                                ref={(el) => {
                                                  if (el)
                                                    el.indeterminate = autoWidthToggle.isMixed;
                                                }}
                                                checked={
                                                  selectedChoiceFields.length > 0
                                                    ? autoWidthToggle.allOn
                                                    : ff.autoWidth !== false
                                                }
                                                onChange={() => {
                                                  const cur =
                                                    selectedChoiceFields.length > 0
                                                      ? autoWidthToggle.allOn
                                                      : ff.autoWidth !== false;
                                                  applyRepeatableFormPatch({ autoWidth: !cur });
                                                }}
                                                className="w-3.5 h-3.5 accent-blue-600 rounded shrink-0"
                                              />
                                              <span>Auto-Width</span>
                                            </label>
                                          </>
                                        )}

                                        {activeFormTool === 'form-listbox' && (
                                          <label
                                            title={
                                              multiSelectToggle.isMixed
                                                ? `Multiple selection (Mixed — ${multiSelectToggle.onCount} of ${multiSelectToggle.totalCount} fields)`
                                                : 'Allow selecting multiple items at once'
                                            }
                                            className="flex items-center gap-1.5 text-[11px] text-slate-700 cursor-pointer hover:text-slate-950"
                                          >
                                            <input
                                              type="checkbox"
                                              ref={(el) => {
                                                if (el)
                                                  el.indeterminate = multiSelectToggle.isMixed;
                                              }}
                                              checked={
                                                selectedChoiceFields.length > 0
                                                  ? multiSelectToggle.allOn
                                                  : Boolean(ff.multiSelect)
                                              }
                                              onChange={() => {
                                                const cur =
                                                  selectedChoiceFields.length > 0
                                                    ? multiSelectToggle.allOn
                                                    : Boolean(ff.multiSelect);
                                                handleToggleCatalogFlag('multiSelect', !cur);
                                              }}
                                              className="w-3.5 h-3.5 accent-blue-600 rounded shrink-0"
                                            />
                                            <span>Multiple selection</span>
                                          </label>
                                        )}
                                      </div>

                                      <label
                                        title={
                                          commitSelToggle.isMixed
                                            ? `Commit selected value immediately (Mixed — ${commitSelToggle.onCount} of ${commitSelToggle.totalCount} fields)`
                                            : 'Commit choice immediately on selection change'
                                        }
                                        className="flex items-center gap-1.5 text-[11px] text-slate-700 cursor-pointer hover:text-slate-950"
                                      >
                                        <input
                                          type="checkbox"
                                          ref={(el) => {
                                            if (el) el.indeterminate = commitSelToggle.isMixed;
                                          }}
                                          checked={
                                            selectedChoiceFields.length > 0
                                              ? commitSelToggle.allOn
                                              : Boolean(ff.commitOnSelChange)
                                          }
                                          onChange={() => {
                                            const cur =
                                              selectedChoiceFields.length > 0
                                                ? commitSelToggle.allOn
                                                : Boolean(ff.commitOnSelChange);
                                            applyRepeatableFormPatch({ commitOnSelChange: !cur });
                                          }}
                                          className="w-3.5 h-3.5 accent-blue-600 rounded shrink-0"
                                        />
                                        <span>Commit selected value immediately</span>
                                      </label>
                                    </div>
                                  </div>
                                );
                              }}
                            </OverlayPortal>
                          </div>
                        )}

                        {/* BUTTON: Condensed Button ▾ Popover (Caption, Action, URL / Target Page) */}
                        {isButtonTool && (
                          <div ref={formButtonRef} className="relative">
                            <button
                              type="button"
                              onClick={(e) => {
                                setFormFlagsOpen(false);
                                setFormFormatOpen(false);
                                setFormCalcOpen(false);
                                setFormChoicesOpen(false);
                                setFormButtonPos(computeFixedPos(e.currentTarget, 304));
                                setFormButtonOpen((v) => !v);
                              }}
                              title={
                                btnActionSummary.isMixed
                                  ? `Mixed button actions: ${btnActionSummary.tooltipList}`
                                  : isEditingDefaults
                                  ? 'Configure default caption & click action for new buttons'
                                  : 'Configure button caption & click action (/MK /CA, /A)'
                              }
                              className={`relative overflow-hidden h-[54px] rounded border text-[10px] font-semibold leading-tight transition-colors shrink-0 ${
                                formButtonOpen
                                  ? 'bg-blue-600 border-blue-600 text-white'
                                  : btnActionSummary.isMixed
                                  ? 'ribbon-mixed-toggle'
                                  : btnHasConfig
                                  ? 'bg-blue-50/80 border-blue-300 text-blue-800 hover:bg-blue-100'
                                  : 'border-slate-200 bg-slate-50 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 text-slate-700'
                              }`}
                            >
                              <MixedDiagonalToggleContent
                                mixed={Boolean(!formButtonOpen && btnActionSummary.isMixed)}
                                className="flex flex-col items-center justify-center gap-1 px-2.5"
                              >
                                <div className="flex items-center gap-1">
                                  <MousePointerClick className="w-3.5 h-3.5 shrink-0" />
                                  {btnHasConfig && (
                                    <span
                                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                        formButtonOpen ? 'bg-white' : 'bg-blue-600'
                                      }`}
                                    />
                                  )}
                                </div>
                                <span className="flex items-center gap-0.5 max-w-[110px]">
                                  <span
                                    className={`truncate ${
                                      btnActionSummary.isMixed && !formButtonOpen ? 'italic' : ''
                                    }`}
                                  >
                                    {btnActionShortLabel
                                      ? `Button · ${btnActionShortLabel}`
                                      : 'Button'}
                                  </span>
                                  <ChevronDown className="w-2.5 h-2.5 shrink-0" />
                                </span>
                              </MixedDiagonalToggleContent>
                            </button>

                            <OverlayPortal id="ribbon-form-button-popover" open={formButtonOpen}>
                              {({ zIndex, bringToFront }) => {
                                const isHezCreatedButton =
                                  isEditingDefaults || ff.originalFlags === undefined;
                                const effectiveBtnCaption =
                                  selectedButtonFields.length > 0 && !btnCaptionSummary.isMixed
                                    ? btnCaptionSummary.value ?? ''
                                    : ff.buttonCaption ?? '';
                                const effectiveBtnUrl =
                                  selectedButtonFields.length > 0 && !btnUrlSummary.isMixed
                                    ? btnUrlSummary.value ?? ''
                                    : ff.buttonActionUrl ?? '';
                                const effectiveBtnPage =
                                  selectedButtonFields.length > 0 && !btnPageSummary.isMixed
                                    ? btnPageSummary.value ?? 1
                                    : ff.buttonActionPage ?? 1;
                                return (
                                  <div
                                    ref={formButtonMenuRef}
                                    data-ribbon-popover="true"
                                    onMouseDownCapture={handleToolbarMouseDownCapture}
                                    onPointerDownCapture={bringToFront}
                                    style={{
                                      top: formButtonPos.top,
                                      left: formButtonPos.left,
                                      zIndex,
                                    }}
                                    className="fixed w-[304px] bg-white border border-slate-200 rounded-md shadow-2xl overflow-hidden text-xs text-slate-800"
                                  >
                                    <div className="flex items-center justify-between px-3 py-2 border-b border-slate-100 bg-slate-50/80">
                                      <span className="text-[11px] font-semibold text-slate-800">
                                        Button Setup
                                      </span>
                                      <span className="text-[10px] text-slate-500">
                                        {isEditingDefaults
                                          ? 'New Button Defaults'
                                          : selectedFormFields.length > 1
                                          ? `${selectedFormFields.length} Selected`
                                          : '/MK /CA & /A'}
                                      </span>
                                    </div>
                                    <div className="p-3 space-y-2.5">
                                      <label
                                        className="flex flex-col gap-1 text-[10.5px] font-medium text-slate-600"
                                        title={
                                          btnCaptionSummary.isMixed
                                            ? `Mixed captions: ${btnCaptionSummary.tooltipList}`
                                            : 'Button label caption (/MK /CA)'
                                        }
                                      >
                                        <span>Caption</span>
                                        <input
                                          type="text"
                                          value={
                                            formBtnCaptionFocused
                                              ? formBtnCaptionDraft
                                              : btnCaptionSummary.isMixed
                                              ? ''
                                              : effectiveBtnCaption
                                          }
                                          onFocus={() => {
                                            formBtnCaptionDirtyRef.current = false;
                                            setFormBtnCaptionDraft(
                                              btnCaptionSummary.isMixed ? '' : effectiveBtnCaption
                                            );
                                            setFormBtnCaptionFocused(true);
                                          }}
                                          onChange={(e) => {
                                            formBtnCaptionDirtyRef.current = true;
                                            setFormBtnCaptionDraft(e.target.value);
                                          }}
                                          onBlur={() => {
                                            setFormBtnCaptionFocused(false);
                                            if (!formBtnCaptionDirtyRef.current) return;
                                            if (
                                              btnCaptionSummary.isMixed &&
                                              formBtnCaptionDraft.trim() === ''
                                            ) {
                                              return;
                                            }
                                            applyRepeatableFormPatch({
                                              buttonCaption: formBtnCaptionDraft,
                                            });
                                          }}
                                          onKeyDown={(e) => {
                                            if (e.key === 'Enter') {
                                              e.preventDefault();
                                              (e.currentTarget as HTMLInputElement).blur();
                                            } else if (e.key === 'Escape') {
                                              e.preventDefault();
                                              formBtnCaptionDirtyRef.current = false;
                                              (e.currentTarget as HTMLInputElement).blur();
                                            }
                                          }}
                                          placeholder={btnCaptionSummary.isMixed ? '—' : 'Button'}
                                          className="w-full h-[26px] px-2 text-[11px] bg-white border border-slate-300 rounded text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-blue-500"
                                        />
                                      </label>

                                      <label
                                        className="flex flex-col gap-1 text-[10.5px] font-medium text-slate-600"
                                        title={
                                          btnActionSummary.isMixed
                                            ? `Mixed button actions: ${btnActionSummary.tooltipList}`
                                            : 'Click action executed in Fill Mode and exported as PDF /A action'
                                        }
                                      >
                                        <span>Action</span>
                                        <select
                                          value={
                                            btnActionSummary.isMixed ? '__mixed__' : btnActionType
                                          }
                                          onChange={(e) => {
                                            if (e.target.value === '__mixed__') return;
                                            const nextAction =
                                              e.target.value as FormButtonActionType;
                                            const autoScreenOnly =
                                              isHezCreatedButton &&
                                              (nextAction === 'reset' || nextAction === 'print');
                                            applyRepeatableFormPatch({
                                              buttonActionType: nextAction,
                                              ...(autoScreenOnly ? { noPrint: true } : {}),
                                              ...(nextAction === 'goto' && !ff.buttonActionPage
                                                ? { buttonActionPage: 1 }
                                                : {}),
                                            });
                                          }}
                                          className={`w-full h-[26px] px-1.5 text-[11px] bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500 ${
                                            btnActionSummary.isMixed
                                              ? 'text-slate-500 italic'
                                              : 'text-slate-800'
                                          }`}
                                        >
                                          {btnActionSummary.isMixed && (
                                            <option value="__mixed__" disabled>
                                              Mixed
                                            </option>
                                          )}
                                          <option value="none">None</option>
                                          <option value="reset">Reset Form</option>
                                          <option value="print">Print</option>
                                          <option value="uri">Open URL</option>
                                          <option value="goto">Go to Page</option>
                                        </select>
                                      </label>

                                      {!btnActionSummary.isMixed && btnActionType === 'uri' && (
                                        <label
                                          className="flex flex-col gap-1 text-[10.5px] font-medium text-slate-600"
                                          title={
                                            btnUrlSummary.isMixed
                                              ? `Mixed URLs: ${btnUrlSummary.tooltipList}`
                                              : 'External URL (http://, https://, or mailto:)'
                                          }
                                        >
                                          <span>URL</span>
                                          <input
                                            type="text"
                                            value={
                                              formBtnUrlFocused
                                                ? formBtnUrlDraft
                                                : btnUrlSummary.isMixed
                                                ? ''
                                                : effectiveBtnUrl
                                            }
                                            onFocus={() => {
                                              formBtnUrlDirtyRef.current = false;
                                              setFormBtnUrlDraft(
                                                btnUrlSummary.isMixed ? '' : effectiveBtnUrl
                                              );
                                              setFormBtnUrlFocused(true);
                                            }}
                                            onChange={(e) => {
                                              formBtnUrlDirtyRef.current = true;
                                              setFormBtnUrlDraft(e.target.value);
                                            }}
                                            onBlur={() => {
                                              setFormBtnUrlFocused(false);
                                              if (!formBtnUrlDirtyRef.current) return;
                                              if (
                                                btnUrlSummary.isMixed &&
                                                formBtnUrlDraft.trim() === ''
                                              ) {
                                                return;
                                              }
                                              applyRepeatableFormPatch({
                                                buttonActionUrl: formBtnUrlDraft,
                                              });
                                            }}
                                            onKeyDown={(e) => {
                                              if (e.key === 'Enter') {
                                                e.preventDefault();
                                                (e.currentTarget as HTMLInputElement).blur();
                                              } else if (e.key === 'Escape') {
                                                e.preventDefault();
                                                formBtnUrlDirtyRef.current = false;
                                                (e.currentTarget as HTMLInputElement).blur();
                                              }
                                            }}
                                            placeholder={
                                              btnUrlSummary.isMixed
                                                ? '—'
                                                : 'https://example.com or mailto:...'
                                            }
                                            className="w-full h-[26px] px-2 text-[11px] font-mono bg-white border border-slate-300 rounded text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-blue-500"
                                          />
                                        </label>
                                      )}

                                      {!btnActionSummary.isMixed && btnActionType === 'goto' && (
                                        <label
                                          className="flex items-center justify-between gap-2 text-[10.5px] font-medium text-slate-600"
                                          title={
                                            btnPageSummary.isMixed
                                              ? `Mixed target pages: ${btnPageSummary.tooltipList}`
                                              : 'Target page number (1-based)'
                                          }
                                        >
                                          <span>Target Page</span>
                                          <div className="flex items-center gap-1.5">
                                            <input
                                              type="text"
                                              inputMode="numeric"
                                              aria-label="Target Page"
                                              placeholder={btnPageSummary.isMixed ? '—' : undefined}
                                              value={
                                                formBtnPageFocused
                                                  ? formBtnPageDraft
                                                  : btnPageSummary.isMixed
                                                  ? ''
                                                  : String(effectiveBtnPage)
                                              }
                                              onFocus={() => {
                                                formBtnPageDirtyRef.current = false;
                                                setFormBtnPageDraft(
                                                  btnPageSummary.isMixed
                                                    ? ''
                                                    : String(effectiveBtnPage)
                                                );
                                                setFormBtnPageFocused(true);
                                              }}
                                              onChange={(e) => {
                                                formBtnPageDirtyRef.current = true;
                                                setFormBtnPageDraft(e.target.value);
                                              }}
                                              onBlur={() => {
                                                setFormBtnPageFocused(false);
                                                if (!formBtnPageDirtyRef.current) return;
                                                const raw = formBtnPageDraft.trim();
                                                if (!raw) return;
                                                const parsed = parseInt(raw, 10);
                                                if (!Number.isFinite(parsed)) return;
                                                const clamped = Math.max(
                                                  1,
                                                  Math.min(Math.max(1, numPages || 999), parsed)
                                                );
                                                applyRepeatableFormPatch({
                                                  buttonActionPage: clamped,
                                                });
                                              }}
                                              onKeyDown={(e) => {
                                                if (e.key === 'Enter') {
                                                  e.preventDefault();
                                                  (e.currentTarget as HTMLInputElement).blur();
                                                } else if (e.key === 'Escape') {
                                                  e.preventDefault();
                                                  formBtnPageDirtyRef.current = false;
                                                  (e.currentTarget as HTMLInputElement).blur();
                                                }
                                              }}
                                              className="w-16 h-[24px] px-1.5 text-[11px] font-mono bg-white border border-slate-300 rounded text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-blue-500"
                                            />
                                            <span className="text-[10px] text-slate-400">
                                              / {Math.max(1, numPages || 1)}
                                            </span>
                                          </div>
                                        </label>
                                      )}
                                    </div>
                                  </div>
                                );
                              }}
                            </OverlayPortal>
                          </div>
                        )}

                        {/* FLAGS ▾ POPOVER (Always visible & live for all 6 form tools and multi-select) */}
                        <div ref={formFlagsRef} className="relative">
                          <button
                            type="button"
                            onClick={(e) => {
                              setFormFormatOpen(false);
                              setFormCalcOpen(false);
                              setFormChoicesOpen(false);
                              setFormButtonOpen(false);
                              setFormFlagsPos(computeFixedPos(e.currentTarget, 316));
                              setFormFlagsOpen((v) => !v);
                            }}
                            title={(() => {
                              if (mixedFlagCount > 0) {
                                const parts: string[] = [];
                                if (activeFlagLabels.length > 0) {
                                  parts.push(`Active on all: ${activeFlagLabels.join(', ')}`);
                                }
                                parts.push(`Mixed flags: ${formatMixedListTooltip(mixedFlagLabels)}`);
                                return parts.join(' • ');
                              }
                              return isEditingDefaults
                                ? 'Configure default PDF AcroForm flags (/Ff) for newly placed fields'
                                : isSingleFormField
                                ? 'Configure PDF AcroForm flags (/Ff) for this field'
                                : `Configure shared PDF AcroForm flags (/Ff) across ${selectedFormFields.length} selected fields`;
                            })()}
                            className={`relative overflow-hidden h-[54px] rounded border text-[10px] font-semibold leading-tight transition-colors shrink-0 ${
                              formFlagsOpen
                                ? 'bg-blue-600 border-blue-600 text-white'
                                : mixedFlagCount > 0 && activeFlagCount === 0
                                ? 'ribbon-mixed-toggle'
                                : activeFlagCount > 0 || mixedFlagCount > 0
                                ? 'bg-blue-50/80 border-blue-300 text-blue-800 hover:bg-blue-100'
                                : 'border-slate-200 bg-slate-50 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 text-slate-700'
                            }`}
                          >
                            <MixedDiagonalToggleContent
                              mixed={Boolean(
                                !formFlagsOpen && mixedFlagCount > 0 && activeFlagCount === 0
                              )}
                              className="flex flex-col items-center justify-center gap-1 px-2.5"
                            >
                              <div className="flex items-center gap-1">
                                <Flag className="w-3.5 h-3.5 shrink-0" />
                                {(activeFlagCount > 0 || mixedFlagCount > 0) && (
                                  <span
                                    className={`px-1 py-0.2 rounded text-[9px] font-bold leading-none ${
                                      formFlagsOpen
                                        ? 'bg-white/20 text-white'
                                        : mixedFlagCount > 0
                                        ? 'bg-amber-500 text-white'
                                        : 'bg-blue-600 text-white'
                                    }`}
                                  >
                                    {mixedFlagCount > 0
                                      ? activeFlagCount > 0
                                        ? `${activeFlagCount}+`
                                        : 'Mixed'
                                      : activeFlagCount}
                                  </span>
                                )}
                              </div>
                              <span className="flex items-center gap-0.5">
                                <span>Flags</span>
                                <ChevronDown className="w-2.5 h-2.5 shrink-0" />
                              </span>
                            </MixedDiagonalToggleContent>
                          </button>

                          <OverlayPortal id="ribbon-form-flags-popover" open={formFlagsOpen}>
                            {({ zIndex, bringToFront }) => (
                              <div
                                ref={formFlagsMenuRef}
                                data-ribbon-popover="true"
                                onMouseDownCapture={handleToolbarMouseDownCapture}
                                onPointerDownCapture={bringToFront}
                                style={{
                                  top: formFlagsPos.top,
                                  left: formFlagsPos.left,
                                  zIndex,
                                }}
                                className="fixed w-[316px] bg-white border border-slate-200 rounded-md shadow-2xl overflow-hidden text-xs text-slate-800"
                              >
                                <div className="flex items-center justify-between px-3 py-2 border-b border-slate-100 bg-slate-50/80">
                                  <span className="text-[11px] font-semibold text-slate-800">
                                    Field Flags (<code className="font-mono text-[10px]">/Ff</code>)
                                  </span>
                                  <span className="text-[10px] text-slate-500">
                                    {isEditingDefaults
                                      ? `Defaults (${formatToolOrTypeLabel(activeFormTool!)})`
                                      : isSingleFormField && singleSelectedFormField
                                      ? formatToolOrTypeLabel(singleSelectedFormField.type)
                                      : `${selectedFormFields.length} fields (shared)`}
                                  </span>
                                </div>

                                <div className="max-h-[340px] overflow-y-auto p-2.5 space-y-3">
                                  {flagGroups.map((group) => (
                                    <div key={group.category} className="space-y-1.5">
                                      <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 px-1">
                                        {group.label}
                                      </div>
                                      <div className="space-y-1">
                                        {group.flags.map((def) => {
                                          const combEligibleTargets =
                                            def.key === 'comb' && allSelectedAreFormFields
                                              ? selectedFormFields.filter(
                                                  (a) =>
                                                    a.type === 'form-textfield' &&
                                                    typeof a.formField?.maxLength === 'number' &&
                                                    a.formField.maxLength > 0
                                                )
                                              : null;
                                          const flagTargets = combEligibleTargets ?? selectedFormFields;
                                          const checkedCount = allSelectedAreFormFields
                                            ? flagTargets.filter((a) =>
                                                getFormFieldFlagChecked(def.key, a.formField)
                                              ).length
                                            : getFormFieldFlagChecked(def.key, ff)
                                            ? 1
                                            : 0;
                                          const totalTargets = allSelectedAreFormFields
                                            ? flagTargets.length
                                            : 1;
                                          const isAllChecked =
                                            totalTargets > 0 && checkedCount === totalTargets;
                                          const isIndeterminate =
                                            checkedCount > 0 && checkedCount < totalTargets;
                                          const isCombDisabled =
                                            def.key === 'comb' &&
                                            (allSelectedAreFormFields
                                              ? (combEligibleTargets?.length ?? 0) === 0
                                              : activeFormTool === 'form-textfield' &&
                                                !hasMaxLength);
                                          return (
                                            <label
                                              key={`${group.category}_${def.key}`}
                                              title={
                                                isCombDisabled
                                                  ? 'Set a Max Length on at least one selected text field to enable Comb'
                                                  : isIndeterminate
                                                  ? `${def.label} (Mixed — ${checkedCount} of ${totalTargets} fields)`
                                                  : def.description
                                              }
                                              className={`flex items-start gap-2 px-1.5 py-1 rounded transition-colors ${
                                                isCombDisabled
                                                  ? 'opacity-50 cursor-not-allowed'
                                                  : 'cursor-pointer hover:bg-slate-50'
                                              }`}
                                            >
                                              <input
                                                type="checkbox"
                                                disabled={isCombDisabled}
                                                checked={isAllChecked}
                                                ref={(el) => {
                                                  if (el) el.indeterminate = isIndeterminate;
                                                }}
                                                onChange={() =>
                                                  handleToggleCatalogFlag(def.key, !isAllChecked)
                                                }
                                                className="w-3.5 h-3.5 mt-0.5 accent-blue-600 rounded shrink-0"
                                              />
                                              <div className="min-w-0 leading-tight">
                                                <div className="text-[11px] font-medium text-slate-800">
                                                  {def.label}
                                                  {isIndeterminate && (
                                                    <span className="ml-1.5 text-[9.5px] font-normal italic text-slate-500">
                                                      ({checkedCount}/{totalTargets})
                                                    </span>
                                                  )}
                                                </div>
                                                <div className="text-[10px] text-slate-500 leading-snug">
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
                              </div>
                            )}
                          </OverlayPortal>
                        </div>

                        {/* PROPERTIES... (per-instance: muted/disabled when unselected or multi-selected) */}
                        {onOpenFormFieldPropertiesModal && (
                          <button
                            type="button"
                            disabled={!singleSelectedFormField}
                            onClick={() => {
                              if (!singleSelectedFormField) return;
                              onOpenFormFieldPropertiesModal(singleSelectedFormField.id);
                            }}
                            title={
                              singleSelectedFormField
                                ? 'Open full Form Field Properties dialog'
                                : 'Select a field to open full Form Field Properties'
                            }
                            className={`flex flex-col items-center justify-center gap-1 px-2 h-[54px] rounded border text-[10px] font-semibold leading-tight transition-colors shrink-0 ${
                              singleSelectedFormField
                                ? 'border-slate-200 bg-slate-50 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 text-slate-700'
                                : 'border-slate-200 bg-slate-50 text-slate-400 opacity-45 cursor-not-allowed'
                            }`}
                          >
                            <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
                            <span>Properties...</span>
                          </button>
                        )}
                      </div>
                    </RibbonGroup>
                  </>
                );
              })()}

            {showFixFormInFormatTab && renderFixFormGroup()}
          </>
        )}

        {/* =================================================================== */}
        {/* TAB 3: ARRANGE / ALIGN                                              */}
        {/* =================================================================== */}
        {activeTab === 'align' && (
          <>
            {/* 1. Direct Alignment Button Group (3-column directional layout, requires 2+ items) */}
            <div
              data-align-group="true"
              className="flex items-center gap-1.5 px-2 h-[66px] shrink-0 border-r border-slate-200"
            >
              {/* Left Column: sideways "Left" + 32x32px Align Left button */}
              <div className="flex items-center gap-[2px] p-0 m-0">
                <span
                  className="p-0 m-0 text-[10px] font-medium text-slate-400 tracking-wide leading-none select-none whitespace-nowrap"
                  style={{ writingMode: 'vertical-rl', transform: 'rotate(180deg)' }}
                >
                  Left
                </span>
                <button
                  type="button"
                  data-search-target="ribbon-align-left"
                  disabled={!canMultiAlign}
                  title="Align Leftmost Edges (requires 2+ selected)"
                  aria-label="Align Left"
                  onClick={() => onAlignSelected('align-left')}
                  className={`w-[32px] h-[32px] p-[1px] m-0 flex items-center justify-center overflow-hidden rounded border transition-colors shrink-0 focus-visible:outline-2 focus-visible:outline-blue-600 ${
                    !canMultiAlign
                      ? 'opacity-40 cursor-not-allowed text-slate-400 border-slate-200/70 bg-slate-50/50'
                      : 'text-slate-700 border-slate-200/90 bg-slate-50/70 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700'
                  }`}
                >
                  <AlignDirectionIcon dir="left" />
                </button>
              </div>

              {/* Center Column: 32x32px Align Top + 2px gap + 32x32px Align Bottom (66px exact) */}
              <div className="flex flex-col items-center justify-center gap-[2px] h-full p-0 m-0">
                <button
                  type="button"
                  data-search-target="ribbon-align-top"
                  disabled={!canMultiAlign}
                  title="Align Topmost Edges (requires 2+ selected)"
                  aria-label="Align Top"
                  onClick={() => onAlignSelected('align-top')}
                  className={`w-[32px] h-[32px] p-[1px] m-0 flex items-center justify-center overflow-hidden rounded border transition-colors shrink-0 focus-visible:outline-2 focus-visible:outline-blue-600 ${
                    !canMultiAlign
                      ? 'opacity-40 cursor-not-allowed text-slate-400 border-slate-200/70 bg-slate-50/50'
                      : 'text-slate-700 border-slate-200/90 bg-slate-50/70 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700'
                  }`}
                >
                  <AlignDirectionIcon dir="top" />
                </button>
                <button
                  type="button"
                  data-search-target="ribbon-align-bottom"
                  disabled={!canMultiAlign}
                  title="Align Bottommost Edges (requires 2+ selected)"
                  aria-label="Align Bottom"
                  onClick={() => onAlignSelected('align-bottom')}
                  className={`w-[32px] h-[32px] p-[1px] m-0 flex items-center justify-center overflow-hidden rounded border transition-colors shrink-0 focus-visible:outline-2 focus-visible:outline-blue-600 ${
                    !canMultiAlign
                      ? 'opacity-40 cursor-not-allowed text-slate-400 border-slate-200/70 bg-slate-50/50'
                      : 'text-slate-700 border-slate-200/90 bg-slate-50/70 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700'
                  }`}
                >
                  <AlignDirectionIcon dir="bottom" />
                </button>
              </div>

              {/* Right Column: 32x32px Align Right button + sideways "Right" */}
              <div className="flex items-center gap-[2px] p-0 m-0">
                <button
                  type="button"
                  data-search-target="ribbon-align-right"
                  disabled={!canMultiAlign}
                  title="Align Rightmost Edges (requires 2+ selected)"
                  aria-label="Align Right"
                  onClick={() => onAlignSelected('align-right')}
                  className={`w-[32px] h-[32px] p-[1px] m-0 flex items-center justify-center overflow-hidden rounded border transition-colors shrink-0 focus-visible:outline-2 focus-visible:outline-blue-600 ${
                    !canMultiAlign
                      ? 'opacity-40 cursor-not-allowed text-slate-400 border-slate-200/70 bg-slate-50/50'
                      : 'text-slate-700 border-slate-200/90 bg-slate-50/70 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700'
                  }`}
                >
                  <AlignDirectionIcon dir="right" />
                </button>
                <span
                  className="p-0 m-0 text-[10px] font-medium text-slate-400 tracking-wide leading-none select-none whitespace-nowrap"
                  style={{ writingMode: 'vertical-rl' }}
                >
                  Right
                </span>
              </div>
            </div>

            <RibbonGroup label="Arrange">
              {/* More Alignment Dropdown (Text-only items inside sub-menus) */}
              <div ref={moreAlignRef} className="relative">
                <button
                  type="button"
                  disabled={!canSingleArrange}
                  onClick={(e) => {
                    setMoreAlignPos(computeFixedPos(e.currentTarget, 230));
                    setMoreAlignOpen((v) => !v);
                  }}
                  title="Page Center, Distribute & Center Alignment"
                  className={`flex flex-col items-center justify-center gap-1 px-2.5 py-1.5 min-w-[78px] h-[64px] rounded-md text-[11px] font-medium leading-tight transition-colors whitespace-nowrap shrink-0 ${
                    !canSingleArrange
                      ? 'opacity-40 cursor-not-allowed text-slate-400'
                      : moreAlignOpen
                      ? 'bg-blue-50 text-blue-700 ring-1 ring-blue-300'
                      : 'text-slate-700 hover:bg-slate-100 hover:text-slate-950'
                  }`}
                >
                  <span className="flex items-center gap-0.5">
                    <AlignCenter className="w-5 h-5" />
                    <ChevronDown className="w-3 h-3 text-slate-400" />
                  </span>
                  <span>More Align</span>
                </button>

                <OverlayPortal id="ribbon-more-align-menu" open={moreAlignOpen}>
                  {({ zIndex, bringToFront }) => (
                    <div
                      ref={moreAlignMenuRef}
                      onPointerDownCapture={bringToFront}
                      style={{ top: moreAlignPos.top, left: moreAlignPos.left, zIndex }}
                      className="fixed w-56 bg-white border border-slate-200 rounded-md shadow-2xl py-1.5 text-xs text-slate-800"
                    >
                    {/* Page Center */}
                    <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                      Page Center
                    </div>
                    <button
                      type="button"
                      disabled={!canSingleArrange}
                      onClick={() => {
                        onAlignSelected('page-center-h');
                        setMoreAlignOpen(false);
                      }}
                      className="w-full px-3 py-1.5 text-left hover:bg-blue-50 hover:text-blue-700 disabled:opacity-40 disabled:pointer-events-none"
                    >
                      Horizontal
                    </button>
                    <button
                      type="button"
                      disabled={!canSingleArrange}
                      onClick={() => {
                        onAlignSelected('page-center-v');
                        setMoreAlignOpen(false);
                      }}
                      className="w-full px-3 py-1.5 text-left hover:bg-blue-50 hover:text-blue-700 disabled:opacity-40 disabled:pointer-events-none"
                    >
                      Vertical
                    </button>
                    <button
                      type="button"
                      disabled={!canSingleArrange}
                      onClick={() => {
                        onAlignSelected('page-center-both');
                        setMoreAlignOpen(false);
                      }}
                      className="w-full px-3 py-1.5 text-left hover:bg-blue-50 hover:text-blue-700 disabled:opacity-40 disabled:pointer-events-none"
                    >
                      Both
                    </button>
                    <label className="w-full px-3 py-1.5 flex items-center justify-between gap-2 hover:bg-slate-50 cursor-pointer border-t border-slate-100 mt-1 pt-1.5">
                      <span className="text-[11px] font-medium text-slate-700">
                        Treat items as individuals
                      </span>
                      <input
                        type="checkbox"
                        checked={treatAlignAsIndividuals}
                        onChange={onToggleTreatAsIndividuals}
                        className="w-3.5 h-3.5 accent-blue-600 rounded"
                      />
                    </label>

                    {/* Distribute (Requires 3+ items) */}
                    <div className="my-1 border-t border-slate-100" />
                    <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400 flex items-center justify-between">
                      <span>Distribute</span>
                      {!canDistribute && <span className="font-normal normal-case">(3+ items)</span>}
                    </div>
                    <button
                      type="button"
                      disabled={!canDistribute}
                      onClick={() => {
                        onAlignSelected('distribute-h');
                        setMoreAlignOpen(false);
                      }}
                      className="w-full px-3 py-1.5 text-left hover:bg-blue-50 hover:text-blue-700 disabled:opacity-40 disabled:pointer-events-none"
                    >
                      Horizontally
                    </button>
                    <button
                      type="button"
                      disabled={!canDistribute}
                      onClick={() => {
                        onAlignSelected('distribute-v');
                        setMoreAlignOpen(false);
                      }}
                      className="w-full px-3 py-1.5 text-left hover:bg-blue-50 hover:text-blue-700 disabled:opacity-40 disabled:pointer-events-none"
                    >
                      Vertically
                    </button>

                    {/* Align Center (Requires 2+ items) */}
                    <div className="my-1 border-t border-slate-100" />
                    <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400 flex items-center justify-between">
                      <span>Align Center</span>
                      {!canMultiAlign && <span className="font-normal normal-case">(2+ items)</span>}
                    </div>
                    <button
                      type="button"
                      disabled={!canMultiAlign}
                      onClick={() => {
                        onAlignSelected('align-center-h');
                        setMoreAlignOpen(false);
                      }}
                      className="w-full px-3 py-1.5 text-left hover:bg-blue-50 hover:text-blue-700 disabled:opacity-40 disabled:pointer-events-none"
                    >
                      Horizontal Center
                    </button>
                    <button
                      type="button"
                      disabled={!canMultiAlign}
                      onClick={() => {
                        onAlignSelected('align-center-v');
                        setMoreAlignOpen(false);
                      }}
                      className="w-full px-3 py-1.5 text-left hover:bg-blue-50 hover:text-blue-700 disabled:opacity-40 disabled:pointer-events-none"
                    >
                      Vertical Center
                    </button>
                  </div>
                  )}
                </OverlayPortal>
              </div>
            </RibbonGroup>

            {/* 2. Layer Reordering */}
            <RibbonGroup label="Layer Order">
              <div data-search-target="ribbon-layer-order" className="flex items-center gap-1">
                <div className="flex flex-col justify-center gap-1">
                  <SmallRibbonButton
                    icon={<ArrowUpToLine className="w-3.5 h-3.5" />}
                    label="Bring to Front"
                    title="Bring selected to top layer"
                    searchTarget="ribbon-layer-front"
                    disabled={!canSingleArrange}
                    onClick={() => onReorderSelected('front')}
                  />
                  <SmallRibbonButton
                    icon={<ArrowUp className="w-3.5 h-3.5" />}
                    label="Move Up"
                    title="Move forward one layer"
                    disabled={!canSingleArrange}
                    onClick={() => onReorderSelected('forward')}
                  />
                </div>
                <div className="flex flex-col justify-center gap-1">
                  <SmallRibbonButton
                    icon={<ArrowDown className="w-3.5 h-3.5" />}
                    label="Move Down"
                    title="Move backward one layer"
                    disabled={!canSingleArrange}
                    onClick={() => onReorderSelected('backward')}
                  />
                  <SmallRibbonButton
                    icon={<ArrowDownToLine className="w-3.5 h-3.5" />}
                    label="Send to Bottom"
                    title="Send to bottom layer (above PDF page)"
                    searchTarget="ribbon-layer-bottom"
                    disabled={!canSingleArrange}
                    onClick={() => onReorderSelected('back')}
                  />
                </div>
              </div>
            </RibbonGroup>

            {/* 3. Duplication & Deletion */}
            <RibbonGroup label="Selection Actions" isLast>
              <LargeRibbonButton
                icon={<Copy className="w-[18px] h-[18px]" />}
                label={selCount > 1 ? `Duplicate (${selCount})` : 'Duplicate'}
                disabled={!canSingleArrange}
                onClick={onDuplicateSelected}
              />
              <LargeRibbonButton
                icon={<Trash2 className="w-[18px] h-[18px]" />}
                label={selCount > 1 ? `Delete (${selCount})` : 'Delete'}
                disabled={!canSingleArrange}
                onClick={onDeleteSelected}
              />
            </RibbonGroup>
          </>
        )}

        {/* =================================================================== */}
        {/* TAB 4: FORM FIELDS (visible only in Form Mode)                      */}
        {/* =================================================================== */}
        {activeTab === 'forms' && isFormMode && (
          <>
            {/* 1. Action Stack (leftmost) */}
            <RibbonGroup label="Form Mode">
              <div className="flex flex-col justify-center gap-0.5 h-[62px]">
                <button
                  type="button"
                  title="Exit Form Mode and return to filling form fields (no forced save)"
                  onClick={() => onExitFormMode?.()}
                  className="flex items-center gap-1.5 px-2 h-[19px] rounded bg-blue-600 text-white hover:bg-blue-700 active:bg-blue-800 text-[10.5px] font-semibold leading-none whitespace-nowrap transition-colors cursor-pointer"
                >
                  <ArrowLeft className="w-3 h-3 shrink-0" />
                  <span>Back to Fill Form</span>
                </button>
                <button
                  type="button"
                  data-search-target="ribbon-form-save-others"
                  disabled={isBusy}
                  title="Save PDF with interactive AcroForm fields preserved so others can fill out the form"
                  onClick={() => onSaveFormForOthers?.()}
                  className="flex items-center gap-1.5 px-2 h-[19px] rounded bg-indigo-600 text-white hover:bg-indigo-700 active:bg-indigo-800 disabled:opacity-40 text-[10.5px] font-semibold leading-none whitespace-nowrap transition-colors cursor-pointer"
                >
                  <Save className="w-3 h-3 shrink-0" />
                  <span>Save Form for Others</span>
                </button>
                <button
                  type="button"
                  data-search-target="ribbon-form-flatten"
                  disabled={isBusy}
                  title="Exit Form Mode and save a flattened PDF (form fields burned into page graphics)"
                  onClick={() => onExitAndFlattenForm?.()}
                  className="flex items-center gap-1.5 px-2 h-[19px] rounded border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 hover:border-slate-300 active:bg-slate-200/70 disabled:opacity-40 text-[10.5px] font-medium leading-none whitespace-nowrap transition-colors cursor-pointer"
                >
                  <Layers className="w-3 h-3 shrink-0" />
                  <span>Flatten &amp; Save As</span>
                </button>
              </div>
            </RibbonGroup>

            {/* 2. Form Data Stack (immediately right of Action Stack) */}
            <RibbonGroup label="Form Data">
              <div className="flex flex-col justify-center gap-0.5 h-[62px]">
                <SmallRibbonButton
                  icon={<Eraser className="w-3.5 h-3.5" />}
                  label="Reset Form"
                  searchTarget="ribbon-form-reset"
                  title="Reset all form fields back to their default values"
                  disabled={isBusy}
                  onClick={() => onClearFormFields?.()}
                />
                <SmallRibbonButton
                  icon={<BookmarkCheck className="w-3.5 h-3.5" />}
                  label="Set Defaults"
                  searchTarget="ribbon-form-defaults"
                  title="Save current typed values as the default values for all form fields"
                  disabled={isBusy}
                  onClick={() => onSetFormDefaults?.()}
                />
              </div>
            </RibbonGroup>

            {/* 3. Form Fields: Form Recognition split button + two 3-button stacks */}
            <RibbonGroup label="Form Fields">
              <div ref={formRecogWrapRef} data-search-target="ribbon-form-recog" className="relative shrink-0">
                <div
                  className={`flex items-stretch h-[62px] rounded-md border overflow-hidden select-none transition-colors ${
                    formRecogMenuOpen
                      ? 'bg-blue-50 border-blue-300 text-blue-700'
                      : 'border-transparent text-slate-700 hover:border-slate-200'
                  } ${isBusy ? 'opacity-45' : ''}`}
                >
                  <button
                    type="button"
                    disabled={isBusy}
                    title="Form Field Recognition — Auto-detect fields on current page"
                    onClick={() => {
                      setFormRecogMenuOpen(false);
                      onRunFormRecognition({
                        pageScope: 'current',
                        options: formRecogOptions,
                      });
                    }}
                    className={`flex flex-col items-center justify-center gap-1 px-2 min-w-[54px] text-[11px] font-medium leading-tight transition-colors ${
                      isBusy
                        ? 'cursor-not-allowed'
                        : formRecogMenuOpen
                        ? 'hover:bg-blue-100/70'
                        : 'hover:bg-slate-100 hover:text-slate-950'
                    }`}
                  >
                    <Wand2 className="w-[18px] h-[18px]" />
                    <span className="whitespace-nowrap tracking-[-0.01em]">Form Recog.</span>
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    title="Form Recognition options & page range"
                    aria-label="Form Recognition options and page range"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (!formRecogMenuOpen) {
                        const anchor = formRecogWrapRef.current || e.currentTarget;
                        setFormRecogMenuPos(computeFixedPos(anchor, 256));
                      }
                      setFormRecogMenuOpen((v) => !v);
                    }}
                    className={`flex items-center justify-center w-[18px] border-l transition-colors ${
                      isBusy
                        ? 'cursor-not-allowed border-slate-200/70'
                        : formRecogMenuOpen
                        ? 'bg-blue-600 text-white border-blue-600'
                        : 'border-slate-200/70 text-slate-500 hover:bg-slate-100 hover:text-slate-900'
                    }`}
                  >
                    <ChevronDown className="w-3 h-3" />
                  </button>
                </div>

                <OverlayPortal id="ribbon-form-recog-popover" open={formRecogMenuOpen}>
                  {({ zIndex, bringToFront }) => {
                    const hasAnyCategory =
                      formRecogOptions.detectTextFields ||
                      formRecogOptions.detectCheckboxesAndRadios ||
                      formRecogOptions.detectTableCells;
                    const totalPages = Math.max(1, numPages);
                    const runWithScope = (
                      pageScope: 'current' | 'all' | 'following' | 'custom'
                    ) => {
                      if (!hasAnyCategory) return;
                      if (pageScope === 'custom' && !formRecogRangeDraft.trim()) return;
                      setFormRecogMenuOpen(false);
                      onRunFormRecognition({
                        pageScope,
                        customRange: pageScope === 'custom' ? formRecogRangeDraft.trim() : undefined,
                        options: formRecogOptions,
                      });
                    };

                    return (
                      <div
                        ref={formRecogMenuRef}
                        onMouseDown={bringToFront}
                        style={{
                          top: formRecogMenuPos.top,
                          left: formRecogMenuPos.left,
                          zIndex,
                        }}
                        className="fixed w-[256px] bg-white border border-slate-200 rounded-lg shadow-xl p-2.5 text-[11px] text-slate-700"
                      >
                        <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400 mb-1.5">
                          Detect
                        </div>
                        <div className="flex flex-col gap-1 mb-2.5">
                          <label className="flex items-center gap-2 px-1.5 py-1 rounded hover:bg-slate-50 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={formRecogOptions.detectTextFields}
                              onChange={(e) =>
                                setFormRecogOptions((prev) => ({
                                  ...prev,
                                  detectTextFields: e.target.checked,
                                }))
                              }
                              className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                            />
                            <span className="font-medium text-slate-700">Text Fields</span>
                          </label>
                          <label className="flex items-center gap-2 px-1.5 py-1 rounded hover:bg-slate-50 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={formRecogOptions.detectCheckboxesAndRadios}
                              onChange={(e) =>
                                setFormRecogOptions((prev) => ({
                                  ...prev,
                                  detectCheckboxesAndRadios: e.target.checked,
                                }))
                              }
                              className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                            />
                            <span className="font-medium text-slate-700">
                              Checkboxes &amp; Radios
                            </span>
                          </label>
                          <label className="flex items-center gap-2 px-1.5 py-1 rounded hover:bg-slate-50 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={formRecogOptions.detectTableCells}
                              onChange={(e) =>
                                setFormRecogOptions((prev) => ({
                                  ...prev,
                                  detectTableCells: e.target.checked,
                                }))
                              }
                              className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                            />
                            <span className="font-medium text-slate-700">Table Cells</span>
                          </label>
                        </div>

                        {!hasAnyCategory && (
                          <div className="text-[10.5px] text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-1 mb-2">
                            Select at least one category to detect.
                          </div>
                        )}

                        <div className="border-t border-slate-100 pt-2">
                          <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400 mb-1.5">
                            Run On
                          </div>
                          <div className="flex flex-col gap-0.5">
                            <button
                              type="button"
                              disabled={!hasAnyCategory || isBusy}
                              onClick={() => runWithScope('current')}
                              className="flex items-center justify-between w-full px-2 py-1.5 rounded text-left hover:bg-blue-50 hover:text-blue-700 disabled:opacity-45 disabled:hover:bg-transparent disabled:hover:text-slate-700 transition-colors"
                            >
                              <span className="font-medium">Current Page</span>
                              <span className="text-[10px] text-slate-400">Page {currentPage}</span>
                            </button>
                            <button
                              type="button"
                              disabled={!hasAnyCategory || isBusy}
                              onClick={() => runWithScope('all')}
                              className="flex items-center justify-between w-full px-2 py-1.5 rounded text-left hover:bg-blue-50 hover:text-blue-700 disabled:opacity-45 disabled:hover:bg-transparent disabled:hover:text-slate-700 transition-colors"
                            >
                              <span className="font-medium">All Pages</span>
                              <span className="text-[10px] text-slate-400">
                                {totalPages === 1 ? 'Page 1' : `1–${totalPages}`}
                              </span>
                            </button>
                            <button
                              type="button"
                              disabled={!hasAnyCategory || isBusy}
                              onClick={() => runWithScope('following')}
                              className="flex items-center justify-between w-full px-2 py-1.5 rounded text-left hover:bg-blue-50 hover:text-blue-700 disabled:opacity-45 disabled:hover:bg-transparent disabled:hover:text-slate-700 transition-colors"
                            >
                              <span className="font-medium">Following Pages</span>
                              <span className="text-[10px] text-slate-400">
                                {currentPage >= totalPages
                                  ? `Page ${currentPage}`
                                  : `Pages ${currentPage}–${totalPages}`}
                              </span>
                            </button>
                          </div>

                          <div className="mt-2 pt-2 border-t border-slate-100">
                            <div className="text-[10.5px] font-medium text-slate-600 mb-1">
                              Specific Pages
                            </div>
                            <div className="flex items-center gap-1.5">
                              <input
                                type="text"
                                value={formRecogRangeDraft}
                                onChange={(e) => setFormRecogRangeDraft(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    runWithScope('custom');
                                  }
                                }}
                                placeholder="e.g. 2-5, 8"
                                className="flex-1 min-w-0 h-7 px-2 rounded border border-slate-200 bg-white text-[11px] text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-blue-400"
                              />
                              <button
                                type="button"
                                disabled={!hasAnyCategory || isBusy || !formRecogRangeDraft.trim()}
                                onClick={() => runWithScope('custom')}
                                className="h-7 px-2.5 rounded bg-blue-600 text-white text-[11px] font-medium hover:bg-blue-700 disabled:opacity-45 disabled:cursor-not-allowed transition-colors shrink-0"
                              >
                                Run
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  }}
                </OverlayPortal>
              </div>
              <div className="flex flex-col justify-center gap-0.5 h-[62px]">
                <SmallRibbonButton
                  icon={<FormInput className="w-3.5 h-3.5" />}
                  label="Text Field"
                  searchTarget="ribbon-form-textfield"
                  title="Create Interactive Form Text Field (double-click to lock)"
                  active={activeTool === 'form-textfield'}
                  locked={lockedTool === 'form-textfield'}
                  onClick={(e) =>
                    onSelectTool('form-textfield', e.detail >= 2, { keepCurrentTab: true })
                  }
                  onDoubleClick={() => onLockTool('form-textfield', { keepCurrentTab: true })}
                />
                <SmallRibbonButton
                  icon={<CheckSquare className="w-3.5 h-3.5" />}
                  label="Checkbox"
                  searchTarget="ribbon-form-checkbox"
                  title="Create Interactive Form Checkbox (double-click to lock)"
                  active={activeTool === 'form-checkbox'}
                  locked={lockedTool === 'form-checkbox'}
                  onClick={(e) =>
                    onSelectTool('form-checkbox', e.detail >= 2, { keepCurrentTab: true })
                  }
                  onDoubleClick={() => onLockTool('form-checkbox', { keepCurrentTab: true })}
                />
                <SmallRibbonButton
                  icon={<CircleDot className="w-3.5 h-3.5" />}
                  label="Radio Button"
                  searchTarget="ribbon-form-radio"
                  title={`Create Interactive Radio Button in group "${activeRadioGroupName}" (double-click to lock; start a new group in Tool Format)`}
                  active={activeTool === 'form-radio'}
                  locked={lockedTool === 'form-radio'}
                  onClick={(e) =>
                    onSelectTool('form-radio', e.detail >= 2, { keepCurrentTab: true })
                  }
                  onDoubleClick={() => onLockTool('form-radio', { keepCurrentTab: true })}
                />
              </div>
              <div className="flex flex-col justify-center gap-0.5 h-[62px]">
                <SmallRibbonButton
                  icon={<ListCollapse className="w-3.5 h-3.5" />}
                  label="Dropdown"
                  searchTarget="ribbon-form-dropdown"
                  title="Create Interactive Form Dropdown / Combo Box (double-click to lock)"
                  active={activeTool === 'form-dropdown'}
                  locked={lockedTool === 'form-dropdown'}
                  onClick={(e) =>
                    onSelectTool('form-dropdown', e.detail >= 2, { keepCurrentTab: true })
                  }
                  onDoubleClick={() => onLockTool('form-dropdown', { keepCurrentTab: true })}
                />
                <SmallRibbonButton
                  icon={<List className="w-3.5 h-3.5" />}
                  label="List Box"
                  searchTarget="ribbon-form-listbox"
                  title="Create Interactive Form List Box (double-click to lock)"
                  active={activeTool === 'form-listbox'}
                  locked={lockedTool === 'form-listbox'}
                  onClick={(e) =>
                    onSelectTool('form-listbox', e.detail >= 2, { keepCurrentTab: true })
                  }
                  onDoubleClick={() => onLockTool('form-listbox', { keepCurrentTab: true })}
                />
                <SmallRibbonButton
                  icon={<MousePointerClick className="w-3.5 h-3.5" />}
                  label="Button"
                  searchTarget="ribbon-form-button"
                  title="Create Interactive Pushbutton (Reset, Print, Open URL, or Go to Page; double-click to lock)"
                  active={activeTool === 'form-button'}
                  locked={lockedTool === 'form-button'}
                  onClick={(e) =>
                    onSelectTool('form-button', e.detail >= 2, { keepCurrentTab: true })
                  }
                  onDoubleClick={() => onLockTool('form-button', { keepCurrentTab: true })}
                />
                <SmallRibbonButton
                  icon={<PenTool className="w-3.5 h-3.5" />}
                  label="Signature"
                  searchTarget="ribbon-form-signature"
                  title="Create Interactive Signature Field (/FT /Sig; double-click to lock)"
                  active={activeTool === 'form-signature'}
                  locked={lockedTool === 'form-signature'}
                  onClick={(e) =>
                    onSelectTool('form-signature', e.detail >= 2, { keepCurrentTab: true })
                  }
                  onDoubleClick={() => onLockTool('form-signature', { keepCurrentTab: true })}
                />
              </div>
            </RibbonGroup>

            {/* 4. Tab Order (auto-switches to Tool Format for full Tab Order controls) */}
            <RibbonGroup label="Tab Order">
              <LargeRibbonButton
                icon={<ListOrdered className="w-[18px] h-[18px]" />}
                label="Tab Order"
                title="Open Tab Order tool and controls in Tool Format — click a field or drag a box to number fields"
                searchTarget="ribbon-form-tab-order"
                active={tabOrderToolActive}
                disabled={isBusy}
                onClick={() => onToggleTabOrderTool?.()}
              />
            </RibbonGroup>

            {/* 5. Field Appearance */}
            <RibbonGroup label="Field Appearance">
              <div ref={fieldColorRef} className="relative">
                <button
                  type="button"
                  data-search-target="ribbon-form-field-color"
                  title="Global temporary color for all form fields (applies to both HezPDF and imported PDF form fields; temporary display only and not printed or saved when flattened)"
                  onClick={(e) => {
                    setFieldColorPos(computeFixedPos(e.currentTarget, 224));
                    setFieldColorOpen((v) => !v);
                  }}
                  className={`flex flex-col items-center justify-center gap-1 px-2.5 h-[60px] rounded-md border transition-colors cursor-pointer shrink-0 ${
                    fieldColorOpen
                      ? 'bg-blue-50 border-blue-400 text-blue-700 shadow-xs'
                      : 'bg-white border-transparent hover:bg-slate-100 hover:border-slate-200 text-slate-700'
                  }`}
                >
                  <span
                    className="w-7 h-[18px] rounded-[3px] flex items-center justify-center shadow-2xs"
                    style={{
                      backgroundColor: `${tempFormFieldColor}24`,
                      border: `1.5px solid ${tempFormFieldColor}`,
                    }}
                  >
                    <span
                      className="w-3.5 h-[2px] rounded-full opacity-70"
                      style={{ backgroundColor: tempFormFieldColor }}
                    />
                  </span>
                  <span className="flex items-center gap-0.5 text-[10.5px] font-medium leading-tight whitespace-nowrap">
                    <span>Field Color</span>
                    <ChevronDown className="w-2.5 h-2.5 text-slate-400" />
                  </span>
                </button>

                <OverlayPortal id="ribbon-field-color-popover" open={fieldColorOpen}>
                  {({ zIndex, bringToFront }) => {
                    const normalizedFieldColor = /^#[0-9a-fA-F]{6}$/.test(tempFormFieldColor)
                      ? tempFormFieldColor.toUpperCase()
                      : '#3B82F6';
                    const fieldColorPresets = [
                      '#3B82F6',
                      '#2563EB',
                      '#0EA5E9',
                      '#10B981',
                      '#F59E0B',
                      '#EF4444',
                      '#8B5CF6',
                      '#64748B',
                    ];
                    return (
                      <div
                        ref={fieldColorMenuRef}
                        data-ribbon-popover="true"
                        onMouseDownCapture={handleToolbarMouseDownCapture}
                        onPointerDownCapture={bringToFront}
                        style={{ top: fieldColorPos.top, left: fieldColorPos.left, zIndex }}
                        className="fixed w-56 bg-white border border-slate-200 rounded-md shadow-2xl p-3 space-y-2.5"
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                            Field Color
                          </span>
                          {normalizedFieldColor !== '#3B82F6' && (
                            <button
                              type="button"
                              onClick={() => onChangeTempFormFieldColor?.('#3B82F6')}
                              className="text-[10px] font-medium text-blue-600 hover:text-blue-700 hover:underline cursor-pointer"
                            >
                              Reset
                            </button>
                          )}
                        </div>

                        <div className="grid grid-cols-4 gap-1.5">
                          {fieldColorPresets.map((hex) => (
                            <button
                              key={hex}
                              type="button"
                              title={hex === '#3B82F6' ? 'Default Blue (#3B82F6)' : hex}
                              onClick={() => onChangeTempFormFieldColor?.(hex)}
                              style={{ backgroundColor: hex }}
                              className={`h-6 rounded border cursor-pointer transition-transform active:scale-95 ${
                                normalizedFieldColor === hex
                                  ? 'ring-2 ring-blue-600 ring-offset-1 border-white'
                                  : 'border-slate-300 hover:scale-105'
                              }`}
                            />
                          ))}
                        </div>

                        <div className="flex items-center gap-2 pt-1 border-t border-slate-100">
                          <input
                            type="color"
                            aria-label="Custom Form Field Color"
                            value={normalizedFieldColor}
                            onChange={(e) =>
                              onChangeTempFormFieldColor?.(e.target.value.toUpperCase())
                            }
                            className="w-8 h-6 rounded border border-slate-300 cursor-pointer p-0 bg-white shrink-0"
                          />
                          <span className="text-[11px] font-mono text-slate-600 select-all">
                            {normalizedFieldColor}
                          </span>
                        </div>

                        <p className="text-[10px] leading-snug text-slate-500">
                          Applies to all HezPDF &amp; imported form fields. Temporary only — not printed or saved when flattened.
                        </p>
                      </div>
                    );
                  }}
                </OverlayPortal>
              </div>
            </RibbonGroup>

            {/* 6. Double-Click behavior in Create Form mode */}
            <RibbonGroup
              label="Double-Click"
              title="Choose what double-clicking a form field does in Create Form mode (Alt+Click always performs the opposite action)"
            >
              <div
                data-search-target="ribbon-form-double-click"
                role="radiogroup"
                aria-label="Double-Click behavior in Create Form mode"
                className="flex flex-col justify-center gap-[2px] h-[62px] px-0.5"
              >
                <span className="text-[9.5px] font-semibold uppercase tracking-wide text-slate-400 leading-none mb-[1px]">
                  Double-Click
                </span>
                {(
                  [
                    {
                      id: 'double-click' as const,
                      main: 'Test / use field',
                      sub: 'Alt+Click for Properties',
                      title:
                        'Double-click a form field to type text, toggle check/radio, pick dropdown/list items, or edit button caption. Alt+Click opens Field Properties.',
                    },
                    {
                      id: 'alt-click' as const,
                      main: 'Open Properties',
                      sub: 'Alt+Click to test / use',
                      title:
                        'Double-click a form field to open Field Properties. Alt+Click tests/uses the field right inside Create Form mode.',
                    },
                  ] as const
                ).map((item) => {
                  const checked = formModeEditTrigger === item.id;
                  return (
                    <label
                      key={item.id}
                      title={item.title}
                      className="flex items-start gap-1.5 cursor-pointer select-none whitespace-nowrap"
                    >
                      <input
                        type="radio"
                        name="ribbon-form-double-click-trigger"
                        value={item.id}
                        checked={checked}
                        onChange={() => onChangeFormModeEditTrigger?.(item.id)}
                        className="w-3 h-3 mt-[1px] m-0 accent-indigo-600 cursor-pointer shrink-0"
                      />
                      <span className="flex flex-col">
                        <span
                          className={`text-[10.5px] font-medium leading-[1.15] ${
                            checked ? 'text-indigo-700 font-semibold' : 'text-slate-700'
                          }`}
                        >
                          {item.main}
                        </span>
                        <span className="text-[9px] text-slate-400 leading-[1.1]">
                          {item.sub}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </RibbonGroup>

            {/* 7. Non-Form Annotations */}
            <RibbonGroup
              label="Non-Form Annotations"
              title="Controls how non-form annotations like text, shapes, and highlights behave while editing form fields"
              isLast
            >
              <div
                data-search-target="ribbon-form-non-form-lock"
                role="radiogroup"
                aria-label="Controls how non-form annotations like text, shapes, and highlights behave while editing form fields"
                className="flex flex-col justify-center gap-[2px] h-[62px] px-0.5"
              >
                <span className="text-[9.5px] font-semibold uppercase tracking-wide text-slate-400 leading-none mb-[1px]">
                  Non-Form Annotations
                </span>
                {(
                  [
                    {
                      mode: 'locked' as const,
                      label: 'Locked (dimmed)',
                      title:
                        '30% opacity — non-form annotations cannot be clicked, selected, or moved while editing form fields',
                    },
                    {
                      mode: 'dimmed' as const,
                      label: 'Dimmed (editable)',
                      title:
                        '30% opacity — non-form annotations stay muted but remain selectable and editable',
                    },
                    {
                      mode: 'editable' as const,
                      label: 'Normal (editable)',
                      title:
                        '100% opacity — non-form annotations remain fully visible, selectable, and editable',
                    },
                  ] as const
                ).map((item) => {
                  const checked = formModeOtherMarkupsMode === item.mode;
                  return (
                    <label
                      key={item.mode}
                      title={item.title}
                      className={`flex items-center gap-1.5 text-[10.5px] leading-tight whitespace-nowrap cursor-pointer select-none ${
                        checked
                          ? 'font-semibold text-indigo-700'
                          : 'font-medium text-slate-700 hover:text-slate-950'
                      }`}
                    >
                      <input
                        type="radio"
                        name="ribbon-non-form-annotations"
                        value={item.mode}
                        checked={checked}
                        onChange={() => onChangeFormModeOtherMarkupsMode?.(item.mode)}
                        className="w-3 h-3 m-0 accent-indigo-600 cursor-pointer shrink-0"
                      />
                      <span>{item.label}</span>
                    </label>
                  );
                })}
              </div>
            </RibbonGroup>
          </>
        )}
        </div>
        {canScrollRibbonRight && (
          <div className="pointer-events-none absolute inset-y-0 right-0 z-10 flex items-start pt-2 pr-1 pl-4 bg-gradient-to-l from-white via-white/95 to-transparent">
            <button
              type="button"
              aria-label="Scroll ribbon right"
              title="Scroll ribbon right"
              onClick={() => scrollRibbonBy(240)}
              className="pointer-events-auto flex items-center justify-center w-6 h-9 rounded-md bg-white/95 border border-slate-200/90 shadow-sm text-slate-600 hover:text-blue-700 hover:bg-blue-50 hover:border-blue-300 transition-colors cursor-pointer"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        )}
        {canEnterReadingMode && onEnterReadingMode && (
          <button
            type="button"
            data-search-target="ribbon-reading-mode"
            aria-label="Unpin ribbon"
            title="Unpin ribbon"
            onClick={onEnterReadingMode}
            className="absolute right-0 bottom-0 z-20 w-[18px] h-[16px] flex items-center justify-center rounded-tl border-t border-l border-slate-200/90 bg-white/95 text-slate-500 hover:bg-blue-50 hover:text-blue-600 hover:border-blue-300 transition-colors cursor-pointer"
          >
            <Pin className="w-3 h-3" />
          </button>
        )}
      </div>

      {/* Subtle Non-Flat Form Mode Indicator Strip */}
      {isFormMode && (
        <div className="px-3 py-1 bg-indigo-50/85 border-t border-indigo-200/80 flex items-center justify-between gap-2 text-[11px] text-indigo-900 select-none">
          <div className="flex items-center gap-2">
            <FormInput className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
            <span className="font-medium">
              Form Mode — Saving keeps form fields interactive (not flattened) for others to fill out.
            </span>
          </div>
        </div>
      )}

      {/* Contextual Measure Scale Bar on Home tab */}
      {activeTab === 'home' && ctx.showDistanceScale && (
        <div className="px-3 py-1.5 bg-blue-50/70 border-t border-blue-200/80 flex items-center justify-between gap-3 overflow-x-auto">
          <div className="flex items-center gap-2.5 text-xs text-slate-700 whitespace-nowrap">
            <Ruler className="w-3.5 h-3.5 text-blue-600 shrink-0" />
            <span className="font-semibold text-blue-900">Measure Scale:</span>
            {renderDistanceScaleInputs(true)}

            <div className="w-px h-4 bg-blue-200 mx-0.5" />

            <select
              aria-label="Measurement Display Format"
              title={
                measureDisplayModeSummary.isMixed
                  ? `Mixed display formats: ${measureDisplayModeSummary.tooltipList}`
                  : 'Measurement Display Format'
              }
              value={
                measureDisplayModeSummary.isMixed
                  ? '__mixed__'
                  : effectiveMeasureSettings.displayMode
              }
              onChange={(e) => {
                if (e.target.value === '__mixed__') return;
                onMeasureSettingsChange({
                  displayMode: e.target.value as 'decimal' | 'fraction',
                });
              }}
              className={`px-1.5 py-0.5 text-[11px] bg-white border border-slate-300 rounded ${
                measureDisplayModeSummary.isMixed ? 'text-slate-500 italic' : 'text-slate-800'
              }`}
            >
              {measureDisplayModeSummary.isMixed && (
                <option value="__mixed__" disabled>
                  Mixed
                </option>
              )}
              <option value="decimal">Decimal</option>
              <option value="fraction">
                {!measureRealUnitSummary.isMixed && effectiveDistanceScale.realUnit === 'ft'
                  ? "Fractions (ft' in\")"
                  : 'Fractions'}
              </option>
            </select>

            {showMeasureFractionSelect && (
              <select
                aria-label="Fraction Rounding"
                title={
                  measureFractionPrecSummary.isMixed
                    ? `Mixed fraction rounding: ${measureFractionPrecSummary.tooltipList}`
                    : 'Fraction Rounding Precision'
                }
                value={
                  measureFractionPrecSummary.isMixed
                    ? '__mixed__'
                    : selectedFractionMeasureAnnots.length > 0 && measureFractionPrecSummary.value
                    ? measureFractionPrecSummary.value
                    : effectiveMeasureSettings.fractionPrecision
                }
                onChange={(e) => {
                  if (e.target.value === '__mixed__') return;
                  onMeasureSettingsChange({
                    fractionPrecision: e.target.value as FractionPrecision,
                  });
                }}
                className={`px-1.5 py-0.5 text-[11px] bg-white border border-slate-300 rounded ${
                  measureFractionPrecSummary.isMixed ? 'text-slate-500 italic' : 'text-slate-800'
                }`}
              >
                {measureFractionPrecSummary.isMixed && (
                  <option value="__mixed__" disabled>
                    Mixed
                  </option>
                )}
                {FRACTION_PRECISION_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              data-measure-adv-trigger="true"
              onClick={(e) => {
                setMeasureAdvPos(computeFixedPos(e.currentTarget, 340));
                setMeasureAdvOpen((v) => !v);
              }}
              className={`flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-semibold transition-colors ${
                measureAdvOpen
                  ? 'bg-blue-600 border-blue-600 text-white'
                  : 'bg-white border-blue-300 text-blue-700 hover:bg-blue-100/70'
              }`}
            >
              <SlidersHorizontal className="w-3 h-3" />
              <span>Advanced...</span>
            </button>
          </div>
          <span className="hidden xl:inline text-[11px] text-slate-500 whitespace-nowrap">
            Drag between two points on any page to measure in{' '}
            <strong className="font-mono text-slate-700">
              {measureRealUnitSummary.isMixed ? 'mixed units' : effectiveDistanceScale.realUnit}
            </strong>
          </span>
        </div>
      )}

      {/* Measure Advanced Settings Submenu Popover (shared across Home & Tool Format tabs) */}
      <OverlayPortal id="ribbon-measure-adv-popover" open={measureAdvOpen && ctx.showDistanceScale}>
        {({ zIndex, bringToFront }) => (
          <div
            ref={measureAdvMenuRef}
            onPointerDownCapture={bringToFront}
            style={{
              top: Math.min(measureAdvPos.top, window.innerHeight - 390),
              left: Math.max(8, Math.min(measureAdvPos.left, window.innerWidth - 356)),
              zIndex,
            }}
            className="fixed w-[348px] bg-white border border-slate-200 rounded-lg shadow-2xl p-3.5 space-y-3 text-left whitespace-normal"
          >
          <div className="flex items-center justify-between border-b border-slate-100 pb-2">
            <div className="flex items-center gap-1.5">
              <Ruler className="w-4 h-4 text-blue-600" />
              <span className="text-xs font-semibold text-slate-900">
                Measure Advanced Settings
              </span>
            </div>
            <button
              type="button"
              onClick={() => setMeasureAdvOpen(false)}
              className="text-[11px] font-medium text-slate-500 hover:text-slate-800 px-1.5 py-0.5 rounded hover:bg-slate-100"
            >
              Done
            </button>
          </div>

          {/* 1. Scale Calibration */}
          <div className="space-y-1.5">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              Measurement Scale
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {renderDistanceScaleInputs(true)}
            </div>
          </div>

          {/* 2. Display Format & Rounding */}
          <div className="space-y-1.5 border-t border-slate-100 pt-2.5">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              Number Display & Precision
            </span>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                aria-pressed={
                  measureDisplayModeSummary.isMixed
                    ? 'mixed'
                    : effectiveMeasureSettings.displayMode === 'decimal'
                }
                title={
                  measureDisplayModeSummary.isMixed
                    ? `Mixed display formats: ${measureDisplayModeSummary.tooltipList}`
                    : undefined
                }
                onClick={() => onMeasureSettingsChange({ displayMode: 'decimal' })}
                className={`relative overflow-hidden rounded border text-[11px] font-medium transition-colors ${
                  measureDisplayModeSummary.isMixed
                    ? 'ribbon-mixed-toggle'
                    : effectiveMeasureSettings.displayMode === 'decimal'
                    ? 'bg-blue-50 border-blue-500 text-blue-700 font-semibold'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                }`}
              >
                <MixedDiagonalToggleContent
                  mixed={measureDisplayModeSummary.isMixed}
                  className="flex items-center justify-center py-1.5 px-2"
                >
                  Decimal ({measureRealUnitSummary.isMixed ? 'mixed' : effectiveDistanceScale.realUnit})
                </MixedDiagonalToggleContent>
              </button>
              <button
                type="button"
                aria-pressed={
                  measureDisplayModeSummary.isMixed
                    ? 'mixed'
                    : effectiveMeasureSettings.displayMode === 'fraction'
                }
                title={
                  measureDisplayModeSummary.isMixed
                    ? `Mixed display formats: ${measureDisplayModeSummary.tooltipList}`
                    : undefined
                }
                onClick={() => onMeasureSettingsChange({ displayMode: 'fraction' })}
                className={`relative overflow-hidden rounded border text-[11px] font-medium transition-colors ${
                  measureDisplayModeSummary.isMixed
                    ? 'ribbon-mixed-toggle'
                    : effectiveMeasureSettings.displayMode === 'fraction'
                    ? 'bg-blue-50 border-blue-500 text-blue-700 font-semibold'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                }`}
              >
                <MixedDiagonalToggleContent
                  mixed={measureDisplayModeSummary.isMixed}
                  className="flex items-center justify-center py-1.5 px-2"
                >
                  {!measureRealUnitSummary.isMixed && effectiveDistanceScale.realUnit === 'ft'
                    ? "Fractions (ft' in\")"
                    : 'Fractions'}
                </MixedDiagonalToggleContent>
              </button>
            </div>

            {showMeasureFractionSelect && (
              <label className="flex items-center justify-between gap-2 text-[11px] text-slate-700 pt-0.5">
                <span>
                  {!measureRealUnitSummary.isMixed && effectiveDistanceScale.realUnit === 'ft'
                    ? 'Round inches to:'
                    : 'Round fraction to:'}
                </span>
                <select
                  title={
                    measureFractionPrecSummary.isMixed
                      ? `Mixed fraction rounding: ${measureFractionPrecSummary.tooltipList}`
                      : undefined
                  }
                  value={
                    measureFractionPrecSummary.isMixed
                      ? '__mixed__'
                      : selectedFractionMeasureAnnots.length > 0 && measureFractionPrecSummary.value
                      ? measureFractionPrecSummary.value
                      : effectiveMeasureSettings.fractionPrecision
                  }
                  onChange={(e) => {
                    if (e.target.value === '__mixed__') return;
                    onMeasureSettingsChange({
                      fractionPrecision: e.target.value as FractionPrecision,
                    });
                  }}
                  className={`px-2 py-1 text-xs bg-slate-50 border border-slate-300 rounded ${
                    measureFractionPrecSummary.isMixed ? 'text-slate-500 italic' : 'text-slate-800'
                  }`}
                >
                  {measureFractionPrecSummary.isMixed && (
                    <option value="__mixed__" disabled>
                      Mixed
                    </option>
                  )}
                  {FRACTION_PRECISION_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>

          {/* 3. Text Size & Zoom Behavior */}
          <div className="space-y-1.5 border-t border-slate-100 pt-2.5">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              Text Size & Zoom Scaling
            </span>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-slate-700">
                {!measureScaleWithZoomToggle.isMixed && !effectiveMeasureSettings.scaleWithZoom && !isMeasureFontMixed
                  ? `Text Size (${formatTrimmedNumber(effectiveMeasureFontSizePt)}pt @ ${Math.round(scale * 100)}%):`
                  : 'Text Size:'}
              </span>
              <div ref={measureAdvFontRef} className="relative">
                <div
                  onMouseDown={(e) => {
                    const target = e.target as HTMLElement;
                    if (target.closest('button') || target === measureAdvFontInputRef.current) return;
                    e.preventDefault();
                    measureAdvFontInputRef.current?.focus();
                  }}
                  title={
                    isMeasureFontMixed
                      ? `Mixed measurement text sizes: ${measureFontSizeSummary.tooltipList} pt`
                      : 'Measurement Text Size (pt) — click to type or choose a preset'
                  }
                  className="flex items-center gap-1 px-2 py-1 bg-slate-50 border border-slate-300 hover:bg-white focus-within:border-blue-500 focus-within:ring-1 focus-within:ring-blue-500/30 focus-within:bg-white rounded cursor-text"
                >
                  <input
                    ref={measureAdvFontInputRef}
                    type="text"
                    inputMode="decimal"
                    placeholder="—"
                    aria-label="Measurement Text Size"
                    value={
                      measureAdvFontFocused
                        ? measureAdvFontDraft
                        : isMeasureFontMixed
                        ? ''
                        : `${formatTrimmedNumber(effectiveMeasureFontSizePt)}pt`
                    }
                    onFocus={(e) => {
                      const inputEl = e.currentTarget;
                      measureAdvFontCancelBlurRef.current = false;
                      setMeasureAdvFontDraft(
                        isMeasureFontMixed ? '' : formatTrimmedNumber(effectiveMeasureFontSizePt)
                      );
                      setMeasureAdvFontFocused(true);
                      window.requestAnimationFrame(() => {
                        if (document.activeElement === inputEl) {
                          inputEl.select();
                        }
                      });
                    }}
                    onChange={(e) => setMeasureAdvFontDraft(e.target.value)}
                    onBlur={() => {
                      setMeasureAdvFontFocused(false);
                      if (measureAdvFontCancelBlurRef.current) {
                        measureAdvFontCancelBlurRef.current = false;
                        setMeasureAdvFontDraft(
                          isMeasureFontMixed ? '' : formatTrimmedNumber(effectiveMeasureFontSizePt)
                        );
                        return;
                      }
                      commitMeasureFontSizeDraft(measureAdvFontDraft, setMeasureAdvFontDraft);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        e.stopPropagation();
                        measureAdvFontCancelBlurRef.current = false;
                        commitMeasureFontSizeDraft(measureAdvFontDraft, setMeasureAdvFontDraft);
                        setMeasureAdvFontOpen(false);
                        (e.currentTarget as HTMLInputElement).blur();
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        measureAdvFontCancelBlurRef.current = true;
                        setMeasureAdvFontDraft(
                          isMeasureFontMixed ? '' : formatTrimmedNumber(effectiveMeasureFontSizePt)
                        );
                        setMeasureAdvFontOpen(false);
                        (e.currentTarget as HTMLInputElement).blur();
                      }
                    }}
                    className="ribbon-seamless-input w-[46px] min-w-0 bg-transparent border-0 outline-none p-0 m-0 text-xs font-mono tabular-nums leading-none text-slate-800 placeholder:text-slate-400"
                  />
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={(e) => {
                      setMeasureAdvFontPos(
                        computeFixedPos(measureAdvFontRef.current || e.currentTarget, 112)
                      );
                      setMeasureAdvFontOpen((v) => !v);
                    }}
                    aria-label="Measurement Text Size presets"
                    className="p-0 bg-transparent border-0 flex items-center justify-center text-slate-400 hover:text-slate-600 shrink-0"
                  >
                    <ChevronDown className="w-3 h-3" />
                  </button>
                </div>

                <OverlayPortal id="ribbon-measure-adv-font-size-menu" open={measureAdvFontOpen}>
                  {({ zIndex, bringToFront }) => (
                    <div
                      ref={measureAdvFontMenuRef}
                      data-ribbon-popover="true"
                      onMouseDownCapture={handleToolbarMouseDownCapture}
                      onPointerDownCapture={bringToFront}
                      style={{ top: measureAdvFontPos.top, left: measureAdvFontPos.left, zIndex }}
                      className="fixed w-28 max-h-64 overflow-y-auto bg-white border border-slate-200 rounded-md shadow-xl py-1"
                    >
                      {FONT_SIZE_OPTIONS.map((sz) => (
                        <button
                          key={sz}
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            measureAdvFontCancelBlurRef.current = true;
                            onMeasureSettingsChange({ fontSize: sz });
                            setMeasureAdvFontDraft(formatTrimmedNumber(sz));
                            setMeasureAdvFontOpen(false);
                            measureAdvFontInputRef.current?.blur();
                          }}
                          className={`w-full px-2.5 py-1.5 text-left text-xs font-mono tabular-nums hover:bg-blue-50 hover:text-blue-700 ${
                            !isMeasureFontMixed && Math.abs(effectiveMeasureFontSizePt - sz) < 0.0005
                              ? 'bg-blue-50 text-blue-700 font-semibold'
                              : 'text-slate-700'
                          }`}
                        >
                          {sz} pt
                        </button>
                      ))}
                    </div>
                  )}
                </OverlayPortal>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                aria-pressed={
                  measureScaleWithZoomToggle.isMixed
                    ? 'mixed'
                    : selectedMeasureAnnots.length > 0
                    ? measureScaleWithZoomToggle.allOn
                    : Boolean(effectiveMeasureSettings.scaleWithZoom)
                }
                title={
                  measureScaleWithZoomToggle.isMixed
                    ? `Fixed to PDF (Mixed — ${measureScaleWithZoomToggle.onCount} of ${measureScaleWithZoomToggle.totalCount} enabled)`
                    : 'Fixed to PDF — Typical for printing: text remains locked to PDF geometry and scales with zoom.'
                }
                onClick={() => onMeasureSettingsChange({ scaleWithZoom: true })}
                className={`relative overflow-hidden rounded border text-left transition-colors ${
                  measureScaleWithZoomToggle.isMixed
                    ? 'ribbon-mixed-toggle'
                    : (selectedMeasureAnnots.length > 0
                        ? measureScaleWithZoomToggle.allOn
                        : effectiveMeasureSettings.scaleWithZoom)
                    ? 'bg-blue-50 border-blue-500 text-blue-700'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                }`}
              >
                <MixedDiagonalToggleContent
                  mixed={measureScaleWithZoomToggle.isMixed}
                  className="block py-1.5 px-2 text-left"
                >
                  <div className={`text-[11px] leading-tight ${!measureScaleWithZoomToggle.isMixed && effectiveMeasureSettings.scaleWithZoom ? 'font-semibold' : 'font-medium'}`}>
                    Fixed to PDF
                  </div>
                  <div
                    className={`text-[9px] mt-0.5 ${
                      measureScaleWithZoomToggle.isMixed ? 'opacity-75' : 'text-slate-500'
                    }`}
                  >
                    Typical for printing
                  </div>
                </MixedDiagonalToggleContent>
              </button>
              <button
                type="button"
                aria-pressed={
                  measureScaleWithZoomToggle.isMixed
                    ? 'mixed'
                    : selectedMeasureAnnots.length > 0
                    ? !measureScaleWithZoomToggle.someOn
                    : !effectiveMeasureSettings.scaleWithZoom
                }
                title={
                  measureScaleWithZoomToggle.isMixed
                    ? `Fixed size on screen (Mixed — ${measureScaleWithZoomToggle.totalCount - measureScaleWithZoomToggle.onCount} of ${measureScaleWithZoomToggle.totalCount} enabled)`
                    : 'Fixed size on screen — Not for printing: text stays a fixed pixel size regardless of zoom.'
                }
                onClick={() => onMeasureSettingsChange({ scaleWithZoom: false })}
                className={`relative overflow-hidden rounded border text-left transition-colors ${
                  measureScaleWithZoomToggle.isMixed
                    ? 'ribbon-mixed-toggle'
                    : (selectedMeasureAnnots.length > 0
                        ? !measureScaleWithZoomToggle.someOn
                        : !effectiveMeasureSettings.scaleWithZoom)
                    ? 'bg-blue-50 border-blue-500 text-blue-700'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                }`}
              >
                <MixedDiagonalToggleContent
                  mixed={measureScaleWithZoomToggle.isMixed}
                  className="block py-1.5 px-2 text-left"
                >
                  <div className={`text-[11px] leading-tight ${!measureScaleWithZoomToggle.isMixed && !effectiveMeasureSettings.scaleWithZoom ? 'font-semibold' : 'font-medium'}`}>
                    Fixed size on screen
                  </div>
                  <div
                    className={`text-[9px] mt-0.5 ${
                      measureScaleWithZoomToggle.isMixed ? 'opacity-75' : 'text-slate-500'
                    }`}
                  >
                    Not for printing
                  </div>
                </MixedDiagonalToggleContent>
              </button>
            </div>
          </div>

          {/* 4. Text Rotation & Page Rotation Fix */}
          <div className="space-y-2 border-t border-slate-100 pt-2.5">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              Text Orientation & Page Rotation
            </span>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                aria-pressed={
                  measureRotateWithLineToggle.isMixed
                    ? 'mixed'
                    : selectedMeasureAnnots.length > 0
                    ? measureRotateWithLineToggle.allOn
                    : effectiveMeasureSettings.textRotationMode === 'line'
                }
                title={
                  measureRotateWithLineToggle.isMixed
                    ? `Rotate Along Line (Mixed — ${measureRotateWithLineToggle.onCount} of ${measureRotateWithLineToggle.totalCount} enabled)`
                    : undefined
                }
                onClick={() => onMeasureSettingsChange({ textRotationMode: 'line' })}
                className={`relative overflow-hidden rounded border text-[11px] font-medium transition-colors ${
                  measureRotateWithLineToggle.isMixed
                    ? 'ribbon-mixed-toggle'
                    : (selectedMeasureAnnots.length > 0
                        ? measureRotateWithLineToggle.allOn
                        : effectiveMeasureSettings.textRotationMode === 'line')
                    ? 'bg-blue-50 border-blue-500 text-blue-700 font-semibold'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                }`}
              >
                <MixedDiagonalToggleContent
                  mixed={measureRotateWithLineToggle.isMixed}
                  className="flex items-center justify-center py-1.5 px-2"
                >
                  Rotate Along Line
                </MixedDiagonalToggleContent>
              </button>
              <button
                type="button"
                aria-pressed={
                  measureRotateWithLineToggle.isMixed
                    ? 'mixed'
                    : selectedMeasureAnnots.length > 0
                    ? !measureRotateWithLineToggle.someOn
                    : effectiveMeasureSettings.textRotationMode === 'upright'
                }
                title={
                  measureRotateWithLineToggle.isMixed
                    ? `Always Upright (Mixed — ${measureRotateWithLineToggle.totalCount - measureRotateWithLineToggle.onCount} of ${measureRotateWithLineToggle.totalCount} enabled)`
                    : undefined
                }
                onClick={() => onMeasureSettingsChange({ textRotationMode: 'upright' })}
                className={`relative overflow-hidden rounded border text-[11px] font-medium transition-colors ${
                  measureRotateWithLineToggle.isMixed
                    ? 'ribbon-mixed-toggle'
                    : (selectedMeasureAnnots.length > 0
                        ? !measureRotateWithLineToggle.someOn
                        : effectiveMeasureSettings.textRotationMode === 'upright')
                    ? 'bg-blue-50 border-blue-500 text-blue-700 font-semibold'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                }`}
              >
                <MixedDiagonalToggleContent
                  mixed={measureRotateWithLineToggle.isMixed}
                  className="flex items-center justify-center py-1.5 px-2"
                >
                  Always Upright
                </MixedDiagonalToggleContent>
              </button>
            </div>

            <label
              title={
                measureRecalcOnRotateToggle.isMixed
                  ? `Fix measurement text on page rotation (Mixed — ${measureRecalcOnRotateToggle.onCount} of ${measureRecalcOnRotateToggle.totalCount} enabled)`
                  : undefined
              }
              className="flex items-start gap-2 pt-1 cursor-pointer select-none"
            >
              <input
                type="checkbox"
                ref={(el) => {
                  if (el) el.indeterminate = measureRecalcOnRotateToggle.isMixed;
                }}
                checked={
                  selectedMeasureAnnots.length > 0
                    ? measureRecalcOnRotateToggle.allOn
                    : Boolean(effectiveMeasureSettings.recalculateOnRotate)
                }
                onChange={() => {
                  const curAllOn =
                    selectedMeasureAnnots.length > 0
                      ? measureRecalcOnRotateToggle.allOn
                      : Boolean(effectiveMeasureSettings.recalculateOnRotate);
                  onMeasureSettingsChange({ recalculateOnRotate: !curAllOn });
                }}
                className="w-3.5 h-3.5 mt-0.5 accent-blue-600 rounded shrink-0"
              />
              <span className="text-[11px] text-slate-700 leading-snug">
                Fix measurement text rendering when PDF page is rotated
              </span>
            </label>
          </div>
        </div>
        )}
      </OverlayPortal>

      {/* Auto-Grow Print Margin Settings Popover */}
      <OverlayPortal
        id="ribbon-autogrow-margin-popover"
        open={autoGrowMarginOpen && ctx.showTextboxAutoGrow}
      >
        {({ zIndex, bringToFront }) => {
          const printerDetectedMarginsIn = resolvePrinterDetectedMarginsIn(activePrinterMarginInfo);
          const printerMarginSummary = formatPrintMarginsSummary(printerDetectedMarginsIn);
          const subDisabled = !printMarginSettings.respectPrintMargins;

          return (
            <div
              ref={autoGrowMarginMenuRef}
              data-ribbon-popover="true"
              onMouseDownCapture={handleToolbarMouseDownCapture}
              onPointerDownCapture={bringToFront}
              style={{
                top: Math.max(8, Math.min(autoGrowMarginPos.top, window.innerHeight - 430)),
                left: Math.max(8, Math.min(autoGrowMarginPos.left, window.innerWidth - 304)),
                zIndex,
              }}
              className="fixed w-[296px] bg-white border border-slate-200 rounded-lg shadow-2xl p-3 space-y-2.5 text-left whitespace-normal"
            >
              <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                <div className="flex items-center gap-1.5">
                  <SquareDashed className="w-3.5 h-3.5 text-amber-600" />
                  <span className="text-xs font-semibold text-slate-900">
                    Print Margin Bounds
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setAutoGrowMarginOpen(false)}
                  className="text-[11px] font-medium text-slate-500 hover:text-slate-800 px-1.5 py-0.5 rounded hover:bg-slate-100"
                >
                  Done
                </button>
              </div>

              {/* 1. Primary Toggle: Respect print margins */}
              <label className="flex items-start gap-2 cursor-pointer select-none p-1.5 rounded hover:bg-slate-50 border border-slate-100">
                <input
                  type="checkbox"
                  checked={printMarginSettings.respectPrintMargins}
                  onChange={(e) =>
                    onChangePrintMarginSettings?.({
                      ...printMarginSettings,
                      respectPrintMargins: e.target.checked,
                    })
                  }
                  className="w-3.5 h-3.5 mt-0.5 accent-amber-600 rounded shrink-0"
                />
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold text-slate-800">
                    Respect print margins
                  </div>
                  <div className="text-[10px] text-slate-500 leading-snug">
                    Clamp Text Box Auto-Grow at the printable page margins instead of the paper edge.
                  </div>
                </div>
              </label>

              {/* 2. Source & Margin Sub-settings (disabled when respectPrintMargins is off) */}
              <div
                aria-disabled={subDisabled}
                className={`space-y-2 rounded-md border border-slate-200 bg-slate-50/70 p-2 transition-opacity ${
                  subDisabled ? 'opacity-50 pointer-events-none select-none' : ''
                }`}
              >
                <div className="space-y-1.5">
                  <div className="grid grid-cols-2 gap-1 p-0.5 rounded-md bg-white border border-slate-200">
                    <button
                      type="button"
                      disabled={subDisabled}
                      onClick={() =>
                        onChangePrintMarginSettings?.({
                          ...printMarginSettings,
                          source: 'printer',
                        })
                      }
                      className={`px-2 py-1 text-[11px] font-medium rounded transition-colors cursor-pointer ${
                        printMarginSettings.source === 'printer'
                          ? 'bg-blue-50 text-blue-700 shadow-2xs border border-blue-200/80'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      From Printer
                    </button>
                    <button
                      type="button"
                      disabled={subDisabled}
                      onClick={() =>
                        onChangePrintMarginSettings?.({
                          ...printMarginSettings,
                          source: 'custom',
                          customMarginsIn: resolveCustomMarginsForSwitch(printMarginSettings),
                        })
                      }
                      className={`px-2 py-1 text-[11px] font-medium rounded transition-colors cursor-pointer ${
                        printMarginSettings.source === 'custom'
                          ? 'bg-blue-50 text-blue-700 shadow-2xs border border-blue-200/80'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Custom
                    </button>
                  </div>

                  <p className="text-[11px] text-blue-700/90 leading-snug tabular-nums px-0.5">
                    Margin detected from printer: {printerMarginSummary}
                  </p>
                </div>

                <div className="p-2 rounded-md bg-white border border-slate-200">
                  <PrintMarginInputsGrid
                    margins={
                      printMarginSettings.source === 'custom'
                        ? printMarginSettings.customMarginsIn
                        : printerDetectedMarginsIn
                    }
                    linkTopBottom={printMarginSettings.linkTopBottom}
                    linkLeftRight={printMarginSettings.linkLeftRight}
                    linkAll={printMarginSettings.linkAll}
                    disabled={subDisabled}
                    compact
                    onChangeMargins={(nextMargins) =>
                      onChangePrintMarginSettings?.({
                        ...printMarginSettings,
                        source: 'custom',
                        customMarginsIn: nextMargins,
                      })
                    }
                    onChangeLinks={(nextLinks, syncedMargins) =>
                      onChangePrintMarginSettings?.({
                        ...printMarginSettings,
                        ...(syncedMargins
                          ? {
                              source: 'custom',
                              customMarginsIn: syncedMargins,
                            }
                          : {}),
                        linkTopBottom: nextLinks.linkTopBottom,
                        linkLeftRight: nextLinks.linkLeftRight,
                        linkAll: nextLinks.linkAll,
                        customLinked: nextLinks.linkAll,
                      })
                    }
                  />
                </div>

                <div className="flex items-center justify-between gap-2 text-[10px] text-slate-500 px-0.5">
                  <span
                    className="truncate"
                    title={activePrinterMarginInfo?.printerName || 'System Default Printer'}
                  >
                    {activePrinterMarginInfo?.printerName || 'System Default Printer'}
                  </span>
                  <button
                    type="button"
                    disabled={subDisabled}
                    onClick={() => {
                      setAutoGrowMarginOpen(false);
                      onOpenPrintMarginSettings?.();
                    }}
                    className="text-[10px] font-medium text-blue-700 hover:text-blue-800 hover:underline shrink-0 cursor-pointer"
                  >
                    Print dialog...
                  </button>
                </div>
              </div>

              {/* 3. Always show margins (always enabled) */}
              <div className="border-t border-slate-100 pt-2 space-y-1.5">
                <label className="flex items-center gap-2 cursor-pointer select-none px-1 py-0.5 rounded hover:bg-slate-50">
                  <input
                    type="checkbox"
                    checked={printMarginSettings.alwaysShowMargins}
                    onChange={(e) =>
                      onChangePrintMarginSettings?.({
                        ...printMarginSettings,
                        alwaysShowMargins: e.target.checked,
                      })
                    }
                    className="w-3.5 h-3.5 accent-amber-600 rounded shrink-0"
                  />
                  <span className="text-[11px] font-medium text-slate-700">
                    Always show margins
                  </span>
                </label>

                <label className="flex items-center gap-2 cursor-pointer select-none px-1 py-0.5 rounded hover:bg-slate-50">
                  <input
                    type="checkbox"
                    checked={usePrintMarginsAsDefault}
                    onChange={(e) => onToggleUsePrintMarginsAsDefault?.(e.target.checked)}
                    className="w-3.5 h-3.5 accent-blue-600 rounded shrink-0"
                  />
                  <span className="text-[11px] font-medium text-slate-700">
                    Use as default for new documents
                  </span>
                </label>

                <div className="pt-1 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => {
                      setAutoGrowMarginOpen(false);
                      onOpenPrintMarginSettings?.();
                    }}
                    className="text-[11px] font-medium text-blue-600 hover:text-blue-800 hover:underline px-1"
                  >
                    Open Print Margin settings...
                  </button>
                </div>
              </div>
            </div>
          );
        }}
      </OverlayPortal>
      {/* Line Caps Advanced Settings Popover */}
      <OverlayPortal id="ribbon-cap-adv-popover" open={capAdvOpen && ctx.showLineCaps}>
        {({ zIndex, bringToFront }) => (
          <div
            ref={capAdvMenuRef}
            onPointerDownCapture={bringToFront}
            style={{
              top: Math.min(capAdvPos.top, window.innerHeight - 340),
              left: Math.max(8, Math.min(capAdvPos.left, window.innerWidth - 324)),
              zIndex,
            }}
            className="fixed w-[316px] bg-white border border-slate-200 rounded-lg shadow-2xl p-3.5 space-y-3 text-left whitespace-normal"
          >
          <div className="flex items-center justify-between border-b border-slate-100 pb-2">
            <div className="flex items-center gap-1.5">
              <Link className="w-4 h-4 text-blue-600" />
              <span className="text-xs font-semibold text-slate-900">
                Line Caps Settings
                {capScopeTools.length === 1 && (
                  <span className="ml-1 text-blue-700 capitalize">
                    ({formatToolOrTypeLabel(capScopeTools[0])})
                  </span>
                )}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setCapAdvOpen(false)}
              className="text-[11px] font-medium text-slate-500 hover:text-slate-800 px-1.5 py-0.5 rounded hover:bg-slate-100"
            >
              Done
            </button>
          </div>

          {/* 1. Independent Link Controls */}
          <div className="space-y-2">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              Independent Link Controls (Start &amp; End)
            </span>
            <label
              title={
                capTypeLinkToggle.isMixed
                  ? `Link Cap Symbol Choice (Mixed — ${capTypeLinkToggle.onCount} of ${capTypeLinkToggle.totalCount} tools linked)`
                  : 'Keep Start & End cap shapes synchronized'
              }
              className="flex items-start gap-2 cursor-pointer select-none p-1.5 rounded hover:bg-slate-50 border border-slate-100"
            >
              <input
                type="checkbox"
                ref={(el) => {
                  if (el) el.indeterminate = capTypeLinkToggle.isMixed;
                }}
                checked={allCapTypeLinked}
                onChange={() =>
                  onUpdateToolCapLinkSettings(capScopeTools, { linkCapType: !allCapTypeLinked })
                }
                className="w-3.5 h-3.5 mt-0.5 accent-blue-600 rounded shrink-0"
              />
              <div>
                <div className="text-[11px] font-semibold text-slate-800">
                  Link Cap Symbol Choice
                </div>
                <div className="text-[10px] text-slate-500 leading-snug">
                  Keep the Start &amp; End cap shape (e.g. Arrow vs. Dot) synchronized.
                </div>
              </div>
            </label>

            <label
              title={
                capAlignLinkToggle.isMixed
                  ? `Link Edge / Center Setting (Mixed — ${capAlignLinkToggle.onCount} of ${capAlignLinkToggle.totalCount} tools linked)`
                  : 'Keep Edge vs. Center anchor placement synchronized'
              }
              className="flex items-start gap-2 cursor-pointer select-none p-1.5 rounded hover:bg-slate-50 border border-slate-100"
            >
              <input
                type="checkbox"
                ref={(el) => {
                  if (el) el.indeterminate = capAlignLinkToggle.isMixed;
                }}
                checked={allCapAlignLinked}
                onChange={() =>
                  onUpdateToolCapLinkSettings(capScopeTools, { linkCapAlign: !allCapAlignLinked })
                }
                className="w-3.5 h-3.5 mt-0.5 accent-blue-600 rounded shrink-0"
              />
              <div>
                <div className="text-[11px] font-semibold text-slate-800">
                  Link Edge / Center Setting
                </div>
                <div className="text-[10px] text-slate-500 leading-snug">
                  Keep Edge vs. Center anchor placement synchronized between Start &amp; End.
                </div>
              </div>
            </label>
          </div>

          {/* 2. Ribbon Link Button Behavior */}
          <div className="space-y-1.5 border-t border-slate-100 pt-2.5">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              Ribbon Link Button Action
            </span>
            <div className="space-y-1">
              {(
                [
                  {
                    value: 'both' as const,
                    label: 'Both Symbol & Edge/Center',
                    desc: 'Toggles both cap symbol and Edge/Center linking simultaneously',
                  },
                  {
                    value: 'type-only' as const,
                    label: 'Cap Symbol Choice Only',
                    desc: 'Only links or decouples the cap symbol choice',
                  },
                  {
                    value: 'align-only' as const,
                    label: 'Edge / Center Setting Only',
                    desc: 'Only links or decouples the Edge vs. Center setting',
                  },
                ] as const
              ).map((mode) => {
                const active = !isCapActionMixed && primaryCapAction === mode.value;
                const isMixedMode =
                  isCapActionMixed && capActionSummary.uniqueValues.includes(mode.value);
                return (
                  <button
                    key={mode.value}
                    type="button"
                    aria-pressed={isMixedMode ? 'mixed' : active}
                    title={
                      isCapActionMixed
                        ? `Mixed ribbon link actions across selected tools: ${capActionSummary.tooltipList}`
                        : mode.desc
                    }
                    onClick={() =>
                      onUpdateToolCapLinkSettings(capScopeTools, { ribbonButtonAction: mode.value })
                    }
                    className={`relative overflow-hidden w-full text-left rounded border transition-colors ${
                      active
                        ? 'bg-blue-50 border-blue-500 text-blue-800'
                        : isMixedMode
                        ? 'ribbon-mixed-toggle'
                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <MixedDiagonalToggleContent
                      mixed={Boolean(!active && isMixedMode)}
                      className="block px-2.5 py-1.5 text-left"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-semibold">{mode.label}</span>
                        {active && <Check className="w-3.5 h-3.5 text-blue-600 shrink-0" />}
                        {isMixedMode && (
                          <span className="text-[9.5px] italic opacity-80 shrink-0">Mixed</span>
                        )}
                      </div>
                      <div
                        className={`text-[10px] leading-snug mt-0.5 ${
                          !active && isMixedMode ? 'opacity-75' : 'text-slate-500'
                        }`}
                      >
                        {mode.desc}
                      </div>
                    </MixedDiagonalToggleContent>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
        )}
      </OverlayPortal>

      {/* Quick Tag Settings Popover */}
      <OverlayPortal id="ribbon-quick-tag-popover" open={quickTagOpen}>
        {({ zIndex, bringToFront }) => {
          const commitMarginDraft = () => {
            const parsed = parseFloat(quickTagMarginDraft);
            if (!Number.isFinite(parsed) || parsed < 0) {
              setQuickTagMarginDraft(
                quickTagSettings.unit === 'in'
                  ? Number((quickTagSettings.topMarginPt / 72).toFixed(3)).toString()
                  : Number(quickTagSettings.topMarginPt.toFixed(1)).toString()
              );
              return;
            }
            const nextPt = quickTagSettings.unit === 'in' ? parsed * 72 : parsed;
            const clampedPt = Math.max(0, Math.min(720, Math.round(nextPt * 100) / 100));
            onUpdateQuickTagSettings?.({ topMarginPt: clampedPt });
          };

          const commitFontDraft = () => {
            const parsed = parseFloat(quickTagFontDraft);
            if (!Number.isFinite(parsed) || parsed < 6) {
              setQuickTagFontDraft(String(quickTagSettings.fontSize));
              return;
            }
            const clamped = Math.max(6, Math.min(144, Math.round(parsed * 10) / 10));
            onUpdateQuickTagSettings?.({ fontSize: clamped });
          };

          return (
            <div
              ref={quickTagMenuRef}
              onPointerDownCapture={bringToFront}
              style={{
                top: Math.min(quickTagPos.top, window.innerHeight - 310),
                left: Math.max(8, Math.min(quickTagPos.left, window.innerWidth - 276)),
                zIndex,
              }}
              className="fixed w-[268px] bg-white border border-slate-200 rounded-lg shadow-2xl p-3 space-y-3 text-left whitespace-normal"
            >
              <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                <div className="flex items-center gap-1.5">
                  <SlidersHorizontal className="w-3.5 h-3.5 text-blue-600" />
                  <span className="text-xs font-semibold text-slate-900">Tag Settings</span>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onResetQuickTagSettings?.()}
                    title="Reset to defaults (0.5 in, 32 pt, Red, Transparent)"
                    className="inline-flex items-center gap-1 text-[10px] font-medium text-slate-500 hover:text-slate-800 px-1.5 py-0.5 rounded hover:bg-slate-100"
                  >
                    <RotateCcw className="w-2.5 h-2.5" />
                    Reset
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      commitMarginDraft();
                      commitFontDraft();
                      setQuickTagOpen(false);
                    }}
                    className="text-[11px] font-medium text-slate-600 hover:text-slate-900 px-1.5 py-0.5 rounded hover:bg-slate-100"
                  >
                    Done
                  </button>
                </div>
              </div>

              {/* 1. Top Margin */}
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                    Top Margin
                  </span>
                  <span className="text-[10px] text-slate-400 tabular-nums">
                    {quickTagSettings.unit === 'in'
                      ? `${Number(quickTagSettings.topMarginPt.toFixed(1))} pt`
                      : `${Number((quickTagSettings.topMarginPt / 72).toFixed(2))} in`}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    type="number"
                    step={quickTagSettings.unit === 'in' ? '0.05' : '1'}
                    min="0"
                    max={quickTagSettings.unit === 'in' ? '10' : '720'}
                    value={quickTagMarginDraft}
                    onChange={(e) => setQuickTagMarginDraft(e.target.value)}
                    onBlur={commitMarginDraft}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        commitMarginDraft();
                      }
                    }}
                    aria-label="Tag top margin"
                    className="flex-1 h-7 px-2 text-xs border border-slate-300 rounded text-slate-800 bg-white tabular-nums focus:outline-none focus:border-blue-500"
                  />
                  <div className="inline-flex rounded border border-slate-300 overflow-hidden shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        commitMarginDraft();
                        onUpdateQuickTagSettings?.({ unit: 'in' });
                      }}
                      className={`px-2 py-1 text-[11px] font-medium transition-colors ${
                        quickTagSettings.unit === 'in'
                          ? 'bg-blue-600 text-white'
                          : 'bg-white text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      in
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        commitMarginDraft();
                        onUpdateQuickTagSettings?.({ unit: 'pt' });
                      }}
                      className={`px-2 py-1 text-[11px] font-medium border-l border-slate-300 transition-colors ${
                        quickTagSettings.unit === 'pt'
                          ? 'bg-blue-600 text-white'
                          : 'bg-white text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      pt
                    </button>
                  </div>
                </div>
              </div>

              {/* 2. Font Size */}
              <div className="space-y-1">
                <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                  Font Size (pt)
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateQuickTagSettings?.({
                        fontSize: Math.max(6, quickTagSettings.fontSize - 2),
                      })
                    }
                    className="w-7 h-7 flex items-center justify-center rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 text-xs font-semibold"
                    aria-label="Decrease tag font size"
                  >
                    -
                  </button>
                  <input
                    type="number"
                    min="6"
                    max="144"
                    step="1"
                    value={quickTagFontDraft}
                    onChange={(e) => setQuickTagFontDraft(e.target.value)}
                    onBlur={commitFontDraft}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        commitFontDraft();
                      }
                    }}
                    aria-label="Tag font size in points"
                    className="flex-1 h-7 px-2 text-xs text-center border border-slate-300 rounded text-slate-800 bg-white tabular-nums focus:outline-none focus:border-blue-500"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateQuickTagSettings?.({
                        fontSize: Math.min(144, quickTagSettings.fontSize + 2),
                      })
                    }
                    className="w-7 h-7 flex items-center justify-center rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 text-xs font-semibold"
                    aria-label="Increase tag font size"
                  >
                    +
                  </button>
                </div>
              </div>

              {/* 3. Text Color */}
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                    Text Color
                  </span>
                  <span className="text-[10px] font-mono text-slate-400 uppercase">
                    {quickTagSettings.textColor}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  {QUICK_TEXT_COLORS.map((c) => {
                    const active =
                      quickTagSettings.textColor.toUpperCase() === c.toUpperCase();
                    return (
                      <button
                        key={c}
                        type="button"
                        onClick={() => onUpdateQuickTagSettings?.({ textColor: c })}
                        title={c}
                        aria-label={`Set tag color ${c}`}
                        className={`w-5 h-5 rounded border transition-transform ${
                          active
                            ? 'ring-2 ring-blue-500 ring-offset-1 border-slate-400 scale-105'
                            : 'border-slate-300 hover:scale-105'
                        }`}
                        style={{ backgroundColor: c }}
                      />
                    );
                  })}
                  <label
                    title="Custom color"
                    className="ml-auto w-6 h-6 rounded border border-slate-300 overflow-hidden cursor-pointer flex items-center justify-center bg-white hover:border-slate-400"
                  >
                    <input
                      type="color"
                      value={quickTagSettings.textColor}
                      onChange={(e) =>
                        onUpdateQuickTagSettings?.({ textColor: e.target.value })
                      }
                      aria-label="Custom tag text color"
                      className="w-8 h-8 -m-1 cursor-pointer border-0 p-0"
                    />
                  </label>
                </div>
              </div>

              {/* 4. Background */}
              <div className="space-y-1">
                <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                  Background
                </span>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateQuickTagSettings?.({ background: 'transparent' })
                    }
                    className={`px-2 py-1.5 rounded border text-[11px] font-medium transition-colors ${
                      quickTagSettings.background === 'transparent'
                        ? 'bg-blue-50 border-blue-500 text-blue-700'
                        : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    Transparent
                  </button>
                  <button
                    type="button"
                    onClick={() => onUpdateQuickTagSettings?.({ background: 'white' })}
                    className={`px-2 py-1.5 rounded border text-[11px] font-medium transition-colors ${
                      quickTagSettings.background === 'white'
                        ? 'bg-blue-50 border-blue-500 text-blue-700'
                        : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    White
                  </button>
                </div>
              </div>
            </div>
          );
        }}
      </OverlayPortal>

      {/* Lifted Signatures Dropdown OverlayPortal — stays mounted even if Signatures is removed from Home */}
      <OverlayPortal id="ribbon-signature-dropdown" open={sigDropOpen}>
        {({ zIndex, bringToFront }) => (
          <div
            ref={sigMenuRef}
            onPointerDownCapture={bringToFront}
            style={{ top: sigDropPos.top, left: sigDropPos.left, zIndex }}
            className="fixed w-68 bg-white border border-slate-200 rounded-md shadow-2xl py-1.5 text-left select-none"
          >
            <div className="px-3 pb-1 mb-1 border-b border-slate-100 flex items-center justify-between">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Signatures
              </span>
              {activeSignature && (
                <span className="text-[10px] text-slate-400">
                  {Math.round(activeSignature.defaultWidthPt || 150)}×
                  {Math.round(activeSignature.defaultHeightPt || 54)}pt
                </span>
              )}
            </div>

            <div className="max-h-64 overflow-y-auto px-1 space-y-0.5">
              {visibleSignatures.length === 0 ? (
                <div className="px-3 py-3 text-xs text-slate-400 text-center">
                  No visible signatures. Click Edit below to add or show signatures.
                </div>
              ) : (
                visibleSignatures.map((s) => {
                  const isSelected = activeSignature?.id === s.id && activeTool === 'signature';
                  const isCurrent = activeSignature?.id === s.id;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      title={s.label}
                      onClick={() => {
                        onSelectSignature(s);
                        setSigDropOpen(false);
                      }}
                      className={`w-full px-2 py-1.5 rounded flex items-center gap-2.5 text-xs transition-colors ${
                        isSelected
                          ? 'bg-blue-50 text-blue-700 font-semibold'
                          : isCurrent
                          ? 'bg-slate-50 text-slate-800 hover:bg-blue-50/70'
                          : 'text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <div
                        data-pdf-paper="true"
                        className="w-16 h-7 rounded border border-slate-200 bg-white flex items-center justify-center overflow-hidden shrink-0 px-1"
                      >
                        {s.imageDataUrl ? (
                          <img
                            src={s.imageDataUrl}
                            alt={s.label}
                            className="max-w-full max-h-full object-contain pointer-events-none"
                          />
                        ) : (
                          <PenTool className="w-4 h-4 text-slate-400" />
                        )}
                      </div>
                      <div className="flex-1 min-w-0 text-left">
                        <div className="truncate font-medium">{s.label}</div>
                        <div className="text-[10px] text-slate-400 truncate">Signature</div>
                      </div>
                      {isCurrent && <Check className="w-3.5 h-3.5 text-blue-600 shrink-0" />}
                    </button>
                  );
                })
              )}
            </div>

            <div className="mt-1 pt-1 border-t border-slate-100 px-1">
              <button
                type="button"
                onClick={() => {
                  setSigDropOpen(false);
                  onOpenSignaturesModal();
                }}
                className="w-full px-2.5 py-1.5 rounded flex items-center gap-2 text-xs font-medium text-blue-700 hover:bg-blue-50 transition-colors"
              >
                <Edit3 className="w-3.5 h-3.5 shrink-0" />
                <span>Edit Signatures...</span>
              </button>
            </div>
          </div>
        )}
      </OverlayPortal>

      {/* Lifted Stamps Dropdown OverlayPortal — stays mounted even if Stamps is removed from Home */}
      <OverlayPortal id="ribbon-stamp-dropdown" open={stampDropOpen}>
        {({ zIndex, bringToFront }) => {
          const isStampLocked = lockedTool === 'stamp';
          return (
            <div
              ref={stampMenuRef}
              onPointerDownCapture={bringToFront}
              style={{ top: stampDropPos.top, left: stampDropPos.left, zIndex }}
              className="fixed w-72 bg-white border border-slate-200 rounded-md shadow-2xl py-1.5 text-left select-none"
            >
              <div className="px-2.5 pb-1.5 mb-1 border-b border-slate-100 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    Stamps
                  </span>
                  {activeStamp && (
                    <span className="text-[10px] text-slate-400 truncate">
                      {Math.round(activeStamp.defaultWidthPt || 120)}×
                      {Math.round(activeStamp.defaultHeightPt || 30)}pt
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  title={stampLockTooltip}
                  aria-pressed={isStampLocked}
                  onClick={handleToggleStampLockFromMenu}
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-medium transition-colors shrink-0 ${
                    isStampLocked
                      ? 'bg-amber-50 text-amber-700 border-amber-400 hover:bg-amber-100'
                      : lockStampsByDefault
                      ? 'bg-amber-50/50 text-amber-700 border-amber-200 hover:bg-amber-100/70'
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-amber-50 hover:text-amber-700 hover:border-amber-300'
                  }`}
                >
                  {isStampLocked ? (
                    <Lock className="w-2.5 h-2.5" />
                  ) : (
                    <Unlock className="w-2.5 h-2.5" />
                  )}
                  <span>{isStampLocked ? 'Locked' : 'Lock'}</span>
                </button>
              </div>

              <div className="max-h-64 overflow-y-auto px-1 space-y-0.5">
                {visibleStamps.length === 0 ? (
                  <div className="px-3 py-3 text-xs text-slate-400 text-center">
                    No visible stamps. Click Edit below to add or show stamps.
                  </div>
                ) : (
                  visibleStamps.map((s) => {
                    const isSelected = activeStamp?.id === s.id && activeTool === 'stamp';
                    const isCurrent = activeStamp?.id === s.id;
                    const isRowLocked = isSelected && isStampLocked;
                    const symDef = s.symbolId ? getStampSymbolById(s.symbolId) : undefined;
                    const symSubtitle = symDef?.equivLabel
                      ? `Symbol · ${symDef.equivLabel}${
                          symDef.charCode ? ` '${symDef.charCode}'` : ''
                        }`
                      : 'Symbol Stamp';
                    const btnTitle = `${
                      symDef
                        ? `${s.label} — ${symDef.equivLabel || 'Vector Symbol'}${
                            symDef.charCode ? ` (Key '${symDef.charCode}')` : ''
                          }`
                        : s.label
                    } · ${stampLockTooltip}`;
                    return (
                      <div
                        key={s.id}
                        className={`w-full rounded flex items-center gap-1 pr-1 transition-colors ${
                          isRowLocked
                            ? 'bg-amber-50/70 text-blue-700 font-semibold ring-1 ring-inset ring-amber-300'
                            : isSelected
                            ? 'bg-blue-50 text-blue-700 font-semibold'
                            : isCurrent
                            ? 'bg-slate-50 text-slate-800 hover:bg-blue-50/70'
                            : 'text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        <button
                          type="button"
                          title={btnTitle}
                          onClick={(e) => {
                            clearStampCloseTimer();
                            if (e.detail >= 2) {
                              onSelectStamp(s, {
                                lock: true,
                                keepCurrentTab: isStampDropdownFormatTab,
                              });
                              setStampDropOpen(false);
                              return;
                            }
                            onSelectStamp(s, { keepCurrentTab: isStampDropdownFormatTab });
                            stampCloseTimerRef.current = window.setTimeout(() => {
                              stampCloseTimerRef.current = null;
                              setStampDropOpen(false);
                            }, 220);
                          }}
                          onDoubleClick={(e) => {
                            e.preventDefault();
                            clearStampCloseTimer();
                            onSelectStamp(s, {
                              lock: true,
                              keepCurrentTab: isStampDropdownFormatTab,
                            });
                            setStampDropOpen(false);
                          }}
                          className="flex-1 min-w-0 px-2 py-1.5 flex items-center gap-2.5 text-xs text-left"
                        >
                          <div
                            data-pdf-paper="true"
                            className="w-16 h-7 rounded border border-slate-200 bg-white flex items-center justify-center overflow-hidden shrink-0 px-1"
                          >
                            {(() => {
                              if (symDef) {
                                return (
                                  <StampSymbolSvg
                                    symbol={symDef}
                                    color={s.textColor || s.color || '#0F172A'}
                                    opacity={s.textOpacity ?? 1}
                                    className="w-5 h-5 block"
                                  />
                                );
                              }
                              if (s.imageDataUrl) {
                                return (
                                  <img
                                    src={s.imageDataUrl}
                                    alt={s.label}
                                    className="max-w-full max-h-full object-contain pointer-events-none"
                                  />
                                );
                              }
                              const bCol = s.borderColor ?? s.color ?? '#DC2626';
                              const fCol = s.fillColor ?? 'transparent';
                              const tCol = s.textColor ?? s.color ?? '#DC2626';
                              const borderRgba = stampColorToRgba(
                                bCol,
                                s.borderOpacity ?? 1,
                                '#DC2626'
                              );
                              const fillRgba = stampColorToRgba(
                                fCol,
                                s.fillOpacity ?? 1,
                                'transparent'
                              );
                              const textRgba = stampColorToRgba(
                                tCol,
                                s.textOpacity ?? 1,
                                '#DC2626'
                              );
                              return (
                                <span
                                  style={{
                                    color: textRgba,
                                    borderColor: borderRgba,
                                    borderWidth:
                                      bCol === 'transparent' || (s.borderOpacity ?? 1) <= 0 ? 0 : 1,
                                    backgroundColor: fillRgba,
                                  }}
                                  className="px-1 py-0.5 border rounded-[2px] text-[8px] font-bold uppercase tracking-wider truncate max-w-full"
                                >
                                  {s.text || s.label}
                                </span>
                              );
                            })()}
                          </div>
                          <div className="flex-1 min-w-0 text-left">
                            <div className="truncate font-medium">{s.label}</div>
                            <div className="text-[10px] text-slate-400 truncate">
                              {s.kind === 'symbol-stamp' ? symSubtitle : 'Stamp'}
                            </div>
                          </div>
                          {isCurrent && <Check className="w-3.5 h-3.5 text-blue-600 shrink-0" />}
                        </button>
                        <button
                          type="button"
                          title={isRowLocked ? 'Locked — Click to unlock' : stampLockTooltip}
                          aria-label={
                            isRowLocked
                              ? `Unlock ${s.label}`
                              : `Lock ${s.label} for repeated placement`
                          }
                          onClick={(e) => {
                            e.stopPropagation();
                            clearStampCloseTimer();
                            if (isRowLocked) {
                              onSelectStamp(s, {
                                lock: false,
                                keepCurrentTab: isStampDropdownFormatTab,
                              });
                            } else {
                              onSelectStamp(s, {
                                lock: true,
                                keepCurrentTab: isStampDropdownFormatTab,
                              });
                            }
                            setStampDropOpen(false);
                          }}
                          className={`p-1.5 rounded border transition-colors shrink-0 ${
                            isRowLocked
                              ? 'bg-amber-100 text-amber-700 border-amber-400 hover:bg-amber-200/80'
                              : 'border-transparent text-slate-400 hover:text-amber-700 hover:bg-amber-50 hover:border-amber-300'
                          }`}
                        >
                          {isRowLocked ? (
                            <Lock className="w-3 h-3" />
                          ) : (
                            <Unlock className="w-3 h-3" />
                          )}
                        </button>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="mt-1 pt-1 border-t border-slate-100 px-1">
                <button
                  type="button"
                  onClick={() => {
                    clearStampCloseTimer();
                    setStampDropOpen(false);
                    onOpenStampsModal();
                  }}
                  className="w-full px-2.5 py-1.5 rounded flex items-center gap-2 text-xs font-medium text-blue-700 hover:bg-blue-50 transition-colors"
                >
                  <Edit3 className="w-3.5 h-3.5 shrink-0" />
                  <span>Edit Stamps...</span>
                </button>
              </div>
            </div>
          );
        }}
      </OverlayPortal>

      {/* Root-level Checkmark Button Stamp Picker (Stamps Tool Format Tab) */}
      <OverlayPortal id="ribbon-checkmark-button-picker" open={checkmarkPickerOpen}>
        {({ zIndex, bringToFront }) => {
          const allNonSigStamps = stamps.filter((s) => s.kind !== 'signature-image');
          const isBuiltinFallbackActive =
            effectiveCheckmarkStamp.id === BUILTIN_SIMPLE_CHECKMARK_STAMP.id;
          const hadMissingStamp = Boolean(
            checkmarkStampId &&
              checkmarkStampId !== 'plain' &&
              checkmarkStampId !== BUILTIN_SIMPLE_CHECKMARK_STAMP.id &&
              isBuiltinFallbackActive
          );
          const builtinSymbol = getStampSymbolById(BUILTIN_SIMPLE_CHECKMARK_STAMP.symbolId);
          return (
            <div
              ref={checkmarkPickerMenuRef}
              onPointerDownCapture={bringToFront}
              style={{ top: checkmarkPickerPos.top, left: checkmarkPickerPos.left, zIndex }}
              className="fixed w-[272px] bg-white border border-slate-200 rounded-md shadow-2xl py-1.5 text-left select-none"
            >
              <div className="px-2.5 pb-1.5 mb-1 border-b border-slate-100">
                <div className="text-xs font-semibold text-slate-800 leading-tight">
                  Checkmark Button
                </div>
                <div className="text-[10px] text-slate-400 leading-tight mt-0.5">
                  Choose which stamp the Home Checkmark button places
                </div>
              </div>

              <div className="max-h-60 overflow-y-auto px-1 space-y-0.5">
                {allNonSigStamps.length === 0 ? (
                  <div className="px-2.5 py-2 text-[11px] text-slate-400 text-center">
                    No custom stamps yet — using Simple Checkmark.
                  </div>
                ) : (
                  allNonSigStamps.map((s) => {
                    const isSelected = effectiveCheckmarkStamp.id === s.id;
                    const symDef = s.symbolId ? getStampSymbolById(s.symbolId) : undefined;
                    const subtitle =
                      s.kind === 'symbol-stamp'
                        ? symDef?.equivLabel
                          ? `Symbol · ${symDef.equivLabel}`
                          : 'Symbol Stamp'
                        : s.imageDataUrl
                        ? 'Image Stamp'
                        : 'Text Stamp';
                    return (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => {
                          onSelectCheckmarkStampId?.(s.id);
                          setCheckmarkPickerOpen(false);
                        }}
                        className={`w-full px-2 py-1.5 rounded flex items-center gap-2.5 text-xs text-left transition-colors ${
                          isSelected
                            ? 'bg-blue-50 text-blue-700 font-semibold ring-1 ring-inset ring-blue-200'
                            : 'text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        <div
                          data-pdf-paper="true"
                          className="w-12 h-7 rounded border border-slate-200 bg-white flex items-center justify-center overflow-hidden shrink-0 px-1"
                        >
                          {(() => {
                            if (symDef) {
                              return (
                                <StampSymbolSvg
                                  symbol={symDef}
                                  color={s.textColor || s.color || '#0F172A'}
                                  opacity={s.textOpacity ?? 1}
                                  className="w-5 h-5 block"
                                />
                              );
                            }
                            if (s.imageDataUrl) {
                              return (
                                <img
                                  src={s.imageDataUrl}
                                  alt={s.label}
                                  className="max-w-full max-h-full object-contain pointer-events-none"
                                />
                              );
                            }
                            const bCol = s.borderColor ?? s.color ?? '#DC2626';
                            const fCol = s.fillColor ?? 'transparent';
                            const tCol = s.textColor ?? s.color ?? '#DC2626';
                            const borderRgba = stampColorToRgba(
                              bCol,
                              s.borderOpacity ?? 1,
                              '#DC2626'
                            );
                            const fillRgba = stampColorToRgba(
                              fCol,
                              s.fillOpacity ?? 1,
                              'transparent'
                            );
                            const textRgba = stampColorToRgba(
                              tCol,
                              s.textOpacity ?? 1,
                              '#DC2626'
                            );
                            return (
                              <span
                                style={{
                                  color: textRgba,
                                  borderColor: borderRgba,
                                  borderWidth:
                                    bCol === 'transparent' || (s.borderOpacity ?? 1) <= 0 ? 0 : 1,
                                  backgroundColor: fillRgba,
                                }}
                                className="px-1 py-0.5 border rounded-[2px] text-[8px] font-bold uppercase tracking-wider truncate max-w-full"
                              >
                                {s.text || s.label}
                              </span>
                            );
                          })()}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="truncate font-medium">{s.label}</div>
                          <div className="text-[10px] text-slate-400 truncate">{subtitle}</div>
                        </div>
                        {isSelected && <Check className="w-3.5 h-3.5 text-blue-600 shrink-0" />}
                      </button>
                    );
                  })
                )}
              </div>

              <div className="mt-1 pt-1 border-t border-slate-100 px-1">
                <button
                  type="button"
                  onClick={() => {
                    onSelectCheckmarkStampId?.(null);
                    setCheckmarkPickerOpen(false);
                  }}
                  className={`w-full px-2 py-1.5 rounded flex items-center gap-2.5 text-xs text-left transition-colors ${
                    isBuiltinFallbackActive
                      ? 'bg-blue-50 text-blue-700 font-semibold ring-1 ring-inset ring-blue-200'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <div
                    data-pdf-paper="true"
                    className="w-12 h-7 rounded border border-slate-200 bg-white flex items-center justify-center shrink-0"
                  >
                    {builtinSymbol ? (
                      <StampSymbolSvg
                        symbol={builtinSymbol}
                        color={BUILTIN_SIMPLE_CHECKMARK_STAMP.textColor || '#0F172A'}
                        opacity={BUILTIN_SIMPLE_CHECKMARK_STAMP.textOpacity ?? 1}
                        className="w-5 h-5 block"
                      />
                    ) : (
                      <Check className="w-4 h-4 text-slate-900" />
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="truncate font-medium">
                      {BUILTIN_SIMPLE_CHECKMARK_STAMP.label}
                    </div>
                    <div className="text-[10px] text-slate-400 truncate">
                      {hadMissingStamp
                        ? 'Built-in fallback (linked stamp deleted)'
                        : 'Built-in fallback'}
                    </div>
                  </div>
                  {isBuiltinFallbackActive && (
                    <Check className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                  )}
                </button>
              </div>

              <div className="mt-1 pt-1 border-t border-slate-100 px-1">
                <button
                  type="button"
                  onClick={() => {
                    setCheckmarkPickerOpen(false);
                    onOpenStampsModal();
                  }}
                  className="w-full px-2.5 py-1.5 rounded flex items-center gap-2 text-xs font-medium text-blue-700 hover:bg-blue-50 transition-colors"
                >
                  <Edit3 className="w-3.5 h-3.5 shrink-0" />
                  <span>Manage Stamps...</span>
                </button>
              </div>
            </div>
          );
        }}
      </OverlayPortal>

      {/* Right-Click Context Menu for Home Ribbon Background */}
      <OverlayPortal id="ribbon-home-context-menu" open={Boolean(homeContextMenu)}>
        {({ zIndex: ctxZ }) => {
          if (!homeContextMenu) return null;
          const menuW = 186;
          const menuH = 40;
          const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
          const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
          const left = Math.max(8, Math.min(homeContextMenu.x, vw - menuW - 8));
          const top = Math.max(8, Math.min(homeContextMenu.y, vh - menuH - 8));
          return (
            <div
              ref={homeContextMenuRef}
              role="menu"
              aria-label="Home ribbon customization menu"
              style={{ left, top, zIndex: ctxZ }}
              className="fixed min-w-[176px] py-1 bg-white border border-slate-200 rounded-md shadow-lg select-none"
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setHomeContextMenu(null);
                  onOpenCustomizeRibbon?.(activeHomeMode);
                }}
                className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-xs font-medium text-slate-700 hover:bg-blue-50 hover:text-blue-700 transition-colors"
              >
                <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
                <span>Customize Ribbon...</span>
              </button>
            </div>
          );
        }}
      </OverlayPortal>

      {/* Compact Right-Click Context Menu for Ribbon Preset Tiles */}
      <OverlayPortal id="ribbon-preset-context-menu" open={Boolean(presetContextMenu)}>
        {({ zIndex: ctxZ }) => {
          if (!presetContextMenu) return null;
          const menuW = 152;
          const menuH = 38;
          const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
          const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
          const left = Math.max(8, Math.min(presetContextMenu.x, vw - menuW - 8));
          const top = Math.max(8, Math.min(presetContextMenu.y, vh - menuH - 8));
          return (
            <div
              ref={presetContextMenuRef}
              role="menu"
              aria-label={`Preset actions for ${presetContextMenu.presetName}`}
              style={{ left, top, zIndex: ctxZ }}
              className="fixed min-w-[144px] py-1 bg-white border border-slate-200 rounded-md shadow-lg"
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const targetId = presetContextMenu.presetId;
                  setPresetContextMenu(null);
                  onOpenPresetModal(undefined, targetId);
                }}
                className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-xs font-medium text-slate-700 hover:bg-blue-50 hover:text-blue-700 transition-colors"
              >
                <Edit3 className="w-3.5 h-3.5 shrink-0" />
                <span>Edit Preset</span>
              </button>
            </div>
          );
        }}
      </OverlayPortal>
    </div>
  );
};
