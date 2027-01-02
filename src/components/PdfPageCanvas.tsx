import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import {
  ArrowLeftRight,
  Check,
  ChevronDown,
  Copy,
  EyeOff,
  GripHorizontal,
  Layers,
  Link2,
  Loader2,
  Lock,
  Minus,
  PenTool,
  Plus,
  ScanText,
  Unlock,
  X,
} from 'lucide-react';
import {
  AnnotationStyle,
  ColumnSelectionState,
  ColumnSelectMode,
  ColumnSelectRectPt,
  DebugHighlightSelection,
  DistanceScale,
  DocumentPrintMarginSettings,
  FormBorderStyle,
  FormCheckMarkStyle,
  FormFieldToolId,
  FormModeEditTrigger,
  FormModeOtherMarkupsMode,
  LineCapAlign,
  LineCapStyle,
  MeasureSettings,
  OcrResultBlock,
  PageSnapTargets,
  PageTabOrderMode,
  PageTriageInfo,
  PdfAnnotation,
  PdfBlendMode,
  PendingCursorPaste,
  PersistedFlatJoinedParagraph,
  PredefinedStamp,
  PrintMarginEdge,
  PrintMarginSidesIn,
  RichTextRun,
  RichTextSelectionRange,
  SavedTextEntry,
  SearchMatch,
  SnapGuideLine,
  SnapOffsetSettings,
  SnapProximitySettings,
  TextSelectCopyFormat,
  ToolFormFieldDefaultsMap,
  ToolId,
  ToolSnapSettingsMap,
  VectorLineSnapTarget,
} from '../types/pdf';
import {
  FormSavedTextPopup,
  type FormSavedTextPopupHandle,
} from './FormSavedTextPopup';
import { FormTabOrderOverlay } from './FormTabOrderOverlay';
import { type OverlapHoverPreview } from './AnnotationContextMenu';
import { getFormFieldDisplayLabel } from '../utils/savedText';
import { recordFormAutofillValue } from '../utils/formAutofillHistory';
import {
  formatFormFieldValue,
  validateFormFieldValue,
} from '../utils/formFieldFormatters';
import {
  computeInnerBoxSize,
  getCheckboxRadioMarkRatio,
} from '../utils/formFieldLayout';
import {
  ActivePrinterMarginInfo,
  DEFAULT_DOCUMENT_PRINT_MARGIN_SETTINGS,
  formatPrintMarginIn,
  resolveEffectivePrintMarginsIn,
} from '../utils/printMarginSettings';
import { getOcrGeometryEngine } from '../utils/ocrEngine';
import {
  buildCleanClipboardHtml,
  buildNormalizedOcrTextLayout,
  extractNormalizedTextLayerSelection,
  type SelectableTextSpan,
  type VerticalBarrierLine,
} from '../utils/ocrTextLayout';
import {
  computeClippedLineEndpoints,
  computeMeasureTextAngleDeg,
  getCapMetrics,
  getEffectiveAnnotEndCap,
  getEffectiveAnnotStartCap,
  resolveCapAlign,
} from '../utils/lineCaps';
import { computeScaledDistanceLabel } from '../utils/pdfOperations';
import {
  DEFAULT_TYPEWRITER_BASELINE_PAD_PCT,
  augmentSnapTargetsWithAnnotations,
  augmentSnapTargetsWithPrintMargins,
  deduplicateVectorLineSnapTargets,
  detectPrintMarginProximity,
  extractSnappedPrintMarginEdges,
  filterCadHatchLines,
  getBorderBoxCenterInsetPt,
  getPrintMarginHalfStrokePt,
  getToolBorderOffsetPt,
  getTypewriterBaselineOffsetPt,
  isSnapEligibleTool,
  resolveEffectiveSnapConfig,
  solveBoxMoveSnap,
  solveLineEndpointSnap,
  solveMultiAnnotationOuterEdgesSnap,
  solvePointSnap,
  solveSmartStampSnap,
  solveSmartTypewriterSnap,
  solveStampMoveSnap,
  solveTextAnnotationMoveSnap,
  type MultiAnnotationSnapHorizontalEdge,
  type MultiAnnotationSnapVerticalEdge,
  type VisibleBoundsPt,
} from '../utils/snapEngine';
import { getCachedSnapTargets, requestSnapTargets } from '../utils/snapTargetQueue';
import {
  isPdfiumRevisionMismatchError,
  pageRenderCache,
  renderPageToImageBitmapViaPdfium,
  resolveInspectBackingScale,
} from '../utils/pageRenderCache';
import { desktopBridge, getDesktopBridge, type DesktopPageLink } from '../utils/desktopBridge';
import { formatUriHoverLabel, isGotoPageLink, isUriPageLink } from '../utils/pdfLinkUtils';
import { ensurePdfJsDoc, isDesktopPdfiumActiveForDoc } from '../utils/pdfJsLazyLoader';
import {
  buildPageUniversalData,
  ensurePageTextColors,
  fetchPageLinksViaDesktop,
  fetchPageUniversalDataViaDesktop,
  getCachedPageLinks,
  getPageUniversalData,
  setPageVerticalBarrierLines,
  type PageUniversalData,
} from '../utils/pageDataHub';
import {
  buildAlignedColumnGrid,
  buildPlainExcelTsv,
  buildStyledSelectionHtml,
  collectColumnTextAtoms,
  copyColumnSelectionToClipboard,
  detectMultiColumnSplits,
  extractColumnBoxFromRect,
  getColumnCopyOptions,
  orderColumnsForCopy,
  saveColumnCopyOptions,
  type AreaSelectLineHandling,
  type ColumnCleanRules,
  type ColumnCopyOptions,
  type ColumnExtractedRowWithAtoms,
  type ColumnOrderMode,
  type ColumnTextAtom,
  type ColumnVerticalGridLine,
} from '../utils/columnSelect';
import {
  formatReadableAnnotationTypeName,
  getStrokeDashArray,
  isFormFieldType,
  toExcelSafeMappingName,
} from '../utils/styleCapabilities';
import { getAnnotBoundsNorm, getGroupBoundsNorm, shiftAndCloneAnnotation } from '../utils/appHelpers';
import {
  getAnnotationRuns,
  getEditableSelectionOffsets,
  normalizeContentEditableEmptyState,
  sanitizeTextForWinAnsiDetailed,
  formatSanitizationToast,
  setEditableSelectionOffsets,
  spliceTextIntoRuns,
  splitRunsIntoLines,
  updateRunsFromPlainTextDiff,
  wasRecentRibbonInteraction,
} from '../utils/richText';
import {
  computeBoxHeightPtForAutoMaxFont,
  computeFormFieldFontSizePt,
  deriveAutoMaxFontSizePt,
  doesFormFieldTextFitPt,
  getEffectiveFieldBorderWidthPt,
  getSingleLineBaselineOffsetFromBottomPt,
  registerKnownPageSizePt,
  resolveCanvasFontFamily,
} from '../utils/formFieldFit';

function pdfBlendModeToCss(
  blendMode?: PdfBlendMode
): React.CSSProperties['mixBlendMode'] | undefined {
  if (!blendMode || blendMode === 'Normal') return undefined;
  switch (blendMode) {
    case 'Multiply':
      return 'multiply';
    case 'Screen':
      return 'screen';
    case 'Overlay':
      return 'overlay';
    case 'Darken':
      return 'darken';
    case 'Lighten':
      return 'lighten';
    case 'ColorDodge':
      return 'color-dodge';
    case 'ColorBurn':
      return 'color-burn';
    case 'HardLight':
      return 'hard-light';
    case 'SoftLight':
      return 'soft-light';
    case 'Difference':
      return 'difference';
    case 'Exclusion':
      return 'exclusion';
    default:
      return undefined;
  }
}

function getFormFieldEffectiveFontPt(item: PdfAnnotation, boxHeightPt: number): number {
  const borderW = getEffectiveFieldBorderWidthPt(item.style);
  const isMultiline = item.type === 'form-textfield' && Boolean(item.formField?.multiline);
  const isAuto =
    item.type === 'form-textfield' &&
    (Boolean(item.formField?.shrinkToFit) || item.style.fontSize === 0);
  if (isAuto) {
    return deriveAutoMaxFontSizePt(boxHeightPt, borderW, isMultiline);
  }
  return item.style.fontSize && item.style.fontSize > 0 ? item.style.fontSize : 11;
}

function getFormFieldBaselineOffsetPt(item: PdfAnnotation, boxHeightPt: number): number {
  const borderW = getEffectiveFieldBorderWidthPt(item.style);
  if (item.type === 'form-textfield' && item.formField?.multiline) {
    const effectiveFontPt = getFormFieldEffectiveFontPt(item, boxHeightPt);
    return (
      borderW +
      getTypewriterBaselineOffsetPt(
        effectiveFontPt,
        1.12,
        item.style.fontFamily,
        item.style.fontWeight,
        item.style.fontStyle
      )
    );
  }
  return boxHeightPt - getSingleLineBaselineOffsetFromBottomPt(boxHeightPt, borderW);
}

function resetHiddenAncestorScroll(focusedEl: HTMLElement | null): void {
  if (!focusedEl || typeof window === 'undefined') return;
  let el: HTMLElement | null = focusedEl.parentElement;
  while (el && el !== document.body && el !== document.documentElement) {
    const isMainViewport = el.hasAttribute('data-pdf-viewport');
    const cs = window.getComputedStyle(el);
    const ox = cs.overflowX;
    const oy = cs.overflowY;
    if ((ox === 'hidden' || ox === 'clip') && el.scrollLeft !== 0) {
      el.scrollLeft = 0;
    }
    if ((oy === 'hidden' || oy === 'clip') && el.scrollTop !== 0) {
      el.scrollTop = 0;
    }
    if (isMainViewport) break;
    el = el.parentElement;
  }
}
import { getStampSymbolById, stampColorToRgba } from '../utils/stampSymbols';
import {
  TEXTBOX_INDENT_STEP_PT,
  TEXTBOX_MIN_SIZE_PT,
  computeTextboxAutoGrowBlurTrimPatch,
  computeTextboxAutoGrowPatch,
  computeTextboxBoxMetrics,
  detectTextboxPrintMarginBumps,
  getTextboxDescenderBufferPt,
  getTextboxInnerPaddingPt,
  getTextboxTopTrimPt,
  resolveRotatedBoxGeometry,
  resolveTextboxEffectiveFontSizePt,
  resolveTextboxLineHeight,
  resolveTextboxNoWrap,
  type TextboxPrintMarginBump,
} from '../utils/textboxLayout';
import {
  computeTypewriterBlurTrimPatch,
  computeTypewriterFitBoxPatch,
  computeTypewriterFitScale,
  computeTypewriterInitialHeightPt,
  computeTypewriterResizePatch,
  computeTypewriterTypingPatch,
  getTypewriterBaselineOffsetFromTopPt,
  getTypewriterBorderPt,
  getTypewriterDescenderBufferPt,
  getTypewriterPaddingPt,
  getTypewriterTopTrimPt,
  isTypewriterAutoShrinkEnabled,
  isTypewriterEmptyOrPhantomNewline,
  measureTypewriterContentAtScale1Pt,
  normalizeTypewriterRotationDeg,
  resolveTypewriterLocalSizePt,
} from '../utils/typewriterLayout';
import { isCanvasCompletelyBlankWhite } from '../utils/pdfJsConfig';
import { BASE_TIER_Z, OVERLAY_TIER_Z } from '../utils/uiStacking';
import { getCachedBlueprintSheetMeta } from '../utils/blueprintSheetIndex';
import {
  HOVER_GLOW_INNER_COLOR,
  HOVER_GLOW_OUTER_COLOR,
  getAnnotationHoverGlowMetrics,
  getSvgHoverGlowStrokeProps,
  isSvgHoverGlowAnnotation,
} from '../utils/hoverGlow';
import { StampSymbolSvg } from './StampSymbolSvg';
import {
  FlatEditContextMenuRequest,
  FlatEditableItem,
  FlatInlineParagraphSession,
  FlatMissingGlyphsContext,
  FlatPdfEditModalPayload,
  FlatPdfEditOverlay,
} from './FlatPdfEditOverlay';
import type {
  FlatEditMutationResult,
  FlatPageInspectionResult,
  FlatTextLineObject,
} from '../utils/desktopBridge';
import type { FlatEditFilters, FlatEditScope } from '../types/pdf';

const DEFAULT_FLAT_EDIT_FILTERS: FlatEditFilters = {
  text: true,
  images: true,
  shapes: true,
};
const EMPTY_FLAT_EDIT_IDS: string[] = [];

interface ZoomTileCacheEntry {
  key: string;
  gx: number;
  gy: number;
  bitmap: ImageBitmap;
  xPt: number;
  yPt: number;
  wPt: number;
  hPt: number;
  tileScale: number;
  byteSize: number;
  lastUsedAt: number;
  isInspectPin?: boolean;
}

function computeEdgeSnappedTileClip(
  xPt: number,
  yPt: number,
  rightPt: number,
  bottomPt: number,
  pageWPt: number,
  pageHPt: number,
  tileScale: number
): {
  fullPageW: number;
  fullPageH: number;
  clipX: number;
  clipY: number;
  clipW: number;
  clipH: number;
  tileW: number;
  tileH: number;
} {
  const fullPageW = Math.max(1, Math.round(pageWPt * tileScale));
  const fullPageH = Math.max(1, Math.round(pageHPt * tileScale));
  const clipX = Math.max(0, Math.min(fullPageW - 1, Math.round(xPt * tileScale)));
  const clipY = Math.max(0, Math.min(fullPageH - 1, Math.round(yPt * tileScale)));
  const clipRight = Math.max(clipX + 1, Math.min(fullPageW, Math.round(rightPt * tileScale)));
  const clipBottom = Math.max(clipY + 1, Math.min(fullPageH, Math.round(bottomPt * tileScale)));
  const tileW = Math.max(1, clipRight - clipX);
  const tileH = Math.max(1, clipBottom - clipY);
  return {
    fullPageW,
    fullPageH,
    clipX,
    clipY,
    clipW: tileW,
    clipH: tileH,
    tileW,
    tileH,
  };
}

let activeZoomTilesOwnerId: symbol | null = null;
let activePrefetchOwnerId: symbol | null = null;

interface LocalForegroundScratchCanvas {
  canvas: HTMLCanvasElement;
  dispose: () => void;
}

function isPdfDocDestroyed(doc: PDFDocumentProxy | null | undefined): boolean {
  if (!doc) return true;
  return Boolean((doc as PDFDocumentProxy & { destroyed?: boolean }).destroyed);
}

function resetCanvasContext2D(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D
): void {
  const resettable = ctx as (CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D) & {
    reset?: () => void;
  };
  if (typeof resettable.reset === 'function') {
    resettable.reset();
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

function createLocalForegroundScratchCanvas(
  width: number,
  height: number
): LocalForegroundScratchCanvas | null {
  if (typeof document === 'undefined') return null;
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  pageRenderCache.reportExternalGpuBytes('scratch-canvas', w * h * 4);
  let disposed = false;
  return {
    canvas,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      canvas.width = 0;
      canvas.height = 0;
      pageRenderCache.reportExternalGpuBytes('scratch-canvas', 0);
    },
  };
}

let sharedMeasureCanvasCtx: CanvasRenderingContext2D | null = null;
function getSharedMeasureCanvasCtx(): CanvasRenderingContext2D | null {
  if (sharedMeasureCanvasCtx) return sharedMeasureCanvasCtx;
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 1;
  c.height = 1;
  sharedMeasureCanvasCtx = c.getContext('2d');
  return sharedMeasureCanvasCtx;
}

export interface PdfPageCanvasProps {
  pdfDoc: PDFDocumentProxy | null;
  pageNumber: number;
  initialBaseSize?: { width: number; height: number };
  initialWidthPt?: number;
  initialHeightPt?: number;
  scale: number;
  renderScale?: number;
  inspectScale?: number;
  isInspectPeekActive?: boolean;
  isInspectHoldActive?: boolean;
  isPrimaryPage?: boolean;
  isBlueprintMode?: boolean;
  isFormMode?: boolean;
  isReadOnly?: boolean;
  tempFormFieldColor?: string;
  formModeOtherMarkupsMode?: FormModeOtherMarkupsMode;
  onAutoUnlockOtherMarkupsForTool?: (tool: ToolId) => void;
  formModeEditTrigger?: FormModeEditTrigger;
  onOpenFormFieldPropertiesModal?: (id: string) => void;
  activeRadioGroupName?: string;
  pageTabOrderMode?: PageTabOrderMode;
  tabOrderToolActive?: boolean;
  showTabNumbers?: boolean;
  lastAssignedTabNumber?: number | null;
  onChangeLastAssignedTabNumber?: (val: number | null) => void;
  onEnsureManualModeAndApplyTabOrder?: (
    pageNumber: number,
    updates: Map<string, number | undefined>,
    options?: { skipHistory?: boolean; snapshotBeforeManual?: Map<string, number> }
  ) => void;
  onExecuteFormButtonAction?: (annot: PdfAnnotation) => void;
  onFillFormTabNavigate?: (currentAnnotId: string, shiftKey: boolean) => boolean;
  focusedFillFormFieldId?: string | null;
  onChangeFocusedFillFormFieldId?: (id: string | null) => void;
  savedTextEntries?: SavedTextEntry[];
  recentFormValues?: string[];
  onRecordRecentFormValue?: (value: string) => void;
  onAddTextToSavedText?: (text: string) => void;
  onOpenSavedTextModal?: () => void;
  onPrimaryRenderComplete?: (pageNumber: number, renderedScale: number) => void;
  activeTool: ToolId;
  activeStyle: AnnotationStyle;
  distanceScale: DistanceScale;
  measureSettings: MeasureSettings;
  activeStamp: PredefinedStamp | null;
  savedSignatures?: PredefinedStamp[];
  onOpenSignaturesModal?: () => void;
  pendingTypewriterText: string | null;
  onConsumePendingTypewriterText: () => void;
  focusTextareaRequest: { annotId: string; nonce: number } | null;
  restoreRichTextFocusNonce?: number | null;
  onManualTextEdit: (annotId: string) => void;
  onCommitStampSize: (stampId: string, widthPt: number, heightPt: number) => void;
  pendingCursorPaste: PendingCursorPaste | null;
  onPlaceCursorPaste: (pageNumber: number, normX: number, normY: number) => void;
  annotations: PdfAnnotation[];
  allAnnotationsRef?: React.MutableRefObject<PdfAnnotation[]>;
  selectedAnnotationIds: string[];
  searchMatches: SearchMatch[];
  activeSearchMatchId: string | null;
  ocrBlocks: OcrResultBlock[];
  showOcrOverlay: boolean;
  docKey?: string;
  docRevision?: number;
  showPostOcrHeadsUp?: boolean;
  detectedRasterLines?: VectorLineSnapTarget[];
  skipAutoLineDetect?: boolean;
  showRasterLineDebugOverlay?: boolean;
  showVectorLineDebugOverlay?: boolean;
  showLineEquivDebugOverlay?: boolean;
  onPageTriage?: (triage: PageTriageInfo) => void;
  onDetectedRasterLines?: (pageNumber: number, lines: VectorLineSnapTarget[]) => void;
  globalSnapEnabled: boolean;
  toolSnapSettings: ToolSnapSettingsMap;
  toolFormFieldDefaults?: ToolFormFieldDefaultsMap;
  snapProximity: SnapProximitySettings;
  snapOffsetSettings: SnapOffsetSettings;
  showUnsnappedCrosshairs?: boolean;
  ctrlPressed: boolean;
  shiftPressed: boolean;
  inspectorPickActive: boolean;
  activeDebugHighlight: DebugHighlightSelection | null;
  onDebugCanvasPick: (pageNumber: number, xPt: number, yPt: number) => void;
  onSelectAnnotations: (ids: string[]) => void;
  onAddAnnotation: (annot: PdfAnnotation) => void;
  onRevertToolStyleToActivePreset?: (tool: ToolId) => void;
  onUpdateAnnotation: (
    id: string,
    patch: Partial<PdfAnnotation>,
    options?: { skipHistory?: boolean }
  ) => void;
  onBatchUpdateAnnotations: (
    updates: Array<{ id: string; patch: Partial<PdfAnnotation> }>,
    options?: { skipHistory?: boolean }
  ) => void;
  onNudgeAnnotation?: (
    annotId: string,
    dirX: -1 | 0 | 1,
    dirY: -1 | 0 | 1,
    repeat: boolean
  ) => void;
  onDeleteAnnotation: (id: string) => void;
  onPageDimensions: (pageNumber: number, width: number, height: number, rotation: number) => void;
  onAnnotationContextMenu: (
    e: React.MouseEvent,
    annot: PdfAnnotation,
    overlappingStack?: PdfAnnotation[]
  ) => void;
  hasClipboardContent?: boolean;
  canGoBack?: boolean;
  onPageContextMenu?: (
    e: React.MouseEvent,
    pageNumber: number,
    normX: number,
    normY: number
  ) => void;
  onSnapshotCaptured: (result: { dataUrl: string; pdfWidth: number; pdfHeight: number }) => void;
  onTextCopied?: (text: string) => void;
  onRichTextSelectionChange: (sel: RichTextSelectionRange | null) => void;
  onRichTextShortcut: (
    annotId: string,
    kind: 'bold' | 'italic' | 'underline',
    sel: { start: number; end: number }
  ) => void;
  onSanitizationNotice: (msg: string) => void;
  onRenderError?: (pageNumber: number, message: string) => void;
  onBeginAnnotationEdit?: () => void;
  columnSelectMode?: ColumnSelectMode;
  altPressed?: boolean;
  columnSelection?: ColumnSelectionState | null;
  onChangeColumnSelection?: (
    updater:
      | ColumnSelectionState
      | null
      | ((prev: ColumnSelectionState | null) => ColumnSelectionState | null)
  ) => void;
  onSelectColumnMode?: (mode: ColumnSelectMode) => void;
  onColumnSelectionToast?: (msg: string) => void;
  textSelectIncludeTextAnnots?: boolean;
  showNearTextAltHint?: boolean;
  textSelectCopyFormat?: TextSelectCopyFormat;
  onChangeTextSelectCopyFormat?: (format: TextSelectCopyFormat) => void;
  overlapHoverPreview?: OverlapHoverPreview | null;
  onHoveredAnnotChange?: (pageNumber: number, annotId: string | null) => void;
  onHandTextHoverChange?: (pageNumber: number, hoveringText: boolean) => void;
  onHandInteractionTarget?: (target: 'annotation' | 'text') => void;
  printMarginSettings?: DocumentPrintMarginSettings;
  effectivePrintMarginsIn?: PrintMarginSidesIn;
  activePrinterMarginInfo?: ActivePrinterMarginInfo | null;
  onOpenPrintMarginSettings?: () => void;
  onNavigatePdfLink?: (link: DesktopPageLink) => void;
  onLinkContextMenu?: (e: React.MouseEvent, link: DesktopPageLink) => void;
  // Edit Flat PDF overlay props
  flatEditScope?: FlatEditScope;
  flatEditFilters?: FlatEditFilters;
  flatEditSelectedItemIds?: string[];
  flatEditHasBlockingModal?: boolean;
  onSelectFlatEditItems?: (
    pageNumber: number,
    itemIds: string[],
    selectedObjects: FlatEditableItem[]
  ) => void;
  onCommitFlatEditMutation?: (
    pageNumber: number,
    result: FlatEditMutationResult,
    label?: string,
    targetDocKey?: string
  ) => Promise<void>;
  onFlatEditInspectionLoaded?: (pageNumber: number, result: FlatPageInspectionResult) => void;
  onShowFlatEditModal?: (modal: FlatPdfEditModalPayload) => void;
  onFlatEditMissingGlyphsError?: (
    line: FlatTextLineObject,
    newText: string,
    errorMessage: string,
    context?: FlatMissingGlyphsContext
  ) => void;
  onExitFlatEditToHand?: () => void;
  onFlatEditInlineEditingChange?: (editing: boolean) => void;
  onFlatEditInlineAlignChange?: (align: 'left' | 'center' | 'right' | null) => void;
  flatEditParagraphSession?: FlatInlineParagraphSession | null;
  onUpdateFlatEditParagraphText?: (nextText: string) => void;
  onCommitFlatEditParagraph?: (opts: {
    exitToHand: boolean;
    maxWidthPtOverride?: number;
  }) => Promise<void>;
  flatEditAutoGrowRight?: boolean;
  flatEditAutoGrowDown?: boolean;
  onSpotlightFlatEditAutoGrowHeight?: () => void;
  flatEditJoinedParagraphs?: PersistedFlatJoinedParagraph[];
  onOpenPersistedFlatParagraph?: (
    paragraph: PersistedFlatJoinedParagraph,
    matchingLines: FlatTextLineObject[]
  ) => void;
  onPersistFlatJoinedParagraph?: (
    docKey: string,
    entry: PersistedFlatJoinedParagraph
  ) => void;
  flatEditCustomFontVersion?: number;
  onFlatEditContextMenu?: (request: FlatEditContextMenuRequest) => void;
}

interface TextSpanItem {
  key: string;
  itemIdx?: number;
  str: string;
  leftPct: number;
  topPct: number;
  fontSizePt: number;
  fontFamily?: 'monospace' | 'serif' | 'sans-serif';
  fontWeight?: '700' | '400';
  fontStyle?: 'italic' | 'normal';
  scaleX: number;
  angleDeg: number;
  widthPct?: number;
  hasEOL?: boolean;
  lineIdx?: number;
  blockIdx?: number;
  isSeparator?: boolean;
  isLineBreak?: boolean;
}

function resolveSpanCssFontFamily(
  item: { fontName?: string; fontFamily?: string },
  textStyles?: PageUniversalData['textStyles']
): 'monospace' | 'serif' | 'sans-serif' {
  const rawFamily =
    (item.fontName && textStyles?.[item.fontName]?.fontFamily) ||
    item.fontFamily ||
    '';
  if (!rawFamily) return 'sans-serif';
  const lower = rawFamily.toLowerCase();
  if (
    lower.includes('mono') ||
    lower.includes('courier') ||
    lower.includes('consolas') ||
    lower.includes('fixed')
  ) {
    return 'monospace';
  }
  if (
    (lower.includes('serif') && !lower.includes('sans-serif') && !lower.includes('sans serif')) ||
    lower.includes('times') ||
    lower.includes('georgia') ||
    lower.includes('garamond')
  ) {
    return 'serif';
  }
  return 'sans-serif';
}

function buildTextSpansFromHubData(
  hubData: PageUniversalData,
  pageNumber: number
): TextSpanItem[] {
  const pageW = Math.max(1, hubData.width);
  const pageH = Math.max(1, hubData.height);
  const measureCtx = getSharedMeasureCanvasCtx();
  let lastMeasureFont = '';
  const nextSpans: TextSpanItem[] = [];

  for (let idx = 0; idx < hubData.textItems.length; idx++) {
    const item = hubData.textItems[idx];
    if (!item.str) continue;
    const angleDeg = Number.isFinite(item.angleDeg) ? item.angleDeg : 0;
    const isRotated = Math.abs(angleDeg) > 1;
    const fontHeight = Math.max(
      4,
      isRotated && item.fontSizePt > 0 ? item.fontSizePt : item.height
    );
    const cssFontFamily = resolveSpanCssFontFamily(item, hubData.textStyles);
    const fontWeight: '700' | '400' = item.isBold ? '700' : '400';
    const fontStyle: 'italic' | 'normal' = item.isItalic ? 'italic' : 'normal';
    const targetWidthPt =
      item.rawWidth > 0 ? item.rawWidth : item.width > 0 ? item.width : 0;
    const measurePx = Math.max(16, fontHeight * 2);

    let scaleX = 1;
    let measuredWidth = 0;
    if (measureCtx) {
      const fontSpec = `${fontStyle} ${fontWeight} ${measurePx}px ${cssFontFamily}`;
      if (fontSpec !== lastMeasureFont) {
        measureCtx.font = fontSpec;
        lastMeasureFont = fontSpec;
      }
      if (targetWidthPt > 0) {
        measuredWidth = measureCtx.measureText(item.str).width * (fontHeight / measurePx);
        if (measuredWidth > 0.5) {
          scaleX = targetWidthPt / measuredWidth;
        }
      }
    }

    const clampedScaleX = Math.max(0.2, Math.min(12, scaleX));
    const renderedWidthPt =
      targetWidthPt > 0
        ? targetWidthPt
        : measureCtx
        ? (measuredWidth ||
            measureCtx.measureText(item.str).width * (fontHeight / measurePx)) * clampedScaleX
        : item.str.length * fontHeight * 0.52;

    nextSpans.push({
      key: `span-${pageNumber}-${idx}`,
      itemIdx: idx,
      str: item.str,
      leftPct: (item.x / pageW) * 100,
      topPct: ((item.y - (isRotated ? fontHeight : fontHeight * 0.85)) / pageH) * 100,
      fontSizePt: fontHeight,
      fontFamily: cssFontFamily,
      fontWeight,
      fontStyle,
      scaleX: clampedScaleX,
      angleDeg,
      widthPct: (renderedWidthPt / pageW) * 100,
      hasEOL: item.hasEOL,
      blockIdx: item.layoutBlockId,
    });
  }

  return nextSpans;
}

type HandleDir = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'p1' | 'p2' | 'ptr';

const EMPTY_TARGETS: PageSnapTargets = {
  textLines: [],
  textChunks: [],
  vectorLines: [],
};

const BOX_CREATION_TOOLS = new Set<ToolId>([
  'area-highlight',
  'rect',
  'oval',
  'cloud',
  'textbox',
  'callout',
  'form-textfield',
  'form-checkbox',
  'form-radio',
  'form-dropdown',
  'form-listbox',
  'form-button',
  'form-signature',
  'snapshot',
]);

const LINE_CREATION_TOOLS = new Set<ToolId>(['line', 'arrow', 'distance']);

const FIRST_POINT_SNAP_HOVER_TOOLS = new Set<ToolId>([
  'area-highlight',
  'area-select',
  'rect',
  'oval',
  'cloud',
  'textbox',
  'callout',
  'form-textfield',
  'form-checkbox',
  'form-radio',
  'form-dropdown',
  'form-listbox',
  'form-button',
  'form-signature',
  'line',
  'arrow',
  'distance',
]);

function isHoverSnapTool(tool: ToolId): boolean {
  return (
    tool === 'typewriter' ||
    tool === 'stamp' ||
    tool === 'signature' ||
    FIRST_POINT_SNAP_HOVER_TOOLS.has(tool)
  );
}

function buildCloudPath(x: number, y: number, w: number, h: number): string {
  const safeW = Math.max(12, w);
  const safeH = Math.max(12, h);
  const arcSize = Math.max(10, Math.min(24, Math.min(safeW, safeH) / 3));
  const cols = Math.max(2, Math.round(safeW / arcSize));
  const rows = Math.max(2, Math.round(safeH / arcSize));
  const stepX = safeW / cols;
  const stepY = safeH / rows;
  const parts: string[] = [`M ${x} ${y}`];

  for (let i = 0; i < cols; i++) {
    const sx = x + i * stepX;
    const ex = sx + stepX;
    const mx = (sx + ex) / 2;
    parts.push(`Q ${mx} ${y - stepX * 0.42} ${ex} ${y}`);
  }
  for (let i = 0; i < rows; i++) {
    const sy = y + i * stepY;
    const ey = sy + stepY;
    const my = (sy + ey) / 2;
    parts.push(`Q ${x + safeW + stepY * 0.42} ${my} ${x + safeW} ${ey}`);
  }
  for (let i = cols - 1; i >= 0; i--) {
    const sx = x + (i + 1) * stepX;
    const ex = x + i * stepX;
    const mx = (sx + ex) / 2;
    parts.push(`Q ${mx} ${y + safeH + stepX * 0.42} ${ex} ${y + safeH}`);
  }
  for (let i = rows - 1; i >= 0; i--) {
    const sy = y + (i + 1) * stepY;
    const ey = y + i * stepY;
    const my = (sy + ey) / 2;
    parts.push(`Q ${x - stepY * 0.42} ${my} ${x} ${ey}`);
  }
  parts.push('Z');
  return parts.join(' ');
}

function renderSvgLineCap(
  keyPrefix: string,
  px: number,
  py: number,
  outwardAngleRad: number,
  cap: LineCapStyle,
  align: LineCapAlign | undefined,
  color: string,
  strokeWidthPt: number,
  scale: number,
  opacity: number,
  glow?: { color: string; expandPx: number }
): React.ReactNode {
  if (!cap || cap === 'none') return null;
  const resolvedAlign = resolveCapAlign(cap, align);
  const m = getCapMetrics(strokeWidthPt, scale);
  const size = m.arrowLen;
  const cos = Math.cos(outwardAngleRad);
  const sin = Math.sin(outwardAngleRad);
  const toScreen = (lx: number, ly: number) => ({
    x: px + lx * cos - ly * sin,
    y: py + lx * sin + ly * cos,
  });

  const effOpacity = glow ? 1 : opacity;
  const fillProps = glow
    ? {
        fill: 'none',
        stroke: glow.color,
        strokeWidth: glow.expandPx,
        strokeLinejoin: 'round' as const,
      }
    : { fill: color };
  const strokeProps = (baseSw: number) => ({
    fill: 'none',
    stroke: glow ? glow.color : color,
    strokeWidth: glow ? baseSw + glow.expandPx : baseSw,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
  });

  switch (cap) {
    case 'closed-arrow': {
      const shiftX = resolvedAlign === 'center' ? size / 2 : 0;
      const tip = toScreen(shiftX, 0);
      const p1 = toScreen(-size + shiftX, -m.arrowHalfW);
      const p2 = toScreen(-size + shiftX, m.arrowHalfW);
      return (
        <polygon
          key={keyPrefix}
          points={`${tip.x},${tip.y} ${p1.x},${p1.y} ${p2.x},${p2.y}`}
          {...fillProps}
          opacity={effOpacity}
        />
      );
    }
    case 'open-arrow': {
      const shiftX = resolvedAlign === 'center' ? size / 2 : 0;
      const tip = toScreen(shiftX, 0);
      const p1 = toScreen(-size + shiftX, -m.arrowHalfW);
      const p2 = toScreen(-size + shiftX, m.arrowHalfW);
      return (
        <polyline
          key={keyPrefix}
          points={`${p1.x},${p1.y} ${tip.x},${tip.y} ${p2.x},${p2.y}`}
          {...strokeProps(m.capSw)}
          opacity={effOpacity}
        />
      );
    }
    case 'stealth-arrow': {
      const shiftX = resolvedAlign === 'center' ? size * 0.575 : 0;
      const tip = toScreen(shiftX, 0);
      const p1 = toScreen(-size * 1.15 + shiftX, -size * 0.5);
      const p2 = toScreen(-size * 0.72 + shiftX, 0);
      const p3 = toScreen(-size * 1.15 + shiftX, size * 0.5);
      return (
        <polygon
          key={keyPrefix}
          points={`${tip.x},${tip.y} ${p1.x},${p1.y} ${p2.x},${p2.y} ${p3.x},${p3.y}`}
          {...fillProps}
          opacity={effOpacity}
        />
      );
    }
    case 'reverse-closed-arrow': {
      const shiftX = resolvedAlign === 'center' ? size / 2 : 0;
      const tip = toScreen(-size + shiftX, 0);
      const p1 = toScreen(shiftX, -m.arrowHalfW);
      const p2 = toScreen(shiftX, m.arrowHalfW);
      return (
        <polygon
          key={keyPrefix}
          points={`${tip.x},${tip.y} ${p1.x},${p1.y} ${p2.x},${p2.y}`}
          {...fillProps}
          opacity={effOpacity}
        />
      );
    }
    case 'reverse-open-arrow': {
      const shiftX = resolvedAlign === 'center' ? size / 2 : 0;
      const tip = toScreen(-size + shiftX, 0);
      const p1 = toScreen(shiftX, -m.arrowHalfW);
      const p2 = toScreen(shiftX, m.arrowHalfW);
      return (
        <polyline
          key={keyPrefix}
          points={`${p1.x},${p1.y} ${tip.x},${tip.y} ${p2.x},${p2.y}`}
          {...strokeProps(m.capSw)}
          opacity={effOpacity}
        />
      );
    }
    case 'reverse-stealth-arrow': {
      const shiftX = resolvedAlign === 'center' ? size * 0.575 : 0;
      const tip = toScreen(-size * 1.15 + shiftX, 0);
      const p1 = toScreen(shiftX, -size * 0.5);
      const p2 = toScreen(-size * 0.43 + shiftX, 0);
      const p3 = toScreen(shiftX, size * 0.5);
      return (
        <polygon
          key={keyPrefix}
          points={`${tip.x},${tip.y} ${p1.x},${p1.y} ${p2.x},${p2.y} ${p3.x},${p3.y}`}
          {...fillProps}
          opacity={effOpacity}
        />
      );
    }
    case 'dot': {
      const cxOff = resolvedAlign === 'edge' ? -m.dotR : 0;
      const c = toScreen(cxOff, 0);
      return <circle key={keyPrefix} cx={c.x} cy={c.y} r={m.dotR} {...fillProps} opacity={effOpacity} />;
    }
    case 'open-dot': {
      const cxOff = resolvedAlign === 'edge' ? -(m.openDotR + m.openDotSw / 2) : 0;
      const c = toScreen(cxOff, 0);
      return (
        <circle
          key={keyPrefix}
          cx={c.x}
          cy={c.y}
          r={m.openDotR}
          fill={glow ? 'none' : '#FFFFFF'}
          stroke={glow ? glow.color : color}
          strokeWidth={glow ? m.openDotSw + glow.expandPx : m.openDotSw}
          opacity={effOpacity}
        />
      );
    }
    case 'square': {
      const s = m.squareSide / 2;
      const shiftX = resolvedAlign === 'edge' ? -s : 0;
      const p1 = toScreen(-s + shiftX, -s);
      const p2 = toScreen(s + shiftX, -s);
      const p3 = toScreen(s + shiftX, s);
      const p4 = toScreen(-s + shiftX, s);
      return (
        <polygon
          key={keyPrefix}
          points={`${p1.x},${p1.y} ${p2.x},${p2.y} ${p3.x},${p3.y} ${p4.x},${p4.y}`}
          {...fillProps}
          opacity={effOpacity}
        />
      );
    }
    case 'diamond': {
      const d = m.diamondHalfLen;
      const w = m.diamondHalfW;
      const shiftX = resolvedAlign === 'edge' ? -d : 0;
      const p1 = toScreen(d + shiftX, 0);
      const p2 = toScreen(shiftX, w);
      const p3 = toScreen(-d + shiftX, 0);
      const p4 = toScreen(shiftX, -w);
      return (
        <polygon
          key={keyPrefix}
          points={`${p1.x},${p1.y} ${p2.x},${p2.y} ${p3.x},${p3.y} ${p4.x},${p4.y}`}
          {...fillProps}
          opacity={effOpacity}
        />
      );
    }
    case 'tick': {
      const t = m.tickHalfLen;
      const shiftX = resolvedAlign === 'edge' ? -m.capSw / 2 : 0;
      const p1 = toScreen(shiftX, -t);
      const p2 = toScreen(shiftX, t);
      return (
        <line
          key={keyPrefix}
          x1={p1.x}
          y1={p1.y}
          x2={p2.x}
          y2={p2.y}
          {...strokeProps(m.capSw)}
          opacity={effOpacity}
        />
      );
    }
    case 'arch-slash': {
      const d = m.archHalfSpan;
      const shiftX = resolvedAlign === 'edge' ? -(m.capSw * Math.sqrt(2)) / 2 : 0;
      const p1 = toScreen(-d + shiftX, -d);
      const p2 = toScreen(d + shiftX, d);
      return (
        <line
          key={keyPrefix}
          x1={p1.x}
          y1={p1.y}
          x2={p2.x}
          y2={p2.y}
          {...strokeProps(m.capSw)}
          opacity={effOpacity}
        />
      );
    }
    case 'half-stroke': {
      const d = m.archHalfSpan;
      const shiftX = resolvedAlign === 'edge' ? -m.capSw / 2 : 0;
      const flipSide = cos < -1e-6 || (Math.abs(cos) <= 1e-6 && sin > 0);
      const tailY = flipSide ? d : -d;
      const tip = toScreen(shiftX, 0);
      const tail = toScreen(-d + shiftX, tailY);
      return (
        <line
          key={keyPrefix}
          x1={tail.x}
          y1={tail.y}
          x2={tip.x}
          y2={tip.y}
          {...strokeProps(m.capSw)}
          opacity={effOpacity}
        />
      );
    }
    default:
      return null;
  }
}

interface RichTextInlineEditorProps {
  annot: PdfAnnotation;
  scale: number;
  fitScale?: number;
  pageWidthPt?: number;
  pageHeightPt?: number;
  forceWrap?: boolean;
  isEditing: boolean;
  selectableText?: boolean;
  onTextSelectPointerDown?: () => void;
  focusNonce: number | null;
  restoreFocusNonce?: number | null;
  onCommit: (nextText: string, nextRuns?: RichTextRun[]) => void;
  onExit: () => void;
  onManualEdit: () => void;
  onSelectionChange: (sel: RichTextSelectionRange | null) => void;
  onShortcut: (kind: 'bold' | 'italic' | 'underline', sel: { start: number; end: number }) => void;
  onSanitizationNotice: (msg: string) => void;
  onNudge?: (dirX: -1 | 0 | 1, dirY: -1 | 0 | 1, repeat: boolean) => void;
  isFormRichText?: boolean;
  formFontSizePt?: number;
  multiline?: boolean;
  maxLength?: number;
  selectAllOnInitialFocus?: boolean;
  tooltip?: string;
  onFormBlur?: () => void;
  onFormKeyDown?: (e: React.KeyboardEvent<HTMLDivElement>) => boolean;
  onAfterCommitText?: (cleanText: string) => void;
}

function isCaretOnBoundaryVisualLine(
  root: HTMLElement,
  edge: 'first' | 'last',
  lineHeightPx: number,
  rotDeg: 0 | 90 | 180 | 270
): boolean {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return true;
  const caretRange = sel.getRangeAt(0);
  const caretRects = caretRange.getClientRects();
  const caretRect = caretRects.length > 0 ? caretRects[caretRects.length - 1] : null;
  if (!caretRect || (caretRect.width === 0 && caretRect.height === 0)) {
    return true;
  }
  const lineDivs = Array.from(root.children).filter(
    (c): c is HTMLElement => c instanceof HTMLElement
  );
  const targetLineDiv =
    edge === 'first' ? lineDivs[0] : lineDivs[lineDivs.length - 1];
  if (!targetLineDiv) return true;

  const lineRange = document.createRange();
  lineRange.selectNodeContents(targetLineDiv);
  const lineRects = Array.from(lineRange.getClientRects()).filter(
    (r) => r.width > 0 || r.height > 0
  );
  if (lineRects.length <= 1) return true;

  const threshold = Math.max(4, lineHeightPx * 0.45);
  if (rotDeg === 90) {
    const boundaryX =
      edge === 'first'
        ? Math.max(...lineRects.map((r) => r.right))
        : Math.min(...lineRects.map((r) => r.left));
    const caretX = edge === 'first' ? caretRect.right : caretRect.left;
    return Math.abs(caretX - boundaryX) <= threshold;
  }
  if (rotDeg === 180) {
    const boundaryY =
      edge === 'first'
        ? Math.max(...lineRects.map((r) => r.bottom))
        : Math.min(...lineRects.map((r) => r.top));
    const caretY = edge === 'first' ? caretRect.bottom : caretRect.top;
    return Math.abs(caretY - boundaryY) <= threshold;
  }
  if (rotDeg === 270) {
    const boundaryX =
      edge === 'first'
        ? Math.min(...lineRects.map((r) => r.left))
        : Math.max(...lineRects.map((r) => r.right));
    const caretX = edge === 'first' ? caretRect.left : caretRect.right;
    return Math.abs(caretX - boundaryX) <= threshold;
  }
  const boundaryY =
    edge === 'first'
      ? Math.min(...lineRects.map((r) => r.top))
      : Math.max(...lineRects.map((r) => r.bottom));
  const caretY = edge === 'first' ? caretRect.top : caretRect.bottom;
  return Math.abs(caretY - boundaryY) <= threshold;
}

const RichTextInlineDisplay: React.FC<{
  annot: PdfAnnotation;
  scale: number;
  fitScale?: number;
  selectableText?: boolean;
  onTextSelectPointerDown?: () => void;
  isFormRichText?: boolean;
  formFontSizePt?: number;
  multiline?: boolean;
}> = ({
  annot,
  scale,
  fitScale = 1,
  selectableText = false,
  onTextSelectPointerDown,
  isFormRichText = false,
  formFontSizePt,
  multiline = false,
}) => {
  const runs = getAnnotationRuns(annot);
  const isEmptyTypewriter =
    annot.type === 'typewriter' && isTypewriterEmptyOrPhantomNewline(annot.text);
  const runLines = isEmptyTypewriter ? [[]] : splitRunsIntoLines(runs);
  const noWrapLine = isFormRichText ? !multiline : resolveTextboxNoWrap(annot);
  const baseAlign = annot.style.textAlign || annot.textAlign || 'left';
  const vAlign = isFormRichText
    ? multiline
      ? 'top'
      : 'middle'
    : annot.style.verticalAlign || 'top';
  const isUnifiedBox = annot.type === 'textbox' || annot.type === 'callout';
  const lh = isFormRichText
    ? 1.15
    : isUnifiedBox
    ? resolveTextboxLineHeight(annot.style)
    : annot.style.lineHeight ?? 1;
  const effScale = annot.type === 'typewriter' ? fitScale : 1;
  const isBaseSup = annot.style.textScript === 'superscript';
  const isBaseSub = annot.style.textScript === 'subscript';
  const resolvedBasePt =
    isFormRichText && formFontSizePt && formFontSizePt > 0
      ? formFontSizePt
      : annot.style.fontSize || 12;
  const configuredBasePt = annot.style.fontSize && annot.style.fontSize > 0
    ? annot.style.fontSize
    : resolvedBasePt;
  const formShrinkRatio =
    isFormRichText && annot.formField?.shrinkToFit && configuredBasePt > 0
      ? resolvedBasePt / configuredBasePt
      : 1;
  const baseFontPx = resolvedBasePt * effScale * scale;
  const effFontPx = isUnifiedBox
    ? resolveTextboxEffectiveFontSizePt(annot.style.fontSize, annot.style.textScript) * scale
    : isBaseSup || isBaseSub
    ? Math.max(2, baseFontPx * 0.72)
    : baseFontPx;
  const indentPx = isFormRichText
    ? 0
    : (annot.style.textIndentLevel ?? 0) *
      (isUnifiedBox ? TEXTBOX_INDENT_STEP_PT : 14) *
      effScale *
      scale;
  const spaceBeforePx = isFormRichText ? 0 : (annot.style.spaceBefore ?? 0) * effScale * scale;
  const spaceAfterPx = isFormRichText ? 0 : (annot.style.spaceAfter ?? 0) * effScale * scale;

  const isTypewriter = annot.type === 'typewriter';
  const useFlexVerticalAlign = isUnifiedBox || isFormRichText || isTypewriter;
  const boxPadPt = isTypewriter
    ? getTypewriterPaddingPt(annot.style)
    : isUnifiedBox
    ? getTextboxInnerPaddingPt(annot.style, annot.type === 'callout')
    : 0;
  const hasNegPad = boxPadPt < 0;
  const formPadX = isFormRichText ? Math.max(0.5, 2 * scale) : 0;
  const formPadY = isFormRichText && multiline ? Math.max(0.5, 1.5 * scale) : 0;

  const isTrimmedBox = isTypewriter || isUnifiedBox;
  let topTrimPx = 0;
  let descenderPadPx = 0;
  if (isTypewriter) {
    const baseMetricPt =
      isBaseSup || isBaseSub ? Math.max(2, resolvedBasePt * 0.72) : resolvedBasePt;
    let firstPt = baseMetricPt;
    let firstFam = annot.style.fontFamily;
    let firstWeight = annot.style.fontWeight;
    let firstStyle = annot.style.fontStyle;
    let lastPt = baseMetricPt;
    let lastFam = annot.style.fontFamily;
    let lastWeight = annot.style.fontWeight;
    let lastStyle = annot.style.fontStyle;
    if (!isEmptyTypewriter && runLines.length > 0) {
      for (const seg of runLines[0]) {
        const eff = { ...annot.style, ...(seg.style || {}) };
        const segBase = eff.fontSize || 12;
        const segSz =
          eff.textScript === 'superscript' || eff.textScript === 'subscript'
            ? Math.max(2, segBase * 0.72)
            : segBase;
        if (segSz > firstPt) {
          firstPt = segSz;
          firstFam = eff.fontFamily;
          firstWeight = eff.fontWeight;
          firstStyle = eff.fontStyle;
        }
      }
      for (const seg of runLines[runLines.length - 1]) {
        const eff = { ...annot.style, ...(seg.style || {}) };
        const segBase = eff.fontSize || 12;
        const segSz =
          eff.textScript === 'superscript' || eff.textScript === 'subscript'
            ? Math.max(2, segBase * 0.72)
            : segBase;
        if (segSz > lastPt) {
          lastPt = segSz;
          lastFam = eff.fontFamily;
          lastWeight = eff.fontWeight;
          lastStyle = eff.fontStyle;
        }
      }
    }
    topTrimPx =
      getTypewriterTopTrimPt(firstPt, lh, firstFam, firstWeight, firstStyle) * effScale * scale;
    descenderPadPx =
      getTypewriterDescenderBufferPt(lastPt, lh, lastFam, lastWeight, lastStyle) * effScale * scale;
  } else if (isUnifiedBox) {
    topTrimPx = getTextboxTopTrimPt(annot.style) * scale;
    descenderPadPx = getTextboxDescenderBufferPt(annot.style) * scale;
  }

  const lineNodes = runLines.map((line, lIdx) => (
        <div
          key={lIdx}
          style={{
            boxSizing: 'content-box',
            margin: 0,
            minHeight: `${effFontPx * lh}px`,
            paddingTop: spaceBeforePx > 0 ? `${spaceBeforePx}px` : undefined,
            paddingBottom: spaceAfterPx > 0 ? `${spaceAfterPx}px` : undefined,
          }}
        >
          {line.length === 0 ? (
            '\u200B'
          ) : (
            line.map((seg, sIdx) => {
              const eff = { ...annot.style, ...(seg.style || {}) };
              const segPt = isFormRichText
                ? seg.style?.fontSize && seg.style.fontSize > 0
                  ? seg.style.fontSize * formShrinkRatio
                  : resolvedBasePt
                : eff.fontSize || 12;
              const baseSz = segPt * effScale * scale;
              const isSup = eff.textScript === 'superscript';
              const isSub = eff.textScript === 'subscript';
              const effSz = isUnifiedBox
                ? resolveTextboxEffectiveFontSizePt(eff.fontSize, eff.textScript) * scale
                : isSup || isSub
                ? Math.max(2, baseSz * 0.72)
                : baseSz;
              const decors: string[] = [];
              if (eff.underline) decors.push('underline');
              if (eff.strikethrough) decors.push('line-through');
              return (
                <span
                  key={sIdx}
                  style={{
                    fontFamily: resolveCanvasFontFamily(eff.fontFamily),
                    fontSize: `${effSz}px`,
                    fontWeight: eff.fontWeight || 'normal',
                    fontStyle: eff.fontStyle || 'normal',
                    fontKerning: 'none',
                    fontVariantLigatures: 'none',
                    textDecoration: decors.length > 0 ? decors.join(' ') : undefined,
                    color: eff.textColor || '#0F172A',
                    opacity: eff.textOpacity ?? 1,
                    backgroundColor:
                      eff.textHighlightColor && eff.textHighlightColor !== 'transparent'
                        ? eff.textHighlightColor
                        : undefined,
                    letterSpacing: eff.letterSpacing
                      ? `${eff.letterSpacing * effScale * scale}px`
                      : undefined,
                    wordSpacing: eff.wordSpacing
                      ? `${eff.wordSpacing * effScale * scale}px`
                      : undefined,
                    verticalAlign: isSup ? 'super' : isSub ? 'sub' : undefined,
                    display:
                      eff.charScaleX && eff.charScaleX !== 100 ? 'inline-block' : undefined,
                    transform:
                      eff.charScaleX && eff.charScaleX !== 100
                        ? `scaleX(${eff.charScaleX / 100})`
                        : undefined,
                    transformOrigin: 'left center',
                  }}
                >
                  {seg.text}
                </span>
              );
            })
          )}
        </div>
      ));

  const blockContent = (
    <div
      onPointerDown={selectableText ? () => onTextSelectPointerDown?.() : undefined}
      style={{
        display: isTrimmedBox ? 'flex' : 'block',
        flexDirection: isTrimmedBox ? 'column' : undefined,
        overflow: isTrimmedBox ? 'visible' : undefined,
        width: '100%',
        minWidth: isUnifiedBox || isFormRichText ? 0 : undefined,
        maxWidth: isUnifiedBox || isFormRichText ? '100%' : undefined,
        boxSizing: 'border-box',
        margin: 0,
        marginTop:
          useFlexVerticalAlign && (vAlign === 'middle' || vAlign === 'bottom') ? 'auto' : undefined,
        marginBottom: useFlexVerticalAlign && vAlign === 'middle' ? 'auto' : undefined,
        textAlign: baseAlign,
        fontFamily: resolveCanvasFontFamily(annot.style.fontFamily),
        fontSize: `${effFontPx}px`,
        fontWeight: annot.style.fontWeight || 'normal',
        fontStyle: annot.style.fontStyle || 'normal',
        fontKerning: 'none',
        fontVariantLigatures: 'none',
        lineHeight: lh,
        paddingLeft: isFormRichText ? `${formPadX}px` : `${indentPx}px`,
        paddingRight: isFormRichText ? `${formPadX}px` : 0,
        paddingTop: isFormRichText ? `${formPadY}px` : 0,
        paddingBottom: isFormRichText ? `${formPadY}px` : 0,
        whiteSpace: noWrapLine ? 'pre' : 'pre-wrap',
        overflowWrap: noWrapLine ? 'normal' : 'break-word',
        wordBreak: noWrapLine ? 'normal' : 'break-word',
        tabSize: 4,
        ...(selectableText
          ? {
              pointerEvents: 'auto' as const,
              cursor: 'text',
              userSelect: 'text' as const,
              WebkitUserSelect: 'text' as const,
            }
          : {}),
      }}
    >
      {isTrimmedBox ? (
        <div
          style={{
            marginTop: `-${topTrimPx}px`,
            paddingBottom: descenderPadPx > 0 ? `${descenderPadPx}px` : undefined,
            overflow: 'visible',
          }}
        >
          {lineNodes}
        </div>
      ) : (
        lineNodes
      )}
    </div>
  );

  if (useFlexVerticalAlign) {
    return (
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          flex: isTypewriter || isUnifiedBox ? '1 1 auto' : undefined,
          width: hasNegPad ? 'auto' : '100%',
          minWidth: 0,
          height: hasNegPad ? 'auto' : isTypewriter || isUnifiedBox ? undefined : '100%',
          minHeight: isTypewriter || isUnifiedBox ? 0 : undefined,
          margin: hasNegPad ? `${boxPadPt * scale}px` : undefined,
          overflow: isFormRichText ? 'hidden' : 'visible',
        }}
      >
        {blockContent}
      </div>
    );
  }

  return blockContent;
};

const RichTextInlineEditor: React.FC<RichTextInlineEditorProps> = ({
  annot,
  scale,
  fitScale = 1,
  forceWrap = false,
  isEditing,
  selectableText = false,
  onTextSelectPointerDown,
  focusNonce,
  restoreFocusNonce = null,
  onCommit,
  onExit,
  onManualEdit,
  onSelectionChange,
  onShortcut,
  onSanitizationNotice,
  onNudge,
  isFormRichText = false,
  formFontSizePt,
  multiline = false,
  maxLength,
  selectAllOnInitialFocus = false,
  tooltip,
  onFormBlur,
  onFormKeyDown,
  onAfterCommitText,
}) => {
  const editorRef = useRef<HTMLDivElement | null>(null);
  const scrollWrapRef = useRef<HTMLDivElement | null>(null);
  const isComposingRef = useRef(false);
  const suppressSelectionReportRef = useRef(false);
  const lastSelectionRef = useRef<{ start: number; end: number }>({ start: 0, end: 0 });
  const pendingRestoreSelRef = useRef<{ start: number; end: number } | null>(null);
  const wasEditingRef = useRef(false);
  const handledFocusNonceRef = useRef<number | null>(null);
  const handledRestoreFocusNonceRef = useRef<number | null>(null);
  const latestTextLenRef = useRef<number>((annot.text || '').length);
  latestTextLenRef.current = (annot.text || '').length;
  const latestAnnotRef = useRef<PdfAnnotation>(annot);
  latestAnnotRef.current = annot;

  type EditorUndoSnapshot = {
    text: string;
    runs: RichTextRun[] | undefined;
    selStart: number;
    selEnd: number;
  };
  const undoStackRef = useRef<EditorUndoSnapshot[]>([]);
  const redoStackRef = useRef<EditorUndoSnapshot[]>([]);
  const lastTypedCommitAtRef = useRef<number>(0);
  const lastTypedKindRef = useRef<'insert' | 'boundary' | 'delete' | 'other'>('other');
  const pendingShortcutUndoCaptureRef = useRef<boolean>(false);

  const cloneEditorRuns = useCallback((runs?: RichTextRun[]): RichTextRun[] | undefined => {
    if (!runs || runs.length === 0) return undefined;
    return runs.map((r) => ({
      text: r.text,
      ...(r.style ? { style: { ...r.style } } : {}),
    }));
  }, []);

  const pushEditorUndoSnapshot = useCallback(
    (
      nextSnap: EditorUndoSnapshot,
      kind: 'insert' | 'boundary' | 'delete' | 'other',
      forceNewEntry: boolean
    ) => {
      const stack = undoStackRef.current;
      if (stack.length === 0) {
        const cur = latestAnnotRef.current;
        const curSel = lastSelectionRef.current;
        stack.push({
          text: cur.text || '',
          runs: cloneEditorRuns(cur.runs),
          selStart: curSel.start,
          selEnd: curSel.end,
        });
      }
      const now = Date.now();
      const canCoalesce =
        !forceNewEntry &&
        kind === 'insert' &&
        lastTypedKindRef.current === 'insert' &&
        stack.length > 1 &&
        now - lastTypedCommitAtRef.current <= 500;
      const cloned: EditorUndoSnapshot = {
        text: nextSnap.text,
        runs: cloneEditorRuns(nextSnap.runs),
        selStart: nextSnap.selStart,
        selEnd: nextSnap.selEnd,
      };
      if (canCoalesce) {
        stack[stack.length - 1] = cloned;
      } else {
        stack.push(cloned);
        if (stack.length > 200) {
          stack.shift();
        }
      }
      redoStackRef.current = [];
      lastTypedKindRef.current = kind;
      lastTypedCommitAtRef.current = now;
    },
    [cloneEditorRuns]
  );

  const [scrollOverflow, setScrollOverflow] = useState<{ x: boolean; y: boolean }>({
    x: false,
    y: false,
  });
  const noWrapLineForEffect = isFormRichText
    ? !multiline
    : resolveTextboxNoWrap(annot, forceWrap);

  // Sync focus & caret to end (or select-all for form fields) when entering edit mode
  useEffect(() => {
    if (!isEditing) {
      wasEditingRef.current = false;
      undoStackRef.current = [];
      redoStackRef.current = [];
      lastTypedCommitAtRef.current = 0;
      lastTypedKindRef.current = 'other';
      pendingShortcutUndoCaptureRef.current = false;
      return;
    }
    const enteredNewly = !wasEditingRef.current;
    const newFocusReq =
      focusNonce !== null && focusNonce !== handledFocusNonceRef.current;
    if (enteredNewly || newFocusReq) {
      wasEditingRef.current = true;
      if (newFocusReq) {
        handledFocusNonceRef.current = focusNonce;
      }
      const endLen = latestTextLenRef.current;
      const initSel =
        selectAllOnInitialFocus && endLen > 0
          ? { start: 0, end: endLen }
          : { start: endLen, end: endLen };
      lastSelectionRef.current = initSel;
      pendingRestoreSelRef.current = initSel;
      if (enteredNewly) {
        const startAnnot = latestAnnotRef.current;
        undoStackRef.current = [
          {
            text: startAnnot.text || '',
            runs: cloneEditorRuns(startAnnot.runs),
            selStart: initSel.start,
            selEnd: initSel.end,
          },
        ];
        redoStackRef.current = [];
        lastTypedCommitAtRef.current = 0;
        lastTypedKindRef.current = 'other';
        pendingShortcutUndoCaptureRef.current = false;
      }
      requestAnimationFrame(() => {
        const el = editorRef.current;
        if (!el) return;
        el.focus({ preventScroll: true });
        resetHiddenAncestorScroll(el);
        setEditableSelectionOffsets(el, initSel.start, initSel.end);
        onSelectionChange({
          annotId: annot.id,
          start: initSel.start,
          end: initSel.end,
        });
      });
    }
  }, [isEditing, focusNonce, annot.id, onSelectionChange, selectAllOnInitialFocus, cloneEditorRuns]);

  // Restore focus & preserved selection after ribbon controls (e.g. Font Family, Font Size, Color, toggles)
  useEffect(() => {
    if (!isEditing) return;
    if (
      restoreFocusNonce !== null &&
      restoreFocusNonce !== undefined &&
      restoreFocusNonce !== handledRestoreFocusNonceRef.current
    ) {
      handledRestoreFocusNonceRef.current = restoreFocusNonce;
      requestAnimationFrame(() => {
        const el = editorRef.current;
        if (!el) return;
        const activeNow = document.activeElement as HTMLElement | null;
        const isTypingInRibbonInput = Boolean(
          activeNow &&
            activeNow !== el &&
            activeNow.closest('[data-ribbon-toolbar="true"], [data-ribbon-popover="true"]') &&
            activeNow.matches(
              'input:not([type="button"]):not([type="submit"]):not([type="checkbox"]):not([type="radio"]):not([type="color"]), select, textarea'
            )
        );
        if (isTypingInRibbonInput) return;
        const textLen = latestTextLenRef.current;
        const cur = {
          start: Math.max(0, Math.min(textLen, lastSelectionRef.current.start)),
          end: Math.max(0, Math.min(textLen, lastSelectionRef.current.end)),
        };
        suppressSelectionReportRef.current = true;
        try {
          if (document.activeElement !== el) {
            el.focus({ preventScroll: true });
          }
          resetHiddenAncestorScroll(el);
          setEditableSelectionOffsets(el, cur.start, cur.end);
          lastSelectionRef.current = cur;
        } finally {
          queueMicrotask(() => {
            suppressSelectionReportRef.current = false;
          });
        }
        onSelectionChange({
          annotId: annot.id,
          start: cur.start,
          end: cur.end,
        });
      });
    }
  }, [isEditing, restoreFocusNonce, annot.id, onSelectionChange]);

  // Track live selection changes while the contentEditable editor holds focus
  useEffect(() => {
    if (!isEditing) return;
    const handleSelChange = () => {
      if (suppressSelectionReportRef.current || isComposingRef.current) return;
      const el = editorRef.current;
      if (!el || document.activeElement !== el) return;
      const offs = getEditableSelectionOffsets(el);
      if (!offs) return;
      lastSelectionRef.current = offs;
      onSelectionChange({
        annotId: annot.id,
        start: offs.start,
        end: offs.end,
      });
    };
    document.addEventListener('selectionchange', handleSelChange);
    return () => document.removeEventListener('selectionchange', handleSelChange);
  }, [isEditing, annot.id, onSelectionChange]);

  // Imperatively build rich-text line/run DOM inside contentEditable and preserve selection
  useLayoutEffect(() => {
    if (!isEditing) return;
    const el = editorRef.current;
    if (!el || isComposingRef.current) return;

    suppressSelectionReportRef.current = true;
    const isUnifiedBox = annot.type === 'textbox' || annot.type === 'callout';
    const lh = isFormRichText
      ? 1.15
      : isUnifiedBox
      ? resolveTextboxLineHeight(annot.style)
      : annot.style.lineHeight ?? 1;
    const effScale = annot.type === 'typewriter' ? fitScale : 1;
    const spaceBeforePx = isFormRichText ? 0 : (annot.style.spaceBefore ?? 0) * effScale * scale;
    const spaceAfterPx = isFormRichText ? 0 : (annot.style.spaceAfter ?? 0) * effScale * scale;
    const isBaseSup = annot.style.textScript === 'superscript';
    const isBaseSub = annot.style.textScript === 'subscript';
    const resolvedBasePt =
      isFormRichText && formFontSizePt && formFontSizePt > 0
        ? formFontSizePt
        : annot.style.fontSize || 12;
    const configuredBasePt = annot.style.fontSize && annot.style.fontSize > 0
      ? annot.style.fontSize
      : resolvedBasePt;
    const formShrinkRatio =
      isFormRichText && annot.formField?.shrinkToFit && configuredBasePt > 0
        ? resolvedBasePt / configuredBasePt
        : 1;
    const baseFontPx = resolvedBasePt * effScale * scale;
    const effFontPx = isUnifiedBox
      ? resolveTextboxEffectiveFontSizePt(annot.style.fontSize, annot.style.textScript) * scale
      : isBaseSup || isBaseSub
      ? Math.max(2, baseFontPx * 0.72)
      : baseFontPx;

    const runs = getAnnotationRuns(annot);
    const isEmptyTypewriter =
      annot.type === 'typewriter' && isTypewriterEmptyOrPhantomNewline(annot.text);
    const runLines = isEmptyTypewriter ? [[]] : splitRunsIntoLines(runs);
    const frag = document.createDocumentFragment();

    runLines.forEach((line, lIdx) => {
      const lineDiv = document.createElement('div');
      lineDiv.dataset.lineIdx = String(lIdx);
      lineDiv.style.boxSizing = 'content-box';
      lineDiv.style.margin = '0';
      lineDiv.style.minHeight = `${effFontPx * lh}px`;
      if (spaceBeforePx > 0) {
        lineDiv.style.paddingTop = `${spaceBeforePx}px`;
      }
      if (spaceAfterPx > 0) {
        lineDiv.style.paddingBottom = `${spaceAfterPx}px`;
      }
      if (line.length === 0) {
        const sentinel = document.createElement('br');
        sentinel.dataset.sentinel = 'true';
        lineDiv.appendChild(sentinel);
      } else {
        line.forEach((seg) => {
          const eff = { ...annot.style, ...(seg.style || {}) };
          const segPt = isFormRichText
            ? seg.style?.fontSize && seg.style.fontSize > 0
              ? seg.style.fontSize * formShrinkRatio
              : resolvedBasePt
            : eff.fontSize || 12;
          const baseSz = segPt * effScale * scale;
          const isSup = eff.textScript === 'superscript';
          const isSub = eff.textScript === 'subscript';
          const effSz = isUnifiedBox
            ? resolveTextboxEffectiveFontSizePt(eff.fontSize, eff.textScript) * scale
            : isSup || isSub
            ? Math.max(2, baseSz * 0.72)
            : baseSz;
          const decors: string[] = [];
          if (eff.underline) decors.push('underline');
          if (eff.strikethrough) decors.push('line-through');

          const span = document.createElement('span');
          span.dataset.runSeg = 'true';
          span.style.fontFamily = resolveCanvasFontFamily(eff.fontFamily);
          span.style.fontSize = `${effSz}px`;
          span.style.fontWeight = eff.fontWeight || 'normal';
          span.style.fontStyle = eff.fontStyle || 'normal';
          span.style.fontKerning = 'none';
          span.style.fontVariantLigatures = 'none';
          if (decors.length > 0) {
            span.style.textDecoration = decors.join(' ');
          }
          span.style.color = eff.textColor || '#0F172A';
          span.style.opacity = String(eff.textOpacity ?? 1);
          if (eff.textHighlightColor && eff.textHighlightColor !== 'transparent') {
            span.style.backgroundColor = eff.textHighlightColor;
          }
          if (eff.letterSpacing) {
            span.style.letterSpacing = `${eff.letterSpacing * effScale * scale}px`;
          }
          if (eff.wordSpacing) {
            span.style.wordSpacing = `${eff.wordSpacing * effScale * scale}px`;
          }
          if (isSup) {
            span.style.verticalAlign = 'super';
          } else if (isSub) {
            span.style.verticalAlign = 'sub';
          }
          if (eff.charScaleX && eff.charScaleX !== 100) {
            span.style.display = 'inline-block';
            span.style.transform = `scaleX(${eff.charScaleX / 100})`;
            span.style.transformOrigin = 'left center';
          }
          span.textContent = seg.text;
          lineDiv.appendChild(span);
        });
      }
      frag.appendChild(lineDiv);
    });

    el.replaceChildren(frag);

    const textLenNow = (annot.text || '').length;
    const targetSel = pendingRestoreSelRef.current;
    if (targetSel) {
      pendingRestoreSelRef.current = null;
      const clampedTarget = {
        start: Math.max(0, Math.min(textLenNow, targetSel.start)),
        end: Math.max(0, Math.min(textLenNow, targetSel.end)),
      };
      if (document.activeElement === el) {
        setEditableSelectionOffsets(el, clampedTarget.start, clampedTarget.end);
        lastSelectionRef.current = clampedTarget;
      }
    } else if (document.activeElement === el) {
      const cur = {
        start: Math.max(0, Math.min(textLenNow, lastSelectionRef.current.start)),
        end: Math.max(0, Math.min(textLenNow, lastSelectionRef.current.end)),
      };
      setEditableSelectionOffsets(el, cur.start, cur.end);
      lastSelectionRef.current = cur;
    }
    queueMicrotask(() => {
      suppressSelectionReportRef.current = false;
    });

    if (pendingShortcutUndoCaptureRef.current) {
      pendingShortcutUndoCaptureRef.current = false;
      const selAfter = lastSelectionRef.current;
      pushEditorUndoSnapshot(
        {
          text: annot.text || '',
          runs: annot.runs,
          selStart: selAfter.start,
          selEnd: selAfter.end,
        },
        'other',
        true
      );
    }

    const scrollTarget = isUnifiedBox ? scrollWrapRef.current || el : el;
    if (annot.type === 'textbox' && (annot.style.autoGrowRight || annot.style.autoGrowDown)) {
      if (scrollTarget.scrollLeft !== 0) scrollTarget.scrollLeft = 0;
      if (scrollTarget.scrollTop !== 0) scrollTarget.scrollTop = 0;
    } else if (annot.type === 'typewriter') {
      // Typewriter never shows scrollbars; always keep scroll pinned to origin
      if (scrollTarget.scrollLeft !== 0) scrollTarget.scrollLeft = 0;
      if (scrollTarget.scrollTop !== 0) scrollTarget.scrollTop = 0;
    }
    const hasY =
      annot.type === 'typewriter'
        ? false
        : scrollTarget.scrollHeight > scrollTarget.clientHeight + 2;
    const hasX =
      annot.type === 'typewriter'
        ? false
        : noWrapLineForEffect && scrollTarget.scrollWidth > scrollTarget.clientWidth + 2;
    setScrollOverflow((prev) =>
      prev.x === hasX && prev.y === hasY ? prev : { x: hasX, y: hasY }
    );
  }, [
    isEditing,
    annot,
    scale,
    fitScale,
    noWrapLineForEffect,
    isFormRichText,
    formFontSizePt,
    pushEditorUndoSnapshot,
  ]);

  const reportSelection = useCallback(() => {
    const el = editorRef.current;
    if (!el || isComposingRef.current) return;
    const offs = getEditableSelectionOffsets(el);
    if (!offs) return;
    lastSelectionRef.current = offs;
    onSelectionChange({
      annotId: annot.id,
      start: offs.start,
      end: offs.end,
    });
  }, [annot.id, onSelectionChange]);

  const commitEditableDom = useCallback(() => {
    const el = editorRef.current;
    if (!el) return;
    const normalizedEmpty = normalizeContentEditableEmptyState({ root: el });
    if (normalizedEmpty.isVisuallyEmpty) {
      const zeroSel = { start: 0, end: 0 };
      lastSelectionRef.current = zeroSel;
      pendingRestoreSelRef.current = zeroSel;
      // If React state was already empty, ensure Chromium's untagged phantom <br> is immediately
      // replaced with a single sentinel line block so the editor stays locked at 1 row.
      if (!(annot.text || '').length && !el.querySelector('br[data-sentinel="true"]')) {
        suppressSelectionReportRef.current = true;
        const lineDiv = document.createElement('div');
        lineDiv.dataset.lineIdx = '0';
        lineDiv.style.boxSizing = 'content-box';
        lineDiv.style.margin = '0';
        const sentinel = document.createElement('br');
        sentinel.dataset.sentinel = 'true';
        lineDiv.appendChild(sentinel);
        el.replaceChildren(lineDiv);
        if (document.activeElement === el) {
          setEditableSelectionOffsets(el, 0, 0);
        }
        suppressSelectionReportRef.current = false;
      }
      onSelectionChange({
        annotId: annot.id,
        start: 0,
        end: 0,
      });
      if ((annot.text || '').length > 0) {
        pushEditorUndoSnapshot(
          { text: '', runs: undefined, selStart: 0, selEnd: 0 },
          'delete',
          true
        );
      }
      onManualEdit();
      onCommit('', undefined);
      onAfterCommitText?.('');
      return;
    }

    let rawVal = normalizedEmpty.text;
    if (isFormRichText && !multiline) {
      rawVal = rawVal.replace(/[\r\n]+/g, ' ');
    }
    const rawSel = getEditableSelectionOffsets(el) || lastSelectionRef.current;
    const san = sanitizeTextForWinAnsiDetailed(rawVal, { preserveTabs: !isFormRichText });
    if (san.changed) {
      const toastMsg = formatSanitizationToast(san);
      if (toastMsg) onSanitizationNotice(toastMsg);
    }
    let cleanText = san.text;
    if (isFormRichText && typeof maxLength === 'number' && maxLength > 0 && cleanText.length > maxLength) {
      cleanText = cleanText.slice(0, maxLength);
    }
    const nextStart = Math.min(
      cleanText.length,
      san.changed
        ? sanitizeTextForWinAnsiDetailed(rawVal.slice(0, rawSel.start), {
            preserveTabs: !isFormRichText,
          }).text.length
        : rawSel.start
    );
    const nextEnd = Math.min(
      cleanText.length,
      san.changed
        ? sanitizeTextForWinAnsiDetailed(rawVal.slice(0, rawSel.end), {
            preserveTabs: !isFormRichText,
          }).text.length
        : rawSel.end
    );
    const nextSel = {
      start: Math.min(nextStart, nextEnd),
      end: Math.max(nextStart, nextEnd),
    };
    const prevText = annot.text || '';
    const isSingleCharInsert =
      cleanText.length === prevText.length + 1 &&
      nextSel.start === nextSel.end &&
      nextSel.start > 0;
    const insertedChar = isSingleCharInsert ? cleanText[nextSel.start - 1] : '';
    const isBoundaryChar = /[\s.,!?;:'"()[\]{}\-/\\]/.test(insertedChar);
    const isDeletion = cleanText.length < prevText.length;
    const editKind: 'insert' | 'boundary' | 'delete' | 'other' = isSingleCharInsert
      ? isBoundaryChar
        ? 'boundary'
        : 'insert'
      : isDeletion
      ? 'delete'
      : 'other';

    lastSelectionRef.current = nextSel;
    pendingRestoreSelRef.current = nextSel;
    onSelectionChange({
      annotId: annot.id,
      start: nextSel.start,
      end: nextSel.end,
    });
    onManualEdit();
    if (annot.runs && annot.runs.length > 0) {
      const updated = updateRunsFromPlainTextDiff(annot, cleanText);
      pushEditorUndoSnapshot(
        { text: updated.text, runs: updated.runs, selStart: nextSel.start, selEnd: nextSel.end },
        editKind,
        editKind !== 'insert'
      );
      onCommit(updated.text, updated.runs);
    } else {
      pushEditorUndoSnapshot(
        { text: cleanText, runs: undefined, selStart: nextSel.start, selEnd: nextSel.end },
        editKind,
        editKind !== 'insert'
      );
      onCommit(cleanText, undefined);
    }
    onAfterCommitText?.(cleanText);
  }, [
    annot,
    isFormRichText,
    multiline,
    maxLength,
    onCommit,
    onManualEdit,
    onSanitizationNotice,
    onSelectionChange,
    onAfterCommitText,
    pushEditorUndoSnapshot,
  ]);

  const applySpliceEdit = useCallback(
    (inserted: string) => {
      const el = editorRef.current;
      const curSel = (el ? getEditableSelectionOffsets(el) : null) || lastSelectionRef.current;
      const prevLen = (annot.text || '').length;
      const lo = Math.max(0, Math.min(prevLen, Math.min(curSel.start, curSel.end)));
      const hi = Math.max(0, Math.min(prevLen, Math.max(curSel.start, curSel.end)));
      let cleanInserted = isFormRichText && !multiline ? inserted.replace(/[\r\n]+/g, ' ') : inserted;
      if (isFormRichText && typeof maxLength === 'number' && maxLength > 0) {
        const avail = Math.max(0, maxLength - (prevLen - (hi - lo)));
        if (cleanInserted.length > avail) {
          cleanInserted = cleanInserted.slice(0, avail);
        }
      }
      const next = spliceTextIntoRuns(annot, lo, hi, cleanInserted);
      const caret = lo + cleanInserted.length;
      const nextSel = { start: caret, end: caret };
      lastSelectionRef.current = nextSel;
      pendingRestoreSelRef.current = nextSel;
      onSelectionChange({
        annotId: annot.id,
        start: caret,
        end: caret,
      });
      pushEditorUndoSnapshot(
        { text: next.text, runs: next.runs, selStart: caret, selEnd: caret },
        'other',
        true
      );
      onManualEdit();
      onCommit(next.text, next.runs);
      onAfterCommitText?.(next.text);
    },
    [
      annot,
      isFormRichText,
      multiline,
      maxLength,
      onCommit,
      onManualEdit,
      onSelectionChange,
      onAfterCommitText,
      pushEditorUndoSnapshot,
    ]
  );

  if (!isEditing) {
    return (
      <RichTextInlineDisplay
        annot={annot}
        scale={scale}
        fitScale={fitScale}
        selectableText={selectableText}
        onTextSelectPointerDown={onTextSelectPointerDown}
        isFormRichText={isFormRichText}
        formFontSizePt={formFontSizePt}
        multiline={multiline}
      />
    );
  }

  const isUnifiedBox = annot.type === 'textbox' || annot.type === 'callout';
  const align = annot.style.textAlign || annot.textAlign || 'left';
  const vAlign = isFormRichText
    ? multiline
      ? 'top'
      : 'middle'
    : annot.style.verticalAlign || 'top';
  const lh = isFormRichText
    ? 1.15
    : isUnifiedBox
    ? resolveTextboxLineHeight(annot.style)
    : annot.style.lineHeight ?? 1;
  const effScale = annot.type === 'typewriter' ? fitScale : 1;
  const isSup = annot.style.textScript === 'superscript';
  const isSub = annot.style.textScript === 'subscript';
  const resolvedBasePt =
    isFormRichText && formFontSizePt && formFontSizePt > 0
      ? formFontSizePt
      : annot.style.fontSize || 12;
  const baseFontPx = resolvedBasePt * effScale * scale;
  const effFontPx = isUnifiedBox
    ? resolveTextboxEffectiveFontSizePt(annot.style.fontSize, annot.style.textScript) * scale
    : isSup || isSub
    ? Math.max(2, baseFontPx * 0.72)
    : baseFontPx;
  const indentPx = isFormRichText
    ? 0
    : (annot.style.textIndentLevel ?? 0) *
      (isUnifiedBox ? TEXTBOX_INDENT_STEP_PT : 14) *
      effScale *
      scale;
  const spaceBeforePx = isFormRichText ? 0 : (annot.style.spaceBefore ?? 0) * effScale * scale;
  const spaceAfterPx = isFormRichText ? 0 : (annot.style.spaceAfter ?? 0) * effScale * scale;
  const isTypewriter = annot.type === 'typewriter';
  const useFlexVerticalAlign = isUnifiedBox || isFormRichText || isTypewriter;
  const boxPadPt = isTypewriter
    ? getTypewriterPaddingPt(annot.style)
    : isUnifiedBox
    ? getTextboxInnerPaddingPt(annot.style, annot.type === 'callout')
    : 0;
  const hasNegPad = boxPadPt < 0;
  const isTrimmedBox = isTypewriter || isUnifiedBox;
  const disableClipForBleed = isTypewriter || hasNegPad;
  let topTrimPx = 0;
  let descenderPadPx = 0;
  if (isTypewriter) {
    const baseMetricPt = isSup || isSub ? Math.max(2, resolvedBasePt * 0.72) : resolvedBasePt;
    let firstPt = baseMetricPt;
    let firstFam = annot.style.fontFamily;
    let firstWeight = annot.style.fontWeight;
    let firstStyle = annot.style.fontStyle;
    let lastPt = baseMetricPt;
    let lastFam = annot.style.fontFamily;
    let lastWeight = annot.style.fontWeight;
    let lastStyle = annot.style.fontStyle;
    if (!isTypewriterEmptyOrPhantomNewline(annot.text)) {
      const edLines = splitRunsIntoLines(getAnnotationRuns(annot));
      if (edLines.length > 0) {
        for (const seg of edLines[0]) {
          const eff = { ...annot.style, ...(seg.style || {}) };
          const segBase = eff.fontSize || 12;
          const segSz =
            eff.textScript === 'superscript' || eff.textScript === 'subscript'
              ? Math.max(2, segBase * 0.72)
              : segBase;
          if (segSz > firstPt) {
            firstPt = segSz;
            firstFam = eff.fontFamily;
            firstWeight = eff.fontWeight;
            firstStyle = eff.fontStyle;
          }
        }
        for (const seg of edLines[edLines.length - 1]) {
          const eff = { ...annot.style, ...(seg.style || {}) };
          const segBase = eff.fontSize || 12;
          const segSz =
            eff.textScript === 'superscript' || eff.textScript === 'subscript'
              ? Math.max(2, segBase * 0.72)
              : segBase;
          if (segSz > lastPt) {
            lastPt = segSz;
            lastFam = eff.fontFamily;
            lastWeight = eff.fontWeight;
            lastStyle = eff.fontStyle;
          }
        }
      }
    }
    topTrimPx =
      getTypewriterTopTrimPt(firstPt, lh, firstFam, firstWeight, firstStyle) * effScale * scale;
    descenderPadPx =
      getTypewriterDescenderBufferPt(lastPt, lh, lastFam, lastWeight, lastStyle) * effScale * scale;
  } else if (isUnifiedBox) {
    topTrimPx = getTextboxTopTrimPt(annot.style) * scale;
    descenderPadPx = getTextboxDescenderBufferPt(annot.style) * scale;
  }
  const noWrapLine = isFormRichText ? !multiline : resolveTextboxNoWrap(annot, forceWrap);
  const showPlaceholder =
    !isFormRichText &&
    (!(annot.text || '').length ||
      (isTypewriter && isTypewriterEmptyOrPhantomNewline(annot.text)));
  const placeholderText = isTypewriter ? 'Type' : 'Enter text...';
  const formPadX = isFormRichText ? Math.max(0.5, 2 * scale) : 0;
  const formPadY = isFormRichText && multiline ? Math.max(0.5, 1.5 * scale) : 0;

  const editableEl = (
    <div
      ref={editorRef}
      contentEditable
      suppressContentEditableWarning
      spellCheck={isFormRichText ? (annot.formField?.doNotSpellCheck ? false : undefined) : false}
      role="textbox"
      aria-multiline={isFormRichText ? (multiline ? 'true' : 'false') : 'true'}
      title={isFormRichText ? tooltip : undefined}
      data-rich-text-editor="true"
      data-form-field-id={isFormRichText ? annot.id : undefined}
      className="[&_div]:m-0 [&_p]:m-0"
      onInput={() => {
        if (isComposingRef.current) return;
        commitEditableDom();
      }}
      onCompositionStart={() => {
        isComposingRef.current = true;
      }}
      onCompositionEnd={() => {
        isComposingRef.current = false;
        commitEditableDom();
      }}
      onPaste={(e) => {
        e.preventDefault();
        e.stopPropagation();
        const pastedRaw = e.clipboardData?.getData('text/plain') || '';
        const san = sanitizeTextForWinAnsiDetailed(pastedRaw, { preserveTabs: !isFormRichText });
        if (san.changed) {
          const toastMsg = formatSanitizationToast(san);
          if (toastMsg) onSanitizationNotice(toastMsg);
        }
        applySpliceEdit(san.text);
      }}
      onKeyUp={reportSelection}
      onMouseUp={reportSelection}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onBlur={(e) => {
        const related = e.relatedTarget as HTMLElement | null;
        const stayedInRibbon =
          Boolean(
            related?.closest(
              '[data-ribbon-toolbar="true"], [data-ribbon-popover="true"], [data-form-saved-text-popup="true"]'
            )
          ) || wasRecentRibbonInteraction(600);
        if (stayedInRibbon) {
          return;
        }
        if (editorRef.current) {
          const emptyCheck = normalizeContentEditableEmptyState({ root: editorRef.current });
          if (emptyCheck.isVisuallyEmpty && (annot.text || '').length > 0) {
            onCommit('', undefined);
          }
        }
        onFormBlur?.();
        onSelectionChange(null);
        onExit();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (isComposingRef.current) return;
        if (isFormRichText && onFormKeyDown?.(e)) {
          return;
        }
        const el = editorRef.current;
        if ((e.ctrlKey || e.metaKey) && !e.altKey) {
          const key = e.key.toLowerCase();
          if (key === 'z' && !e.shiftKey) {
            e.preventDefault();
            e.stopPropagation();
            if (undoStackRef.current.length > 1) {
              const popped = undoStackRef.current.pop()!;
              redoStackRef.current.push(popped);
              const target = undoStackRef.current[undoStackRef.current.length - 1];
              lastTypedKindRef.current = 'other';
              lastTypedCommitAtRef.current = 0;
              const nextSel = {
                start: Math.min(target.text.length, target.selStart),
                end: Math.min(target.text.length, target.selEnd),
              };
              lastSelectionRef.current = nextSel;
              pendingRestoreSelRef.current = nextSel;
              onSelectionChange({
                annotId: annot.id,
                start: nextSel.start,
                end: nextSel.end,
              });
              onCommit(target.text, cloneEditorRuns(target.runs));
              onAfterCommitText?.(target.text);
              if (el && document.activeElement !== el) {
                el.focus({ preventScroll: true });
                resetHiddenAncestorScroll(el);
              }
            }
            return;
          }
          if (key === 'y' || (key === 'z' && e.shiftKey)) {
            e.preventDefault();
            e.stopPropagation();
            if (redoStackRef.current.length > 0) {
              const target = redoStackRef.current.pop()!;
              undoStackRef.current.push(target);
              lastTypedKindRef.current = 'other';
              lastTypedCommitAtRef.current = 0;
              const nextSel = {
                start: Math.min(target.text.length, target.selStart),
                end: Math.min(target.text.length, target.selEnd),
              };
              lastSelectionRef.current = nextSel;
              pendingRestoreSelRef.current = nextSel;
              onSelectionChange({
                annotId: annot.id,
                start: nextSel.start,
                end: nextSel.end,
              });
              onCommit(target.text, cloneEditorRuns(target.runs));
              onAfterCommitText?.(target.text);
              if (el && document.activeElement !== el) {
                el.focus({ preventScroll: true });
                resetHiddenAncestorScroll(el);
              }
            }
            return;
          }
          if (key === 'b' || key === 'i' || key === 'u') {
            e.preventDefault();
            const cur = (el ? getEditableSelectionOffsets(el) : null) || lastSelectionRef.current;
            pendingRestoreSelRef.current = cur;
            lastTypedKindRef.current = 'other';
            lastTypedCommitAtRef.current = 0;
            pendingShortcutUndoCaptureRef.current = true;
            onShortcut(key === 'b' ? 'bold' : key === 'i' ? 'italic' : 'underline', cur);
            return;
          }
        }
        if (
          (e.key === 'Backspace' || e.key === 'Delete') &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey
        ) {
          const curText = annot.text || '';
          const alreadyEmpty =
            curText.length === 0 ||
            (annot.type === 'typewriter' && isTypewriterEmptyOrPhantomNewline(curText));
          if (alreadyEmpty) {
            e.preventDefault();
            if (curText.length > 0) {
              const zeroSel = { start: 0, end: 0 };
              lastSelectionRef.current = zeroSel;
              pendingRestoreSelRef.current = zeroSel;
              onSelectionChange({ annotId: annot.id, start: 0, end: 0 });
              pushEditorUndoSnapshot(
                { text: '', runs: undefined, selStart: 0, selEnd: 0 },
                'delete',
                true
              );
              onManualEdit();
              onCommit('', undefined);
              onAfterCommitText?.('');
            }
            return;
          }
          const curSel = (el ? getEditableSelectionOffsets(el) : null) || lastSelectionRef.current;
          const lo = Math.max(0, Math.min(curText.length, Math.min(curSel.start, curSel.end)));
          const hi = Math.max(0, Math.min(curText.length, Math.max(curSel.start, curSel.end)));
          const clearsAllByRange = lo === 0 && hi === curText.length;
          const clearsAllByBackspace =
            e.key === 'Backspace' && lo === hi && curText.length === 1 && lo === 1;
          const clearsAllByDelete =
            e.key === 'Delete' && lo === hi && curText.length === 1 && lo === 0;
          if (clearsAllByRange || clearsAllByBackspace || clearsAllByDelete) {
            // Prevent Chromium from injecting a phantom <br> / "\n" when deleting the last char
            e.preventDefault();
            const zeroSel = { start: 0, end: 0 };
            lastSelectionRef.current = zeroSel;
            pendingRestoreSelRef.current = zeroSel;
            onSelectionChange({ annotId: annot.id, start: 0, end: 0 });
            pushEditorUndoSnapshot(
              { text: '', runs: undefined, selStart: 0, selEnd: 0 },
              'delete',
              true
            );
            onManualEdit();
            onCommit('', undefined);
            onAfterCommitText?.('');
            return;
          }
        }
        if (e.key === 'Enter') {
          e.preventDefault();
          if (isFormRichText && !multiline) {
            return;
          }
          applySpliceEdit('\n');
          return;
        }
        if (e.key === 'Tab') {
          e.preventDefault();
          if (isFormRichText) {
            return;
          }
          applySpliceEdit('\t');
          return;
        }
        if (
          isTypewriter &&
          onNudge &&
          !e.shiftKey &&
          !e.ctrlKey &&
          !e.altKey &&
          !e.metaKey &&
          (e.key === 'ArrowLeft' ||
            e.key === 'ArrowRight' ||
            e.key === 'ArrowUp' ||
            e.key === 'ArrowDown')
        ) {
          const curSel = el ? getEditableSelectionOffsets(el) : null;
          if (curSel && curSel.start === curSel.end) {
            const curText = isTypewriterEmptyOrPhantomNewline(annot.text)
              ? ''
              : annot.text || '';
            let dirX: -1 | 0 | 1 = 0;
            let dirY: -1 | 0 | 1 = 0;
            let shouldNudge = false;

            if (e.key === 'ArrowLeft') {
              if (curSel.start === 0) {
                dirX = -1;
                shouldNudge = true;
              }
            } else if (e.key === 'ArrowRight') {
              if (curSel.end >= curText.length) {
                dirX = 1;
                shouldNudge = true;
              }
            } else if (e.key === 'ArrowUp') {
              const hasNewlineBefore =
                curSel.start > 0 && curText.lastIndexOf('\n', curSel.start - 1) !== -1;
              if (
                !hasNewlineBefore &&
                (noWrapLine ||
                  !el ||
                  isCaretOnBoundaryVisualLine(
                    el,
                    'first',
                    effFontPx * lh,
                    normalizeTypewriterRotationDeg(annot.rotation)
                  ))
              ) {
                dirY = -1;
                shouldNudge = true;
              }
            } else if (e.key === 'ArrowDown') {
              const hasNewlineAfter = curText.indexOf('\n', curSel.end) !== -1;
              if (
                !hasNewlineAfter &&
                (noWrapLine ||
                  !el ||
                  isCaretOnBoundaryVisualLine(
                    el,
                    'last',
                    effFontPx * lh,
                    normalizeTypewriterRotationDeg(annot.rotation)
                  ))
              ) {
                dirY = 1;
                shouldNudge = true;
              }
            }

            if (shouldNudge) {
              e.preventDefault();
              lastSelectionRef.current = curSel;
              pendingRestoreSelRef.current = curSel;
              onNudge(dirX, dirY, e.repeat);
              if (el && document.activeElement !== el) {
                el.focus({ preventScroll: true });
                resetHiddenAncestorScroll(el);
              }
              return;
            }
          }
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          onSelectionChange(null);
          onExit();
        }
      }}
      style={{
        display: 'block',
        width: '100%',
        minWidth: isUnifiedBox || isFormRichText ? 0 : undefined,
        maxWidth: isUnifiedBox || isFormRichText ? '100%' : undefined,
        height: useFlexVerticalAlign ? undefined : '100%',
        flex: isTrimmedBox && vAlign === 'top' ? '1 0 auto' : undefined,
        minHeight:
          !isTrimmedBox && useFlexVerticalAlign && vAlign === 'top'
            ? '100%'
            : `${effFontPx * lh + descenderPadPx}px`,
        marginTop: isTrimmedBox
          ? `-${topTrimPx}px`
          : useFlexVerticalAlign && (vAlign === 'middle' || vAlign === 'bottom')
          ? 'auto'
          : 0,
        marginBottom: isTrimmedBox
          ? 0
          : useFlexVerticalAlign && vAlign === 'middle'
          ? 'auto'
          : 0,
        boxSizing: 'border-box',
        border: 'none',
        outline: 'none',
        background: 'transparent',
        marginLeft: 0,
        marginRight: 0,
        padding: 0,
        paddingLeft: isFormRichText ? `${formPadX}px` : `${indentPx}px`,
        paddingRight: isFormRichText ? `${formPadX}px` : 0,
        paddingTop: isFormRichText ? `${formPadY}px` : 0,
        paddingBottom: isFormRichText
          ? `${formPadY}px`
          : isTrimmedBox
          ? `${descenderPadPx}px`
          : 0,
        fontFamily: resolveCanvasFontFamily(annot.style.fontFamily),
        fontSize: `${effFontPx}px`,
        fontWeight: annot.style.fontWeight || 'normal',
        fontStyle: annot.style.fontStyle || 'normal',
        fontKerning: 'none',
        fontVariantLigatures: 'none',
        color: annot.style.textColor || '#0F172A',
        opacity: annot.style.textOpacity ?? 1,
        textAlign: align,
        lineHeight: lh,
        whiteSpace: noWrapLine ? 'pre' : 'pre-wrap',
        overflowWrap: noWrapLine ? 'normal' : 'break-word',
        wordBreak: noWrapLine ? 'normal' : 'break-word',
        overflowX:
          disableClipForBleed
            ? 'visible'
            : !isUnifiedBox && !isFormRichText
            ? scrollOverflow.x
              ? 'auto'
              : 'hidden'
            : undefined,
        overflowY:
          disableClipForBleed
            ? 'visible'
            : !isUnifiedBox && !isFormRichText
            ? scrollOverflow.y
              ? 'auto'
              : 'hidden'
            : undefined,
        resize: 'none',
        tabSize: 4,
        caretColor: annot.style.textColor || '#0F172A',
        cursor: 'text',
        userSelect: 'text',
        WebkitUserSelect: 'text',
      }}
    />
  );

  const placeholderOverlay = showPlaceholder ? (
    <div
      aria-hidden="true"
      className="pointer-events-none select-none"
      style={{
        position: 'absolute',
        inset: 0,
        display: 'flex',
        flexDirection: 'column',
        justifyContent:
          useFlexVerticalAlign && vAlign === 'middle'
            ? 'center'
            : useFlexVerticalAlign && vAlign === 'bottom'
            ? 'flex-end'
            : 'flex-start',
        paddingLeft: `${indentPx}px`,
        paddingTop: `${spaceBeforePx}px`,
        paddingBottom: spaceAfterPx > 0 ? `${spaceAfterPx}px` : undefined,
        fontFamily: resolveCanvasFontFamily(annot.style.fontFamily),
        fontSize: `${effFontPx}px`,
        fontWeight: annot.style.fontWeight || 'normal',
        fontStyle: annot.style.fontStyle || 'normal',
        fontKerning: 'none',
        fontVariantLigatures: 'none',
        lineHeight: lh,
        textAlign: align,
        color: '#94A3B8',
        opacity: 0.75,
        whiteSpace: 'pre',
        overflow: disableClipForBleed || isUnifiedBox ? 'visible' : 'hidden',
      }}
    >
      {isTrimmedBox ? (
        <div style={{ display: 'flex', flexDirection: 'column', overflow: 'visible' }}>
          <div
            style={{
              marginTop: `-${topTrimPx}px`,
              paddingBottom: descenderPadPx > 0 ? `${descenderPadPx}px` : undefined,
            }}
          >
            {placeholderText}
          </div>
        </div>
      ) : (
        placeholderText
      )}
    </div>
  ) : null;

  if (useFlexVerticalAlign) {
    return (
      <div
        ref={scrollWrapRef}
        onMouseDown={(e) => {
          e.stopPropagation();
          if (e.target === e.currentTarget) {
            e.preventDefault();
            editorRef.current?.focus({ preventScroll: true });
            resetHiddenAncestorScroll(editorRef.current);
          }
        }}
        style={{
          position: 'relative',
          display: 'flex',
          flexDirection: 'column',
          flex: isTypewriter || isUnifiedBox ? '1 1 auto' : undefined,
          width: hasNegPad ? 'auto' : '100%',
          minWidth: 0,
          height: hasNegPad ? 'auto' : isTypewriter || isUnifiedBox ? undefined : '100%',
          minHeight: isTypewriter || isUnifiedBox ? 0 : undefined,
          margin: hasNegPad ? `${boxPadPt * scale}px` : undefined,
          overflowX: disableClipForBleed
            ? 'visible'
            : isFormRichText && annot.formField?.scrollLongText === false
            ? 'hidden'
            : scrollOverflow.x
            ? 'auto'
            : isUnifiedBox
            ? 'visible'
            : 'hidden',
          overflowY: disableClipForBleed
            ? 'visible'
            : isFormRichText && annot.formField?.scrollLongText === false
            ? 'hidden'
            : scrollOverflow.y
            ? 'auto'
            : isUnifiedBox
            ? 'visible'
            : 'hidden',
          cursor: 'text',
        }}
      >
        {placeholderOverlay}
        {isTrimmedBox ? (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              width: '100%',
              minWidth: isUnifiedBox ? 0 : undefined,
              maxWidth: isUnifiedBox ? '100%' : undefined,
              flex: vAlign === 'top' ? '1 0 auto' : undefined,
              marginTop: vAlign === 'middle' || vAlign === 'bottom' ? 'auto' : 0,
              marginBottom: vAlign === 'middle' ? 'auto' : 0,
              overflow: 'visible',
            }}
          >
            {editableEl}
          </div>
        ) : (
          editableEl
        )}
      </div>
    );
  }

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%' }}>
      {placeholderOverlay}
      {editableEl}
    </div>
  );
};

interface MemoizedTextSpanListProps {
  visibleNativeSpans: TextSpanItem[];
  ocrTextSpans: SelectableTextSpan[];
  pageNumber: number;
}

const MemoizedTextSpanList = React.memo<MemoizedTextSpanListProps>(
  ({ visibleNativeSpans, ocrTextSpans, pageNumber }) => (
    <>
      {visibleNativeSpans.map((sp) =>
        sp.isSeparator || sp.isLineBreak ? (
          <span
            key={sp.key}
            aria-hidden={sp.isLineBreak ? 'true' : undefined}
            data-text-separator={sp.isLineBreak ? 'newline' : 'space'}
            style={{
              left: `${sp.leftPct}%`,
              top: `${sp.topPct}%`,
              fontSize: '1px',
              whiteSpace: 'pre',
              opacity: 0,
              pointerEvents: 'none',
            }}
          >
            {sp.str}
          </span>
        ) : (
          <span
            key={sp.key}
            data-text-span="native"
            data-page-number={pageNumber}
            data-item-idx={sp.itemIdx}
            data-line-idx={sp.lineIdx}
            data-block-idx={sp.blockIdx}
            style={{
              left: `${sp.leftPct}%`,
              top: `${sp.topPct}%`,
              fontSize: `${sp.fontSizePt}px`,
              fontFamily: sp.fontFamily || 'sans-serif',
              fontWeight: sp.fontWeight || '400',
              fontStyle: sp.fontStyle || 'normal',
              ...(Math.abs(sp.angleDeg) > 1
                ? {
                    height: `${sp.fontSizePt}px`,
                    lineHeight: 1,
                    transformOrigin: '0% 100%',
                    transform: `rotate(${sp.angleDeg}deg) scaleX(${sp.scaleX})`,
                  }
                : {
                    transformOrigin: '0% 0%',
                    transform: `scaleX(${sp.scaleX})${sp.angleDeg ? ` rotate(${sp.angleDeg}deg)` : ''}`,
                  }),
            }}
          >
            {sp.str}
          </span>
        )
      )}
      {ocrTextSpans.map((sp) =>
        sp.isSeparator || sp.isLineBreak ? (
          <span
            key={sp.key}
            aria-hidden={sp.isLineBreak ? 'true' : undefined}
            data-ocr-separator={sp.isLineBreak ? 'newline' : 'space'}
            style={{
              left: `${sp.leftPct}%`,
              top: `${sp.topPct}%`,
              fontSize: '1px',
              whiteSpace: 'pre',
              opacity: 0,
              pointerEvents: 'none',
            }}
          >
            {sp.str}
          </span>
        ) : (
          <span
            key={sp.key}
            data-text-span="ocr"
            data-page-number={pageNumber}
            data-line-idx={sp.lineIdx}
            data-block-idx={sp.blockIdx}
            data-join-next={sp.joinNextCleanly ? 'clean' : undefined}
            style={{
              left: `${sp.leftPct}%`,
              top: `${sp.topPct}%`,
              fontSize: `${sp.fontSizePt}px`,
              fontFamily: 'sans-serif',
              ...(Math.abs(sp.angleDeg) > 1
                ? {
                    height: `${sp.fontSizePt}px`,
                    lineHeight: 1,
                    transformOrigin: '0% 100%',
                    transform: `rotate(${sp.angleDeg}deg) scaleX(${sp.scaleX})`,
                  }
                : {
                    transformOrigin: '0% 0%',
                    transform: `scaleX(${sp.scaleX})${sp.angleDeg ? ` rotate(${sp.angleDeg}deg)` : ''}`,
                  }),
            }}
          >
            {sp.str}
          </span>
        )
      )}
    </>
  )
);

export interface NormalizedHighlightRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ActivePdfTextSelectionPageData {
  pageNumber: number;
  text: string;
  mergedRects: NormalizedHighlightRect[];
  bounds: NormalizedHighlightRect;
}

export function convertClientRectsToNormalizedHighlightRects(
  rawRects: DOMRect[],
  containerRect: DOMRect,
  widthPx: number,
  heightPx: number
): NormalizedHighlightRect[] {
  const safeW = Math.max(1, widthPx);
  const safeH = Math.max(1, heightPx);
  const sorted = rawRects
    .filter((r) => r.width > 1 && r.height > 2)
    .map((r) => {
      const left = Math.max(0, Math.min(1, (r.left - containerRect.left) / safeW));
      const top = Math.max(0, Math.min(1, (r.top - containerRect.top) / safeH));
      const right = Math.max(left, Math.min(1, (r.right - containerRect.left) / safeW));
      const bottom = Math.max(top, Math.min(1, (r.bottom - containerRect.top) / safeH));
      return {
        x: left,
        y: top,
        width: right - left,
        height: bottom - top,
      };
    })
    .filter((r) => r.width > 0.0005 && r.height > 0.0005)
    .sort((a, b) => a.y - b.y || a.x - b.x);

  const merged: NormalizedHighlightRect[] = [];
  for (const r of sorted) {
    const last = merged[merged.length - 1];
    const horizontalSameLine =
      last &&
      Math.abs(last.y - r.y) < Math.max(last.height, r.height) * 0.45 &&
      r.x <= last.x + last.width + 0.015;
    const verticalSameLine =
      last &&
      r.height > r.width * 1.5 &&
      last.height > last.width * 1.5 &&
      Math.abs(last.x - r.x) < Math.max(last.width, r.width) * 0.45 &&
      Math.abs(last.width - r.width) < Math.max(last.width, r.width) * 0.4 &&
      r.y <= last.y + last.height + 0.015 &&
      r.y + r.height >= last.y;
    if (horizontalSameLine || verticalSameLine) {
      const minX = Math.min(last.x, r.x);
      const maxX = Math.max(last.x + last.width, r.x + r.width);
      const minY = Math.min(last.y, r.y);
      const maxY = Math.max(last.y + last.height, r.y + r.height);
      last.x = minX;
      last.y = minY;
      last.width = maxX - minX;
      last.height = maxY - minY;
    } else {
      merged.push({ ...r });
    }
  }
  return merged;
}

export function extractActivePdfTextSelectionGeometry(
  viewportEl?: HTMLElement | null
): ActivePdfTextSelectionPageData[] {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return [];

  const root: ParentNode = viewportEl ?? document;
  const textLayers = Array.from(root.querySelectorAll<HTMLElement>('.pdf-text-layer'));
  if (textLayers.length === 0) return [];

  const matchedLayers: Array<{
    layerEl: HTMLElement;
    containerEl: HTMLElement;
    pageNumber: number;
    ranges: Range[];
  }> = [];

  for (const layerEl of textLayers) {
    const containerEl =
      layerEl.parentElement && layerEl.parentElement.hasAttribute('data-page-number')
        ? layerEl.parentElement
        : layerEl.closest<HTMLElement>('[data-page-number]');
    if (!containerEl) continue;
    const pageNumber = Number(containerEl.getAttribute('data-page-number'));
    if (!Number.isFinite(pageNumber) || pageNumber < 1) continue;

    const layerRanges: Range[] = [];
    for (let i = 0; i < sel.rangeCount; i++) {
      const range = sel.getRangeAt(i);
      if (range.collapsed) continue;
      try {
        const intersects =
          layerEl.contains(range.startContainer) ||
          layerEl.contains(range.endContainer) ||
          range.intersectsNode(layerEl);
        if (!intersects) continue;
        if (layerEl.contains(range.commonAncestorContainer)) {
          layerRanges.push(range);
        } else {
          const clipped = document.createRange();
          clipped.selectNodeContents(layerEl);
          if (range.compareBoundaryPoints(Range.START_TO_START, clipped) > 0) {
            clipped.setStart(range.startContainer, range.startOffset);
          }
          if (range.compareBoundaryPoints(Range.END_TO_END, clipped) < 0) {
            clipped.setEnd(range.endContainer, range.endOffset);
          }
          if (!clipped.collapsed) {
            layerRanges.push(clipped);
          }
        }
      } catch {
        // Ignore detached range nodes
      }
    }
    if (layerRanges.length > 0) {
      matchedLayers.push({ layerEl, containerEl, pageNumber, ranges: layerRanges });
    }
  }

  if (matchedLayers.length === 0) return [];

  const singlePageNormalizedText =
    matchedLayers.length === 1
      ? (extractNormalizedTextLayerSelection(sel) ?? sel.toString()).trim()
      : null;

  const results: ActivePdfTextSelectionPageData[] = [];
  for (const entry of matchedLayers) {
    const containerRect = entry.containerEl.getBoundingClientRect();
    if (containerRect.width <= 1 || containerRect.height <= 1) continue;
    const rawRects: DOMRect[] = [];
    const textParts: string[] = [];
    for (const r of entry.ranges) {
      rawRects.push(...Array.from(r.getClientRects()));
      const txt = r.toString().trim();
      if (txt) textParts.push(txt);
    }
    const mergedRects = convertClientRectsToNormalizedHighlightRects(
      rawRects,
      containerRect,
      containerRect.width,
      containerRect.height
    );
    if (mergedRects.length === 0) continue;

    const minX = Math.min(...mergedRects.map((m) => m.x));
    const minY = Math.min(...mergedRects.map((m) => m.y));
    const maxX = Math.max(...mergedRects.map((m) => m.x + m.width));
    const maxY = Math.max(...mergedRects.map((m) => m.y + m.height));

    const text =
      singlePageNormalizedText !== null ? singlePageNormalizedText : textParts.join(' ').trim();

    results.push({
      pageNumber: entry.pageNumber,
      text,
      mergedRects,
      bounds: {
        x: minX,
        y: minY,
        width: Math.max(0.005, maxX - minX),
        height: Math.max(0.005, maxY - minY),
      },
    });
  }

  return results.sort((a, b) => a.pageNumber - b.pageNumber);
}

interface MemoizedPdfTextLayerProps {
  textLayerRef: React.RefObject<HTMLDivElement | null>;
  className: string;
  handTextReady?: boolean;
  hlSelectionBg: string;
  visibleNativeSpans: TextSpanItem[];
  ocrTextSpans: SelectableTextSpan[];
  pageNumber: number;
  baseWidth: number;
  baseHeight: number;
  scale: number;
  onMouseUp: () => void;
  onCopy: (e: React.ClipboardEvent<HTMLDivElement>) => void;
}

const MemoizedPdfTextLayer = React.memo<MemoizedPdfTextLayerProps>(
  ({
    textLayerRef,
    className,
    handTextReady,
    hlSelectionBg,
    visibleNativeSpans,
    ocrTextSpans,
    pageNumber,
    baseWidth,
    baseHeight,
    scale,
    onMouseUp,
    onCopy,
  }) => (
    <div
      ref={textLayerRef}
      className={className}
      data-hand-text-ready={handTextReady ? 'true' : undefined}
      style={
        {
          zIndex: BASE_TIER_Z.CANVAS.TEXT_LAYER,
          '--hl-selection-bg': hlSelectionBg,
          top: 0,
          left: 0,
          right: 'auto',
          bottom: 'auto',
          width: `${baseWidth}px`,
          height: `${baseHeight}px`,
          transform: `scale(${scale})`,
          transformOrigin: '0 0',
        } as React.CSSProperties
      }
      onMouseUp={onMouseUp}
      onCopy={onCopy}
    >
      <MemoizedTextSpanList
        visibleNativeSpans={visibleNativeSpans}
        ocrTextSpans={ocrTextSpans}
        pageNumber={pageNumber}
      />
    </div>
  )
);

interface ColumnSelectionOverlayProps {
  selection: ColumnSelectionState;
  scale: number;
  widthPx: number;
  heightPx: number;
  pageWidthPt: number;
  pageHeightPt: number;
  copyFormat: TextSelectCopyFormat;
  onChangeCopyFormat?: (format: TextSelectCopyFormat) => void;
  autoCopyNonce?: number;
  onChangeSelection: (
    updater:
      | ColumnSelectionState
      | null
      | ((prev: ColumnSelectionState | null) => ColumnSelectionState | null)
  ) => void;
  onSelectColumnMode?: (mode: ColumnSelectMode) => void;
  onMergeLastSplit: () => void;
  onCopyRich?: (options?: {
    silentToast?: boolean;
    copyOptions?: ColumnCopyOptions;
    previewLeftByColId?: Record<string, number>;
  }) => Promise<boolean>;
  onRunColumnOcr?: () => Promise<void>;
  getPageColumnAtoms?: () => ColumnTextAtom[];
  verticalLines?: ColumnVerticalGridLine[];
  isRunningOcr?: boolean;
  onToast?: (msg: string) => void;
}

const MIN_SIDECAR_UNSELECTED_PX = 56;
const MIN_SIDECAR_ACTIVE_PX = 128;

const CLEAN_RULE_ITEMS: Array<{
  key: keyof ColumnCleanRules;
  label: string;
  hint: string;
}> = [
  {
    key: 'dropSpillover',
    label: 'Drop spillover text',
    hint: 'Drop clipped text from a column to the left that crosses into the left box edge',
  },
  {
    key: 'stripTrailingUnits',
    label: 'Strip trailing units from numbers',
    hint: 'Remove trailing measurement units like 1.6ea, 500ft, 25 lbs, 100lf, 12"',
  },
  {
    key: 'stripCurrencyAndCommas',
    label: 'Strip currency & commas',
    hint: 'Remove $, €, £, ¥, and thousands commas from numeric values',
  },
  {
    key: 'convertAccountingParens',
    label: 'Convert accounting parens',
    hint: 'Convert negative accounting numbers like (1,234.50) to -1234.50',
  },
  {
    key: 'fixDecimalSpaces',
    label: 'Fix decimal spaces',
    hint: 'Fix broken OCR decimal spacing like 12 . 34 → 12.34',
  },
  {
    key: 'fixOcrDigits',
    label: 'Fix OCR digit confusions',
    hint: 'Fix O→0 and l/I→1 inside numeric values',
  },
];

const LINE_HANDLING_ITEMS: Array<{
  value: AreaSelectLineHandling;
  label: string;
  explainer: string;
}> = [
  {
    value: 'wrap',
    label: 'Wrap',
    explainer: '(removes line breaks from text that appears to be the same paragraph)',
  },
  {
    value: 'no-blanks',
    label: 'No Blanks',
    explainer: '(removes blank rows so there is text on every row)',
  },
  {
    value: 'blanks',
    label: 'Blanks',
    explainer: '(preserves blank rows if possible)',
  },
];

const COLUMN_ORDER_ITEMS: Array<{
  value: ColumnOrderMode;
  label: string;
  explainer: string;
}> = [
  {
    value: 'left-to-right',
    label: 'Left to Right',
    explainer: '(matches column position on the page)',
  },
  {
    value: 'drawn',
    label: 'Drawn Order',
    explainer: '(order you selected each column)',
  },
  {
    value: 'preview',
    label: 'Preview Order',
    explainer: '(drag previews to set order)',
  },
];

const ColumnSelectionOverlay = React.memo<ColumnSelectionOverlayProps>(
  ({
    selection,
    scale,
    widthPx,
    heightPx,
    pageWidthPt,
    pageHeightPt,
    copyFormat,
    onChangeCopyFormat,
    autoCopyNonce = 0,
    onChangeSelection,
    onSelectColumnMode,
    onMergeLastSplit,
    onCopyRich,
    onRunColumnOcr,
    getPageColumnAtoms,
    verticalLines,
    isRunningOcr = false,
    onToast,
  }) => {
    const [copyOptions, setCopyOptions] = useState<ColumnCopyOptions>(() => {
      const saved = getColumnCopyOptions();
      return {
        ...saved,
        cleanEnabled: selection.cleanNumbers,
        cleanRules: { ...saved.cleanRules },
      };
    });

    // Keep cleanEnabled synced if selection.cleanNumbers changes externally
    useEffect(() => {
      setCopyOptions((prev) =>
        prev.cleanEnabled === selection.cleanNumbers
          ? prev
          : { ...prev, cleanEnabled: selection.cleanNumbers }
      );
    }, [selection.cleanNumbers]);

    const baseGrid = useMemo(
      () => buildAlignedColumnGrid(selection, copyOptions),
      [selection, copyOptions]
    );
    const inputRefs = useRef<Record<string, HTMLInputElement | null>>({});
    const pillRef = useRef<HTMLDivElement | null>(null);
    const copyMenuWrapRef = useRef<HTMLDivElement | null>(null);
    const [pillDims, setPillDims] = useState<{ width: number; height: number }>({
      width: 340,
      height: 28,
    });

    const [localCopyFormat, setLocalCopyFormat] = useState<TextSelectCopyFormat>(copyFormat);
    useEffect(() => {
      setLocalCopyFormat(copyFormat);
    }, [copyFormat]);
    const effectiveCopyFormat = localCopyFormat;

    const [copyMenuOpen, setCopyMenuOpen] = useState<boolean>(false);
    const [copyMenuFlipUp, setCopyMenuFlipUp] = useState<boolean>(false);
    const [copyState, setCopyState] = useState<'idle' | 'copied'>('idle');
    const [showSortNudge, setShowSortNudge] = useState<boolean>(false);
    const [highlightColumnOrderSection, setHighlightColumnOrderSection] = useState<boolean>(false);
    const sortNudgeTimerRef = useRef<number | null>(null);
    const highlightOrderTimerRef = useRef<number | null>(null);
    const copiedClipboardSeqRef = useRef<number | null>(null);

    useEffect(() => {
      return () => {
        if (sortNudgeTimerRef.current !== null) {
          window.clearTimeout(sortNudgeTimerRef.current);
        }
        if (highlightOrderTimerRef.current !== null) {
          window.clearTimeout(highlightOrderTimerRef.current);
        }
      };
    }, []);

    useLayoutEffect(() => {
      if (!copyMenuOpen) return;
      const wrap = copyMenuWrapRef.current;
      if (!wrap) return;
      const rect = wrap.getBoundingClientRect();
      const estimatedMenuHeight = 420;
      const spaceBelow = window.innerHeight - rect.bottom - 12;
      const spaceAbove = rect.top - 12;
      setCopyMenuFlipUp(spaceBelow < estimatedMenuHeight && spaceAbove > spaceBelow);
    }, [copyMenuOpen, selection.mode, selection.columns.length]);

    // Per-column sidecar UI state (X-only manual position in PDF pts, manual width, side flip, collapse, z-order)
    const [manualLeftPtByCol, setManualLeftPtByCol] = useState<Record<string, number>>({});
    const [manualWidthPxByCol, setManualWidthPxByCol] = useState<Record<string, number>>({});
    const [sidePrefByCol, setSidePrefByCol] = useState<Record<string, 'left' | 'right'>>({});
    const [collapsedByCol, setCollapsedByCol] = useState<Record<string, boolean>>({});
    const [sidecarZOrder, setSidecarZOrder] = useState<string[]>([]);
    const [activeColId, setActiveColId] = useState<string | null>(null);
    const [draggingSidecar, setDraggingSidecar] = useState<{
      colId: string;
      startClientX: number;
      startLeftPx: number;
      sidecarWidthPx: number;
      startCenterX: number;
      otherCentersAtStart: Array<{ colId: string; centerX: number }>;
    } | null>(null);
    const [resizingSidecar, setResizingSidecar] = useState<{
      colId: string;
      edge: 'left' | 'right';
      startClientX: number;
      startLeftPx: number;
      startWidthPx: number;
      anchorRightPx: number;
    } | null>(null);
    const [hoveredColId, setHoveredColId] = useState<string | null>(null);
    const [resizingCol, setResizingCol] = useState<{
      colId: string;
      splitGroupId?: string;
      dir: 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
      startClientX: number;
      startClientY: number;
      origRect: ColumnSelectRectPt;
      atoms: ColumnTextAtom[];
    } | null>(null);
    const restorePreviewAfterNextColumnRef = useRef<boolean>(false);
    const prevColIdsRef = useRef<Set<string>>(new Set(selection.columns.map((c) => c.id)));
    const lastAutoSideByColRef = useRef<Record<string, 'left' | 'right'>>({});
    const latestPreviewLeftByColIdRef = useRef<Record<string, number>>({});
    const latestSidecarWidthByColIdRef = useRef<Record<string, number>>({});
    const latestStripBoundsRef = useRef<{ top: number; bottom: number }>({ top: 0, bottom: 0 });
    const latestSelectionRef = useRef<ColumnSelectionState>(selection);
    latestSelectionRef.current = selection;

    const { columns: baseColumns, bands } = baseGrid;
    const isMulti = selection.mode === 'multi';
    const showColumnOrderSection = baseColumns.length >= 2;
    const showLineHandlingSection = !isMulti && baseColumns.length === 1;
    const showPillStatsBadge = !selection.compareOpen && !isMulti && baseGrid.numericCount > 0;
    const canMergeLastSplit = Boolean(
      isMulti &&
        selection.lastSplitGroup &&
        selection.lastSplitGroup.boxIds.filter((id) =>
          baseColumns.some((c) => c.id === id)
        ).length >= 2
    );

    const columnsGeomSig = useMemo(
      () =>
        baseColumns
          .map(
            (c) =>
              `${c.id}:${c.rectPt.left.toFixed(1)},${c.rectPt.top.toFixed(1)},${c.rectPt.right.toFixed(1)},${c.rectPt.bottom.toFixed(1)}`
          )
          .join('|'),
      [baseColumns]
    );

    const executeCopy = useCallback(
      async (
        format: TextSelectCopyFormat,
        options?: {
          singleColId?: string;
          colNum?: number;
          silentToast?: boolean;
          gridOverride?: ReturnType<typeof buildAlignedColumnGrid>;
          copyOptionsOverride?: ColumnCopyOptions;
          previewLeftByColIdOverride?: Record<string, number>;
        }
      ): Promise<boolean> => {
        const targetCopyOpts = options?.copyOptionsOverride ?? copyOptions;
        const previewMap =
          options?.previewLeftByColIdOverride ?? latestPreviewLeftByColIdRef.current;
        const targetGrid =
          options?.gridOverride ??
          (targetCopyOpts.columnOrderMode === 'preview'
            ? {
                ...baseGrid,
                columns: orderColumnsForCopy(baseGrid.columns, 'preview', previewMap),
              }
            : baseGrid);
        const plainContent = buildPlainExcelTsv(targetGrid).trim();
        if (targetGrid.rowCount === 0 || plainContent.length === 0) {
          return false;
        }
        try {
          let ok = false;
          let rowCount = targetGrid.rowCount;
          let colCount = options?.singleColId ? 1 : targetGrid.columns.length;

          if (format === 'rich' && !options?.singleColId && onCopyRich) {
            ok = await onCopyRich({
              silentToast: options?.silentToast,
              copyOptions: targetCopyOpts,
              previewLeftByColId: previewMap,
            });
          } else {
            const res = await copyColumnSelectionToClipboard(
              targetGrid,
              format,
              options?.singleColId
            );
            ok = res.ok;
            rowCount = res.rowCount;
            colCount = res.colCount;
            if (ok && !options?.silentToast) {
              if (options?.singleColId && options?.colNum) {
                onToast?.(
                  `Copied Column #${options.colNum} (${rowCount} ${rowCount === 1 ? 'row' : 'rows'})`
                );
              } else if (format === 'rich') {
                onToast?.(
                  `Copied Rich Table (${rowCount} ${rowCount === 1 ? 'row' : 'rows'}${
                    colCount > 1 ? ` × ${colCount} cols` : ''
                  })`
                );
              } else {
                onToast?.(
                  `Copied for Excel (${rowCount} ${rowCount === 1 ? 'row' : 'rows'}${
                    colCount > 1 ? ` × ${colCount} cols` : ''
                  })`
                );
              }
            } else if (!ok && !options?.silentToast) {
              onToast?.('Unable to copy to clipboard.');
            }
          }

          if (ok) {
            let seq: number | null = null;
            try {
              seq =
                (await (getDesktopBridge()?.getClipboardSequenceNumber?.() ??
                  desktopBridge.getClipboardSequenceNumber?.())) ?? null;
            } catch {
              seq = null;
            }
            copiedClipboardSeqRef.current = seq;
            setCopyState('copied');
            return true;
          }
        } catch {
          // Locked clipboard or permission error: stay in 'idle'
        }
        return false;
      },
      [baseGrid, copyOptions, onCopyRich, onToast]
    );

    // Handle instant auto-copy triggered on Area Select release (pointerup)
    const lastHandledAutoCopyRef = useRef<number>(0);
    const pendingAutoCopyGuardRef = useRef<boolean>(false);
    useEffect(() => {
      if (autoCopyNonce > 0 && autoCopyNonce !== lastHandledAutoCopyRef.current) {
        lastHandledAutoCopyRef.current = autoCopyNonce;
        pendingAutoCopyGuardRef.current = true;
        void executeCopy(effectiveCopyFormat, { silentToast: false }).finally(() => {
          pendingAutoCopyGuardRef.current = false;
        });
      }
    }, [autoCopyNonce, effectiveCopyFormat, executeCopy]);

    const latestCopyOptionsRef = useRef(copyOptions);
    latestCopyOptionsRef.current = copyOptions;
    const latestFormatRef = useRef(effectiveCopyFormat);
    latestFormatRef.current = effectiveCopyFormat;
    const executeCopyRef = useRef(executeCopy);
    executeCopyRef.current = executeCopy;

    // Preserve untouched manual sidecar positions when adding a new column;
    // only reset manualLeftPtByCol / sidePrefByCol for sidecars directly overlapped by newly added column(s).
    useEffect(() => {
      const prevIds = prevColIdsRef.current;
      const addedCols = selection.columns.filter((c) => !prevIds.has(c.id));
      prevColIdsRef.current = new Set(selection.columns.map((c) => c.id));

      if (selection.mode === 'multi' && addedCols.length > 0) {
        const stripBounds = latestStripBoundsRef.current;
        const widths = latestSidecarWidthByColIdRef.current;

        setManualLeftPtByCol((prevManual) => {
          const collidedIds: string[] = [];
          for (const [colId, leftPt] of Object.entries(prevManual)) {
            const sLeft = leftPt * scale;
            const sw = widths[colId] ?? MIN_SIDECAR_UNSELECTED_PX;
            const sRight = sLeft + sw;
            const sTop = stripBounds.top;
            const sBottom = stripBounds.bottom;
            const collides = addedCols.some((added) => {
              const aL = added.rectPt.left * scale - 2;
              const aR = added.rectPt.right * scale + 2;
              const aT = added.rectPt.top * scale - 2;
              const aB = added.rectPt.bottom * scale + 2;
              const overlapsX = sLeft < aR && sRight > aL;
              const overlapsY = sBottom <= sTop ? true : sTop < aB && sBottom > aT;
              return overlapsX && overlapsY;
            });
            if (collides) {
              collidedIds.push(colId);
            }
          }
          if (collidedIds.length === 0) return prevManual;
          const next = { ...prevManual };
          for (const id of collidedIds) {
            delete next[id];
          }
          setSidePrefByCol((prevPref) => {
            let changed = false;
            const nextPref = { ...prevPref };
            for (const id of collidedIds) {
              if (Object.prototype.hasOwnProperty.call(nextPref, id)) {
                delete nextPref[id];
                changed = true;
              }
            }
            return changed ? nextPref : prevPref;
          });
          return next;
        });

        if (restorePreviewAfterNextColumnRef.current) {
          restorePreviewAfterNextColumnRef.current = false;
          onChangeSelection((prev) => (prev ? { ...prev, compareOpen: true } : prev));
        }
      }
    }, [selection.mode, selection.columns, scale, onChangeSelection]);

    // Window-level resize handler for Area Select / Column Select 8-handle box resizing
    useEffect(() => {
      if (!resizingCol) return;
      const prevUserSelect = document.body.style.userSelect;
      document.body.style.userSelect = 'none';
      const MIN_COL_PT = 8;
      let hasMoved = false;
      let latestSelectionSnapshot: ColumnSelectionState | null = null;

      const onPointerMove = (ev: PointerEvent) => {
        ev.preventDefault();
        const dxPt = (ev.clientX - resizingCol.startClientX) / Math.max(0.05, scale);
        const dyPt = (ev.clientY - resizingCol.startClientY) / Math.max(0.05, scale);
        if (Math.abs(dxPt) < 0.05 && Math.abs(dyPt) < 0.05) return;

        let left = resizingCol.origRect.left;
        let top = resizingCol.origRect.top;
        let right = resizingCol.origRect.right;
        let bottom = resizingCol.origRect.bottom;

        if (resizingCol.dir.includes('w')) {
          left = Math.max(0, Math.min(right - MIN_COL_PT, resizingCol.origRect.left + dxPt));
        }
        if (resizingCol.dir.includes('e')) {
          right = Math.min(
            pageWidthPt,
            Math.max(left + MIN_COL_PT, resizingCol.origRect.right + dxPt)
          );
        }
        if (resizingCol.dir.includes('n')) {
          top = Math.max(0, Math.min(bottom - MIN_COL_PT, resizingCol.origRect.top + dyPt));
        }
        if (resizingCol.dir.includes('s')) {
          bottom = Math.min(
            pageHeightPt,
            Math.max(top + MIN_COL_PT, resizingCol.origRect.bottom + dyPt)
          );
        }

        const nextRectPt: ColumnSelectRectPt = { left, top, right, bottom };
        const updatedBox = extractColumnBoxFromRect(resizingCol.atoms, nextRectPt, {
          boxId: resizingCol.colId,
          splitGroupId: resizingCol.splitGroupId,
          wholeWords: latestCopyOptionsRef.current.wholeWords,
          verticalLines,
        });
        hasMoved = true;

        onChangeSelection((prev) => {
          if (!prev) return prev;
          const nextSel: ColumnSelectionState = {
            ...prev,
            columns: prev.columns.map((c) => (c.id === resizingCol.colId ? updatedBox : c)),
          };
          latestSelectionSnapshot = nextSel;
          return nextSel;
        });
      };

      const onPointerEnd = () => {
        setResizingCol(null);
        if (hasMoved && latestSelectionSnapshot) {
          const finalOpts = latestCopyOptionsRef.current;
          const previewMap = latestPreviewLeftByColIdRef.current;
          const finalGrid = buildAlignedColumnGrid(latestSelectionSnapshot, {
            ...finalOpts,
            previewLeftByColId: previewMap,
          });
          pendingAutoCopyGuardRef.current = true;
          void executeCopyRef
            .current(latestFormatRef.current, {
              silentToast: true,
              gridOverride: finalGrid,
              copyOptionsOverride: finalOpts,
              previewLeftByColIdOverride: previewMap,
            })
            .finally(() => {
              pendingAutoCopyGuardRef.current = false;
            });
        }
      };

      window.addEventListener('pointermove', onPointerMove, { passive: false });
      window.addEventListener('pointerup', onPointerEnd);
      window.addEventListener('pointercancel', onPointerEnd);
      return () => {
        document.body.style.userSelect = prevUserSelect;
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerEnd);
        window.removeEventListener('pointercancel', onPointerEnd);
      };
    }, [resizingCol, scale, pageWidthPt, pageHeightPt, verticalLines, onChangeSelection]);

    const copyOptionsSig = useMemo(
      () =>
        `${copyOptions.lineHandling}|${copyOptions.columnOrderMode}|${
          copyOptions.wholeWords ? 1 : 0
        }|${copyOptions.cleanEnabled ? 1 : 0}|${
          copyOptions.cleanRules.dropSpillover ? 1 : 0
        }${copyOptions.cleanRules.stripTrailingUnits ? 1 : 0}${
          copyOptions.cleanRules.stripCurrencyAndCommas ? 1 : 0
        }${copyOptions.cleanRules.convertAccountingParens ? 1 : 0}${
          copyOptions.cleanRules.fixDecimalSpaces ? 1 : 0
        }${copyOptions.cleanRules.fixOcrDigits ? 1 : 0}`,
      [copyOptions]
    );

    // Revert copyState to 'idle' when any setting changes or selection box is resized/changed
    const prevSettingsRef = useRef({
      cleanNumbers: selection.cleanNumbers,
      mode: selection.mode,
      keepBlankRows: selection.keepBlankRows,
      manualEdits: selection.manualEdits,
      dismissedBlankKeys: selection.dismissedBlankKeys,
      copyFormat: effectiveCopyFormat,
      copyOptionsSig,
      columnsGeomSig,
    });

    useEffect(() => {
      const prev = prevSettingsRef.current;
      const settingsChanged =
        prev.cleanNumbers !== selection.cleanNumbers ||
        prev.mode !== selection.mode ||
        prev.keepBlankRows !== selection.keepBlankRows ||
        prev.manualEdits !== selection.manualEdits ||
        prev.dismissedBlankKeys !== selection.dismissedBlankKeys ||
        prev.copyFormat !== effectiveCopyFormat ||
        prev.copyOptionsSig !== copyOptionsSig ||
        prev.columnsGeomSig !== columnsGeomSig;

      prevSettingsRef.current = {
        cleanNumbers: selection.cleanNumbers,
        mode: selection.mode,
        keepBlankRows: selection.keepBlankRows,
        manualEdits: selection.manualEdits,
        dismissedBlankKeys: selection.dismissedBlankKeys,
        copyFormat: effectiveCopyFormat,
        copyOptionsSig,
        columnsGeomSig,
      };

      if (settingsChanged && !pendingAutoCopyGuardRef.current) {
        setCopyState('idle');
      }
    }, [
      selection.cleanNumbers,
      selection.mode,
      selection.keepBlankRows,
      selection.manualEdits,
      selection.dismissedBlankKeys,
      effectiveCopyFormat,
      copyOptionsSig,
      columnsGeomSig,
    ]);

    // Windows clipboard sequence tracking (ONLY while copyState === 'copied' and mounted) + Web/Linux fallback
    useEffect(() => {
      if (copyState !== 'copied') return;

      const recordedSeq = copiedClipboardSeqRef.current;
      let cancelled = false;

      if (recordedSeq !== null) {
        const checkClipboardSeq = async () => {
          if (cancelled) return;
          try {
            const currentSeq =
              (await (getDesktopBridge()?.getClipboardSequenceNumber?.() ??
                desktopBridge.getClipboardSequenceNumber?.())) ?? null;
            if (!cancelled && currentSeq !== null && currentSeq !== recordedSeq) {
              setCopyState('idle');
            }
          } catch {
            // ignore transient check error
          }
        };

        const onWindowFocus = () => {
          void checkClipboardSeq();
        };
        window.addEventListener('focus', onWindowFocus);
        const intervalId = window.setInterval(() => {
          void checkClipboardSeq();
        }, 750);

        return () => {
          cancelled = true;
          window.removeEventListener('focus', onWindowFocus);
          window.clearInterval(intervalId);
        };
      }

      // Fallback when getClipboardSequenceNumber returns null (web / Linux):
      // Revert on window focus after blur or after a 4-second timer
      let blurredWhileCopied = false;
      const onBlur = () => {
        blurredWhileCopied = true;
      };
      const onFocus = () => {
        if (!cancelled && blurredWhileCopied) {
          setCopyState('idle');
        }
      };
      window.addEventListener('blur', onBlur);
      window.addEventListener('focus', onFocus);
      const timerId = window.setTimeout(() => {
        if (!cancelled) {
          setCopyState('idle');
        }
      }, 4000);

      return () => {
        cancelled = true;
        window.removeEventListener('blur', onBlur);
        window.removeEventListener('focus', onFocus);
        window.clearTimeout(timerId);
      };
    }, [copyState]);

    // Close Copy format dropdown on outside pointerdown or Escape
    useEffect(() => {
      if (!copyMenuOpen) return;
      const onPointerDown = (ev: PointerEvent) => {
        const target = ev.target as Node | null;
        if (copyMenuWrapRef.current && target && !copyMenuWrapRef.current.contains(target)) {
          setCopyMenuOpen(false);
        }
      };
      const onKeyDown = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape') {
          setCopyMenuOpen(false);
        }
      };
      window.addEventListener('pointerdown', onPointerDown, true);
      window.addEventListener('keydown', onKeyDown, true);
      return () => {
        window.removeEventListener('pointerdown', onPointerDown, true);
        window.removeEventListener('keydown', onKeyDown, true);
      };
    }, [copyMenuOpen]);

    const bringSidecarToFront = useCallback((colId: string) => {
      setActiveColId(colId);
      setSidecarZOrder((prev) => {
        if (prev.length > 0 && prev[prev.length - 1] === colId) return prev;
        return [...prev.filter((id) => id !== colId), colId];
      });
    }, []);

    // Measure floating action pill width/height whenever its buttons or labels change
    useLayoutEffect(() => {
      const el = pillRef.current;
      if (!el) return;
      const updateDims = () => {
        const w = el.offsetWidth;
        const h = el.offsetHeight;
        if (w > 0 && h > 0) {
          setPillDims((prev) =>
            prev.width === w && prev.height === h ? prev : { width: w, height: h }
          );
        }
      };
      updateDims();
      if (typeof ResizeObserver !== 'undefined') {
        const ro = new ResizeObserver(updateDims);
        ro.observe(el);
        return () => ro.disconnect();
      }
      return undefined;
    }, [
      baseColumns.length,
      isMulti,
      showColumnOrderSection,
      showLineHandlingSection,
      showPillStatsBadge,
      showSortNudge,
      canMergeLastSplit,
      baseGrid.numericCount,
      baseGrid.rowCount,
      baseGrid.formattedSum,
      selection.compareOpen,
      selection.cleanNumbers,
      selection.keepBlankRows,
      copyOptionsSig,
      isRunningOcr,
      widthPx,
      copyState,
      effectiveCopyFormat,
    ]);

    // Window-level horizontal-only drag handler for sidecar headers (with drag-past order nudge / preview re-copy)
    useEffect(() => {
      if (!draggingSidecar) return;
      const prevUserSelect = document.body.style.userSelect;
      document.body.style.userSelect = 'none';
      let latestLeftPx = draggingSidecar.startLeftPx;
      let hasMoved = false;

      const onPointerMove = (ev: PointerEvent) => {
        ev.preventDefault();
        const deltaX = ev.clientX - draggingSidecar.startClientX;
        if (Math.abs(deltaX) > 1) hasMoved = true;
        const maxLeft = Math.max(4, widthPx - draggingSidecar.sidecarWidthPx - 4);
        const clampedPx = Math.max(4, Math.min(maxLeft, draggingSidecar.startLeftPx + deltaX));
        latestLeftPx = clampedPx;
        const nextPt = clampedPx / Math.max(0.05, scale);
        setManualLeftPtByCol((prev) => ({
          ...prev,
          [draggingSidecar.colId]: nextPt,
        }));
      };

      const onPointerEnd = () => {
        const endCenterX = latestLeftPx + draggingSidecar.sidecarWidthPx / 2;
        const crossedAnother =
          hasMoved &&
          draggingSidecar.otherCentersAtStart.some(
            (other) =>
              (draggingSidecar.startCenterX - other.centerX) * (endCenterX - other.centerX) < 0
          );

        setDraggingSidecar(null);

        if (crossedAnother) {
          const curOpts = latestCopyOptionsRef.current;
          if (curOpts.columnOrderMode !== 'preview') {
            setShowSortNudge(true);
            if (sortNudgeTimerRef.current !== null) {
              window.clearTimeout(sortNudgeTimerRef.current);
            }
            sortNudgeTimerRef.current = window.setTimeout(() => {
              setShowSortNudge(false);
              sortNudgeTimerRef.current = null;
            }, 4000);
          } else {
            const nextPreviewMap: Record<string, number> = {
              ...latestPreviewLeftByColIdRef.current,
              [draggingSidecar.colId]: latestLeftPx,
            };
            latestPreviewLeftByColIdRef.current = nextPreviewMap;
            const nextGrid = buildAlignedColumnGrid(latestSelectionRef.current, {
              ...curOpts,
              previewLeftByColId: nextPreviewMap,
            });
            pendingAutoCopyGuardRef.current = true;
            void executeCopyRef
              .current(latestFormatRef.current, {
                silentToast: true,
                gridOverride: nextGrid,
                copyOptionsOverride: curOpts,
                previewLeftByColIdOverride: nextPreviewMap,
              })
              .finally(() => {
                pendingAutoCopyGuardRef.current = false;
              });
          }
        }
      };

      window.addEventListener('pointermove', onPointerMove, { passive: false });
      window.addEventListener('pointerup', onPointerEnd);
      window.addEventListener('pointercancel', onPointerEnd);
      return () => {
        document.body.style.userSelect = prevUserSelect;
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerEnd);
        window.removeEventListener('pointercancel', onPointerEnd);
      };
    }, [draggingSidecar, scale, widthPx]);

    // Window-level horizontal-only resize handler for Preview sidecar left & right edges
    useEffect(() => {
      if (!resizingSidecar) return;
      const prevUserSelect = document.body.style.userSelect;
      document.body.style.userSelect = 'none';

      const onPointerMove = (ev: PointerEvent) => {
        ev.preventDefault();
        const deltaX = ev.clientX - resizingSidecar.startClientX;
        const maxAllowedWidth = Math.max(MIN_SIDECAR_ACTIVE_PX, widthPx - 8);

        if (resizingSidecar.edge === 'right') {
          const maxRightWidth = Math.max(
            MIN_SIDECAR_UNSELECTED_PX,
            Math.min(maxAllowedWidth, widthPx - resizingSidecar.startLeftPx - 4)
          );
          const nextWidthPx = Math.max(
            MIN_SIDECAR_UNSELECTED_PX,
            Math.min(maxRightWidth, resizingSidecar.startWidthPx + deltaX)
          );
          setManualLeftPtByCol((prev) => ({
            ...prev,
            [resizingSidecar.colId]: resizingSidecar.startLeftPx / Math.max(0.05, scale),
          }));
          setManualWidthPxByCol((prev) => ({
            ...prev,
            [resizingSidecar.colId]: nextWidthPx,
          }));
        } else {
          const minLeftPx = 4;
          const maxLeftPx = Math.max(
            minLeftPx,
            resizingSidecar.anchorRightPx - MIN_SIDECAR_UNSELECTED_PX
          );
          const nextLeftPx = Math.max(
            minLeftPx,
            Math.min(maxLeftPx, resizingSidecar.startLeftPx + deltaX)
          );
          const nextWidthPx = Math.max(
            MIN_SIDECAR_UNSELECTED_PX,
            Math.min(maxAllowedWidth, resizingSidecar.anchorRightPx - nextLeftPx)
          );
          setManualLeftPtByCol((prev) => ({
            ...prev,
            [resizingSidecar.colId]: nextLeftPx / Math.max(0.05, scale),
          }));
          setManualWidthPxByCol((prev) => ({
            ...prev,
            [resizingSidecar.colId]: nextWidthPx,
          }));
        }
      };

      const onPointerEnd = () => {
        setResizingSidecar(null);
      };

      window.addEventListener('pointermove', onPointerMove, { passive: false });
      window.addEventListener('pointerup', onPointerEnd);
      window.addEventListener('pointercancel', onPointerEnd);
      return () => {
        document.body.style.userSelect = prevUserSelect;
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerEnd);
        window.removeEventListener('pointercancel', onPointerEnd);
      };
    }, [resizingSidecar, scale, widthPx]);

    // Natural content-fit sidecar width per column before active/gap/manual width rules are applied
    const sidecarContentFitWidthByColId = useMemo(() => {
      const ctx = getSharedMeasureCanvasCtx();
      const map: Record<string, number> = {};
      const maxViewportW = Math.max(MIN_SIDECAR_ACTIVE_PX, widthPx - 8);
      for (let c = 0; c < baseColumns.length; c++) {
        const col = baseColumns[c];
        let maxTextPx = 0;
        for (let b = 0; b < bands.length; b++) {
          const band = bands[b];
          const cell = band.cellsByColId[col.id];
          const txt = band.isSyntheticBlank
            ? '— blank —'
            : cell?.displayText || (cell?.isMissingSlot && selection.keepBlankRows ? '— blank —' : '');
          if (!txt) continue;
          const fontSizePt =
            typeof cell?.fontSizePt === 'number' &&
            Number.isFinite(cell.fontSizePt) &&
            cell.fontSizePt > 0
              ? cell.fontSizePt
              : Math.max(7, band.heightPt * 0.85);
          const fontPx = Math.max(7, Math.min(36, Math.round(fontSizePt * scale * 10) / 10));
          if (ctx) {
            const weight = effectiveCopyFormat === 'rich' && cell?.isBold ? '700' : '400';
            const style = effectiveCopyFormat === 'rich' && cell?.isItalic ? 'italic ' : '';
            const fam =
              effectiveCopyFormat === 'rich' && cell?.fontFamily
                ? cell.fontFamily
                : 'ui-sans-serif, system-ui, -apple-system, sans-serif';
            ctx.font = `${style}${weight} ${fontPx}px ${fam}`;
          }
          const measured = ctx ? ctx.measureText(txt).width : txt.length * fontPx * 0.58;
          if (measured > maxTextPx) maxTextPx = measured;
        }
        map[col.id] = Math.max(
          MIN_SIDECAR_UNSELECTED_PX,
          Math.min(maxViewportW, Math.min(240, Math.ceil(maxTextPx) + 16))
        );
      }
      return map;
    }, [
      baseColumns,
      bands,
      selection.keepBlankRows,
      scale,
      effectiveCopyFormat,
      widthPx,
    ]);

    if (baseColumns.length === 0) return null;

    let unionLeftPx = Infinity;
    let unionTopPx = Infinity;
    let unionRightPx = -Infinity;
    let unionBottomPx = -Infinity;

    for (let i = 0; i < baseColumns.length; i++) {
      const r = baseColumns[i].rectPt;
      unionLeftPx = Math.min(unionLeftPx, r.left * scale);
      unionTopPx = Math.min(unionTopPx, r.top * scale);
      unionRightPx = Math.max(unionRightPx, r.right * scale);
      unionBottomPx = Math.max(unionBottomPx, r.bottom * scale);
    }

    const overlayZ = BASE_TIER_Z.CANVAS.ANNOTATION_HANDLE + 8;
    const pillZ = overlayZ + 60;

    const handleCopy = async (format: TextSelectCopyFormat, singleColId?: string, colNum?: number) => {
      if (!singleColId) {
        setCopyMenuOpen(false);
      }
      await executeCopy(format, { singleColId, colNum, silentToast: false });
    };

    const applyCopyOptionsChange = (
      nextOpts: ColumnCopyOptions,
      formatOverride?: TextSelectCopyFormat,
      selectionOverride?: ColumnSelectionState
    ) => {
      const saved = saveColumnCopyOptions(nextOpts);
      setCopyOptions(saved);
      const nextKeepBlanks = saved.lineHandling === 'blanks';
      const baseSel = selectionOverride ?? selection;
      const nextSelectionSnapshot: ColumnSelectionState = {
        ...baseSel,
        cleanNumbers: saved.cleanEnabled,
        keepBlankRows: nextKeepBlanks,
      };
      if (
        selectionOverride ||
        selection.cleanNumbers !== saved.cleanEnabled ||
        selection.keepBlankRows !== nextKeepBlanks
      ) {
        onChangeSelection((prev) =>
          prev
            ? {
                ...(selectionOverride ?? prev),
                cleanNumbers: saved.cleanEnabled,
                keepBlankRows: nextKeepBlanks,
              }
            : prev
        );
      }
      const previewMap = latestPreviewLeftByColIdRef.current;
      const nextGrid = buildAlignedColumnGrid(nextSelectionSnapshot, {
        ...saved,
        previewLeftByColId: previewMap,
      });
      const targetFormat = formatOverride ?? effectiveCopyFormat;
      pendingAutoCopyGuardRef.current = true;
      void executeCopy(targetFormat, {
        silentToast: true,
        gridOverride: nextGrid,
        copyOptionsOverride: saved,
        previewLeftByColIdOverride: previewMap,
      }).finally(() => {
        pendingAutoCopyGuardRef.current = false;
      });
    };

    const handleSelectCopyFormatOption = (nextFormat: TextSelectCopyFormat) => {
      // Keep popover open and silently re-copy with the newly selected format
      if (nextFormat !== effectiveCopyFormat) {
        setLocalCopyFormat(nextFormat);
        onChangeCopyFormat?.(nextFormat);
      }
      const previewMap = latestPreviewLeftByColIdRef.current;
      const targetGrid =
        copyOptions.columnOrderMode === 'preview'
          ? {
              ...baseGrid,
              columns: orderColumnsForCopy(baseGrid.columns, 'preview', previewMap),
            }
          : baseGrid;
      pendingAutoCopyGuardRef.current = true;
      void executeCopy(nextFormat, {
        silentToast: true,
        gridOverride: targetGrid,
        copyOptionsOverride: copyOptions,
        previewLeftByColIdOverride: previewMap,
      }).finally(() => {
        pendingAutoCopyGuardRef.current = false;
      });
    };

    const handleSelectLineHandlingOption = (nextLineHandling: AreaSelectLineHandling) => {
      if (nextLineHandling === copyOptions.lineHandling) return;
      applyCopyOptionsChange({
        ...copyOptions,
        lineHandling: nextLineHandling,
        cleanRules: { ...copyOptions.cleanRules },
      });
    };

    const handleSelectColumnOrderOption = (nextOrder: ColumnOrderMode) => {
      if (nextOrder === copyOptions.columnOrderMode) return;
      setShowSortNudge(false);
      applyCopyOptionsChange({
        ...copyOptions,
        columnOrderMode: nextOrder,
        cleanRules: { ...copyOptions.cleanRules },
      });
    };

    const handleToggleWholeWords = () => {
      const nextWholeWords = !copyOptions.wholeWords;
      const nextOpts: ColumnCopyOptions = {
        ...copyOptions,
        wholeWords: nextWholeWords,
        cleanRules: { ...copyOptions.cleanRules },
      };
      const atoms = getPageColumnAtoms ? getPageColumnAtoms() : [];
      if (atoms.length > 0) {
        const reextractedColumns = selection.columns.map((col) =>
          extractColumnBoxFromRect(atoms, col.rectPt, {
            boxId: col.id,
            splitGroupId: col.splitGroupId,
            wholeWords: nextWholeWords,
            verticalLines,
          })
        );
        applyCopyOptionsChange(nextOpts, undefined, {
          ...selection,
          columns: reextractedColumns,
        });
      } else {
        applyCopyOptionsChange(nextOpts);
      }
    };

    const handleToggleCleanMaster = () => {
      applyCopyOptionsChange({
        ...copyOptions,
        cleanEnabled: !copyOptions.cleanEnabled,
        cleanRules: { ...copyOptions.cleanRules },
      });
    };

    const handleToggleCleanRule = (ruleKey: keyof ColumnCleanRules) => {
      const nextVal = !copyOptions.cleanRules[ruleKey];
      const nextRules: ColumnCleanRules = {
        ...copyOptions.cleanRules,
        [ruleKey]: nextVal,
      };
      const nextCleanEnabled = nextVal ? true : copyOptions.cleanEnabled;
      applyCopyOptionsChange({
        ...copyOptions,
        cleanEnabled: nextCleanEnabled,
        cleanRules: nextRules,
      });
    };

    const handleRemoveColumn = (colId: string) => {
      onChangeSelection((prev) => {
        if (!prev) return null;
        const remaining = prev.columns.filter((c) => c.id !== colId);
        if (remaining.length === 0) return null;
        let nextLastSplit = prev.lastSplitGroup;
        if (nextLastSplit) {
          const keptIds = nextLastSplit.boxIds.filter((id) => id !== colId);
          nextLastSplit = keptIds.length >= 2 ? { ...nextLastSplit, boxIds: keptIds } : null;
        }
        return {
          ...prev,
          columns: remaining,
          lastSplitGroup: nextLastSplit,
        };
      });
    };

    const handleAddColumn = () => {
      const shouldTemporarilyHidePreview = selection.compareOpen;
      if (shouldTemporarilyHidePreview) {
        restorePreviewAfterNextColumnRef.current = true;
      }
      onChangeSelection((prev) =>
        prev
          ? {
              ...prev,
              mode: 'multi',
              compareOpen: shouldTemporarilyHidePreview ? false : prev.compareOpen,
            }
          : prev
      );
      onSelectColumnMode?.('multi');
    };

    const handleClearDone = () => {
      restorePreviewAfterNextColumnRef.current = false;
      onChangeSelection(null);
      onSelectColumnMode?.('none');
    };

    const handleCellChange = (cellKey: string, value: string) => {
      onChangeSelection((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          manualEdits: {
            ...prev.manualEdits,
            [cellKey]: value,
          },
        };
      });
    };

    const handleDismissBlank = (blankKey: string) => {
      onChangeSelection((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          dismissedBlankKeys: {
            ...prev.dismissedBlankKeys,
            [blankKey]: true,
          },
        };
      });
    };

    const handleFlipSide = (colId: string, currentSide: 'left' | 'right') => {
      const nextSide: 'left' | 'right' = currentSide === 'right' ? 'left' : 'right';
      setSidePrefByCol((prev) => ({ ...prev, [colId]: nextSide }));
      setManualLeftPtByCol((prev) => {
        if (!Object.prototype.hasOwnProperty.call(prev, colId)) return prev;
        const next = { ...prev };
        delete next[colId];
        return next;
      });
      bringSidecarToFront(colId);
    };

    const handleToggleCollapseCol = (colId: string, collapsed: boolean) => {
      setCollapsedByCol((prev) => ({ ...prev, [colId]: collapsed }));
      if (!collapsed) {
        bringSidecarToFront(colId);
      }
    };

    // Exact Y-anchored row geometry with zero padding so tight PDF rows stay aligned 1-to-1
    const resolveBandRowHeightPx = (band: (typeof bands)[number]): number => {
      let maxFontSizePt = 0;
      for (let c = 0; c < baseColumns.length; c++) {
        const cell = band.cellsByColId[baseColumns[c].id];
        if (
          cell &&
          typeof cell.fontSizePt === 'number' &&
          Number.isFinite(cell.fontSizePt) &&
          cell.fontSizePt > maxFontSizePt
        ) {
          maxFontSizePt = cell.fontSizePt;
        }
      }
      const effectiveFontPt = maxFontSizePt > 0 ? maxFontSizePt : Math.max(6, band.heightPt * 0.85);
      const fontPx = Math.max(7, Math.round(effectiveFontPt * scale * 10) / 10);
      const rawBandHeightPx = Math.max(fontPx, Math.round(band.heightPt * scale));
      return Math.max(8, rawBandHeightPx);
    };

    const bandHeightsPx = bands.map((b) => resolveBandRowHeightPx(b));
    const firstBandHalfH = bandHeightsPx.length > 0 ? bandHeightsPx[0] / 2 : 8;
    const lastBandHalfH =
      bandHeightsPx.length > 0 ? bandHeightsPx[bandHeightsPx.length - 1] / 2 : 8;

    const minBandYPx =
      bands.length > 0 ? Math.min(...bands.map((b) => b.yPt * scale)) : unionTopPx;
    const maxBandYPx =
      bands.length > 0 ? Math.max(...bands.map((b) => b.yPt * scale)) : unionBottomPx;

    const stripTopPx = Math.max(24, Math.min(unionTopPx, minBandYPx - firstBandHalfH));
    const stripBottomPx = Math.min(
      heightPx - 4,
      Math.max(unionBottomPx, maxBandYPx + lastBandHalfH)
    );
    const stripHeightPx = Math.max(24, stripBottomPx - stripTopPx);

    const bandTopOffsets: number[] = [];
    let maxBandBottomInStrip = 0;
    for (let i = 0; i < bands.length; i++) {
      const rowH = bandHeightsPx[i];
      const exactTop = Math.max(0, bands[i].yPt * scale - stripTopPx - rowH / 2);
      bandTopOffsets.push(exactTop);
      if (exactTop + rowH > maxBandBottomInStrip) {
        maxBandBottomInStrip = exactTop + rowH;
      }
    }
    const effectiveStripHeightPx = Math.max(stripHeightPx, Math.ceil(maxBandBottomInStrip));
    latestStripBoundsRef.current = {
      top: stripTopPx,
      bottom: stripTopPx + effectiveStripHeightPx,
    };

    // Floating Master Action Bar positioning — computed before sidecar layout so sidecars avoid it cleanly.
    const hasOpenPreviewSidecar =
      selection.compareOpen &&
      bands.length > 0 &&
      baseColumns.some((c) => !collapsedByCol[c.id]);
    const hasMinimizedPreviewSidecar =
      selection.compareOpen &&
      bands.length > 0 &&
      baseColumns.some((c) => Boolean(collapsedByCol[c.id]));

    // Compute bounding boxes of all minimized sidecar button strips (and multi-col top badges)
    const minimizedButtonBoxes = baseColumns
      .filter(
        (col) =>
          (selection.compareOpen && bands.length > 0 && Boolean(collapsedByCol[col.id])) ||
          (isMulti && (!selection.compareOpen || bands.length === 0))
      )
      .map((col) => {
        const colLeft = col.rectPt.left * scale;
        const colTop = col.rectPt.top * scale;
        return {
          left: colLeft - 2,
          top: Math.max(0, colTop - 22),
          right: colLeft + 74,
          bottom: colTop,
        };
      });

    const minMinimizedTopPx =
      minimizedButtonBoxes.length > 0
        ? Math.min(...minimizedButtonBoxes.map((b) => b.top))
        : unionTopPx;

    const topClearancePx =
      hasOpenPreviewSidecar || hasMinimizedPreviewSidecar ? 42 : isMulti ? 22 : 0;
    const referenceTopPx = hasOpenPreviewSidecar
      ? Math.min(unionTopPx, stripTopPx, minMinimizedTopPx)
      : hasMinimizedPreviewSidecar
      ? Math.min(unionTopPx, stripTopPx, minMinimizedTopPx + 20)
      : unionTopPx;
    const selectionTopForPill =
      topClearancePx > 0 ? referenceTopPx - topClearancePx : unionTopPx;
    const flipPillBelow = selectionTopForPill < pillDims.height + 12;
    let pillTopPx = flipPillBelow
      ? Math.min(heightPx - pillDims.height - 6, unionBottomPx + 8)
      : selectionTopForPill - 8;
    let pillLeftPx = Math.max(8, Math.min(unionLeftPx, widthPx - pillDims.width - 8));

    // Verify bounding-box clearance against minimized sidecar button strips (e.g. near top edge)
    if (minimizedButtonBoxes.length > 0) {
      const pillVisualTopCheck = flipPillBelow ? pillTopPx : pillTopPx - pillDims.height;
      const pillVisualBottomCheck = flipPillBelow ? pillTopPx + pillDims.height : pillTopPx;
      const pillVisualRightCheck = pillLeftPx + pillDims.width;

      for (let i = 0; i < minimizedButtonBoxes.length; i++) {
        const mb = minimizedButtonBoxes[i];
        const overlapsX = pillLeftPx < mb.right + 4 && pillVisualRightCheck > mb.left - 4;
        const overlapsY = pillVisualTopCheck < mb.bottom + 4 && pillVisualBottomCheck > mb.top - 4;
        if (overlapsX && overlapsY) {
          if (!flipPillBelow && mb.top - 6 >= pillDims.height + 4) {
            pillTopPx = mb.top - 6;
          } else if (mb.right + 8 + pillDims.width <= widthPx - 8) {
            pillLeftPx = mb.right + 8;
          } else {
            pillTopPx = Math.min(heightPx - pillDims.height - 6, unionBottomPx + 8);
          }
        }
      }
    }

    const pillRectPx = {
      left: pillLeftPx,
      right: pillLeftPx + pillDims.width,
      top: flipPillBelow ? pillTopPx : pillTopPx - pillDims.height,
      bottom: flipPillBelow ? pillTopPx + pillDims.height : pillTopPx,
    };

    // Strictly column-adjacent smart sidecar placement with gap-aware unselected auto-shrink,
    // active auto-enlarge, manual-resize width locking, left-side bias, and resize hysteresis.
    type SidecarLayoutResult = {
      widthPx: number;
      leftPx: number;
      defaultLeftPx: number;
      hasManualOffset: boolean;
      effectiveSide: 'left' | 'right';
    };

    const SIDECAR_GAP_PX = 6;
    const NEIGHBOR_PAD_PX = 4;
    const maxViewportW = Math.max(MIN_SIDECAR_ACTIVE_PX, widthPx - 8);

    const overlap1D = (aL: number, aR: number, bL: number, bR: number): number =>
      Math.max(0, Math.min(aR, bR) - Math.max(aL, bL));

    const isColActive = (colId: string): boolean =>
      activeColId === colId ||
      draggingSidecar?.colId === colId ||
      resizingSidecar?.colId === colId ||
      resizingCol?.colId === colId;

    const getManualWidthPx = (colId: string): number | null => {
      const raw = manualWidthPxByCol[colId];
      if (typeof raw === 'number' && Number.isFinite(raw)) {
        return Math.max(MIN_SIDECAR_UNSELECTED_PX, Math.min(maxViewportW, Math.round(raw)));
      }
      return null;
    };

    const getColumnClearGapsPx = (col: (typeof baseColumns)[number]) => {
      const colLeftPx = col.rectPt.left * scale;
      const colRightPx = col.rectPt.right * scale;

      let leftBoundPx = 4;
      let hasLeftNeighbor = false;
      let rightBoundPx = widthPx - 4;
      let hasRightNeighbor = false;

      for (let j = 0; j < baseColumns.length; j++) {
        const other = baseColumns[j];
        if (other.id === col.id) continue;
        const oLeft = other.rectPt.left * scale;
        const oRight = other.rectPt.right * scale;
        if (oRight <= colLeftPx + 2 && oRight > leftBoundPx) {
          leftBoundPx = oRight;
          hasLeftNeighbor = true;
        }
        if (oLeft >= colRightPx - 2 && oLeft < rightBoundPx) {
          rightBoundPx = oLeft;
          hasRightNeighbor = true;
        }
      }

      const usableLeftEdge = hasLeftNeighbor ? leftBoundPx + NEIGHBOR_PAD_PX : 4;
      const usableRightEdge = hasRightNeighbor ? rightBoundPx - NEIGHBOR_PAD_PX : widthPx - 4;

      const leftGapPx = Math.max(0, colLeftPx - SIDECAR_GAP_PX - usableLeftEdge);
      const rightGapPx = Math.max(0, usableRightEdge - (colRightPx + SIDECAR_GAP_PX));
      return { leftGapPx, rightGapPx };
    };

    const pillOverlapsSidecarY =
      stripTopPx - 38 < pillRectPx.bottom + 4 &&
      stripTopPx + effectiveStripHeightPx > pillRectPx.top - 4;

    const placedSidecars: Array<{ colId: string; left: number; right: number }> = [];
    const layoutByColId: Record<string, SidecarLayoutResult> = {};

    // First pass: lock in manually positioned sidecars so auto-placed sidecars avoid them
    for (let i = 0; i < baseColumns.length; i++) {
      const col = baseColumns[i];
      if (!Object.prototype.hasOwnProperty.call(manualLeftPtByCol, col.id)) continue;
      const contentFitW = sidecarContentFitWidthByColId[col.id] ?? MIN_SIDECAR_UNSELECTED_PX;
      const manualW = getManualWidthPx(col.id);
      const active = isColActive(col.id);
      const sw =
        manualW !== null
          ? manualW
          : active
          ? Math.min(maxViewportW, Math.max(MIN_SIDECAR_ACTIVE_PX, contentFitW))
          : contentFitW;
      const maxLeftPx = Math.max(4, widthPx - sw - 4);
      const leftPx = Math.max(4, Math.min(maxLeftPx, manualLeftPtByCol[col.id] * scale));
      const colLeftPx = col.rectPt.left * scale;
      const colRightPx = col.rectPt.right * scale;
      const effectiveSide: 'left' | 'right' =
        leftPx + sw / 2 < (colLeftPx + colRightPx) / 2 ? 'left' : 'right';
      layoutByColId[col.id] = {
        widthPx: sw,
        leftPx,
        defaultLeftPx: leftPx,
        hasManualOffset: true,
        effectiveSide,
      };
      if (!collapsedByCol[col.id]) {
        placedSidecars.push({ colId: col.id, left: leftPx, right: leftPx + sw });
      }
    }

    // Second pass: sequentially auto-place remaining columns in left-to-right spatial order.
    // Auto-placement ONLY considers immediate left (colLeftPx - sw - GAP) or immediate right (colRightPx + GAP).
    const spatialCols = [...baseColumns].sort(
      (a, b) => a.rectPt.left - b.rectPt.left || a.rectPt.top - b.rectPt.top
    );
    const isLiveResizing = resizingCol !== null;

    for (let i = 0; i < spatialCols.length; i++) {
      const col = spatialCols[i];
      if (layoutByColId[col.id]) continue;

      const contentFitW = sidecarContentFitWidthByColId[col.id] ?? MIN_SIDECAR_UNSELECTED_PX;
      const manualW = getManualWidthPx(col.id);
      const active = isColActive(col.id);
      const { leftGapPx, rightGapPx } = getColumnClearGapsPx(col);

      // Evaluation width used to choose left vs right side:
      // - CASE A (manual resize): locked manual width
      // - CASE B (active): auto-enlarged active width
      // - CASE C (unselected): natural contentFitW so the clearer side wins before gap-shrink
      const evalW =
        manualW !== null
          ? manualW
          : active
          ? Math.min(maxViewportW, Math.max(MIN_SIDECAR_ACTIVE_PX, contentFitW))
          : contentFitW;

      const colLeftPx = col.rectPt.left * scale;
      const colRightPx = col.rectPt.right * scale;
      const colCenterX = (colLeftPx + colRightPx) / 2;
      const explicitSide = sidePrefByCol[col.id];

      const clampForWidth = (x: number, w: number) =>
        Math.max(4, Math.min(Math.max(4, widthPx - w - 4), x));

      const scoreAdjacentSide = (side: 'left' | 'right', w: number) => {
        const rawX = side === 'left' ? colLeftPx - w - SIDECAR_GAP_PX : colRightPx + SIDECAR_GAP_PX;
        const x = clampForWidth(rawX, w);
        const xR = x + w;
        const ownOverlap = overlap1D(x, xR, colLeftPx - 2, colRightPx + 2);
        let otherColOverlap = 0;
        for (let j = 0; j < baseColumns.length; j++) {
          const other = baseColumns[j];
          if (other.id === col.id) continue;
          otherColOverlap += overlap1D(
            x,
            xR,
            other.rectPt.left * scale - 3,
            other.rectPt.right * scale + 3
          );
        }
        let sidecarOverlap = 0;
        for (let j = 0; j < placedSidecars.length; j++) {
          const ps = placedSidecars[j];
          if (ps.colId === col.id) continue;
          sidecarOverlap += overlap1D(x, xR, ps.left - 3, ps.right + 3);
        }
        const pillOverlap = pillOverlapsSidecarY
          ? overlap1D(x, xR, pillRectPx.left - 4, pillRectPx.right + 4)
          : 0;
        const overlapScore =
          ownOverlap * 10 + otherColOverlap * 6 + sidecarOverlap * 2.5 + pillOverlap * 2;
        return {
          side,
          x,
          rawX,
          overlapScore,
        };
      };

      let chosenSide: 'left' | 'right';

      if (explicitSide === 'left' || explicitSide === 'right') {
        chosenSide = explicitSide;
      } else {
        const leftEval = scoreAdjacentSide('left', evalW);
        const rightEval = scoreAdjacentSide('right', evalW);

        const hasColToLeft = baseColumns.some(
          (other) => other.id !== col.id && other.rectPt.right * scale <= colCenterX
        );
        const hasColToRight = baseColumns.some(
          (other) => other.id !== col.id && other.rectPt.left * scale >= colCenterX
        );
        const isMiddleColumn = hasColToLeft && hasColToRight;

        const bothOverlapping = leftEval.overlapScore > 0 && rightEval.overlapScore > 0;
        if (
          (bothOverlapping || isMiddleColumn) &&
          leftEval.overlapScore <= rightEval.overlapScore * 1.15
        ) {
          chosenSide = 'left';
        } else if (
          leftEval.overlapScore === 0 &&
          rightEval.overlapScore === 0 &&
          isMiddleColumn
        ) {
          chosenSide = 'left';
        } else if (leftEval.overlapScore < rightEval.overlapScore) {
          chosenSide = 'left';
        } else if (rightEval.overlapScore < leftEval.overlapScore) {
          chosenSide = 'right';
        } else if (leftEval.overlapScore > 0) {
          // Equal non-zero overlap: prefer LEFT
          chosenSide = 'left';
        } else {
          // Both sides completely clear (0 overlap) on non-middle column: prefer right if it fits cleanly
          chosenSide =
            rightEval.rawX + evalW <= widthPx - 4
              ? 'right'
              : leftGapPx >= rightGapPx
              ? 'left'
              : 'right';
        }

        // Hysteresis during live column box resizes so sidecars do not flip left/right violently per pixel
        const prevAutoSide = lastAutoSideByColRef.current[col.id];
        if (isLiveResizing && prevAutoSide && chosenSide !== prevAutoSide) {
          const stayEval = prevAutoSide === 'left' ? leftEval : rightEval;
          const nextEval = chosenSide === 'left' ? leftEval : rightEval;
          if (
            stayEval.overlapScore === 0 ||
            nextEval.overlapScore >= stayEval.overlapScore * 0.65
          ) {
            chosenSide = prevAutoSide;
          }
        }

        if (!isLiveResizing) {
          lastAutoSideByColRef.current[col.id] = chosenSide;
        }
      }

      // Final rendered width for the resolved side:
      // - CASE A: manual width override -> LOCKED (never auto-shrunk)
      // - CASE B: active & not manually resized -> auto-enlarge to max(128, contentFitW)
      // - CASE C: unselected & not manually resized -> keep contentFitW if it fits clear gap, else shrink to fit gap (min 56px)
      let sw: number;
      if (manualW !== null) {
        sw = manualW;
      } else if (active) {
        sw = Math.min(maxViewportW, Math.max(MIN_SIDECAR_ACTIVE_PX, contentFitW));
      } else {
        const availableGapPx = chosenSide === 'left' ? leftGapPx : rightGapPx;
        sw =
          contentFitW <= availableGapPx
            ? contentFitW
            : Math.max(MIN_SIDECAR_UNSELECTED_PX, Math.min(contentFitW, Math.floor(availableGapPx)));
      }

      // Anchor strictly to the column's chosen side so growing/shrinking stays pinned to its column edge:
      // - Right side: left edge stays at colRightPx + GAP (growing rightward, clamped to page right edge)
      // - Left side: right edge stays at colLeftPx - GAP (growing leftward, clamped to x = 4)
      const chosenX = clampForWidth(
        chosenSide === 'left' ? colLeftPx - sw - SIDECAR_GAP_PX : colRightPx + SIDECAR_GAP_PX,
        sw
      );

      layoutByColId[col.id] = {
        widthPx: sw,
        leftPx: chosenX,
        defaultLeftPx: chosenX,
        hasManualOffset: false,
        effectiveSide: chosenSide,
      };
      if (!collapsedByCol[col.id]) {
        placedSidecars.push({ colId: col.id, left: chosenX, right: chosenX + sw });
      }
    }

    const resolvedWidthsByColId: Record<string, number> = {};
    const previewLeftByColId: Record<string, number> = {};
    for (let i = 0; i < baseColumns.length; i++) {
      const col = baseColumns[i];
      resolvedWidthsByColId[col.id] =
        layoutByColId[col.id]?.widthPx ?? MIN_SIDECAR_UNSELECTED_PX;
      previewLeftByColId[col.id] = layoutByColId[col.id]?.leftPx ?? col.rectPt.left * scale;
    }
    latestSidecarWidthByColIdRef.current = resolvedWidthsByColId;
    latestPreviewLeftByColIdRef.current = previewLeftByColId;

    // Final ordered columns respecting columnOrderMode (including 'preview' order by sidecar left X)
    const columns =
      copyOptions.columnOrderMode === 'preview'
        ? orderColumnsForCopy(baseColumns, 'preview', previewLeftByColId)
        : baseColumns;
    const grid =
      copyOptions.columnOrderMode === 'preview' ? { ...baseGrid, columns } : baseGrid;
    const colNumberById: Record<string, number> = {};
    for (let i = 0; i < columns.length; i++) {
      colNumberById[columns[i].id] = i + 1;
    }

    const sidecarLayouts = columns.map((col) => ({
      col,
      layout: layoutByColId[col.id],
    }));

    const renderToggleIndicator = (active: boolean) => (
      <span
        className={`inline-flex items-center justify-center w-3 h-3 rounded-full border shrink-0 transition-colors ${
          active
            ? 'bg-blue-600 border-blue-600 text-white'
            : 'bg-transparent border-slate-300 text-transparent'
        }`}
      >
        {active && <Check className="w-2 h-2 stroke-[3.5]" />}
      </span>
    );

    const getNeutralToggleClass = (active: boolean) =>
      `inline-flex items-center gap-1 px-1.5 py-0.5 rounded border font-medium transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-blue-600 ${
        active
          ? 'bg-blue-50 text-blue-700 border-blue-300 hover:bg-blue-100'
          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100 hover:text-slate-950 hover:border-slate-300'
      }`;

    const renderCellSlot = (colId: string, bandIdx: number, topPx: number) => {
      const band = bands[bandIdx];
      const cell = band.cellsByColId[colId];
      if (!cell) return null;

      const rowHeightPx = bandHeightsPx[bandIdx] ?? 12;
      const resolvedFontSizePt =
        typeof cell.fontSizePt === 'number' &&
        Number.isFinite(cell.fontSizePt) &&
        cell.fontSizePt > 0
          ? cell.fontSizePt
          : Math.max(6, band.heightPt * 0.85);
      const cellFontSizePx = Math.max(
        7,
        Math.min(42, Math.round(resolvedFontSizePt * scale * 10) / 10)
      );

      // Always match font size for vertical row alignment; match full rich-text styling when Rich Text is ON
      const cellTextStyle: React.CSSProperties = {
        fontSize: `${cellFontSizePx}px`,
        lineHeight: 1,
        padding: 0,
        margin: 0,
        ...(effectiveCopyFormat === 'rich'
          ? {
              ...(cell.fontFamily ? { fontFamily: cell.fontFamily } : {}),
              fontWeight: cell.isBold ? 700 : 400,
              fontStyle: cell.isItalic ? 'italic' : 'normal',
              ...(cell.color ? { color: cell.color } : {}),
            }
          : {}),
      };

      if (band.isSyntheticBlank) {
        return (
          <div
            key={`${colId}-${band.key}`}
            style={{ top: `${topPx}px`, height: `${rowHeightPx}px` }}
            className="absolute inset-x-0 flex items-center justify-between p-0 m-0 border-b border-dashed border-slate-300/90 bg-slate-50/90 text-slate-400 select-none overflow-hidden"
          >
            <span
              style={{ fontSize: `${Math.max(7, cellFontSizePx - 1)}px`, lineHeight: 1 }}
              className="truncate italic p-0 m-0"
            >
              — blank —
            </span>
            <button
              type="button"
              title="Dismiss this blank row"
              onClick={(e) => {
                e.stopPropagation();
                handleDismissBlank(band.key);
              }}
              className="flex items-center justify-center w-3 h-3 rounded hover:bg-slate-200/90 hover:text-slate-700 text-slate-400 transition-colors shrink-0 p-0"
            >
              <X className="w-2.5 h-2.5" />
            </button>
          </div>
        );
      }

      const cellKey = cell.rowId || `${colId}::${band.key}`;
      const isMissingBlankPill =
        cell.isMissingSlot &&
        selection.keepBlankRows &&
        !selection.dismissedBlankKeys[cellKey];

      if (isMissingBlankPill) {
        return (
          <div
            key={`${colId}-${band.key}`}
            style={{ top: `${topPx}px`, height: `${rowHeightPx}px` }}
            className="absolute inset-x-0 flex items-center justify-between p-0 m-0 border-b border-dashed border-slate-300/80 bg-slate-50/85 text-slate-400 select-none overflow-hidden"
          >
            <button
              type="button"
              title="Click to enter a value for this blank slot"
              onClick={(e) => {
                e.stopPropagation();
                bringSidecarToFront(colId);
                handleCellChange(cellKey, '');
                window.setTimeout(() => {
                  inputRefs.current[`${colId}::${bandIdx}`]?.focus({ preventScroll: true });
                }, 0);
              }}
              style={{ fontSize: `${Math.max(7, cellFontSizePx - 1)}px`, lineHeight: 1 }}
              className="truncate italic text-left flex-1 hover:text-slate-600 p-0 m-0"
            >
              — blank —
            </button>
            <button
              type="button"
              title="Hide blank indicator"
              onClick={(e) => {
                e.stopPropagation();
                handleDismissBlank(cellKey);
              }}
              className="flex items-center justify-center w-3 h-3 rounded hover:bg-slate-200/90 hover:text-slate-700 text-slate-400 transition-colors shrink-0 p-0"
            >
              <X className="w-2.5 h-2.5" />
            </button>
          </div>
        );
      }

      const isNumericDisplay = cell.numericValue !== null;
      const inputTitle = cell.isUserLocked
        ? 'Manually edited (locked — protected from Cleaned / Blank toggles)'
        : cell.isSuspect
        ? `Suspect value: ${cell.suspectReason}`
        : cell.rawText !== cell.displayText
        ? `Cleaned from: ${cell.rawText}`
        : undefined;

      return (
        <div
          key={`${colId}-${band.key}`}
          style={{ top: `${topPx}px`, height: `${rowHeightPx}px` }}
          className="absolute inset-x-0 flex items-center p-0 m-0 overflow-hidden"
        >
          <input
            ref={(el) => {
              inputRefs.current[`${colId}::${bandIdx}`] = el;
            }}
            type="text"
            value={cell.displayText}
            placeholder={cell.isMissingSlot ? '' : undefined}
            title={inputTitle}
            style={cellTextStyle}
            onPointerDown={(e) => {
              e.stopPropagation();
              bringSidecarToFront(colId);
            }}
            onFocus={() => bringSidecarToFront(colId)}
            onChange={(e) => handleCellChange(cellKey, e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' || e.key === 'Enter') {
                e.preventDefault();
                for (let next = bandIdx + 1; next < bands.length; next++) {
                  const nextEl = inputRefs.current[`${colId}::${next}`];
                  if (nextEl) {
                    nextEl.focus({ preventScroll: true });
                    nextEl.select();
                    break;
                  }
                }
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                for (let prev = bandIdx - 1; prev >= 0; prev--) {
                  const prevEl = inputRefs.current[`${colId}::${prev}`];
                  if (prevEl) {
                    prevEl.focus({ preventScroll: true });
                    prevEl.select();
                    break;
                  }
                }
              } else if (e.key === 'Escape') {
                (e.currentTarget as HTMLInputElement).blur();
              }
            }}
            className={`w-full h-full min-w-0 p-0 m-0 leading-none outline-none border-b transition-colors overflow-hidden text-ellipsis whitespace-nowrap ${
              isNumericDisplay
                ? effectiveCopyFormat === 'rich'
                  ? 'text-right tabular-nums'
                  : 'text-right tabular-nums font-medium'
                : 'text-left'
            } ${
              cell.isUserLocked
                ? 'border-blue-500 bg-blue-50/95 text-slate-900'
                : cell.isSuspect
                ? 'border-amber-400 bg-amber-50/95 text-amber-950 focus:border-amber-600'
                : cell.isMissingSlot
                ? 'border-dashed border-slate-200/80 bg-white/60 text-slate-500 focus:border-blue-500 focus:bg-white'
                : 'border-slate-200/80 bg-white/95 text-slate-800 focus:border-blue-500 focus:bg-white'
            }`}
          />
          {cell.isUserLocked && (
            <span
              title="Manually edited (locked)"
              className="pointer-events-none absolute right-0.5 top-1/2 -translate-y-1/2 w-1.5 h-1.5 rounded-full bg-blue-500"
            />
          )}
        </div>
      );
    };

    return (
      <div
        data-column-selection-overlay="true"
        className="absolute inset-0 pointer-events-none"
        style={{ zIndex: overlayZ, overflow: 'visible' }}
      >
        {/* 1. Numbered Area / Column Selection Boxes */}
        {columns.map((col, idx) => {
          const leftPx = col.rectPt.left * scale;
          const topPx = col.rectPt.top * scale;
          const boxW = Math.max(4, (col.rectPt.right - col.rectPt.left) * scale);
          const boxH = Math.max(4, (col.rectPt.bottom - col.rectPt.top) * scale);
          const isCollapsed = Boolean(collapsedByCol[col.id]);
          const isActiveCol =
            activeColId === col.id ||
            draggingSidecar?.colId === col.id ||
            resizingSidecar?.colId === col.id ||
            resizingCol?.colId === col.id;
          const showResizeHandles =
            hoveredColId === col.id || resizingCol?.colId === col.id;
          const showCollapsedBadge = selection.compareOpen && bands.length > 0 && isCollapsed;
          const showMultiNoPreviewBadge = isMulti && (!selection.compareOpen || bands.length === 0);
          const showAnchorTag = selection.compareOpen && bands.length > 0 && !isCollapsed && isMulti;

          return (
            <div
              key={col.id}
              data-column-selection-box={col.id}
              onPointerDown={(e) => {
                if (e.button === 0 && !e.altKey) {
                  e.stopPropagation();
                  bringSidecarToFront(col.id);
                }
              }}
              onPointerEnter={() => setHoveredColId(col.id)}
              onPointerLeave={() =>
                setHoveredColId((cur) => (cur === col.id ? null : cur))
              }
              style={{
                left: `${leftPx}px`,
                top: `${topPx}px`,
                width: `${boxW}px`,
                height: `${boxH}px`,
                zIndex: isActiveCol || showResizeHandles ? overlayZ + 2 : overlayZ,
              }}
              className={`absolute rounded-[2px] border-[1.5px] pointer-events-auto transition-shadow ${
                isActiveCol
                  ? 'border-blue-600 bg-blue-500/15 ring-2 ring-blue-400/45'
                  : 'border-blue-600/85 hover:border-blue-500 bg-blue-500/10'
              }`}
            >
              {/* Hover-Only 8 Rectangle-Style Resize Handles */}
              {showResizeHandles &&
                (['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const).map((dir) => {
                  const posStyle: React.CSSProperties = {};
                  if (dir.includes('n')) posStyle.top = '-5px';
                  else if (dir.includes('s')) posStyle.bottom = '-5px';
                  else posStyle.top = 'calc(50% - 5px)';

                  if (dir.includes('w')) posStyle.left = '-5px';
                  else if (dir.includes('e')) posStyle.right = '-5px';
                  else posStyle.left = 'calc(50% - 5px)';

                  const cur =
                    dir === 'nw' || dir === 'se'
                      ? 'nwse-resize'
                      : dir === 'ne' || dir === 'sw'
                      ? 'nesw-resize'
                      : dir === 'n' || dir === 's'
                      ? 'ns-resize'
                      : 'ew-resize';

                  return (
                    <div
                      key={dir}
                      data-column-resize-handle={dir}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        e.preventDefault();
                        setActiveColId(col.id);
                        const atoms = getPageColumnAtoms ? getPageColumnAtoms() : [];
                        setResizingCol({
                          colId: col.id,
                          splitGroupId: col.splitGroupId,
                          dir,
                          startClientX: e.clientX,
                          startClientY: e.clientY,
                          origRect: { ...col.rectPt },
                          atoms,
                        });
                      }}
                      onMouseDown={(e) => {
                        e.stopPropagation();
                        e.preventDefault();
                      }}
                      className="absolute w-2.5 h-2.5 bg-white border border-blue-600 rounded-[2px] shadow-sm pointer-events-auto"
                      style={{
                        ...posStyle,
                        cursor: cur,
                        zIndex: overlayZ + 8,
                      }}
                    />
                  );
                })}
              {/* Collapsed Preview Sidecar Badge — click to re-expand */}
              {showCollapsedBadge && (
                <div
                  data-minimized-sidecar-strip="true"
                  onPointerDown={(e) => e.stopPropagation()}
                  onMouseDown={(e) => e.stopPropagation()}
                  style={{ top: '-20px', left: '-1px' }}
                  className="pointer-events-auto absolute inline-flex items-center gap-0.5 px-1 h-[19px] rounded-t bg-slate-100 hover:bg-blue-600 text-slate-700 hover:text-white border border-slate-300 hover:border-blue-600 text-[10px] font-semibold shadow-sm whitespace-nowrap select-none transition-colors"
                >
                  <button
                    type="button"
                    title={`Expand Column #${idx + 1} Preview sidecar`}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleToggleCollapseCol(col.id, false);
                    }}
                    className="inline-flex items-center gap-0.5 px-0.5 leading-none cursor-pointer"
                  >
                    <span>#{idx + 1}</span>
                    <Plus className="w-2.5 h-2.5 opacity-85" />
                  </button>
                  <button
                    type="button"
                    title={`Copy Column #${idx + 1} only`}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleCopy('plain', col.id, idx + 1);
                    }}
                    className="p-0.5 rounded hover:bg-black/10 transition-colors"
                  >
                    <Copy className="w-2.5 h-2.5" />
                  </button>
                  <button
                    type="button"
                    title={`Remove Column #${idx + 1}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleRemoveColumn(col.id);
                    }}
                    className="p-0.5 rounded hover:bg-red-500 hover:text-white transition-colors"
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                </div>
              )}

              {/* Standard Multi-Column Badge when Preview is OFF */}
              {showMultiNoPreviewBadge && (
                <div
                  onPointerDown={(e) => e.stopPropagation()}
                  onMouseDown={(e) => e.stopPropagation()}
                  style={{ top: '-20px', left: '-1px' }}
                  className="pointer-events-auto absolute inline-flex items-center gap-0.5 px-1.5 h-[19px] rounded-t bg-blue-600 text-white text-[10px] font-semibold shadow-sm whitespace-nowrap select-none"
                >
                  <span>#{idx + 1}</span>
                  <button
                    type="button"
                    title={`Copy Column #${idx + 1} only`}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleCopy('plain', col.id, idx + 1);
                    }}
                    className="ml-0.5 p-0.5 rounded hover:bg-blue-700 transition-colors"
                  >
                    <Copy className="w-2.5 h-2.5" />
                  </button>
                  <button
                    type="button"
                    title={`Remove Column #${idx + 1}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleRemoveColumn(col.id);
                    }}
                    className="p-0.5 rounded hover:bg-red-500/90 transition-colors"
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                </div>
              )}

              {/* Subtle clickable #N column anchor tag when Preview sidecar is open in Multi-Column mode */}
              {showAnchorTag && (
                <button
                  type="button"
                  title={`Focus Column #${idx + 1} Preview sidecar`}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    bringSidecarToFront(col.id);
                  }}
                  onMouseDown={(e) => e.stopPropagation()}
                  style={{ top: '-17px', left: '-1px' }}
                  className={`pointer-events-auto absolute inline-flex items-center px-1 h-[16px] rounded-t text-[9.5px] font-bold leading-none shadow-sm select-none transition-colors ${
                    isActiveCol
                      ? 'bg-blue-600 text-white'
                      : 'bg-blue-600/85 hover:bg-blue-600 text-white'
                  }`}
                >
                  #{idx + 1}
                </button>
              )}
            </div>
          );
        })}

        {/* 1a. Live Visual Highlight of Exact Captured Words/Characters */}
        {grid.capturedHighlightRects.length > 0 && (
          <div
            className="absolute inset-0 pointer-events-none"
            style={{ zIndex: overlayZ + 1 }}
          >
            {grid.capturedHighlightRects.map((hr, idx) => {
              const leftPx = hr.left * scale;
              const topPx = hr.top * scale;
              const rectW = Math.max(1.5, (hr.right - hr.left) * scale);
              const rectH = Math.max(2, (hr.bottom - hr.top) * scale);
              return (
                <div
                  key={`cap-hl-${idx}`}
                  style={{
                    left: `${leftPx}px`,
                    top: `${topPx}px`,
                    width: `${rectW}px`,
                    height: `${rectH}px`,
                  }}
                  className="absolute bg-blue-500/25 border-b border-blue-500/40 rounded-[1px] pointer-events-none"
                />
              );
            })}
          </div>
        )}

        {/* 1b. Connector Lines linking focused or moved sidecars back to their source column boxes */}
        {selection.compareOpen && bands.length > 0 && (
          <svg
            width={widthPx}
            height={heightPx}
            viewBox={`0 0 ${widthPx} ${heightPx}`}
            className="absolute inset-0 pointer-events-none overflow-visible"
            style={{ zIndex: overlayZ + 3 }}
          >
            {sidecarLayouts.map(({ col, layout }) => {
              if (collapsedByCol[col.id]) return null;
              const isActiveCol =
                activeColId === col.id ||
                draggingSidecar?.colId === col.id ||
                resizingSidecar?.colId === col.id;
              const colLeftPx = col.rectPt.left * scale;
              const colRightPx = col.rectPt.right * scale;
              const gapDist =
                layout.leftPx > colRightPx
                  ? layout.leftPx - colRightPx
                  : layout.leftPx + layout.widthPx < colLeftPx
                  ? colLeftPx - (layout.leftPx + layout.widthPx)
                  : 0;
              const isDisplaced = layout.hasManualOffset || gapDist > 12;
              if (!isActiveCol && !isDisplaced) return null;

              const connectorY = Math.max(8, stripTopPx - 9);
              const fromX =
                layout.effectiveSide === 'right' ? colRightPx : colLeftPx;
              const toX =
                layout.effectiveSide === 'right'
                  ? layout.leftPx
                  : layout.leftPx + layout.widthPx;
              const strokeColor = isActiveCol
                ? '#2563EB'
                : 'rgba(100, 116, 139, 0.7)';

              return (
                <g key={`conn-${col.id}`}>
                  <line
                    x1={fromX}
                    y1={connectorY}
                    x2={toX}
                    y2={connectorY}
                    stroke={strokeColor}
                    strokeWidth={isActiveCol ? 1.75 : 1.25}
                    strokeDasharray={isActiveCol ? '3 2' : '2 2'}
                  />
                  <circle cx={fromX} cy={connectorY} r={2.5} fill={strokeColor} />
                  <circle cx={toX} cy={connectorY} r={2.5} fill={strokeColor} />
                </g>
              );
            })}
          </svg>
        )}

        {/* 2. Per-Column Zero-Padding, Horizontally Resizable & Movable Y-Anchored Preview Sidecars */}
        {selection.compareOpen &&
          bands.length > 0 &&
          sidecarLayouts.map(({ col, layout }, colIdx) => {
            if (collapsedByCol[col.id]) return null;
            const colNum = colNumberById[col.id] ?? colIdx + 1;
            const zRank = sidecarZOrder.indexOf(col.id);
            const sidecarZ =
              overlayZ + 4 + (zRank >= 0 ? zRank + 1 : 0);
            const isActiveCol =
              activeColId === col.id ||
              draggingSidecar?.colId === col.id ||
              resizingSidecar?.colId === col.id;
            const isDraggingThis = draggingSidecar?.colId === col.id;
            const colStats = grid.columnStatsById[col.id] ?? {
              rowCount: col.rows.length,
              numericCount: 0,
              sum: 0,
              formattedSum: '0',
            };
            const headerAnchorStyle =
              layout.leftPx + layout.widthPx >= widthPx - 28
                ? { right: '-1px', left: 'auto' as const }
                : { left: '-1px' };

            return (
              <div
                key={`sidecar-${col.id}`}
                data-preview-sidecar="true"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  bringSidecarToFront(col.id);
                }}
                onMouseDown={(e) => e.stopPropagation()}
                style={{
                  left: `${layout.leftPx}px`,
                  top: `${stripTopPx}px`,
                  width: `${layout.widthPx}px`,
                  height: `${effectiveStripHeightPx}px`,
                  zIndex: sidecarZ,
                  overflow: 'visible',
                  padding: 0,
                }}
                className={`pointer-events-auto absolute rounded-b-md bg-white/95 backdrop-blur-[2px] border shadow-lg p-0 m-0 transition-shadow ${
                  isActiveCol
                    ? 'border-blue-500 ring-1 ring-blue-400/40 shadow-xl'
                    : 'border-slate-300 hover:border-blue-400'
                }`}
              >
                {/* Left Horizontal-Only Resize Handle (~6px hit strip) */}
                <div
                  data-sidecar-resize-handle="left"
                  title="Drag to resize Preview sidecar horizontally"
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    e.preventDefault();
                    e.stopPropagation();
                    bringSidecarToFront(col.id);
                    setResizingSidecar({
                      colId: col.id,
                      edge: 'left',
                      startClientX: e.clientX,
                      startLeftPx: layout.leftPx,
                      startWidthPx: layout.widthPx,
                      anchorRightPx: layout.leftPx + layout.widthPx,
                    });
                  }}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  style={{ left: '-3px', width: '6px', zIndex: 30 }}
                  className="pointer-events-auto absolute inset-y-0 cursor-ew-resize group flex items-center justify-center"
                >
                  <span className="w-[2px] h-full rounded-full bg-transparent group-hover:bg-blue-500/75 transition-colors" />
                </div>

                {/* Right Horizontal-Only Resize Handle (~6px hit strip) */}
                <div
                  data-sidecar-resize-handle="right"
                  title="Drag to resize Preview sidecar horizontally"
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    e.preventDefault();
                    e.stopPropagation();
                    bringSidecarToFront(col.id);
                    setResizingSidecar({
                      colId: col.id,
                      edge: 'right',
                      startClientX: e.clientX,
                      startLeftPx: layout.leftPx,
                      startWidthPx: layout.widthPx,
                      anchorRightPx: layout.leftPx + layout.widthPx,
                    });
                  }}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  style={{ right: '-3px', width: '6px', zIndex: 30 }}
                  className="pointer-events-auto absolute inset-y-0 cursor-ew-resize group flex items-center justify-center"
                >
                  <span className="w-[2px] h-full rounded-full bg-transparent group-hover:bg-blue-500/75 transition-colors" />
                </div>

                {/* Per-Column Compact Stats Strip (stacked above drag header so Y-locked row inputs never shift) */}
                <div
                  style={{
                    top: '-38px',
                    ...headerAnchorStyle,
                    minWidth: 'calc(100% + 2px)',
                  }}
                  title={
                    colStats.numericCount > 0
                      ? `Column #${colNum}: ${colStats.rowCount} ${
                          colStats.rowCount === 1 ? 'row' : 'rows'
                        } · ${colStats.numericCount} numeric · Sum ${colStats.formattedSum}`
                      : `Column #${colNum}: ${colStats.rowCount} ${
                          colStats.rowCount === 1 ? 'row' : 'rows'
                        }`
                  }
                  className={`absolute h-[18px] px-1.5 rounded-t border border-b-0 flex items-center gap-1 text-[10px] font-medium tabular-nums whitespace-nowrap select-none shadow-sm ${
                    isActiveCol
                      ? 'bg-blue-50/95 border-blue-500 text-blue-700'
                      : 'bg-white/95 border-slate-300 text-slate-600'
                  }`}
                >
                  <span>
                    {colStats.rowCount} {colStats.rowCount === 1 ? 'row' : 'rows'}
                  </span>
                  {colStats.numericCount > 0 && (
                    <>
                      <span className={isActiveCol ? 'text-blue-400' : 'text-slate-400'}>·</span>
                      <span className="font-semibold">Σ {colStats.formattedSum}</span>
                    </>
                  )}
                </div>

                {/* Compact Horizontal-Only Drag Header Bar (Width-driven: inline buttons when sw >= 128px, compact caret when < 128px) */}
                {(() => {
                  const showInlineHeaderButtons = layout.widthPx >= MIN_SIDECAR_ACTIVE_PX;
                  const headerActionBtnClass = isActiveCol
                    ? 'flex items-center justify-center w-[15px] h-[15px] rounded hover:bg-white/20 transition-colors cursor-pointer'
                    : 'flex items-center justify-center w-[15px] h-[15px] rounded text-slate-600 hover:bg-slate-300/70 hover:text-slate-900 transition-colors cursor-pointer';
                  const headerRemoveBtnClass = isActiveCol
                    ? 'flex items-center justify-center w-[15px] h-[15px] rounded hover:bg-red-500/90 transition-colors cursor-pointer'
                    : 'flex items-center justify-center w-[15px] h-[15px] rounded text-slate-500 hover:bg-red-500 hover:text-white transition-colors cursor-pointer';

                  return (
                    <div
                      onPointerDown={(e) => {
                        if (e.button !== 0) return;
                        if ((e.target as HTMLElement).closest('button')) return;
                        e.preventDefault();
                        e.stopPropagation();
                        bringSidecarToFront(col.id);
                        const otherCentersAtStart = sidecarLayouts
                          .filter((item) => item.col.id !== col.id && !collapsedByCol[item.col.id])
                          .map((item) => ({
                            colId: item.col.id,
                            centerX: item.layout.leftPx + item.layout.widthPx / 2,
                          }));
                        setDraggingSidecar({
                          colId: col.id,
                          startClientX: e.clientX,
                          startLeftPx: layout.leftPx,
                          sidecarWidthPx: layout.widthPx,
                          startCenterX: layout.leftPx + layout.widthPx / 2,
                          otherCentersAtStart,
                        });
                      }}
                      onMouseDown={(e) => e.stopPropagation()}
                      title="Drag horizontally to reposition Preview sidecar (rows stay Y-locked to PDF)"
                      style={{
                        top: '-20px',
                        ...headerAnchorStyle,
                        minWidth: 'calc(100% + 2px)',
                      }}
                      className={`absolute h-[20px] px-1 flex items-center justify-between gap-0.5 text-[10px] font-semibold whitespace-nowrap select-none shadow-sm transition-colors ${
                        isDraggingThis ? 'cursor-grabbing' : 'cursor-grab'
                      } ${
                        isActiveCol
                          ? 'bg-blue-600 text-white border border-blue-600'
                          : 'bg-slate-100 text-slate-700 border border-slate-300 hover:bg-slate-200/80'
                      }`}
                    >
                      <span className="inline-flex items-center gap-0.5 pointer-events-none">
                        <GripHorizontal className="w-2.5 h-2.5 opacity-75 shrink-0" />
                        <span>#{colNum}</span>
                      </span>

                      {showInlineHeaderButtons ? (
                        <span className="inline-flex items-center gap-0.5 shrink-0">
                          <button
                            type="button"
                            title={`Flip Preview sidecar to ${layout.effectiveSide === 'right' ? 'left' : 'right'} side`}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleFlipSide(col.id, layout.effectiveSide);
                            }}
                            className={headerActionBtnClass}
                          >
                            <ArrowLeftRight className="w-2.5 h-2.5" />
                          </button>
                          <button
                            type="button"
                            title={`Copy Column #${colNum} only`}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleCopy('plain', col.id, colNum);
                            }}
                            className={headerActionBtnClass}
                          >
                            <Copy className="w-2.5 h-2.5" />
                          </button>
                          <button
                            type="button"
                            title={`Collapse Column #${colNum} Preview sidecar to badge`}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggleCollapseCol(col.id, true);
                            }}
                            className={headerActionBtnClass}
                          >
                            <Minus className="w-2.5 h-2.5" />
                          </button>
                          <button
                            type="button"
                            title={isMulti ? `Remove Column #${colNum}` : 'Clear selection'}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (isMulti) {
                                handleRemoveColumn(col.id);
                              } else {
                                handleClearDone();
                              }
                            }}
                            className={headerRemoveBtnClass}
                          >
                            <X className="w-2.5 h-2.5" />
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          title={`Expand Column #${colNum} controls`}
                          onClick={(e) => {
                            e.stopPropagation();
                            bringSidecarToFront(col.id);
                          }}
                          className={`flex items-center justify-center w-[15px] h-[15px] rounded transition-colors cursor-pointer shrink-0 ${
                            isActiveCol
                              ? 'text-white hover:bg-white/20'
                              : 'text-blue-600 hover:bg-blue-100/80'
                          }`}
                        >
                          <ChevronDown className="w-3 h-3 stroke-[2.25]" />
                        </button>
                      )}
                    </div>
                  );
                })()}

                {/* Y-Locked Row Inputs (Zero inner/outer padding) */}
                <div className="relative w-full h-full p-0 m-0">
                  {bands.map((_band, bandIdx) =>
                    renderCellSlot(col.id, bandIdx, bandTopOffsets[bandIdx])
                  )}
                </div>
              </div>
            );
          })}

        {/* 3. Master Floating Selection Action Bar */}
        {(() => {
          const enabledCleanRuleCount = CLEAN_RULE_ITEMS.reduce(
            (acc, item) => acc + (copyOptions.cleanRules[item.key] ? 1 : 0),
            0
          );
          const isCleanActive = copyOptions.cleanEnabled && enabledCleanRuleCount > 0;
          const activeLineHandlingLabel =
            copyOptions.lineHandling === 'wrap'
              ? 'Wrap'
              : copyOptions.lineHandling === 'blanks'
              ? 'Blanks'
              : 'No Blanks';
          const activeColumnOrderLabel =
            copyOptions.columnOrderMode === 'drawn'
              ? 'Drawn Order'
              : copyOptions.columnOrderMode === 'preview'
              ? 'Preview Order'
              : 'Left to Right';
          const hasNonDefaultCopyCue =
            effectiveCopyFormat === 'rich' ||
            (showLineHandlingSection && copyOptions.lineHandling !== 'no-blanks') ||
            (showColumnOrderSection && copyOptions.columnOrderMode !== 'left-to-right') ||
            copyOptions.wholeWords ||
            isCleanActive;
          const copySummaryParts = [
            effectiveCopyFormat === 'rich' ? 'Rich Text' : 'Plain Text',
            ...(showLineHandlingSection ? [activeLineHandlingLabel] : []),
            ...(showColumnOrderSection ? [activeColumnOrderLabel] : []),
            ...(copyOptions.wholeWords ? ['Whole Words'] : []),
            isCleanActive
              ? enabledCleanRuleCount === CLEAN_RULE_ITEMS.length
                ? 'Clean ON'
                : `Clean (${enabledCleanRuleCount}/${CLEAN_RULE_ITEMS.length})`
              : 'Clean OFF',
          ];
          const copyButtonTooltip = `Copy (${copySummaryParts.join(' · ')}) — Ctrl+C`;

          return (
            <div
              ref={pillRef}
              onPointerDown={(e) => e.stopPropagation()}
              onMouseDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              style={{
                left: `${pillLeftPx}px`,
                top: `${pillTopPx}px`,
                transform: flipPillBelow ? undefined : 'translateY(-100%)',
                zIndex: pillZ,
              }}
              className="pointer-events-auto absolute inline-flex flex-nowrap items-center gap-1 px-1.5 py-0.5 rounded-lg bg-white/98 text-slate-700 border border-slate-300 shadow-lg text-[11px] whitespace-nowrap select-none"
            >
              {/* Split Copy / Copied ✓ Button (Far Left, Primary Focal Point) + Grouped Options Popover */}
              <div ref={copyMenuWrapRef} className="relative inline-flex items-stretch shrink-0">
                <button
                  type="button"
                  title={copyButtonTooltip}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => void handleCopy(effectiveCopyFormat)}
                  className={`inline-flex items-center gap-1 pl-2 pr-1.5 py-0.5 rounded-l font-semibold transition-colors whitespace-nowrap ${
                    copyState === 'copied'
                      ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                      : 'bg-blue-600 hover:bg-blue-700 text-white'
                  }`}
                >
                  <Copy className="w-3 h-3 shrink-0" />
                  <span>{copyState === 'copied' ? 'Copied ✓' : 'Copy'}</span>
                </button>
                <button
                  type="button"
                  aria-label="Copy options"
                  aria-expanded={copyMenuOpen}
                  title={`Copy options: ${copySummaryParts.join(' · ')}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    e.stopPropagation();
                    setCopyMenuOpen((v) => !v);
                  }}
                  className={`relative inline-flex items-center justify-center px-1.5 py-0.5 rounded-r border-l font-semibold transition-colors ${
                    copyState === 'copied'
                      ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-500/80'
                      : 'bg-blue-600 hover:bg-blue-700 text-white border-blue-500/80'
                  }`}
                >
                  <ChevronDown className="w-3 h-3 shrink-0" />
                  {hasNonDefaultCopyCue && (
                    <span
                      aria-hidden="true"
                      className="absolute top-[2px] right-[2px] w-[4.5px] h-[4.5px] rounded-full bg-white/90 ring-1 ring-black/15"
                    />
                  )}
                </button>

                {copyMenuOpen && (
                  <div
                    role="menu"
                    onPointerDown={(e) => e.stopPropagation()}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                    }}
                    style={{ zIndex: pillZ + 20 }}
                    className={`absolute left-0 ${
                      copyMenuFlipUp ? 'bottom-full mb-1' : 'top-full mt-1'
                    } w-[288px] max-h-[72vh] overflow-y-auto rounded-md bg-white border border-slate-200 shadow-xl py-1.5 text-[11px] text-slate-700 select-none whitespace-normal`}
                  >
                    {/* Section 1: Format */}
                    <div className="px-2.5 pt-0.5 pb-1 text-[9.5px] font-semibold uppercase tracking-wider text-slate-400">
                      Format
                    </div>
                    <button
                      type="button"
                      role="menuitemradio"
                      aria-checked={effectiveCopyFormat === 'plain'}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => handleSelectCopyFormatOption('plain')}
                      className={`w-full px-2.5 py-1 flex items-center justify-between gap-2 text-left transition-colors ${
                        effectiveCopyFormat === 'plain'
                          ? 'bg-slate-100 text-slate-900 font-semibold'
                          : 'hover:bg-slate-50 text-slate-700 font-medium'
                      }`}
                    >
                      <span className="inline-flex items-center gap-2">
                        <span
                          className={`w-3 h-3 rounded-full border flex items-center justify-center shrink-0 ${
                            effectiveCopyFormat === 'plain'
                              ? 'border-blue-600'
                              : 'border-slate-300'
                          }`}
                        >
                          {effectiveCopyFormat === 'plain' && (
                            <span className="w-1.5 h-1.5 rounded-full bg-blue-600" />
                          )}
                        </span>
                        <span>Plain Text</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      role="menuitemradio"
                      aria-checked={effectiveCopyFormat === 'rich'}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => handleSelectCopyFormatOption('rich')}
                      className={`w-full px-2.5 py-1 flex items-center justify-between gap-2 text-left transition-colors ${
                        effectiveCopyFormat === 'rich'
                          ? 'bg-slate-100 text-slate-900 font-semibold'
                          : 'hover:bg-slate-50 text-slate-700 font-medium'
                      }`}
                    >
                      <span className="inline-flex items-center gap-2">
                        <span
                          className={`w-3 h-3 rounded-full border flex items-center justify-center shrink-0 ${
                            effectiveCopyFormat === 'rich'
                              ? 'border-blue-600'
                              : 'border-slate-300'
                          }`}
                        >
                          {effectiveCopyFormat === 'rich' && (
                            <span className="w-1.5 h-1.5 rounded-full bg-blue-600" />
                          )}
                        </span>
                        <span>Rich Text</span>
                      </span>
                    </button>

                    {/* Section 2a: Line Handling (Single-Column Area Select ONLY) */}
                    {showLineHandlingSection && (
                      <>
                        <div className="my-1.5 border-t border-slate-100" />
                        <div className="px-2.5 pt-0.5 pb-1 text-[9.5px] font-semibold uppercase tracking-wider text-slate-400">
                          Line Handling
                        </div>
                        {LINE_HANDLING_ITEMS.map((item) => {
                          const selected = copyOptions.lineHandling === item.value;
                          return (
                            <button
                              key={item.value}
                              type="button"
                              role="menuitemradio"
                              aria-checked={selected}
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => handleSelectLineHandlingOption(item.value)}
                              className={`w-full px-2.5 py-1 flex items-start gap-2 text-left transition-colors ${
                                selected
                                  ? 'bg-slate-100 text-slate-900'
                                  : 'hover:bg-slate-50 text-slate-700'
                              }`}
                            >
                              <span
                                className={`mt-[2px] w-3 h-3 rounded-full border flex items-center justify-center shrink-0 ${
                                  selected ? 'border-blue-600' : 'border-slate-300'
                                }`}
                              >
                                {selected && (
                                  <span className="w-1.5 h-1.5 rounded-full bg-blue-600" />
                                )}
                              </span>
                              <span className="leading-snug">
                                <span className={selected ? 'font-semibold' : 'font-medium'}>
                                  {item.label}
                                </span>{' '}
                                <span className="text-[10px] font-normal text-slate-400">
                                  {item.explainer}
                                </span>
                              </span>
                            </button>
                          );
                        })}
                      </>
                    )}

                    {/* Section 2b: Column Order (Multi-Column Mode ONLY, >= 2 columns) */}
                    {showColumnOrderSection && (
                      <>
                        <div className="my-1.5 border-t border-slate-100" />
                        <div
                          className={`mx-1 rounded transition-all duration-300 ${
                            highlightColumnOrderSection
                              ? 'ring-2 ring-blue-400 bg-blue-50/70 py-0.5'
                              : ''
                          }`}
                        >
                          <div className="px-1.5 pt-0.5 pb-1 text-[9.5px] font-semibold uppercase tracking-wider text-slate-400">
                            Column Order
                          </div>
                          {COLUMN_ORDER_ITEMS.map((item) => {
                            const selected = copyOptions.columnOrderMode === item.value;
                            return (
                              <button
                                key={item.value}
                                type="button"
                                role="menuitemradio"
                                aria-checked={selected}
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => handleSelectColumnOrderOption(item.value)}
                                className={`w-full px-1.5 py-1 rounded flex items-start gap-2 text-left transition-colors ${
                                  selected
                                    ? 'bg-slate-100 text-slate-900'
                                    : 'hover:bg-slate-50 text-slate-700'
                                }`}
                              >
                                <span
                                  className={`mt-[2px] w-3 h-3 rounded-full border flex items-center justify-center shrink-0 ${
                                    selected ? 'border-blue-600' : 'border-slate-300'
                                  }`}
                                >
                                  {selected && (
                                    <span className="w-1.5 h-1.5 rounded-full bg-blue-600" />
                                  )}
                                </span>
                                <span className="leading-snug">
                                  <span className={selected ? 'font-semibold' : 'font-medium'}>
                                    {item.label}
                                  </span>{' '}
                                  <span className="text-[10px] font-normal text-slate-400">
                                    {item.explainer}
                                  </span>
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </>
                    )}

                    {/* Section 3: Whole Words (Directly above Clean) */}
                    <div className="my-1.5 border-t border-slate-100" />
                    <button
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={copyOptions.wholeWords}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={handleToggleWholeWords}
                      className="w-full px-2.5 py-1 flex items-start gap-2 text-left hover:bg-slate-50 transition-colors"
                    >
                      <span
                        className={`mt-[2px] w-3.5 h-3.5 rounded-[3px] border flex items-center justify-center shrink-0 transition-colors ${
                          copyOptions.wholeWords
                            ? 'bg-blue-600 border-blue-600 text-white'
                            : 'bg-white border-slate-300'
                        }`}
                      >
                        {copyOptions.wholeWords && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                      </span>
                      <span className="leading-snug">
                        <span className="font-semibold text-slate-800">Whole Words</span>{' '}
                        <span className="text-[10px] font-normal text-slate-400">
                          (Selecting any part of a word copies the whole word)
                        </span>
                      </span>
                    </button>

                    {/* Section 4: Clean (Master toggle + 6 granular rules) */}
                    <div className="my-1.5 border-t border-slate-100" />
                    <button
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={copyOptions.cleanEnabled}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={handleToggleCleanMaster}
                      className="w-full px-2.5 py-1 flex items-center justify-between gap-2 text-left hover:bg-slate-50 transition-colors"
                    >
                      <span className="inline-flex items-center gap-2 font-semibold text-slate-800">
                        <span
                          className={`w-3.5 h-3.5 rounded-[3px] border flex items-center justify-center shrink-0 transition-colors ${
                            copyOptions.cleanEnabled
                              ? 'bg-blue-600 border-blue-600 text-white'
                              : 'bg-white border-slate-300'
                          }`}
                        >
                          {copyOptions.cleanEnabled && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                        </span>
                        <span>Clean</span>
                      </span>
                      <span className="text-[10px] text-slate-400 font-medium">
                        {copyOptions.cleanEnabled
                          ? `${enabledCleanRuleCount}/${CLEAN_RULE_ITEMS.length}`
                          : 'Off'}
                      </span>
                    </button>

                    <div
                      className={`pl-3 pr-1 pt-0.5 space-y-0.5 transition-opacity ${
                        copyOptions.cleanEnabled ? 'opacity-100' : 'opacity-55'
                      }`}
                    >
                      {CLEAN_RULE_ITEMS.map((rule) => {
                        const checked = copyOptions.cleanRules[rule.key];
                        return (
                          <button
                            key={rule.key}
                            type="button"
                            role="menuitemcheckbox"
                            aria-checked={checked}
                            title={rule.hint}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => handleToggleCleanRule(rule.key)}
                            className="w-full px-2 py-1 rounded flex items-center gap-2 text-left hover:bg-slate-50 text-slate-700 transition-colors"
                          >
                            <span
                              className={`w-3 h-3 rounded-[3px] border flex items-center justify-center shrink-0 transition-colors ${
                                checked
                                  ? 'bg-blue-600 border-blue-600 text-white'
                                  : 'bg-white border-slate-300'
                              }`}
                            >
                              {checked && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                            </span>
                            <span className="truncate text-[10.5px] leading-tight">
                              {rule.label}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Temporary Drag-Past Nudge Pill (shown ~4s when sidecar dragged past another while not in Preview Order) */}
              {showSortNudge && showColumnOrderSection && (
                <button
                  type="button"
                  title="Choose how columns are ordered when copying"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowSortNudge(false);
                    if (sortNudgeTimerRef.current !== null) {
                      window.clearTimeout(sortNudgeTimerRef.current);
                      sortNudgeTimerRef.current = null;
                    }
                    setCopyMenuOpen(true);
                    setHighlightColumnOrderSection(true);
                    if (highlightOrderTimerRef.current !== null) {
                      window.clearTimeout(highlightOrderTimerRef.current);
                    }
                    highlightOrderTimerRef.current = window.setTimeout(() => {
                      setHighlightColumnOrderSection(false);
                      highlightOrderTimerRef.current = null;
                    }, 1500);
                  }}
                  className="inline-flex items-center px-1.5 py-0.5 rounded-full bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 text-[10.5px] font-medium transition-colors whitespace-nowrap shrink-0"
                >
                  Sort options →
                </button>
              )}

              <span className="h-3.5 w-px bg-slate-200 mx-0.5 shrink-0" />

              {/* Add Column Button (enters/stays in multi-column mode; temporarily hides Preview while drawing) */}
              <button
                type="button"
                title={
                  isMulti
                    ? selection.compareOpen
                      ? 'Temporarily hide Preview and draw another column'
                      : 'Drag on the page to add another column or auto-split a table'
                    : 'Add another column or auto-split a table into multiple columns'
                }
                onMouseDown={(e) => e.preventDefault()}
                onClick={handleAddColumn}
                className={getNeutralToggleClass(isMulti)}
              >
                {renderToggleIndicator(isMulti)}
                <span>Add Column</span>
              </button>

              {/* Preview Toggle (consistent neutral on/off style) */}
              <button
                type="button"
                title={
                  selection.compareOpen
                    ? 'Hide Y-anchored Preview sidecar'
                    : 'Show Y-anchored Preview sidecar to inspect & edit rows 1-to-1'
                }
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  restorePreviewAfterNextColumnRef.current = false;
                  onChangeSelection((prev) =>
                    prev ? { ...prev, compareOpen: !prev.compareOpen } : prev
                  );
                }}
                className={getNeutralToggleClass(selection.compareOpen)}
              >
                {renderToggleIndicator(selection.compareOpen)}
                <span>Preview</span>
              </button>

              {/* Merge (Multi-Column Mode when applicable) */}
              {canMergeLastSplit && (
                <button
                  type="button"
                  title="Merge last auto-split drag back into a single column"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={onMergeLastSplit}
                  className={getNeutralToggleClass(false)}
                >
                  <Layers className="w-3 h-3 shrink-0 opacity-80" />
                  <span>Merge</span>
                </button>
              )}

              {/* High-Accuracy Cropped Area/Column OCR */}
              {onRunColumnOcr && (
                <button
                  type="button"
                  disabled={isRunningOcr}
                  title={
                    isRunningOcr
                      ? 'Running high-accuracy OCR on selected area...'
                      : 'Run high-accuracy OCR on the selected area box(es) (great for scans or garbled PDF text)'
                  }
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => void onRunColumnOcr()}
                  className={`${getNeutralToggleClass(isRunningOcr)} disabled:opacity-60 disabled:cursor-wait`}
                >
                  {isRunningOcr ? (
                    <Loader2 className="w-3 h-3 shrink-0 animate-spin text-blue-600" />
                  ) : (
                    <ScanText className="w-3 h-3 shrink-0 opacity-80" />
                  )}
                  <span>{isRunningOcr ? 'OCR…' : 'OCR'}</span>
                </button>
              )}

              {/* Compact Live Count · Sum Badge (shown in Single-Column mode while Preview is closed) */}
              {showPillStatsBadge && (
                <span
                  title={`${grid.rowCount} rows · ${grid.numericCount} numeric values · Sum: ${grid.formattedSum}`}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-700 font-medium tabular-nums whitespace-nowrap"
                >
                  <span>{grid.rowCount}</span>
                  <span className="text-slate-400">·</span>
                  <span>Σ {grid.formattedSum}</span>
                </span>
              )}

              {/* Clear (×) */}
              <button
                type="button"
                aria-label="Clear area selection"
                title="Clear selection & exit Area Select mode (Esc)"
                onMouseDown={(e) => e.preventDefault()}
                onClick={handleClearDone}
                className="inline-flex items-center justify-center w-5 h-5 rounded text-slate-500 hover:bg-red-50 hover:text-red-600 transition-colors shrink-0"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          );
        })()}
      </div>
    );
  }
);

interface FormTextFieldInputProps {
  fieldId?: string;
  value: string;
  placeholder: string;
  samplePreviewText?: string;
  samplePreviewOpacity?: number;
  tooltip?: string;
  readOnly: boolean;
  tabIndex?: number;
  maxLength?: number;
  isPassword: boolean;
  multiline: boolean;
  comb: boolean;
  scrollLongText: boolean;
  scale: number;
  fontFamily: string;
  fontSizePx: number;
  fontWeight: 'normal' | 'bold';
  fontStyle: 'normal' | 'italic';
  textColor: string;
  textAlign: 'left' | 'center' | 'right';
  stopPointerDown: boolean;
  selectAllOnInitialFocus?: boolean;
  onFocus?: (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => void;
  onBlur: (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => void;
  onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => void;
  onChange: (rawValue: string) => void;
}

const FormTextFieldInput = React.memo<FormTextFieldInputProps>(
  ({
    fieldId,
    value,
    placeholder,
    samplePreviewText,
    samplePreviewOpacity = 0.35,
    tooltip,
    readOnly,
    tabIndex,
    maxLength,
    isPassword,
    multiline,
    comb,
    scrollLongText,
    scale,
    fontFamily,
    fontSizePx,
    fontWeight,
    fontStyle,
    textColor,
    textAlign,
    stopPointerDown,
    selectAllOnInitialFocus = false,
    onFocus,
    onBlur,
    onKeyDown,
    onChange,
  }) => {
    const wasAlreadyFocusedOnPointerDownRef = useRef(false);

    const handleInputPointerDown = (
      e: React.PointerEvent<HTMLInputElement | HTMLTextAreaElement>
    ) => {
      if (stopPointerDown) e.stopPropagation();
      wasAlreadyFocusedOnPointerDownRef.current = document.activeElement === e.currentTarget;
    };

    const handleInputFocus = (
      e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>
    ) => {
      onFocus?.(e);
      if (selectAllOnInitialFocus && !readOnly && !wasAlreadyFocusedOnPointerDownRef.current) {
        const el = e.currentTarget;
        if (el.value && el.value.length > 0) {
          requestAnimationFrame(() => {
            if (document.activeElement === el && el.value.length > 0) {
              el.select();
            }
          });
        }
      }
    };

    const handleInputBlur = (
      e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>
    ) => {
      wasAlreadyFocusedOnPointerDownRef.current = false;
      onBlur(e);
    };
    const hasRealValue = value.length > 0;
    const rawPreviewText = !hasRealValue && samplePreviewText ? samplePreviewText : '';
    const effectiveRawText = hasRealValue ? value : rawPreviewText;
    const displayText = isPassword
      ? '*'.repeat(effectiveRawText.length)
      : effectiveRawText;
    const isShowingPreview = !hasRealValue && rawPreviewText.length > 0;
    const isCombMode = comb && (maxLength ?? 0) > 0 && !multiline;
    const padX = Math.max(0.5, 2 * scale);
    const padY = Math.max(0.5, 1.5 * scale);
    const effectiveAlignItems = multiline ? 'flex-start' : 'center';

    if (isCombMode && maxLength && maxLength > 0) {
      const cells = Array.from({ length: maxLength }, (_, idx) => displayText[idx] || '');
      return (
        <div
          className="relative w-full h-full overflow-clip"
          style={{
            display: 'flex',
            alignItems: 'center',
            lineHeight: 0,
            boxSizing: 'border-box',
          }}
        >
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 flex overflow-clip"
            style={{
              alignItems: 'center',
              fontFamily,
              fontSize: `${fontSizePx}px`,
              fontWeight,
              fontStyle,
              fontKerning: 'none',
              fontVariantLigatures: 'none',
              textDecoration: 'none',
              lineHeight: 1,
              color: textColor,
              opacity: isShowingPreview ? samplePreviewOpacity : 1,
              userSelect: 'none',
              boxSizing: 'border-box',
            }}
          >
            {cells.map((ch, idx) => (
              <div
                key={idx}
                style={{
                  flex: '1 1 0%',
                  minWidth: 0,
                  height: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  textAlign: 'center',
                  boxSizing: 'border-box',
                }}
              >
                {ch ? (
                  <span
                    style={{
                      color: textColor,
                      textDecoration: 'none',
                      lineHeight: 1,
                    }}
                  >
                    {ch}
                  </span>
                ) : null}
              </div>
            ))}
          </div>
          <input
            type={isPassword ? 'password' : 'text'}
            data-form-free-text="true"
            data-form-field-id={fieldId}
            value={value}
            readOnly={readOnly}
            tabIndex={tabIndex}
            maxLength={maxLength}
            placeholder={placeholder}
            title={tooltip || undefined}
            onPointerDown={handleInputPointerDown}
            onFocus={handleInputFocus}
            onBlur={handleInputBlur}
            onKeyDown={onKeyDown}
            onChange={(e) => {
              onChange(e.target.value);
            }}
            className="relative w-full h-full bg-transparent outline-none"
            style={{
              display: 'block',
              boxSizing: 'border-box',
              border: 0,
              margin: 0,
              outline: 'none',
              outlineOffset: 0,
              appearance: 'none',
              paddingTop: 0,
              paddingBottom: 0,
              paddingLeft: `${padX}px`,
              paddingRight: `${padX}px`,
              fontFamily,
              fontSize: `${fontSizePx}px`,
              fontWeight,
              fontStyle,
              fontKerning: 'none',
              fontVariantLigatures: 'none',
              lineHeight: 1,
              color: 'transparent',
              caretColor: textColor,
              textAlign: 'left',
              cursor: 'inherit',
            }}
          />
        </div>
      );
    }

    if (multiline) {
      return (
        <div
          className="relative w-full h-full overflow-clip"
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            lineHeight: 0,
            boxSizing: 'border-box',
          }}
        >
          {isShowingPreview && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 overflow-clip"
              style={{
                display: 'block',
                boxSizing: 'border-box',
                border: 0,
                margin: 0,
                paddingTop: `${padY}px`,
                paddingBottom: `${padY}px`,
                paddingLeft: `${padX}px`,
                paddingRight: `${padX}px`,
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                fontFamily,
                fontSize: `${fontSizePx}px`,
                fontWeight,
                fontStyle,
                fontKerning: 'none',
                fontVariantLigatures: 'none',
                textDecoration: 'none',
                lineHeight: 1.15,
                color: textColor,
                opacity: samplePreviewOpacity,
                textAlign,
                userSelect: 'none',
              }}
            >
              {displayText}
            </div>
          )}
          <textarea
            data-form-free-text="true"
            data-form-field-id={fieldId}
            value={value}
            readOnly={readOnly}
            tabIndex={tabIndex}
            maxLength={maxLength}
            placeholder={placeholder}
            title={tooltip || undefined}
            onPointerDown={handleInputPointerDown}
            onFocus={handleInputFocus}
            onBlur={handleInputBlur}
            onKeyDown={onKeyDown}
            onChange={(e) => {
              onChange(e.target.value);
            }}
            className="relative w-full h-full bg-transparent outline-none"
            style={{
              display: 'block',
              boxSizing: 'border-box',
              border: 0,
              margin: 0,
              outline: 'none',
              outlineOffset: 0,
              appearance: 'none',
              paddingTop: `${padY}px`,
              paddingBottom: `${padY}px`,
              paddingLeft: `${padX}px`,
              paddingRight: `${padX}px`,
              resize: 'none',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              overflow: scrollLongText === false ? 'hidden' : 'auto',
              fontFamily,
              fontSize: `${fontSizePx}px`,
              fontWeight,
              fontStyle,
              fontKerning: 'none',
              fontVariantLigatures: 'none',
              textDecoration: 'none',
              lineHeight: 1.15,
              color: textColor,
              textAlign,
              cursor: 'inherit',
            }}
          />
        </div>
      );
    }

    return (
      <div
        className="relative w-full h-full overflow-clip"
        style={{
          display: 'flex',
          alignItems: effectiveAlignItems,
          lineHeight: 0,
          boxSizing: 'border-box',
        }}
      >
        {isShowingPreview && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 overflow-clip whitespace-pre"
            style={{
              display: 'flex',
              alignItems: effectiveAlignItems,
              boxSizing: 'border-box',
              border: 0,
              margin: 0,
              paddingTop: 0,
              paddingBottom: 0,
              paddingLeft: `${padX}px`,
              paddingRight: `${padX}px`,
              fontFamily,
              fontSize: `${fontSizePx}px`,
              fontWeight,
              fontStyle,
              fontKerning: 'none',
              fontVariantLigatures: 'none',
              textDecoration: 'none',
              lineHeight: 1,
              color: textColor,
              opacity: samplePreviewOpacity,
              textAlign,
              userSelect: 'none',
            }}
          >
            <div className="min-w-full" style={{ display: 'block', lineHeight: 1, textAlign }}>
              {displayText}
            </div>
          </div>
        )}
        <input
          type={isPassword ? 'password' : 'text'}
          data-form-free-text="true"
          data-form-field-id={fieldId}
          value={value}
          readOnly={readOnly}
          tabIndex={tabIndex}
          maxLength={maxLength}
          placeholder={placeholder}
          title={tooltip || undefined}
          onPointerDown={handleInputPointerDown}
          onFocus={handleInputFocus}
          onBlur={handleInputBlur}
          onKeyDown={onKeyDown}
          onChange={(e) => {
            onChange(e.target.value);
          }}
          className="relative w-full bg-transparent outline-none"
          style={{
            display: 'block',
            boxSizing: 'border-box',
            height: '100%',
            border: 0,
            margin: 0,
            outline: 'none',
            outlineOffset: 0,
            appearance: 'none',
            paddingTop: 0,
            paddingBottom: 0,
            paddingLeft: `${padX}px`,
            paddingRight: `${padX}px`,
            fontFamily,
            fontSize: `${fontSizePx}px`,
            fontWeight,
            fontStyle,
            fontKerning: 'none',
            fontVariantLigatures: 'none',
            textDecoration: 'none',
            lineHeight: 1,
            color: textColor,
            textAlign,
            cursor: 'inherit',
          }}
        />
      </div>
    );
  }
);

const PdfPageCanvasInner: React.FC<PdfPageCanvasProps> = ({
  pdfDoc,
  pageNumber,
  initialBaseSize,
  initialWidthPt,
  initialHeightPt,
  scale,
  renderScale,
  inspectScale,
  isInspectPeekActive = false,
  isInspectHoldActive = false,
  isPrimaryPage = true,
  isBlueprintMode = false,
  isFormMode = false,
  isReadOnly: isDocumentReadOnly = false,
  tempFormFieldColor = '#3B82F6',
  formModeOtherMarkupsMode = 'locked',
  onAutoUnlockOtherMarkupsForTool,
  formModeEditTrigger = 'double-click',
  onOpenFormFieldPropertiesModal,
  activeRadioGroupName = 'RadioGroup_1',
  pageTabOrderMode = 'manual',
  tabOrderToolActive = false,
  showTabNumbers = false,
  lastAssignedTabNumber = null,
  onChangeLastAssignedTabNumber,
  onEnsureManualModeAndApplyTabOrder,
  onExecuteFormButtonAction,
  onFillFormTabNavigate,
  focusedFillFormFieldId = null,
  onChangeFocusedFillFormFieldId,
  savedTextEntries = [],
  recentFormValues = [],
  onRecordRecentFormValue,
  onAddTextToSavedText,
  onOpenSavedTextModal,
  onPrimaryRenderComplete,
  activeTool,
  activeStyle,
  toolFormFieldDefaults,
  distanceScale,
  measureSettings,
  activeStamp,
  savedSignatures = [],
  onOpenSignaturesModal,
  pendingTypewriterText,
  onConsumePendingTypewriterText,
  focusTextareaRequest,
  restoreRichTextFocusNonce = null,
  onManualTextEdit,
  onCommitStampSize,
  pendingCursorPaste,
  onPlaceCursorPaste,
  annotations,
  allAnnotationsRef,
  selectedAnnotationIds,
  searchMatches,
  activeSearchMatchId,
  ocrBlocks,
  showOcrOverlay,
  docKey = 'default',
  docRevision = 0,
  showPostOcrHeadsUp = false,
  detectedRasterLines,
  skipAutoLineDetect = false,
  showRasterLineDebugOverlay = false,
  showVectorLineDebugOverlay = false,
  showLineEquivDebugOverlay = false,
  onPageTriage,
  onDetectedRasterLines,
  globalSnapEnabled,
  toolSnapSettings,
  snapProximity,
  snapOffsetSettings,
  showUnsnappedCrosshairs = true,
  ctrlPressed,
  shiftPressed,
  inspectorPickActive,
  activeDebugHighlight,
  onDebugCanvasPick,
  onSelectAnnotations,
  onAddAnnotation,
  onRevertToolStyleToActivePreset,
  onUpdateAnnotation,
  onBatchUpdateAnnotations,
  onNudgeAnnotation,
  onDeleteAnnotation,
  onPageDimensions,
  onAnnotationContextMenu,
  hasClipboardContent = false,
  canGoBack = false,
  onPageContextMenu,
  onSnapshotCaptured,
  onTextCopied,
  onRichTextSelectionChange,
  onRichTextShortcut,
  onSanitizationNotice,
  onRenderError,
  onBeginAnnotationEdit,
  columnSelectMode = 'none',
  altPressed = false,
  columnSelection = null,
  onChangeColumnSelection,
  onSelectColumnMode,
  onColumnSelectionToast,
  textSelectIncludeTextAnnots = false,
  showNearTextAltHint = true,
  textSelectCopyFormat = 'plain',
  onChangeTextSelectCopyFormat,
  overlapHoverPreview = null,
  onHoveredAnnotChange,
  onHandTextHoverChange,
  onHandInteractionTarget,
  printMarginSettings = DEFAULT_DOCUMENT_PRINT_MARGIN_SETTINGS,
  effectivePrintMarginsIn,
  activePrinterMarginInfo,
  onOpenPrintMarginSettings,
  onNavigatePdfLink,
  onLinkContextMenu,
  flatEditScope = 'flat-only',
  flatEditFilters = DEFAULT_FLAT_EDIT_FILTERS,
  flatEditSelectedItemIds = EMPTY_FLAT_EDIT_IDS,
  flatEditHasBlockingModal = false,
  onSelectFlatEditItems,
  onCommitFlatEditMutation,
  onFlatEditInspectionLoaded,
  onShowFlatEditModal,
  onFlatEditMissingGlyphsError,
  onExitFlatEditToHand,
  onFlatEditInlineEditingChange,
  onFlatEditInlineAlignChange,
  flatEditParagraphSession,
  onUpdateFlatEditParagraphText,
  onCommitFlatEditParagraph,
  flatEditAutoGrowRight = false,
  flatEditAutoGrowDown = true,
  onSpotlightFlatEditAutoGrowHeight,
  flatEditJoinedParagraphs,
  onOpenPersistedFlatParagraph,
  onPersistFlatJoinedParagraph,
  flatEditCustomFontVersion = 0,
  onFlatEditContextMenu,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const tileCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const reportedRenderErrorDocRef = useRef<PDFDocumentProxy | null>(null);
  const onRenderErrorRef = useRef(onRenderError);
  const onSanitizationNoticeRef = useRef(onSanitizationNotice);
  const onPageTriageRef = useRef(onPageTriage);
  const onDetectedRasterLinesRef = useRef(onDetectedRasterLines);
  const onNavigatePdfLinkRef = useRef(onNavigatePdfLink);
  const hasCachedRasterLinesRef = useRef<boolean>(detectedRasterLines !== undefined);
  const skipAutoLineDetectRef = useRef<boolean>(skipAutoLineDetect);
  onRenderErrorRef.current = onRenderError;
  onSanitizationNoticeRef.current = onSanitizationNotice;
  onPageTriageRef.current = onPageTriage;
  onDetectedRasterLinesRef.current = onDetectedRasterLines;
  onNavigatePdfLinkRef.current = onNavigatePdfLink;
  hasCachedRasterLinesRef.current = detectedRasterLines !== undefined;
  skipAutoLineDetectRef.current = skipAutoLineDetect;

  const activeToolRef = useRef<ToolId>(activeTool);
  const globalSnapEnabledRef = useRef<boolean>(globalSnapEnabled);
  const columnSelectionRef = useRef<ColumnSelectionState | null>(columnSelection);
  activeToolRef.current = activeTool;
  globalSnapEnabledRef.current = globalSnapEnabled;
  columnSelectionRef.current = columnSelection;

  const pageTriageRef = useRef<PageTriageInfo | null>(null);
  const checkedBlankWhiteDocRef = useRef<PDFDocumentProxy | null>(null);
  const hasPaintedPageKeyRef = useRef<string | null>(null);
  const hasPaintedDocRef = useRef<PDFDocumentProxy | null>(null);
  const lastBaseRenderedScaleRef = useRef<number>(0);
  const isPrimaryPageRef = useRef<boolean>(isPrimaryPage);
  isPrimaryPageRef.current = isPrimaryPage;
  const onPrimaryRenderCompleteRef = useRef(onPrimaryRenderComplete);
  onPrimaryRenderCompleteRef.current = onPrimaryRenderComplete;
  const effectiveRenderScale = renderScale ?? scale;
  const scaleRef = useRef<number>(scale);
  scaleRef.current = scale;
  const effectiveRenderScaleRef = useRef<number>(effectiveRenderScale);
  effectiveRenderScaleRef.current = effectiveRenderScale;
  const inspectScalePropRef = useRef<number | undefined>(inspectScale);
  inspectScalePropRef.current = inspectScale;
  const effectiveInspectPeekActive = Boolean(isInspectPeekActive || isInspectHoldActive);
  const isInspectHoldActiveRef = useRef<boolean>(effectiveInspectPeekActive);
  isInspectHoldActiveRef.current = effectiveInspectPeekActive;

  const [baseSize, setBaseSize] = useState<{ width: number; height: number }>(() => {
    if (
      typeof initialWidthPt === 'number' &&
      initialWidthPt > 0 &&
      typeof initialHeightPt === 'number' &&
      initialHeightPt > 0
    ) {
      return { width: initialWidthPt, height: initialHeightPt };
    }
    return initialBaseSize || { width: 612, height: 792 };
  });
  const baseSizeRef = useRef(baseSize);
  baseSizeRef.current = baseSize;
  registerKnownPageSizePt(pageNumber, baseSize.width, baseSize.height);
  const lastInitialDimsRef = useRef<{
    width?: number;
    height?: number;
    docRevision?: number;
  }>({
    width: initialWidthPt,
    height: initialHeightPt,
    docRevision,
  });
  if (
    typeof initialWidthPt === 'number' &&
    initialWidthPt > 0 &&
    typeof initialHeightPt === 'number' &&
    initialHeightPt > 0 &&
    (lastInitialDimsRef.current.width !== initialWidthPt ||
      lastInitialDimsRef.current.height !== initialHeightPt ||
      lastInitialDimsRef.current.docRevision !== docRevision)
  ) {
    lastInitialDimsRef.current = {
      width: initialWidthPt,
      height: initialHeightPt,
      docRevision,
    };
    baseSizeRef.current = { width: initialWidthPt, height: initialHeightPt };
  }

  // Keep DOM wrapper dimensions synchronized immediately when parent updates pageDimensions
  // (e.g. after Deskew, Rotate, or Structural Undo/Redo changes a page's aspect ratio).
  useLayoutEffect(() => {
    if (
      typeof initialWidthPt === 'number' &&
      initialWidthPt > 0 &&
      typeof initialHeightPt === 'number' &&
      initialHeightPt > 0
    ) {
      baseSizeRef.current = { width: initialWidthPt, height: initialHeightPt };
      setBaseSize((prev) =>
        Math.abs(prev.width - initialWidthPt) > 0.25 ||
        Math.abs(prev.height - initialHeightPt) > 0.25
          ? { width: initialWidthPt, height: initialHeightPt }
          : prev
      );
    }
  }, [initialWidthPt, initialHeightPt, docRevision]);
  const tileRectPctRef = useRef<{
    leftPct: number;
    topPct: number;
    widthPct: number;
    heightPct: number;
  } | null>(null);
  const renderedTileMetaRef = useRef<{
    pageKey: string;
    renderScale: number;
    xPt: number;
    yPt: number;
    rightPt: number;
    bottomPt: number;
  } | null>(null);
  const triggerTileRenderRef = useRef<(() => void) | null>(null);
  const triggerTilePrefetchRef = useRef<(() => void) | null>(null);
  const tryCompositeCachedTilesRef = useRef<(() => 'full' | 'partial' | 'none') | null>(null);
  const cancelActiveTileJobRef = useRef<(() => void) | null>(null);
  const activeTileJobBoundsRef = useRef<{
    pageKey: string;
    renderScale: number;
    xPt: number;
    yPt: number;
    rightPt: number;
    bottomPt: number;
  } | null>(null);
  const zoomTileCacheRef = useRef<Map<string, ZoomTileCacheEntry>>(new Map());
  const zoomTileCacheMetaRef = useRef<{
    tabId: string;
    revision: number;
    pageNumber: number;
    scale: number;
  } | null>(null);
  const inspectTileCacheRef = useRef<Map<string, ZoomTileCacheEntry>>(new Map());
  const inspectTileCacheMetaRef = useRef<{
    tabId: string;
    revision: number;
    pageNumber: number;
    scale: number;
  } | null>(null);
  const inspectCacheScopeRef = useRef<string>('');
  const inspectCacheScaleRef = useRef<number>(0);
  const inspectCacheDocRef = useRef<PDFDocumentProxy | null>(null);
  const fallbackMipmapTilesRef = useRef<ZoomTileCacheEntry[]>([]);
  const zoomTileCacheScopeRef = useRef<string>('');
  const zoomTileCachePageKeyRef = useRef<string>('');
  const zoomTileCacheDocRef = useRef<PDFDocumentProxy | null>(null);
  const prefetchedTileScopeRef = useRef<string>('');
  const prefetchedTileKeysRef = useRef<Set<string>>(new Set());
  const lastScrollActivityAtRef = useRef<number>(0);
  const lastScrollPosRef = useRef<{ left: number; top: number } | null>(null);
  const scrollDirRef = useRef<{ dx: number; dy: number }>({ dx: 0, dy: 0 });
  const prefetchSettleTimerRef = useRef<number | null>(null);
  const instanceIdRef = useRef<symbol>(Symbol('pdf-page-canvas'));
  const displayCanvasBucketKeyRef = useRef<string>('');
  const pdfDocRef = useRef<PDFDocumentProxy | null>(pdfDoc);
  pdfDocRef.current = pdfDoc;
  const pageNumberRef = useRef<number>(pageNumber);
  pageNumberRef.current = pageNumber;
  const docKeyRef = useRef<string>(docKey);
  docKeyRef.current = docKey;
  const docRevisionRef = useRef<number>(docRevision);
  docRevisionRef.current = docRevision;
  const [contextRecoveryNonce, setContextRecoveryNonce] = useState<number>(0);
  const [pdfiumFallbackNonce, setPdfiumFallbackNonce] = useState<number>(0);
  const [pdfiumRevRetryNonce, setPdfiumRevRetryNonce] = useState<number>(0);
  const [visibilityRenderNonce, setVisibilityRenderNonce] = useState<number>(0);
  const isMountedRef = useRef<boolean>(true);
  const pdfiumRevRetryRef = useRef<{
    key: string;
    count: number;
    pending: boolean;
    unsub: (() => void) | null;
  }>({ key: '', count: 0, pending: false, unsub: null });
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (pdfiumRevRetryRef.current.unsub) {
        pdfiumRevRetryRef.current.unsub();
        pdfiumRevRetryRef.current.unsub = null;
      }
      pdfiumRevRetryRef.current.pending = false;
    };
  }, []);
  const schedulePdfiumRevisionRetry = useCallback((failedDocKey: string, failedRev: number) => {
    if (!isMountedRef.current || !failedDocKey) return;
    const currentDocKey = docKeyRef.current;
    const currentRev = docRevisionRef.current;
    if (currentDocKey !== failedDocKey) return;
    const latestRegisteredRev = pageRenderCache.getPdfiumDocRevision(currentDocKey, currentRev);
    if (currentRev !== failedRev && currentRev > latestRegisteredRev) {
      return;
    }
    const retryKey = `${currentDocKey}:${currentRev}`;
    const state = pdfiumRevRetryRef.current;
    if (state.key !== retryKey) {
      if (state.unsub) {
        state.unsub();
        state.unsub = null;
      }
      state.key = retryKey;
      state.count = 0;
      state.pending = false;
    }
    const MAX_PDFIUM_REV_RETRIES = 3;
    if (state.pending || state.count >= MAX_PDFIUM_REV_RETRIES) {
      return;
    }
    state.pending = true;

    const fireRetry = () => {
      if (!isMountedRef.current) return;
      if (state.key !== retryKey) return;
      if (state.unsub) {
        state.unsub();
        state.unsub = null;
      }
      state.pending = false;
      if (docKeyRef.current !== currentDocKey || docRevisionRef.current !== currentRev) {
        return;
      }
      state.count += 1;
      setPdfiumRevRetryNonce((n) => n + 1);
    };

    if (pageRenderCache.isPdfiumDocRegistered(currentDocKey, currentRev)) {
      queueMicrotask(fireRetry);
      return;
    }

    state.unsub = pageRenderCache.subscribePdfiumDocReady(currentDocKey, (readyRev) => {
      if (readyRev >= docRevisionRef.current) {
        fireRetry();
      }
    });
  }, []);
  const renderDeferredRef = useRef<boolean>(false);
  const isCanvasRenderInFlightRef = useRef<boolean>(false);
  const isNeighborDelayWaitingRef = useRef<boolean>(false);
  const needsPdfJsFallbackAfterHydrationRef = useRef<boolean>(false);
  const lastNonNullDocRef = useRef<{ pageKey: string; doc: PDFDocumentProxy } | null>(null);
  const nonNullDocChangeCountRef = useRef<number>(0);
  const [textSpans, setTextSpans] = useState<TextSpanItem[]>([]);
  const textSpansRef = useRef<TextSpanItem[]>(textSpans);
  textSpansRef.current = textSpans;
  const [baseSnapTargets, setBaseSnapTargets] = useState<PageSnapTargets>(
    () => getCachedSnapTargets(docKey, docRevision, pageNumber) ?? EMPTY_TARGETS
  );
  const baseSnapTargetsRef = useRef<PageSnapTargets>(baseSnapTargets);
  baseSnapTargetsRef.current = baseSnapTargets;
  const [canvasPaintedNonce, setCanvasPaintedNonce] = useState<number>(0);
  const [editingAnnotId, setEditingAnnotId] = useState<string | null>(null);
  const [hoveredAnnotId, setHoveredAnnotId] = useState<string | null>(null);
  const selectedSet = useMemo(() => new Set(selectedAnnotationIds), [selectedAnnotationIds]);
  const externalHoveredAnnotId =
    overlapHoverPreview &&
    !(overlapHoverPreview.mode === 'toggle' && selectedSet.has(overlapHoverPreview.targetId))
      ? overlapHoverPreview.targetId
      : null;
  const isAnnotPendingDeselect = (annotId: string): boolean => {
    if (!overlapHoverPreview || !selectedSet.has(annotId)) return false;
    return overlapHoverPreview.mode === 'replace'
      ? overlapHoverPreview.targetId !== annotId
      : overlapHoverPreview.targetId === annotId;
  };
  const effectiveHoveredAnnotId = externalHoveredAnnotId ?? hoveredAnnotId;
  const [isTextSelectingInHand, setIsTextSelectingInHand] = useState<boolean>(false);
  const isTextSelectingInHandRef = useRef<boolean>(false);
  isTextSelectingInHandRef.current = isTextSelectingInHand;
  const [isHandTextHoverSettled, setIsHandTextHoverSettled] = useState<boolean>(false);
  const isHandTextHoverSettledRef = useRef<boolean>(false);
  isHandTextHoverSettledRef.current = isHandTextHoverSettled;
  const [hasHandTextSelection, setHasHandTextSelection] = useState<boolean>(false);
  const hasHandTextSelectionRef = useRef<boolean>(false);
  hasHandTextSelectionRef.current = hasHandTextSelection;
  const [hasActiveLayerSelection, setHasActiveLayerSelection] = useState<boolean>(false);
  const hasActiveLayerSelectionRef = useRef<boolean>(false);
  hasActiveLayerSelectionRef.current = hasActiveLayerSelection;
  const handTextHoverTimerRef = useRef<number | null>(null);
  const hoveredTextSpanRef = useRef<HTMLElement | null>(null);
  const [isViewportHandPanning, setIsViewportHandPanning] = useState<boolean>(false);
  const isViewportHandPanningRef = useRef<boolean>(false);
  isViewportHandPanningRef.current = isViewportHandPanning;
  const onHandTextHoverChangeRef = useRef(onHandTextHoverChange);
  onHandTextHoverChangeRef.current = onHandTextHoverChange;

  const hasNonCollapsedSelectionInLayer = useCallback((): boolean => {
    const layerEl = textLayerRef.current;
    if (!layerEl) return false;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return false;
    for (let i = 0; i < sel.rangeCount; i++) {
      const range = sel.getRangeAt(i);
      if (range.collapsed) continue;
      try {
        if (
          layerEl.contains(range.startContainer) ||
          layerEl.contains(range.endContainer) ||
          range.intersectsNode(layerEl)
        ) {
          return true;
        }
      } catch {
        // Ignore detached range nodes
      }
    }
    return false;
  }, []);

  const clearPdfTextLayerSelection = useCallback(() => {
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.rangeCount > 0) {
      const inTextLayer = (node: Node | null): boolean => {
        if (!node) return false;
        const el =
          node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
        return Boolean(el?.closest('.pdf-text-layer'));
      };
      let matches = inTextLayer(sel.anchorNode) || inTextLayer(sel.focusNode);
      if (!matches) {
        for (let i = 0; i < sel.rangeCount; i++) {
          const range = sel.getRangeAt(i);
          if (
            !range.collapsed &&
            (inTextLayer(range.startContainer) || inTextLayer(range.endContainer))
          ) {
            matches = true;
            break;
          }
        }
      }
      if (matches) {
        sel.removeAllRanges();
      }
    }
    if (hasHandTextSelectionRef.current) {
      hasHandTextSelectionRef.current = false;
      setHasHandTextSelection(false);
    }
    if (hasActiveLayerSelectionRef.current) {
      hasActiveLayerSelectionRef.current = false;
      setHasActiveLayerSelection(false);
    }
    textLayerRef.current?.classList.remove('has-selection');
  }, []);

  const syncHandTextSelection = useCallback(() => {
    const hasLayerSel = hasNonCollapsedSelectionInLayer();
    if (hasLayerSel !== hasActiveLayerSelectionRef.current) {
      hasActiveLayerSelectionRef.current = hasLayerSel;
      setHasActiveLayerSelection(hasLayerSel);
    }
    const next =
      activeToolRef.current === 'hand' &&
      !isViewportHandPanningRef.current &&
      hasLayerSel;
    if (next !== hasHandTextSelectionRef.current) {
      hasHandTextSelectionRef.current = next;
      setHasHandTextSelection(next);
    }
    if (textLayerRef.current) {
      textLayerRef.current.classList.toggle('has-selection', next || hasLayerSel);
    }
  }, [hasNonCollapsedSelectionInLayer]);

  const cancelHandTextHover = useCallback(
    (resetSettled = true) => {
      if (handTextHoverTimerRef.current !== null) {
        window.clearTimeout(handTextHoverTimerRef.current);
        handTextHoverTimerRef.current = null;
      }
      hoveredTextSpanRef.current = null;
      if (resetSettled && isHandTextHoverSettledRef.current) {
        syncHandTextSelection();
        isHandTextHoverSettledRef.current = false;
        setIsHandTextHoverSettled(false);
        textLayerRef.current?.removeAttribute('data-hand-text-ready');
        textLayerRef.current?.classList.remove('hand-text-ready', 'selecting');
        onHandTextHoverChangeRef.current?.(pageNumberRef.current, false);
      }
    },
    [syncHandTextSelection]
  );

  useEffect(() => {
    return () => {
      if (handTextHoverTimerRef.current !== null) {
        window.clearTimeout(handTextHoverTimerRef.current);
        handTextHoverTimerRef.current = null;
      }
      hoveredTextSpanRef.current = null;
      hasHandTextSelectionRef.current = false;
      if (isHandTextHoverSettledRef.current || isTextSelectingInHandRef.current) {
        isHandTextHoverSettledRef.current = false;
        isTextSelectingInHandRef.current = false;
        onHandTextHoverChangeRef.current?.(pageNumberRef.current, false);
      }
    };
  }, []);

  const [snapGuides, setSnapGuides] = useState<SnapGuideLine[]>([]);
  const [marginGuideLatchedForInteraction, setMarginGuideLatchedForInteraction] = useState(false);
  const [activeSnapMarginSeams, setActiveSnapMarginSeams] = useState<TextboxPrintMarginBump[]>([]);
  const [autoGrowMarginBumps, setAutoGrowMarginBumps] = useState<TextboxPrintMarginBump[]>([]);
  const [marginHoldVisible, setMarginHoldVisible] = useState(false);
  const [heldMarginSeams, setHeldMarginSeams] = useState<TextboxPrintMarginBump[]>([]);
  const marginHoldTimerRef = useRef<number | null>(null);
  const marginFadeCleanupTimerRef = useRef<number | null>(null);
  const marginPillHoveredRef = useRef<boolean>(false);
  const lastNonEmptyMarginSeamsRef = useRef<TextboxPrintMarginBump[]>([]);
  const wasRevealingMarginRef = useRef<boolean>(false);
  const [cursorPt, setCursorPt] = useState<{ xPt: number; yPt: number } | null>(null);
  const cursorMoveRafRef = useRef<number | null>(null);
  const pendingCursorClientRef = useRef<{ x: number; y: number } | null>(null);

  const cancelMarginHoldTimers = useCallback(() => {
    if (marginHoldTimerRef.current !== null) {
      window.clearTimeout(marginHoldTimerRef.current);
      marginHoldTimerRef.current = null;
    }
    if (marginFadeCleanupTimerRef.current !== null) {
      window.clearTimeout(marginFadeCleanupTimerRef.current);
      marginFadeCleanupTimerRef.current = null;
    }
  }, []);

  const startMarginHoldTimer = useCallback(() => {
    cancelMarginHoldTimers();
    if (lastNonEmptyMarginSeamsRef.current.length > 0) {
      setHeldMarginSeams(lastNonEmptyMarginSeamsRef.current);
    }
    setMarginHoldVisible(true);
    if (marginPillHoveredRef.current) return;
    marginHoldTimerRef.current = window.setTimeout(() => {
      marginHoldTimerRef.current = null;
      if (marginPillHoveredRef.current) return;
      setMarginHoldVisible(false);
      marginFadeCleanupTimerRef.current = window.setTimeout(() => {
        marginFadeCleanupTimerRef.current = null;
        setHeldMarginSeams([]);
        lastNonEmptyMarginSeamsRef.current = [];
      }, 220);
    }, 5000);
  }, [cancelMarginHoldTimers]);

  const resolvedPrintMarginsIn = useMemo<PrintMarginSidesIn>(() => {
    if (effectivePrintMarginsIn) return effectivePrintMarginsIn;
    return resolveEffectivePrintMarginsIn(printMarginSettings, activePrinterMarginInfo);
  }, [effectivePrintMarginsIn, printMarginSettings, activePrinterMarginInfo]);

  const resolvedPrintMarginsPt = useMemo<PrintMarginSidesIn>(
    () => ({
      top: resolvedPrintMarginsIn.top * 72,
      right: resolvedPrintMarginsIn.right * 72,
      bottom: resolvedPrintMarginsIn.bottom * 72,
      left: resolvedPrintMarginsIn.left * 72,
    }),
    [resolvedPrintMarginsIn]
  );

  const snapToPrintMarginsEnabled = snapProximity.snapToPrintMargins !== false;

  const updateMarginSnapInteractionState = useCallback(
    (
      guides: SnapGuideLine[],
      boxPt: { xMinPt: number; yMinPt: number; xMaxPt: number; yMaxPt: number },
      ctrlHeld: boolean
    ) => {
      if (!snapToPrintMarginsEnabled || ctrlHeld) {
        setActiveSnapMarginSeams((prev) => (prev.length > 0 ? [] : prev));
        return;
      }
      const snappedEdges = extractSnappedPrintMarginEdges(guides);
      const prox = detectPrintMarginProximity({
        xMinPt: boxPt.xMinPt,
        yMinPt: boxPt.yMinPt,
        xMaxPt: boxPt.xMaxPt,
        yMaxPt: boxPt.yMaxPt,
        pageWidthPt: baseSize.width,
        pageHeightPt: baseSize.height,
        marginsPt: resolvedPrintMarginsPt,
        scale,
        proximity: snapProximity,
        enabled: true,
      });
      if (snappedEdges.length > 0 || prox.nearPrintMargin) {
        setMarginGuideLatchedForInteraction((prev) => (prev ? prev : true));
      }
      if (snappedEdges.length === 0) {
        setActiveSnapMarginSeams((prev) => (prev.length > 0 ? [] : prev));
        return;
      }
      const minSpanPt = 18 / Math.max(0.25, scale);
      const nextSeams: TextboxPrintMarginBump[] = snappedEdges.map((edge) => {
        if (edge === 'left' || edge === 'right') {
          const rawStart = Math.min(boxPt.yMinPt, boxPt.yMaxPt);
          const rawEnd = Math.max(boxPt.yMinPt, boxPt.yMaxPt);
          if (rawEnd - rawStart >= minSpanPt) {
            return { edge, startPt: rawStart, endPt: rawEnd };
          }
          const mid = (rawStart + rawEnd) / 2;
          return {
            edge,
            startPt: Math.max(0, mid - minSpanPt / 2),
            endPt: Math.min(baseSize.height, mid + minSpanPt / 2),
          };
        }
        const rawStart = Math.min(boxPt.xMinPt, boxPt.xMaxPt);
        const rawEnd = Math.max(boxPt.xMinPt, boxPt.xMaxPt);
        if (rawEnd - rawStart >= minSpanPt) {
          return { edge, startPt: rawStart, endPt: rawEnd };
        }
        const mid = (rawStart + rawEnd) / 2;
        return {
          edge,
          startPt: Math.max(0, mid - minSpanPt / 2),
          endPt: Math.min(baseSize.width, mid + minSpanPt / 2),
        };
      });
      setActiveSnapMarginSeams(nextSeams);
    },
    [snapToPrintMarginsEnabled, baseSize.width, baseSize.height, resolvedPrintMarginsPt, scale, snapProximity]
  );

  const clearMarginSnapInteraction = useCallback(() => {
    setMarginGuideLatchedForInteraction((prev) => (prev ? false : prev));
    setActiveSnapMarginSeams((prev) => (prev.length > 0 ? [] : prev));
  }, []);

  useEffect(() => {
    clearMarginSnapInteraction();
  }, [activeTool, clearMarginSnapInteraction]);

  useEffect(() => {
    if (!marginGuideLatchedForInteraction) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        clearMarginSnapInteraction();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [marginGuideLatchedForInteraction, clearMarginSnapInteraction]);

  // Cancel timers and clear all transient margin state on tab switch or unmount
  useEffect(() => {
    cancelMarginHoldTimers();
    marginPillHoveredRef.current = false;
    wasRevealingMarginRef.current = false;
    lastNonEmptyMarginSeamsRef.current = [];
    setMarginGuideLatchedForInteraction(false);
    setActiveSnapMarginSeams([]);
    setAutoGrowMarginBumps([]);
    setMarginHoldVisible(false);
    setHeldMarginSeams([]);
    return () => {
      cancelMarginHoldTimers();
    };
  }, [docKey, cancelMarginHoldTimers]);

  useEffect(() => {
    return () => {
      cancelMarginHoldTimers();
      if (cursorMoveRafRef.current !== null) {
        cancelAnimationFrame(cursorMoveRafRef.current);
        cursorMoveRafRef.current = null;
      }
      pendingCursorClientRef.current = null;
    };
  }, [cancelMarginHoldTimers]);

  const restoreColumnPreviewOnDrawEndRef = useRef<boolean>(false);

  const [drawDraft, setDrawDraft] = useState<
    | {
        kind: 'box';
        tool: ToolId;
        startXPt: number;
        startYPt: number;
        curXPt: number;
        curYPt: number;
        xPt: number;
        yPt: number;
        wPt: number;
        hPt: number;
        rawXPt?: number;
        rawYPt?: number;
      }
    | {
        kind: 'line';
        tool: ToolId;
        x1Pt: number;
        y1Pt: number;
        x2Pt: number;
        y2Pt: number;
      }
    | {
        kind: 'marquee';
        mode: 'replace' | 'add' | 'toggle';
        baseSelectedIds: string[];
        startXPt: number;
        startYPt: number;
        curXPt: number;
        curYPt: number;
      }
    | {
        kind: 'column-select';
        mode: 'single' | 'multi';
        startXPt: number;
        startYPt: number;
        curXPt: number;
        curYPt: number;
      }
    | null
  >(null);

  const lastSelectionAnchorIdRef = useRef<string | null>(null);
  const lastMovedAnnotsRef = useRef<{ ids: Set<string>; at: number } | null>(null);
  const dragActionRef = useRef<{
    kind: 'move' | 'resize';
    targetId: string;
    handle?: HandleDir;
    startXPt: number;
    startYPt: number;
    origById: Record<string, PdfAnnotation>;
    hasRecordedHistory: boolean;
    collapseToTargetOnUp?: boolean;
    movePhase?: 'pending' | 'armed' | 'moving';
    downClientX?: number;
    downClientY?: number;
    thresholdPx?: number;
    armTimerId?: number | null;
  } | null>(null);
  const clearDragArmTimer = useCallback((drag?: { armTimerId?: number | null } | null) => {
    const target = drag ?? dragActionRef.current;
    if (target && target.armTimerId != null) {
      window.clearTimeout(target.armTimerId);
      target.armTimerId = null;
    }
  }, []);
  const resolveMoveDragThresholds = useCallback(
    (targetId: string, wasAlreadySelected: boolean): { thresholdPx: number; armDelayMs: number } => {
      const recentMove =
        lastMovedAnnotsRef.current &&
        performance.now() - lastMovedAnnotsRef.current.at <= 3000
          ? lastMovedAnnotsRef.current
          : null;
      if (recentMove && recentMove.ids.has(targetId)) {
        return { thresholdPx: 2, armDelayMs: 100 };
      }
      if (wasAlreadySelected || Boolean(recentMove)) {
        return { thresholdPx: 3, armDelayMs: 160 };
      }
      return { thresholdPx: 4, armDelayMs: 240 };
    },
    []
  );
  useEffect(() => {
    return () => {
      clearDragArmTimer();
    };
  }, [clearDragArmTimer]);
  const textEditHistoryRecordedRef = useRef<string | null>(null);
  const typewriterEditedInSessionRef = useRef<string | null>(null);
  const prevEditingAnnotIdRef = useRef<string | null>(null);

  const pageAnnotations = useMemo(
    () => annotations.filter((a) => a.pageNumber === pageNumber),
    [annotations, pageNumber]
  );
  const pageAnnotationsRef = useRef<PdfAnnotation[]>(pageAnnotations);
  pageAnnotationsRef.current = pageAnnotations;

  const prevAnnotCountForMarginRef = useRef<number>(pageAnnotations.length);
  useEffect(() => {
    if (pageAnnotations.length > prevAnnotCountForMarginRef.current) {
      clearMarginSnapInteraction();
    }
    prevAnnotCountForMarginRef.current = pageAnnotations.length;
  }, [pageAnnotations.length, clearMarginSnapInteraction]);

  useEffect(() => {
    if (!editingAnnotId || !printMarginSettings.respectPrintMargins) {
      setAutoGrowMarginBumps((prev) => (prev.length > 0 ? [] : prev));
      return;
    }
    const editing = pageAnnotations.find((a) => a.id === editingAnnotId);
    if (!editing || editing.type !== 'textbox') {
      setAutoGrowMarginBumps((prev) => (prev.length > 0 ? [] : prev));
    }
  }, [editingAnnotId, printMarginSettings.respectPrintMargins, pageAnnotations]);

  const pageSearchMatches = useMemo(
    () => searchMatches.filter((m) => m.pageNumber === pageNumber),
    [searchMatches, pageNumber]
  );

  const allPageOcrBlocks = useMemo(
    () => ocrBlocks.filter((b) => b.pageNumber === pageNumber),
    [ocrBlocks, pageNumber]
  );

  const pageOcrHighlightBlocks = useMemo(
    () => (showPostOcrHeadsUp || showOcrOverlay ? allPageOcrBlocks : []),
    [allPageOcrBlocks, showPostOcrHeadsUp, showOcrOverlay]
  );

  const pageVerticalBarrierLines = useMemo<VerticalBarrierLine[]>(() => {
    const physicalVectorLines = baseSnapTargets.vectorLines.filter(
      (vl) => vl.source !== 'text-grid' && vl.origin !== 'text-grid'
    );
    const hasRaster = Boolean(detectedRasterLines && detectedRasterLines.length > 0);
    const combined = hasRaster
      ? deduplicateVectorLineSnapTargets([
          ...physicalVectorLines,
          ...(detectedRasterLines || []),
        ])
      : physicalVectorLines;
    if (combined.length === 0) return [];
    const filtered =
      isBlueprintMode && combined.length >= 5 ? filterCadHatchLines(combined) : combined;
    const out: VerticalBarrierLine[] = [];
    for (let i = 0; i < filtered.length; i++) {
      const vl = filtered[i];
      if (vl.source === 'text-grid' || vl.origin === 'text-grid') continue;
      if (vl.orientation !== 'v') continue;
      const y1 = Math.min(vl.startPt, vl.endPt);
      const y2 = Math.max(vl.startPt, vl.endPt);
      if (y2 - y1 < 8) continue;
      out.push({ x: vl.posPt, y1, y2 });
    }
    return out;
  }, [baseSnapTargets.vectorLines, detectedRasterLines, isBlueprintMode]);

  const pageColumnVerticalLines = useMemo<ColumnVerticalGridLine[]>(
    () =>
      pageVerticalBarrierLines.map((vl) => ({
        x: vl.x,
        top: vl.y1,
        bottom: vl.y2,
      })),
    [pageVerticalBarrierLines]
  );

  useEffect(() => {
    if (pageVerticalBarrierLines.length === 0) return;
    const didReOrder = setPageVerticalBarrierLines(
      docKey,
      docRevision,
      pageNumber,
      pageVerticalBarrierLines
    );
    if (didReOrder) {
      const updatedHub = getPageUniversalData(docKey, docRevision, pageNumber);
      if (updatedHub && !updatedHub.isTitleBlockOnly) {
        setTextSpans(buildTextSpansFromHubData(updatedHub, pageNumber));
      }
    }
  }, [docKey, docRevision, pageNumber, pageVerticalBarrierLines]);

  const { ocrSpans: ocrTextSpans, suppressedNativeKeys } = useMemo(() => {
    if (allPageOcrBlocks.length === 0) {
      return { ocrSpans: [] as SelectableTextSpan[], suppressedNativeKeys: new Set<string>() };
    }
    const measureCtx = getSharedMeasureCanvasCtx();
    const measureTextWidthPt = (text: string, fontSizePt: number): number => {
      if (!measureCtx) return text.length * fontSizePt * 0.52;
      const measureFontPx = Math.max(8, fontSizePt * 2);
      measureCtx.font = `${measureFontPx}px sans-serif`;
      return (measureCtx.measureText(text).width * fontSizePt) / measureFontPx;
    };

    return buildNormalizedOcrTextLayout({
      blocks: allPageOcrBlocks,
      pageNumber,
      pageWidthPt: Math.max(1, baseSize.width),
      pageHeightPt: Math.max(1, baseSize.height),
      nativeTextSpans: textSpans,
      measureTextWidthPt,
      verticalLines: pageVerticalBarrierLines,
    });
  }, [
    allPageOcrBlocks,
    baseSize.height,
    baseSize.width,
    pageNumber,
    pageVerticalBarrierLines,
    textSpans,
  ]);

  const visibleNativeSpans = useMemo<TextSpanItem[]>(() => {
    const selectedKeys = new Set<string>();
    const layerEl = textLayerRef.current;
    const sel = typeof window !== 'undefined' ? window.getSelection() : null;
    if (layerEl && sel && !sel.isCollapsed && sel.rangeCount > 0) {
      const nativeNodes = layerEl.querySelectorAll<HTMLElement>('span[data-text-span="native"]');
      for (let nIdx = 0; nIdx < nativeNodes.length; nIdx++) {
        const node = nativeNodes[nIdx];
        try {
          if (sel.containsNode(node, true)) {
            const itemIdxAttr = node.getAttribute('data-item-idx');
            if (itemIdxAttr !== null) {
              selectedKeys.add(`span-${pageNumber}-${itemIdxAttr}`);
            }
          }
        } catch {
          // ignore detached nodes
        }
      }
    }
    const filtered =
      suppressedNativeKeys.size > 0
        ? textSpans.filter((sp) => !suppressedNativeKeys.has(sp.key) || selectedKeys.has(sp.key))
        : textSpans;
    if (filtered.length === 0) return filtered;
    if (filtered.length === 1) {
      return [{ ...filtered[0], lineIdx: 0 }];
    }

    const safeW = Math.max(1, baseSize.width);
    const safeH = Math.max(1, baseSize.height);
    const out: TextSpanItem[] = [];
    let nativeLineIdx = 0;

    for (let i = 0; i < filtered.length; i++) {
      const cur = filtered[i];
      out.push({ ...cur, lineIdx: nativeLineIdx });
      if (i + 1 >= filtered.length) continue;

      const next = filtered[i + 1];
      const curTopPt = (cur.topPct / 100) * safeH;
      const nextTopPt = (next.topPct / 100) * safeH;
      const curLeftPt = (cur.leftPct / 100) * safeW;
      const nextLeftPt = (next.leftPct / 100) * safeW;
      const minFontPt = Math.min(cur.fontSizePt, next.fontSizePt);
      const sameBlock =
        cur.blockIdx === undefined ||
        next.blockIdx === undefined ||
        cur.blockIdx === next.blockIdx;
      const isBackwardXJump = nextLeftPt < curLeftPt - Math.max(4, minFontPt * 0.5);
      const sameHorizontalLine =
        sameBlock &&
        !cur.hasEOL &&
        !isBackwardXJump &&
        Math.abs(cur.angleDeg) < 15 &&
        Math.abs(next.angleDeg) < 15 &&
        Math.abs(curTopPt - nextTopPt) <= Math.max(3, minFontPt * 0.55);

      if (sameHorizontalLine) {
        const curWidthPt = ((cur.widthPct ?? 0) / 100) * safeW;
        const curRightPt = curLeftPt + curWidthPt;
        const gapPt = nextLeftPt - curRightPt;
        if (
          gapPt >= Math.max(0.8, minFontPt * 0.12) &&
          !/\s$/.test(cur.str) &&
          !/^\s/.test(next.str) &&
          !/^[,.;:!?%)\]}]/.test(next.str)
        ) {
          out.push({
            key: `${cur.key}-sp`,
            str: ' ',
            leftPct: Math.min(100, cur.leftPct + (cur.widthPct ?? 0)),
            topPct: cur.topPct,
            fontSizePt: 1,
            scaleX: 1,
            angleDeg: 0,
            lineIdx: nativeLineIdx,
            blockIdx: cur.blockIdx,
            isSeparator: true,
          });
        }
      } else if (
        !sameBlock ||
        cur.hasEOL ||
        isBackwardXJump ||
        Math.abs(nextTopPt - curTopPt) > Math.max(4, minFontPt * 0.6)
      ) {
        out.push({
          key: `${cur.key}-eol`,
          str: '\n',
          leftPct: Math.min(100, cur.leftPct + (cur.widthPct ?? 0)),
          topPct: cur.topPct,
          fontSizePt: 1,
          scaleX: 1,
          angleDeg: 0,
          lineIdx: nativeLineIdx,
          blockIdx: cur.blockIdx,
          isSeparator: true,
          isLineBreak: true,
        });
        nativeLineIdx++;
      }
    }

    return out;
  }, [textSpans, suppressedNativeKeys, baseSize.width, baseSize.height]);

  const isArmedSavedText =
    activeTool === 'typewriter' && pendingTypewriterText !== null && pendingTypewriterText.length > 0;
  const isArmedStampPlacement = activeTool === 'stamp' || activeTool === 'signature';
  const isArmedCursorPaste = Boolean(pendingCursorPaste);
  const isCreationOrPlacementTool =
    activeTool !== 'hand' &&
    activeTool !== 'annot-select' &&
    activeTool !== 'text-select' &&
    activeTool !== 'flat-edit';

  const [hoveredFormFieldId, setHoveredFormFieldId] = useState<string | null>(null);
  const [focusedFormFieldId, setFocusedFormFieldId] = useState<string | null>(null);
  const [richFormFocusNonce, setRichFormFocusNonce] = useState<number>(0);
  const [formFieldValidationErrors, setFormFieldValidationErrors] = useState<
    Record<string, string>
  >({});
  const restoredListboxTopRef = useRef<Set<string>>(new Set());
  const [openEditableDropdownId, setOpenEditableDropdownId] = useState<string | null>(null);
  const [formPopupManualFilterQuery, setFormPopupManualFilterQuery] = useState<string>('');
  const [formPopupDismissedForFocus, setFormPopupDismissedForFocusState] = useState<boolean>(false);
  const formPopupDismissedForFocusRef = useRef<boolean>(false);
  const setFormPopupDismissedForFocus = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      const resolved =
        typeof next === 'function' ? next(formPopupDismissedForFocusRef.current) : next;
      formPopupDismissedForFocusRef.current = resolved;
      setFormPopupDismissedForFocusState(resolved);
    },
    []
  );
  const formSavedTextPopupRef = useRef<FormSavedTextPopupHandle | null>(null);
  const editableDropdownAlreadyFocusedOnPointerDownRef = useRef<string | null>(null);

  const { signatureCoveredTextFieldIds, coveringSignaturesByFieldId } = useMemo(() => {
    const coveredIds = new Set<string>();
    const byField = new Map<string, PdfAnnotation[]>();
    if (isFormMode) {
      return { signatureCoveredTextFieldIds: coveredIds, coveringSignaturesByFieldId: byField };
    }
    const pageSigs = pageAnnotations.filter((a) => a.type === 'signature');
    if (pageSigs.length === 0) {
      return { signatureCoveredTextFieldIds: coveredIds, coveringSignaturesByFieldId: byField };
    }
    const pageW = Math.max(1, baseSize.width);
    const pageH = Math.max(1, baseSize.height);
    for (const annot of pageAnnotations) {
      const isEmptyTextField =
        annot.type === 'form-textfield' && (!annot.text || annot.text.trim().length === 0);
      const isUnsignedSigField =
        annot.type === 'form-signature' && !annot.formField?.isSigned;
      if (!isEmptyTextField && !isUnsignedSigField) continue;
      const ax1 = annot.x;
      const ay1 = annot.y;
      const ax2 = annot.x + annot.width;
      const ay2 = annot.y + annot.height;
      const covering: PdfAnnotation[] = [];
      for (const sig of pageSigs) {
        const ix1 = Math.max(ax1, sig.x);
        const iy1 = Math.max(ay1, sig.y);
        const ix2 = Math.min(ax2, sig.x + sig.width);
        const iy2 = Math.min(ay2, sig.y + sig.height);
        const iw = ix2 - ix1;
        const ih = iy2 - iy1;
        if (iw <= 0 || ih <= 0) continue;
        const iwPt = iw * pageW;
        const ihPt = ih * pageH;
        const minW = Math.max(1e-6, Math.min(annot.width, sig.width));
        const minH = Math.max(1e-6, Math.min(annot.height, sig.height));
        if (iw / minW >= 0.25 && iwPt >= 6 && ih / minH >= 0.25 && ihPt >= 3) {
          covering.push(sig);
        }
      }
      if (covering.length > 0) {
        coveredIds.add(annot.id);
        byField.set(annot.id, covering);
      }
    }
    return { signatureCoveredTextFieldIds: coveredIds, coveringSignaturesByFieldId: byField };
  }, [isFormMode, pageAnnotations, baseSize.width, baseSize.height]);

  const shouldBypassAnnotationHit = useCallback(
    (annot: PdfAnnotation): boolean => {
      if (isFormMode && formModeOtherMarkupsMode === 'locked' && !isFormFieldType(annot.type)) {
        return true;
      }
      if (!isFormMode && (annot.type === 'form-textfield' || annot.type === 'form-signature')) {
        const coveringSigs = coveringSignaturesByFieldId.get(annot.id);
        if (coveringSigs && coveringSigs.length > 0) {
          const isPointerOverCoveringSig =
            (hoveredAnnotId !== null && coveringSigs.some((s) => s.id === hoveredAnnotId)) ||
            (cursorPt !== null &&
              coveringSigs.some((s) => {
                const sx1 = s.x * baseSize.width;
                const sy1 = s.y * baseSize.height;
                const sx2 = (s.x + s.width) * baseSize.width;
                const sy2 = (s.y + s.height) * baseSize.height;
                return (
                  cursorPt.xPt >= sx1 &&
                  cursorPt.xPt <= sx2 &&
                  cursorPt.yPt >= sy1 &&
                  cursorPt.yPt <= sy2
                );
              }));
          if (isPointerOverCoveringSig) {
            return true;
          }
        }
      }
      if (isArmedCursorPaste) return true;
      if (isArmedSavedText) return true;
      if (activeTool === 'text-select') {
        // Text Select (regular, single-column, multi-column) always bypasses annotation
        // hover glow, move drags, resize handles, and annotation context menus so clicks
        // and drags pass straight through to the PDF/OCR text layer.
        return true;
      }
      if (activeTool === 'highlight') return true;
      if (activeTool === 'typewriter') {
        // Plain Typewriter: allow selecting/editing existing typewriter & textbox annotations,
        // while bypassing shapes/highlights/lines/stamps so text can be placed over them cleanly.
        return annot.type !== 'typewriter' && annot.type !== 'textbox';
      }
      if (activeTool === 'flat-edit') {
        // In 'flat-only' scope, short-circuit React annotations so FlatPdfEditOverlay owns all pointer events cleanly.
        // In 'everything' scope, annotations remain interactive alongside flat objects (App.tsx enforces single-layer selection).
        return flatEditScope !== 'everything';
      }
      if (isCreationOrPlacementTool) return true;
      return false;
    },
    [
      isFormMode,
      formModeOtherMarkupsMode,
      coveringSignaturesByFieldId,
      hoveredAnnotId,
      cursorPt,
      baseSize.width,
      baseSize.height,
      isArmedCursorPaste,
      isArmedSavedText,
      activeTool,
      flatEditScope,
      isCreationOrPlacementTool,
    ]
  );

  const rawHoverGlowReactId = useId();
  const hoverGlowFilterId = `hez-hover-glow-${rawHoverGlowReactId.replace(/[^a-zA-Z0-9_-]/g, '')}`;

  const targetsWithRaster = useMemo(() => {
    const hasRaster = Boolean(detectedRasterLines && detectedRasterLines.length > 0);
    if (!hasRaster && !isBlueprintMode) return baseSnapTargets;
    const dedupedLines = hasRaster
      ? deduplicateVectorLineSnapTargets([
          ...baseSnapTargets.vectorLines,
          ...(detectedRasterLines || []),
        ])
      : baseSnapTargets.vectorLines;
    const vectorLines =
      isBlueprintMode && dedupedLines.length >= 5
        ? filterCadHatchLines(dedupedLines)
        : dedupedLines;
    if (!hasRaster && vectorLines === baseSnapTargets.vectorLines) {
      return baseSnapTargets;
    }
    return {
      ...baseSnapTargets,
      vectorLines,
    };
  }, [baseSnapTargets, detectedRasterLines, isBlueprintMode]);

  const effectiveTargets = useMemo(() => {
    const withAnnots = augmentSnapTargetsWithAnnotations(
      targetsWithRaster,
      pageAnnotations,
      pageNumber,
      baseSize.width,
      baseSize.height,
      selectedAnnotationIds
    );
    return augmentSnapTargetsWithPrintMargins(
      withAnnots,
      baseSize.width,
      baseSize.height,
      resolvedPrintMarginsPt,
      snapToPrintMarginsEnabled && !ctrlPressed
    );
  }, [
    targetsWithRaster,
    pageAnnotations,
    pageNumber,
    baseSize.width,
    baseSize.height,
    selectedAnnotationIds,
    resolvedPrintMarginsPt,
    snapToPrintMarginsEnabled,
    ctrlPressed,
  ]);

  const hoveredSvgGlow = useMemo(() => {
    if (!effectiveHoveredAnnotId) return null;
    const hovered = pageAnnotations.find((a) => a.id === effectiveHoveredAnnotId);
    if (!hovered || shouldBypassAnnotationHit(hovered) || !isSvgHoverGlowAnnotation(hovered.type)) {
      return null;
    }
    return getAnnotationHoverGlowMetrics(hovered, scale, 'svg');
  }, [effectiveHoveredAnnotId, pageAnnotations, shouldBypassAnnotationHit, scale]);

  const handledCanvasFocusReqNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (
      focusTextareaRequest &&
      focusTextareaRequest.nonce !== handledCanvasFocusReqNonceRef.current &&
      pageAnnotations.some((a) => a.id === focusTextareaRequest.annotId)
    ) {
      handledCanvasFocusReqNonceRef.current = focusTextareaRequest.nonce;
      setEditingAnnotId(focusTextareaRequest.annotId);
    }
  }, [focusTextareaRequest, pageAnnotations]);

  // Exit editing cleanly if pointerdown lands outside the edited box and outside ribbon/popovers
  useEffect(() => {
    if (!editingAnnotId) return;
    const handleWindowPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (
        target.closest(
          '[data-ribbon-toolbar="true"], [data-ribbon-popover="true"], [data-print-margin-pill="true"]'
        )
      ) {
        return;
      }
      if (target.closest(`[data-rich-text-editing-annot="${editingAnnotId}"]`)) {
        return;
      }
      onRichTextSelectionChange(null);
      setEditingAnnotId(null);
    };
    window.addEventListener('pointerdown', handleWindowPointerDown, true);
    return () => window.removeEventListener('pointerdown', handleWindowPointerDown, true);
  }, [editingAnnotId, onRichTextSelectionChange]);

  // Clear stale editing state if annotation disappeared, unmounted, or cursor placement took over
  useEffect(() => {
    if (!editingAnnotId) return;
    const editing = pageAnnotations.find((a) => a.id === editingAnnotId);
    const keepInlineTextEdit =
      !isArmedCursorPaste &&
      !isArmedSavedText &&
      !isArmedStampPlacement &&
      (activeTool === 'hand' ||
        activeTool === 'annot-select' ||
        activeTool === 'text-select' ||
        activeTool === 'typewriter' ||
        activeTool === 'textbox' ||
        activeTool === 'callout' ||
        Boolean(isFormMode && editing && isFormFieldType(editing.type)));
    if (!editing || !keepInlineTextEdit) {
      setEditingAnnotId(null);
    }
  }, [
    editingAnnotId,
    pageAnnotations,
    isArmedCursorPaste,
    isArmedSavedText,
    isArmedStampPlacement,
    activeTool,
    isFormMode,
  ]);

  const triggerFormModeQuickFill = useCallback(
    (annot: PdfAnnotation) => {
      if (!isFormMode || !isFormFieldType(annot.type)) return;
      onSelectAnnotations([annot.id]);
      if (annot.type === 'form-checkbox') {
        if (annot.formField?.readOnly) return;
        onUpdateAnnotation(annot.id, {
          formField: {
            ...(annot.formField || {}),
            checked: !Boolean(annot.formField?.checked),
          },
        });
        return;
      }
      if (annot.type === 'form-radio') {
        if (annot.formField?.readOnly) return;
        const isCheckedNow = Boolean(annot.formField?.checked);
        if (!isCheckedNow) {
          onUpdateAnnotation(annot.id, {
            formField: {
              ...(annot.formField || {}),
              checked: true,
            },
          });
        } else if (!annot.formField?.noToggleToOff) {
          onUpdateAnnotation(annot.id, {
            formField: {
              ...(annot.formField || {}),
              checked: false,
            },
          });
        }
        return;
      }
      if (annot.type !== 'form-button' && annot.formField?.readOnly) return;
      setEditingAnnotId(annot.id);
      if (
        annot.type === 'form-textfield' &&
        annot.formField?.richText &&
        !annot.formField?.password &&
        !annot.formField?.comb
      ) {
        setRichFormFocusNonce((n) => n + 1);
      }
      requestAnimationFrame(() => {
        const container = containerRef.current;
        if (!container) return;
        const el = container.querySelector<HTMLElement>(
          `[data-form-field-id="${annot.id}"], [data-form-button-caption-id="${annot.id}"]`
        );
        if (!el) return;
        el.focus({ preventScroll: true });
        resetHiddenAncestorScroll(el);
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
          if (el.value.length > 0) {
            el.select();
          }
        } else if (el instanceof HTMLSelectElement) {
          try {
            (el as HTMLSelectElement & { showPicker?: () => void }).showPicker?.();
          } catch {
            // showPicker may require a direct browser gesture
          }
        }
        if (annot.type === 'form-dropdown' && annot.formField?.allowCustomText) {
          setOpenEditableDropdownId(annot.id);
        }
      });
    },
    [isFormMode, onSelectAnnotations, onUpdateAnnotation]
  );

  useEffect(() => {
    if (!hoveredAnnotId) return;
    const hovered = pageAnnotations.find((a) => a.id === hoveredAnnotId);
    if (!hovered || shouldBypassAnnotationHit(hovered)) {
      setHoveredAnnotId(null);
    }
  }, [hoveredAnnotId, pageAnnotations, shouldBypassAnnotationHit]);

  useEffect(() => {
    onHoveredAnnotChange?.(pageNumber, hoveredAnnotId);
  }, [hoveredAnnotId, pageNumber, onHoveredAnnotChange]);

  useEffect(
    () => () => {
      setHoveredAnnotId(null);
      onHoveredAnnotChange?.(pageNumber, null);
    },
    [pageNumber, onHoveredAnnotChange]
  );

  const lastFittedEditAnnotIdRef = useRef<string | null>(null);
  const textboxAutoGrowExpandedInSessionRef = useRef<string | null>(null);

  useEffect(() => {
    const prevEditingId = prevEditingAnnotIdRef.current;
    prevEditingAnnotIdRef.current = editingAnnotId;
    if (
      prevEditingId &&
      prevEditingId !== editingAnnotId &&
      typewriterEditedInSessionRef.current === prevEditingId
    ) {
      typewriterEditedInSessionRef.current = null;
      const prevAnnot = pageAnnotationsRef.current.find((a) => a.id === prevEditingId);
      if (prevAnnot && prevAnnot.type === 'typewriter' && baseSize.width > 0 && baseSize.height > 0) {
        const trimPatch = computeTypewriterBlurTrimPatch(prevAnnot, baseSize.width, baseSize.height);
        if (trimPatch) {
          onUpdateAnnotation(prevAnnot.id, trimPatch, { skipHistory: true });
        }
      }
    }
    if (
      prevEditingId &&
      prevEditingId !== editingAnnotId &&
      textboxAutoGrowExpandedInSessionRef.current === prevEditingId
    ) {
      textboxAutoGrowExpandedInSessionRef.current = null;
      const prevAnnot = pageAnnotationsRef.current.find((a) => a.id === prevEditingId);
      if (prevAnnot && prevAnnot.type === 'textbox' && baseSize.width > 0 && baseSize.height > 0) {
        const trimPatch = computeTextboxAutoGrowBlurTrimPatch(
          prevAnnot,
          baseSize.width,
          baseSize.height
        );
        if (trimPatch) {
          onUpdateAnnotation(prevAnnot.id, trimPatch, { skipHistory: true });
        }
      }
    }
    if (!editingAnnotId) {
      textEditHistoryRecordedRef.current = null;
      lastFittedEditAnnotIdRef.current = null;
      return;
    }
    if (lastFittedEditAnnotIdRef.current === editingAnnotId) return;
    const editing = pageAnnotations.find((a) => a.id === editingAnnotId);
    if (!editing || baseSize.width <= 0 || baseSize.height <= 0) return;
    lastFittedEditAnnotIdRef.current = editingAnnotId;
    if (editing.type === 'typewriter' && !editing.typewriterShrinkToFit) {
      const fitPatch = computeTypewriterFitBoxPatch(editing, baseSize.width, baseSize.height);
      if (fitPatch) {
        onUpdateAnnotation(editing.id, fitPatch, { skipHistory: true });
      }
    }
  }, [editingAnnotId, pageAnnotations, baseSize.width, baseSize.height, onUpdateAnnotation]);

  // Lazy per-page internal PDF /Link extraction (desktop PDFium only; never wakes PDF.js or hydrates pdfBytes)
  const [pageLinks, setPageLinks] = useState<DesktopPageLink[]>(() =>
    getCachedPageLinks(docKey, docRevision, pageNumber) ?? []
  );
  const pendingLinkGestureRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    exceededDragThreshold: boolean;
    link: DesktopPageLink;
    cleanup: () => void;
  } | null>(null);

  useEffect(() => {
    return () => {
      if (pendingLinkGestureRef.current) {
        pendingLinkGestureRef.current.cleanup();
        pendingLinkGestureRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const cached = getCachedPageLinks(docKey, docRevision, pageNumber);
    if (cached !== undefined) {
      setPageLinks(cached);
      return;
    }
    setPageLinks([]);

    const desktop = getDesktopBridge();
    if (
      !desktop ||
      typeof desktop.extractPageLinks !== 'function' ||
      !pageRenderCache.isPdfiumAvailable()
    ) {
      return;
    }

    let cancelled = false;
    void (async () => {
      const registered = await pageRenderCache.waitForPdfiumDocRegistered(docKey, docRevision);
      if (cancelled || !registered) return;
      const links = await fetchPageLinksViaDesktop(docKey, docRevision, pageNumber);
      if (cancelled) return;
      setPageLinks(links ?? []);
    })();

    return () => {
      cancelled = true;
    };
  }, [docKey, docRevision, pageNumber]);

  const [hoveredPdfLinkPill, setHoveredPdfLinkPill] = useState<{
    idx: number;
    targetPage?: number;
    label: string;
    anchorX: number;
    anchorTop: number;
    anchorBottom: number;
  } | null>(null);

  useEffect(() => {
    if (isDocumentReadOnly) {
      setEditingAnnotId(null);
    }
  }, [isDocumentReadOnly]);

  useEffect(() => {
    if (!hoveredPdfLinkPill) return;
    const clearPill = () => setHoveredPdfLinkPill(null);
    window.addEventListener('scroll', clearPill, true);
    window.addEventListener('resize', clearPill);
    return () => {
      window.removeEventListener('scroll', clearPill, true);
      window.removeEventListener('resize', clearPill);
    };
  }, [hoveredPdfLinkPill]);

  useEffect(() => {
    setHoveredPdfLinkPill(null);
  }, [pageLinks, docKey, docRevision, pageNumber]);

  const handlePdfLinkPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, link: DesktopPageLink) => {
      setHoveredPdfLinkPill(null);
      if (
        e.button !== 0 ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        e.altKey ||
        activeToolRef.current !== 'hand'
      ) {
        return;
      }
      // Allow pointerDown to bubble to viewport handleViewportPointerDown so users can start a pan drag on a link.
      if (pendingLinkGestureRef.current) {
        pendingLinkGestureRef.current.cleanup();
        pendingLinkGestureRef.current = null;
      }

      const pointerId = e.pointerId;
      const startX = e.clientX;
      const startY = e.clientY;

      const onWindowPointerMove = (moveEv: PointerEvent) => {
        const pending = pendingLinkGestureRef.current;
        if (!pending || moveEv.pointerId !== pending.pointerId) return;
        if (Math.hypot(moveEv.clientX - pending.startX, moveEv.clientY - pending.startY) >= 5) {
          pending.exceededDragThreshold = true;
        }
      };

      const finish = () => {
        window.removeEventListener('pointermove', onWindowPointerMove, true);
        window.removeEventListener('pointerup', onWindowPointerUp, false);
        window.removeEventListener('pointercancel', onWindowPointerCancel, false);
      };

      const onWindowPointerUp = (upEv: PointerEvent) => {
        const pending = pendingLinkGestureRef.current;
        if (!pending || upEv.pointerId !== pending.pointerId) return;
        finish();
        pendingLinkGestureRef.current = null;
        if (
          upEv.button !== 0 ||
          upEv.ctrlKey ||
          upEv.metaKey ||
          upEv.shiftKey ||
          upEv.altKey ||
          activeToolRef.current !== 'hand'
        ) {
          return;
        }
        const dist = Math.hypot(upEv.clientX - pending.startX, upEv.clientY - pending.startY);
        if (!pending.exceededDragThreshold && dist < 5) {
          onNavigatePdfLinkRef.current?.(pending.link);
        }
      };

      const onWindowPointerCancel = (cancelEv: PointerEvent) => {
        const pending = pendingLinkGestureRef.current;
        if (!pending || cancelEv.pointerId !== pending.pointerId) return;
        finish();
        pendingLinkGestureRef.current = null;
      };

      pendingLinkGestureRef.current = {
        pointerId,
        startX,
        startY,
        exceededDragThreshold: false,
        link,
        cleanup: finish,
      };

      window.addEventListener('pointermove', onWindowPointerMove, true);
      window.addEventListener('pointerup', onWindowPointerUp, false);
      window.addEventListener('pointercancel', onWindowPointerCancel, false);
    },
    []
  );

  // Load PDF page metadata and text layer spans (snap targets are loaded via priority queue)
  useEffect(() => {
    const pageKey = `${docKey}:${docRevision}:${pageNumber}`;
    if (hasPaintedPageKeyRef.current !== pageKey) {
      setCanvasPaintedNonce(0);
    }
    const desktop = getDesktopBridge();
    const canUseDesktopText = Boolean(
      desktop?.extractPageText &&
        (pageRenderCache.isPdfiumAvailable() ||
          pageRenderCache.isPdfiumDocRegistered(docKey, docRevision) ||
          Boolean(desktop.openPdfDiskFast || desktop.renderPageRgba))
    );
    if (!canUseDesktopText && (!pdfDoc || isPdfDocDestroyed(pdfDoc))) {
      return;
    }
    let cancelled = false;
    pageTriageRef.current = null;

    const cachedTargets = getCachedSnapTargets(docKey, docRevision, pageNumber);
    setBaseSnapTargets(cachedTargets ?? EMPTY_TARGETS);

    async function loadPageMeta() {
      try {
        // Let the primary page paint first before neighbor pages parse text/operators on the worker
        if (!isPrimaryPageRef.current) {
          await new Promise<void>((resolve) => window.setTimeout(resolve, 180));
          if (cancelled) return;
        }

        let hubData = getPageUniversalData(docKey, docRevision, pageNumber);
        if (hubData?.isTitleBlockOnly) {
          hubData = undefined;
        }
        let page: PDFPageProxy | null = null;

        if (!hubData && desktop?.extractPageText) {
          const desktopData = await fetchPageUniversalDataViaDesktop(
            docKey,
            docRevision,
            pageNumber
          );
          if (cancelled) return;
          if (desktopData) {
            hubData = desktopData;
          }
        }

        if (!hubData) {
          if (
            cancelled ||
            !pdfDoc ||
            isPdfDocDestroyed(pdfDoc) ||
            pageNumber < 1 ||
            pageNumber > (pdfDoc.numPages || 0)
          ) {
            return;
          }
          page = await pdfDoc.getPage(pageNumber);
          if (cancelled) return;

          const liveVp = page.getViewport({ scale: 1 });
          const liveRot = page.rotate || 0;
          hubData = getPageUniversalData(docKey, docRevision, pageNumber);
          if (
            !hubData ||
            Math.abs(hubData.width - liveVp.width) > 0.5 ||
            Math.abs(hubData.height - liveVp.height) > 0.5 ||
            (hubData.rotation || 0) !== liveRot
          ) {
            hubData = await buildPageUniversalData(page, pageNumber, docKey, docRevision);
            if (cancelled) return;
          }
        }

        setBaseSize((prev) =>
          Math.abs(prev.width - hubData.width) > 0.25 ||
          Math.abs(prev.height - hubData.height) > 0.25
            ? { width: hubData.width, height: hubData.height }
            : prev
        );
        onPageDimensions(pageNumber, hubData.width, hubData.height, hubData.rotation);

        setTextSpans(buildTextSpansFromHubData(hubData, pageNumber));

        // Triage & size-gated background raster line detection (auto-run only <= 9" x 14.5")
        if (!page && (hubData.hasNativeText || isDesktopPdfiumActiveForDoc(docKey, docRevision))) {
          const minD = Math.min(hubData.width, hubData.height);
          const maxD = Math.max(hubData.width, hubData.height);
          const hasImages = !hubData.hasNativeText;
          const triage: PageTriageInfo = {
            pageNumber,
            widthPt: hubData.width,
            heightPt: hubData.height,
            hasNativeText: hubData.hasNativeText,
            nativeTextCharCount: hubData.nativeCharCount,
            hasImages,
            autoLineDetectEligible: minD <= 9.0 * 72 + 4 && maxD <= 14.5 * 72 + 4,
          };
          pageTriageRef.current = triage;
          onPageTriageRef.current?.(triage);
          const latestCachedSnap = getCachedSnapTargets(docKey, docRevision, pageNumber);
          const isPureScan = Boolean(
            triage.hasImages &&
              !triage.hasNativeText &&
              latestCachedSnap !== null &&
              latestCachedSnap.vectorLines.length === 0
          );
          pageRenderCache.setPagePureScan(docKey, docRevision, pageNumber, isPureScan);
          return;
        }

        if (!page) {
          const docForTriage =
            (pdfDoc && !isPdfDocDestroyed(pdfDoc) ? pdfDoc : null) ??
            (await ensurePdfJsDoc(docKey, 'page-triage-fallback'));
          if (cancelled) return;
          if (
            docForTriage &&
            !isPdfDocDestroyed(docForTriage) &&
            pageNumber >= 1 &&
            pageNumber <= (docForTriage.numPages || 0)
          ) {
            page = await docForTriage.getPage(pageNumber);
            if (cancelled) return;
          }
        }

        if (!page) return;

        const engine = getOcrGeometryEngine();
        const triage = await engine.triagePage(page, { tabId: docKey, revision: docRevision });
        if (cancelled) return;
        pageTriageRef.current = triage;
        onPageTriageRef.current?.(triage);

        const latestCachedSnap = getCachedSnapTargets(docKey, docRevision, pageNumber);
        // Never mark a page as a pure scan until snap targets have actually loaded and proven 0 vector lines
        const isPureScan = Boolean(
          triage.hasImages &&
            !triage.hasNativeText &&
            latestCachedSnap !== null &&
            latestCachedSnap.vectorLines.length === 0
        );
        pageRenderCache.setPagePureScan(docKey, docRevision, pageNumber, isPureScan);

        if (
          !skipAutoLineDetectRef.current &&
          !hasCachedRasterLinesRef.current &&
          triage.autoLineDetectEligible &&
          triage.hasImages &&
          (!triage.hasNativeText || (latestCachedSnap !== null && latestCachedSnap.vectorLines.length === 0))
        ) {
          const lineAbort = new AbortController();
          try {
            const lines = await engine.detectLines({
              docKey,
              page,
              signal: lineAbort.signal,
            });
            if (!cancelled) {
              onDetectedRasterLinesRef.current?.(pageNumber, lines);
            }
          } catch {
            // non-fatal if page navigated away or worker cancelled
          }
        }
      } catch (err) {
        if (!cancelled) {
          console.error(`Failed loading page ${pageNumber} metadata:`, err);
        }
      }
    }

    void loadPageMeta();
    return () => {
      cancelled = true;
    };
  }, [pdfDoc, pageNumber, docKey, docRevision, onPageDimensions]);

  const isAreaSelectSnapArmed =
    activeTool === 'text-select' &&
    (columnSelectMode !== 'none' || altPressed || Boolean(columnSelection));
  const isAreaSelectSnapArmedRef = useRef<boolean>(isAreaSelectSnapArmed);
  isAreaSelectSnapArmedRef.current = isAreaSelectSnapArmed;

  // Queue snap-target extraction: high priority immediately if a snap-eligible tool is active,
  // or low priority after the page canvas has painted so Page 1 renders first.
  useEffect(() => {
    const cached = getCachedSnapTargets(docKey, docRevision, pageNumber);
    if (cached) {
      setBaseSnapTargets(cached);
      return;
    }

    const wantsHighNow =
      (isSnapEligibleTool(activeToolRef.current) || isAreaSelectSnapArmedRef.current) &&
      globalSnapEnabledRef.current;
    if (!wantsHighNow && canvasPaintedNonce === 0) {
      return;
    }

    const canUseDesktopSnap = Boolean(
      getDesktopBridge()?.extractPageVectorLines &&
        (pageRenderCache.isPdfiumAvailable() ||
          pageRenderCache.isPdfiumDocRegistered(docKey, docRevision))
    );
    const hasValidPdfJsDoc = Boolean(
      pdfDoc &&
        !isPdfDocDestroyed(pdfDoc) &&
        pageNumber >= 1 &&
        pageNumber <= (pdfDoc.numPages || 0)
    );
    if (!hasValidPdfJsDoc && (!canUseDesktopSnap || pageNumber < 1)) {
      return;
    }

    let cancelled = false;
    void requestSnapTargets({
      docKey,
      revision: docRevision,
      pageNumber,
      getPage: async () => {
        const doc =
          (pdfDoc && !isPdfDocDestroyed(pdfDoc) ? pdfDoc : null) ??
          (await ensurePdfJsDoc(docKey, 'snap-targets-fallback'));
        if (!doc || isPdfDocDestroyed(doc) || pageNumber < 1 || pageNumber > (doc.numPages || 0)) {
          throw new Error('PDF document destroyed or page out of bounds');
        }
        return doc.getPage(pageNumber);
      },
      priority: wantsHighNow ? 'high' : 'low',
    })
      .then((targets) => {
        if (!cancelled) {
          setBaseSnapTargets(targets);
        }
      })
      .catch(() => {
        // ignore if document was destroyed during queue execution
      });

    return () => {
      cancelled = true;
    };
  }, [pdfDoc, pageNumber, docKey, docRevision, canvasPaintedNonce]);

  // Promote this page immediately to high priority if the user activates a snap-eligible tool
  // or enables a vector/line-equivalent debug overlay while snap targets have not finished extracting yet.
  useEffect(() => {
    const needsDebugVectorTargets = showVectorLineDebugOverlay || showLineEquivDebugOverlay;
    if (
      (!needsDebugVectorTargets &&
        ((!isSnapEligibleTool(activeTool) && !isAreaSelectSnapArmed) || !globalSnapEnabled)) ||
      baseSnapTargets !== EMPTY_TARGETS
    ) {
      return;
    }

    const cached = getCachedSnapTargets(docKey, docRevision, pageNumber);
    if (cached) {
      setBaseSnapTargets(cached);
      return;
    }

    const canUseDesktopSnap = Boolean(
      getDesktopBridge()?.extractPageVectorLines &&
        (pageRenderCache.isPdfiumAvailable() ||
          pageRenderCache.isPdfiumDocRegistered(docKey, docRevision))
    );
    const hasValidPdfJsDoc = Boolean(
      pdfDoc &&
        !isPdfDocDestroyed(pdfDoc) &&
        pageNumber >= 1 &&
        pageNumber <= (pdfDoc.numPages || 0)
    );
    if (!hasValidPdfJsDoc && (!canUseDesktopSnap || pageNumber < 1)) {
      return;
    }

    let cancelled = false;
    void requestSnapTargets({
      docKey,
      revision: docRevision,
      pageNumber,
      getPage: async () => {
        const doc =
          (pdfDoc && !isPdfDocDestroyed(pdfDoc) ? pdfDoc : null) ??
          (await ensurePdfJsDoc(docKey, 'snap-targets-high-priority-fallback'));
        if (!doc || isPdfDocDestroyed(doc) || pageNumber < 1 || pageNumber > (doc.numPages || 0)) {
          throw new Error('PDF document destroyed or page out of bounds');
        }
        return doc.getPage(pageNumber);
      },
      priority: 'high',
    })
      .then((targets) => {
        if (!cancelled) {
          setBaseSnapTargets(targets);
        }
      })
      .catch(() => {
        // ignore if document was destroyed during queue execution
      });

    return () => {
      cancelled = true;
    };
  }, [
    pdfDoc,
    pageNumber,
    docKey,
    docRevision,
    activeTool,
    isAreaSelectSnapArmed,
    globalSnapEnabled,
    baseSnapTargets,
    showVectorLineDebugOverlay,
    showLineEquivDebugOverlay,
  ]);

  // Re-evaluate pure-scan classification once snap targets actually finish loading
  useEffect(() => {
    if (baseSnapTargets === EMPTY_TARGETS) return;
    const triage = pageTriageRef.current;
    if (!triage) return;
    const isPureScan = Boolean(
      triage.hasImages &&
        !triage.hasNativeText &&
        baseSnapTargets.vectorLines.length === 0
    );
    pageRenderCache.setPagePureScan(docKey, docRevision, pageNumber, isPureScan);
  }, [baseSnapTargets, docKey, docRevision, pageNumber]);

  const computeVisiblePageSlicePt = useCallback((marginCssPx: number) => {
    const container = containerRef.current;
    if (!container) return null;
    const pageRect = container.getBoundingClientRect();
    if (pageRect.width <= 1 || pageRect.height <= 1) return null;

    const vpEl = container.closest('[data-pdf-viewport="true"]') as HTMLElement | null;
    const vpRect = vpEl
      ? vpEl.getBoundingClientRect()
      : {
          left: 0,
          top: 0,
          right: typeof window !== 'undefined' ? window.innerWidth : pageRect.right,
          bottom: typeof window !== 'undefined' ? window.innerHeight : pageRect.bottom,
        };

    const visLeft = Math.max(pageRect.left, vpRect.left);
    const visTop = Math.max(pageRect.top, vpRect.top);
    const visRight = Math.min(pageRect.right, vpRect.right);
    const visBottom = Math.min(pageRect.bottom, vpRect.bottom);
    if (visRight <= visLeft + 1 || visBottom <= visTop + 1) {
      return null;
    }

    const localLeft = Math.max(0, visLeft - pageRect.left - marginCssPx);
    const localTop = Math.max(0, visTop - pageRect.top - marginCssPx);
    const localRight = Math.min(pageRect.width, visRight - pageRect.left + marginCssPx);
    const localBottom = Math.min(pageRect.height, visBottom - pageRect.top + marginCssPx);
    const sliceCssW = Math.max(1, localRight - localLeft);
    const sliceCssH = Math.max(1, localBottom - localTop);

    const bW = Math.max(1, baseSizeRef.current.width);
    const bH = Math.max(1, baseSizeRef.current.height);
    const pxPerPtX = pageRect.width / bW;
    const pxPerPtY = pageRect.height / bH;

    const xPt = Math.max(0, localLeft / Math.max(0.001, pxPerPtX));
    const yPt = Math.max(0, localTop / Math.max(0.001, pxPerPtY));
    const rightPt = Math.min(bW, localRight / Math.max(0.001, pxPerPtX));
    const bottomPt = Math.min(bH, localBottom / Math.max(0.001, pxPerPtY));
    const wPt = rightPt - xPt;
    const hPt = bottomPt - yPt;
    if (wPt <= 1 || hPt <= 1) return null;

    return { xPt, yPt, wPt, hPt, rightPt, bottomPt, sliceCssW, sliceCssH };
  }, []);

  const getVisibleBoundsPt = useCallback((): VisibleBoundsPt | undefined => {
    const slice = computeVisiblePageSlicePt(24);
    if (!slice) return undefined;
    return {
      xMinPt: slice.xPt,
      yMinPt: slice.yPt,
      xMaxPt: slice.rightPt,
      yMaxPt: slice.bottomPt,
    };
  }, [computeVisiblePageSlicePt]);

  const reportLiveDisplayCanvasGpuBytes = useCallback(() => {
    const nextBucket = `page-canvas:${docKey}:${pageNumber}`;
    if (displayCanvasBucketKeyRef.current && displayCanvasBucketKeyRef.current !== nextBucket) {
      pageRenderCache.reportExternalGpuBytes(displayCanvasBucketKeyRef.current, 0);
    }
    displayCanvasBucketKeyRef.current = nextBucket;
    const baseC = canvasRef.current;
    const tileC = tileCanvasRef.current;
    const baseBytes = baseC ? Math.max(0, baseC.width) * Math.max(0, baseC.height) * 4 : 0;
    const tileBytes = tileC ? Math.max(0, tileC.width) * Math.max(0, tileC.height) * 4 : 0;
    pageRenderCache.reportExternalGpuBytes(nextBucket, baseBytes + tileBytes);
  }, [docKey, pageNumber]);

  const getZoomTileTotalBytes = useCallback(() => {
    let total = 0;
    for (const entry of zoomTileCacheRef.current.values()) {
      total += entry.byteSize;
    }
    for (const entry of inspectTileCacheRef.current.values()) {
      total += entry.byteSize;
    }
    for (let i = 0; i < fallbackMipmapTilesRef.current.length; i++) {
      total += fallbackMipmapTilesRef.current[i].byteSize;
    }
    return total;
  }, []);

  const reportZoomTilesGpuBytes = useCallback(() => {
    const total = getZoomTileTotalBytes();
    if (total > 0) {
      activeZoomTilesOwnerId = instanceIdRef.current;
      pageRenderCache.reportExternalGpuBytes('zoom-tiles', total);
    } else if (activeZoomTilesOwnerId === instanceIdRef.current) {
      activeZoomTilesOwnerId = null;
      pageRenderCache.reportExternalGpuBytes('zoom-tiles', 0);
    }
  }, [getZoomTileTotalBytes]);

  // Compute whether viewport-tiled Hi-DPI zoom mode is needed (exceeds base canvas cap: 2048px Blueprint / 2400px Default, or 4096px / <=16M px with PDFium tauri-auto >= 512 MB)
  const defaultBaseMaxDimPx = isBlueprintMode ? 2048 : 2400;
  const maxTileDpr = isBlueprintMode ? 2.0 : 2.5;
  const dprForTile = Math.min(
    maxTileDpr,
    typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
  );
  const rawTileRenderScale = effectiveRenderScale * dprForTile;
  const baseMaxDimPx = pageRenderCache.resolveSinglePassMaxDimPx(
    baseSize.width,
    baseSize.height,
    rawTileRenderScale,
    defaultBaseMaxDimPx
  );
  const maxBaseDimPtForTile = Math.max(1, baseSize.width, baseSize.height);
  const baseSafeTileScale =
    maxBaseDimPtForTile * rawTileRenderScale > baseMaxDimPx
      ? baseMaxDimPx / maxBaseDimPtForTile
      : rawTileRenderScale;
  const isPureScanForTile = Boolean(
    pageTriageRef.current &&
      pageTriageRef.current.hasImages &&
      !pageTriageRef.current.hasNativeText &&
      baseSnapTargets !== EMPTY_TARGETS &&
      baseSnapTargets.vectorLines.length === 0
  );
  const tileModeActive = rawTileRenderScale > baseSafeTileScale * 1.05 && !isPureScanForTile;
  const isZoomSettled = Math.abs(scale - effectiveRenderScale) <= 0.002;
  const backingInspectScale =
    typeof inspectScale === 'number' && inspectScale > 0
      ? resolveInspectBackingScale(inspectScale, baseSize.width, baseSize.height, dprForTile)
      : 0;
  const isAtInspectScale =
    backingInspectScale > 0 && Math.abs(effectiveRenderScale - backingInspectScale) <= 0.005;

  const activePageKey = `${docKey}:${docRevision}:${pageNumber}`;
  if (pdfDoc !== null) {
    if (
      lastNonNullDocRef.current &&
      lastNonNullDocRef.current.pageKey === activePageKey &&
      lastNonNullDocRef.current.doc !== pdfDoc
    ) {
      nonNullDocChangeCountRef.current += 1;
    }
    lastNonNullDocRef.current = { pageKey: activePageKey, doc: pdfDoc };
  } else if (lastNonNullDocRef.current && lastNonNullDocRef.current.pageKey !== activePageKey) {
    lastNonNullDocRef.current = null;
  }

  const isPdfiumRegisteredForCurrentRev =
    pageNumber >= 1 &&
    Boolean(docKey) &&
    pageRenderCache.isPdfiumDocRegistered(docKey, docRevision) &&
    baseSize.width > 0 &&
    baseSize.height > 0;

  // When PDFium is already registered for (docKey, docRevision), transitioning pdfDoc from null -> loaded
  // during background hydration for a non-.hez PDF must NOT cancel an in-flight PDFium render or trigger a re-render.
  const renderDocDep: PDFDocumentProxy | number | null = isPdfiumRegisteredForCurrentRev
    ? nonNullDocChangeCountRef.current
    : pdfDoc;

  useEffect(() => {
    const pageKey = `${docKey}:${docRevision}:${pageNumber}`;
    if (
      hasPaintedPageKeyRef.current === pageKey &&
      hasPaintedDocRef.current === null &&
      pdfDoc !== null
    ) {
      hasPaintedDocRef.current = pdfDoc;
    }
    if (
      zoomTileCachePageKeyRef.current === pageKey &&
      zoomTileCacheDocRef.current === null &&
      pdfDoc !== null
    ) {
      zoomTileCacheDocRef.current = pdfDoc;
    }
    if (needsPdfJsFallbackAfterHydrationRef.current && pdfDoc !== null) {
      needsPdfJsFallbackAfterHydrationRef.current = false;
      setPdfiumFallbackNonce((n) => n + 1);
    }
  }, [pdfDoc, docKey, docRevision, pageNumber]);

  const prefetchAdjacentPagesAtZoom = useCallback(
    (
      options:
        | {
            mode: 'tile';
            visibleNow: { xPt: number; yPt: number; rightPt: number; bottomPt: number };
            vpBaseW: number;
            vpBaseH: number;
            rawScale: number;
            cellPt: number;
            maxTileCanvasDimPx: number;
          }
        | {
            mode: 'base';
            safeRenderScale: number;
          }
    ) => {
      if (
        !isPrimaryPageRef.current ||
        !docKey ||
        !pageRenderCache.isPdfiumDocRegistered(docKey, docRevision)
      ) {
        return;
      }
      const liveDoc = pdfDocRef.current;
      const totalPages =
        (liveDoc && !isPdfDocDestroyed(liveDoc) ? liveDoc.numPages : 0) ||
        pageRenderCache.getProgress(docKey).totalPages ||
        0;
      if (totalPages <= 1) return;

      const adjacentTargets = [pageNumber + 1, pageNumber - 1].filter(
        (p) => p >= 1 && p <= totalPages
      );
      if (adjacentTargets.length === 0) return;

      if (options.mode === 'base') {
        const { safeRenderScale } = options;
        for (const adjPage of adjacentTargets) {
          const adjBaseKey = `adj-base:${adjPage}:${safeRenderScale.toFixed(4)}`;
          if (prefetchedTileKeysRef.current.has(adjBaseKey)) {
            continue;
          }
          if (pageRenderCache.getL1Bitmap(docKey, docRevision, adjPage, safeRenderScale) !== null) {
            continue;
          }
          const hubData = getPageUniversalData(docKey, docRevision, adjPage);
          const knownDim = pageRenderCache.getKnownPageDimensions(docKey, adjPage);
          const adjBaseW = Math.max(
            1,
            hubData && hubData.width > 0
              ? hubData.width
              : knownDim && knownDim.width > 0
              ? knownDim.width
              : baseSizeRef.current.width
          );
          const adjBaseH = Math.max(
            1,
            hubData && hubData.height > 0
              ? hubData.height
              : knownDim && knownDim.height > 0
              ? knownDim.height
              : baseSizeRef.current.height
          );
          const targetW = Math.max(1, Math.round(adjBaseW * safeRenderScale));
          const targetH = Math.max(1, Math.round(adjBaseH * safeRenderScale));
          if (targetW * targetH > 16_777_216) continue;

          prefetchedTileKeysRef.current.add(adjBaseKey);
          void pageRenderCache.prefetchPdfiumRegion({
            docKey,
            revision: docRevision,
            pageIndex: adjPage - 1,
            widthPx: targetW,
            heightPx: targetH,
            priority: 1,
          });
        }
        return;
      }

      // Case A: Tile mode active — enqueue viewport-matched 512px tiles per adjacent page, ordered center-out
      const { visibleNow, vpBaseW, vpBaseH, rawScale, cellPt, maxTileCanvasDimPx } = options;
      const container = containerRef.current;
      const vpEl = container?.closest('[data-pdf-viewport="true"]') as HTMLElement | null;
      const activeScale = Math.max(0.01, effectiveRenderScaleRef.current);
      const vpRect = vpEl ? vpEl.getBoundingClientRect() : null;
      const pageRect = container ? container.getBoundingClientRect() : null;
      const vpHeightPt = vpRect
        ? vpRect.height / activeScale
        : Math.max(cellPt, visibleNow.bottomPt - visibleNow.yPt);

      for (const adjPage of adjacentTargets) {
        const hubData = getPageUniversalData(docKey, docRevision, adjPage);
        const knownDim = pageRenderCache.getKnownPageDimensions(docKey, adjPage);
        const adjBaseW = Math.max(
          1,
          hubData && hubData.width > 0
            ? hubData.width
            : knownDim && knownDim.width > 0
            ? knownDim.width
            : baseSizeRef.current.width
        );
        const adjBaseH = Math.max(
          1,
          hubData && hubData.height > 0
            ? hubData.height
            : knownDim && knownDim.height > 0
            ? knownDim.height
            : baseSizeRef.current.height
        );
        const adjMaxDim = Math.max(1, adjBaseW, adjBaseH);
        const adjResolvedMaxDimPx = pageRenderCache.resolveSinglePassMaxDimPx(
          adjBaseW,
          adjBaseH,
          rawScale,
          defaultBaseMaxDimPx
        );
        const adjBaseSafe =
          adjMaxDim * rawScale > adjResolvedMaxDimPx
            ? adjResolvedMaxDimPx / adjMaxDim
            : rawScale;
        if (rawScale <= adjBaseSafe * 1.05) continue;

        const scaleX = adjBaseW / Math.max(1, vpBaseW);
        const scaleY = adjBaseH / Math.max(1, vpBaseH);

        let adjVisXPt: number;
        let adjVisRightPt: number;
        if (vpRect && pageRect && vpRect.width > 0) {
          const curPanPx =
            vpRect.left + vpRect.width * 0.5 - (pageRect.left + pageRect.width * 0.5);
          const adjMaxPanPx = Math.max(0, (adjBaseW * activeScale - vpRect.width) * 0.5);
          const adjPanPx =
            adjMaxPanPx > 0 ? Math.max(-adjMaxPanPx, Math.min(adjMaxPanPx, curPanPx)) : 0;
          const vpWidthPt = vpRect.width / activeScale;
          const mappedCenterXPt = adjBaseW * 0.5 + adjPanPx / activeScale;
          adjVisXPt = Math.max(0, mappedCenterXPt - vpWidthPt * 0.5);
          adjVisRightPt = Math.min(adjBaseW, mappedCenterXPt + vpWidthPt * 0.5);
        } else {
          adjVisXPt = Math.max(0, Math.min(adjBaseW, visibleNow.xPt * scaleX));
          adjVisRightPt = Math.max(adjVisXPt, Math.min(adjBaseW, visibleNow.rightPt * scaleX));
        }

        let adjVisYPt: number;
        let adjVisBottomPt: number;
        if (adjPage === pageNumber + 1 && vpBaseH - visibleNow.bottomPt <= cellPt * 2) {
          adjVisYPt = 0;
          adjVisBottomPt = Math.min(adjBaseH, Math.max(cellPt, vpHeightPt));
        } else if (adjPage === pageNumber - 1 && visibleNow.yPt <= cellPt * 2) {
          adjVisBottomPt = adjBaseH;
          adjVisYPt = Math.max(0, adjBaseH - Math.max(cellPt, vpHeightPt));
        } else {
          adjVisYPt = Math.max(0, Math.min(adjBaseH, visibleNow.yPt * scaleY));
          adjVisBottomPt = Math.max(adjVisYPt, Math.min(adjBaseH, visibleNow.bottomPt * scaleY));
        }
        if (adjVisRightPt <= adjVisXPt + 1 || adjVisBottomPt <= adjVisYPt + 1) continue;

        const adjMaxGx = Math.max(0, Math.ceil(adjBaseW / cellPt) - 1);
        const adjMaxGy = Math.max(0, Math.ceil(adjBaseH / cellPt) - 1);
        const adjMinGx = Math.max(0, Math.min(adjMaxGx, Math.floor(adjVisXPt / cellPt)));
        const adjVisMaxGx = Math.max(
          adjMinGx,
          Math.min(adjMaxGx, Math.floor(Math.max(0, adjVisRightPt - 0.5) / cellPt))
        );
        const adjMinGy = Math.max(0, Math.min(adjMaxGy, Math.floor(adjVisYPt / cellPt)));
        const adjVisMaxGy = Math.max(
          adjMinGy,
          Math.min(adjMaxGy, Math.floor(Math.max(0, adjVisBottomPt - 0.5) / cellPt))
        );
        const visibleViewportTileCount =
          (adjVisMaxGx - adjMinGx + 1) * (adjVisMaxGy - adjMinGy + 1);
        const maxAdjacentTilesPerPage = Math.max(8, Math.min(16, visibleViewportTileCount));

        const adjCenterXPt = (adjVisXPt + adjVisRightPt) * 0.5;
        const adjCenterYPt = (adjVisYPt + adjVisBottomPt) * 0.5;
        const adjCandidates: Array<{
          gx: number;
          gy: number;
          xPt: number;
          yPt: number;
          wPt: number;
          hPt: number;
          distSq: number;
        }> = [];

        for (let gy = adjMinGy; gy <= adjVisMaxGy; gy++) {
          for (let gx = adjMinGx; gx <= adjVisMaxGx; gx++) {
            const adjKey = `adj:${adjPage}:${gx}:${gy}`;
            if (prefetchedTileKeysRef.current.has(adjKey)) {
              continue;
            }
            const xPt = gx * cellPt;
            const yPt = gy * cellPt;
            const rightPt = Math.min(adjBaseW, (gx + 1) * cellPt);
            const bottomPt = Math.min(adjBaseH, (gy + 1) * cellPt);
            const wPt = Math.max(0, rightPt - xPt);
            const hPt = Math.max(0, bottomPt - yPt);
            if (wPt <= 1 || hPt <= 1) continue;

            const dx = xPt + wPt * 0.5 - adjCenterXPt;
            const dy = yPt + hPt * 0.5 - adjCenterYPt;
            adjCandidates.push({
              gx,
              gy,
              xPt,
              yPt,
              wPt,
              hPt,
              distSq: dx * dx + dy * dy,
            });
          }
        }

        adjCandidates.sort((a, b) => a.distSq - b.distSq);
        const adjBatch = adjCandidates.slice(0, maxAdjacentTilesPerPage);

        for (let i = 0; i < adjBatch.length; i++) {
          const item = adjBatch[i];
          const maxTileDimPt = Math.max(1, item.wPt, item.hPt);
          const tileScale =
            maxTileDimPt * rawScale > maxTileCanvasDimPx
              ? maxTileCanvasDimPx / maxTileDimPt
              : rawScale;
          if (tileScale <= adjBaseSafe * 1.02) continue;

          const { fullPageW, fullPageH, clipX, clipY, clipW, clipH } =
            computeEdgeSnappedTileClip(
              item.xPt,
              item.yPt,
              item.xPt + item.wPt,
              item.yPt + item.hPt,
              adjBaseW,
              adjBaseH,
              tileScale
            );

          prefetchedTileKeysRef.current.add(`adj:${adjPage}:${item.gx}:${item.gy}`);
          void pageRenderCache.prefetchPdfiumRegion({
            docKey,
            revision: docRevision,
            pageIndex: adjPage - 1,
            widthPx: fullPageW,
            heightPx: fullPageH,
            clipX,
            clipY,
            clipW,
            clipH,
            priority: 1,
          });
        }
      }
    },
    [docKey, docRevision, pageNumber, defaultBaseMaxDimPx]
  );

  // Render PDF canvas at debounced zoom + DPR using pooled foreground scratch canvas (zero black flash)
  useEffect(() => {
    const cancelSignal = { cancelled: false };
    let renderTask: pdfjsLib.RenderTask | null = null;
    let cleanupWaitListeners: (() => void) | null = null;
    const pageKey = `${docKey}:${docRevision}:${pageNumber}`;

    const notifyRenderProblem = (message: string) => {
      const liveDoc = pdfDocRef.current;
      if (reportedRenderErrorDocRef.current === liveDoc && liveDoc !== null) return;
      reportedRenderErrorDocRef.current = liveDoc;
      if (onRenderErrorRef.current) {
        onRenderErrorRef.current(pageNumber, message);
      } else {
        onSanitizationNoticeRef.current(message);
      }
    };

    const markPrimaryComplete = () => {
      if (isPrimaryPageRef.current) {
        onPrimaryRenderCompleteRef.current?.(pageNumber, effectiveRenderScale);
      }
    };

    async function renderPageCanvas() {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const liveDocAtStart = pdfDocRef.current;
      const desktopPdfiumAvailable =
        pageRenderCache.isPdfiumAvailable() || Boolean(getDesktopBridge()?.renderPageRgba);
      let pdfiumRegistered =
        pageNumber >= 1 &&
        Boolean(docKey) &&
        pageRenderCache.isPdfiumDocRegistered(docKey, docRevision);
      let canRenderViaPdfium =
        pdfiumRegistered &&
        baseSizeRef.current.width > 0 &&
        baseSizeRef.current.height > 0;
      const canAwaitPdfium =
        desktopPdfiumAvailable &&
        pageNumber >= 1 &&
        Boolean(docKey) &&
        baseSizeRef.current.width > 0 &&
        baseSizeRef.current.height > 0;
      const hasValidPdfDoc =
        liveDocAtStart !== null &&
        !isPdfDocDestroyed(liveDocAtStart) &&
        pageNumber >= 1 &&
        pageNumber <= (liveDocAtStart.numPages || 0);
      if (!hasValidPdfDoc && !canRenderViaPdfium && !canAwaitPdfium) {
        return;
      }

      if (
        hasPaintedPageKeyRef.current === pageKey &&
        hasPaintedDocRef.current === null &&
        liveDocAtStart !== null
      ) {
        hasPaintedDocRef.current = liveDocAtStart;
      } else if (
        hasPaintedPageKeyRef.current !== pageKey ||
        (hasPaintedDocRef.current !== null &&
          liveDocAtStart !== null &&
          hasPaintedDocRef.current !== liveDocAtStart)
      ) {
        lastBaseRenderedScaleRef.current = 0;
      }
      const isPaintedForCurrentDoc = () => {
        if (hasPaintedPageKeyRef.current !== pageKey) return false;
        if (canvas.width === 0 || canvas.height === 0) return false;
        const curDoc = pdfDocRef.current;
        if (hasPaintedDocRef.current === null && curDoc !== null) {
          hasPaintedDocRef.current = curDoc;
        }
        if (
          baseSizeRef.current.width > 0 &&
          baseSizeRef.current.height > 0
        ) {
          const curAspect = canvas.width / Math.max(1, canvas.height);
          const expectedAspect =
            baseSizeRef.current.width / Math.max(1, baseSizeRef.current.height);
          if (Math.abs(curAspect - expectedAspect) / Math.max(0.01, expectedAspect) > 0.02) {
            return false;
          }
        }
        return hasPaintedDocRef.current === curDoc || hasPaintedDocRef.current === null;
      };

      // Fast-path: if this page is already painted for the current pdfDoc AND tile mode is active,
      // skip re-rendering the full base canvas so the Hi-DPI viewport tile gets exclusive worker access!
      const dprEst = Math.min(
        maxTileDpr,
        typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
      );
      const rawScaleEst = effectiveRenderScale * dprEst;
      const maxDimEst = Math.max(1, baseSizeRef.current.width, baseSizeRef.current.height);
      const baseSafeEst =
        maxDimEst * rawScaleEst > baseMaxDimPx ? baseMaxDimPx / maxDimEst : rawScaleEst;
      const triageEst = pageTriageRef.current;
      const isPureScanEst = Boolean(
        triageEst &&
          triageEst.hasImages &&
          !triageEst.hasNativeText &&
          baseSnapTargetsRef.current !== EMPTY_TARGETS &&
          baseSnapTargetsRef.current.vectorLines.length === 0
      );
      if (
        isPaintedForCurrentDoc() &&
        rawScaleEst > baseSafeEst * 1.05 &&
        !isPureScanEst
      ) {
        setCanvasPaintedNonce((n) => (n === 0 ? 1 : n));
        return;
      }

      // Skip if base canvas already rendered at this exact scale for this pageKey & pdfDoc
      if (
        isPaintedForCurrentDoc() &&
        Math.abs(lastBaseRenderedScaleRef.current - baseSafeEst) < 0.005
      ) {
        markPrimaryComplete();
        if (rawScaleEst <= baseSafeEst * 1.05 || isPureScanEst) {
          prefetchAdjacentPagesAtZoom({
            mode: 'base',
            safeRenderScale: lastBaseRenderedScaleRef.current,
          });
        }
        return;
      }

      let localScratch: LocalForegroundScratchCanvas | null = null;
      let pdfiumBitmap: ImageBitmap | null = null;
      let releaseForegroundSlot: (() => void) | null = null;
      let pdfiumRegistrationFailed = false;
      isCanvasRenderInFlightRef.current = true;
      try {
        let page: pdfjsLib.PDFPageProxy | null = null;
        let baseVp: { width: number; height: number } = {
          width: baseSizeRef.current.width,
          height: baseSizeRef.current.height,
        };
        if (desktopPdfiumAvailable && !pdfiumRegistered && Boolean(docKey) && pageNumber >= 1) {
          const registeredAfterWait = await pageRenderCache.waitForPdfiumDocRegistered(
            docKey,
            docRevision
          );
          if (cancelSignal.cancelled) return;
          if (registeredAfterWait) {
            pdfiumRegistered = true;
            baseVp = {
              width: baseSizeRef.current.width,
              height: baseSizeRef.current.height,
            };
            canRenderViaPdfium = baseVp.width > 0 && baseVp.height > 0;
          } else {
            pdfiumRegistrationFailed = true;
          }
        }
        const liveDocForMeta = pdfDocRef.current;
        const allowPdfJsMetaFallback = !desktopPdfiumAvailable || pdfiumRegistrationFailed;
        if (!canRenderViaPdfium && allowPdfJsMetaFallback && liveDocForMeta !== null) {
          if (
            isPdfDocDestroyed(liveDocForMeta) ||
            pageNumber < 1 ||
            pageNumber > (liveDocForMeta.numPages || 0)
          ) {
            return;
          }
          page = await liveDocForMeta.getPage(pageNumber);
          if (cancelSignal.cancelled) return;
          const liveVp = page.getViewport({ scale: 1 });
          baseVp = { width: liveVp.width, height: liveVp.height };
          if (
            Math.abs(baseVp.width - baseSizeRef.current.width) > 0.5 ||
            Math.abs(baseVp.height - baseSizeRef.current.height) > 0.5
          ) {
            baseSizeRef.current = { width: baseVp.width, height: baseVp.height };
            setBaseSize({ width: baseVp.width, height: baseVp.height });
            onPageDimensions(pageNumber, baseVp.width, baseVp.height, page.rotate || 0);
          }
        } else if (baseVp.width <= 0 || baseVp.height <= 0) {
          return;
        }

        const vpAspect = baseVp.width / Math.max(1, baseVp.height);
        // Never leave a pre-deskew/pre-rotate bitmap stretched inside a changed aspect ratio
        if (!isPaintedForCurrentDoc() && canvas.width > 0 && canvas.height > 0) {
          const curAspect = canvas.width / Math.max(1, canvas.height);
          if (Math.abs(curAspect - vpAspect) / Math.max(0.01, vpAspect) > 0.02) {
            canvas.width = 0;
            canvas.height = 0;
            const tileCanvas = tileCanvasRef.current;
            if (tileCanvas) {
              tileCanvas.style.display = 'none';
              tileCanvas.width = 0;
              tileCanvas.height = 0;
            }
            reportLiveDisplayCanvasGpuBytes();
          }
        }

        const dpr = Math.min(
          maxTileDpr,
          typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
        );
        const rawRenderScale = effectiveRenderScale * dpr;
        const maxDim = Math.max(baseVp.width, baseVp.height);
        const resolvedBaseMaxDimPx = pageRenderCache.resolveSinglePassMaxDimPx(
          baseVp.width,
          baseVp.height,
          rawRenderScale,
          defaultBaseMaxDimPx
        );
        let cappedAtMaxDim = maxDim * rawRenderScale > resolvedBaseMaxDimPx;
        let baseSafeScale = cappedAtMaxDim
          ? resolvedBaseMaxDimPx / Math.max(1, maxDim)
          : rawRenderScale;
        const estW = Math.max(1, Math.round(baseVp.width * baseSafeScale));
        const estH = Math.max(1, Math.round(baseVp.height * baseSafeScale));
        if (estW * estH > 16_777_216) {
          cappedAtMaxDim = maxDim * rawRenderScale > defaultBaseMaxDimPx;
          baseSafeScale = cappedAtMaxDim
            ? defaultBaseMaxDimPx / Math.max(1, maxDim)
            : rawRenderScale;
        }
        let safeRenderScale = baseSafeScale;

        // Scan-only native-DPI cap: pure raster scans do not gain detail above ~2.5x while
        // native text / CAD vector PDFs keep full sharp rendering up to the base cap (and Hi-DPI tile above it).
        const triage = pageTriageRef.current;
        const hasLoadedSnapTargets = baseSnapTargetsRef.current !== EMPTY_TARGETS;
        const isPureScan = Boolean(
          triage &&
            triage.hasImages &&
            !triage.hasNativeText &&
            hasLoadedSnapTargets &&
            baseSnapTargetsRef.current.vectorLines.length === 0
        );
        if (isPureScan) {
          safeRenderScale = Math.min(safeRenderScale, 2.5);
        }

        const isTileModeForScale = rawRenderScale > baseSafeScale * 1.05 && !isPureScan;

        // 1. Instant L1 ImageBitmap hit (<1ms atomic paint onto standard alpha display canvas)
        const cachedL1 = pageRenderCache.getL1Bitmap(docKey, docRevision, pageNumber, safeRenderScale);
        const cachedL1AspectOk =
          cachedL1 !== null &&
          Math.abs(cachedL1.width / Math.max(1, cachedL1.height) - vpAspect) /
            Math.max(0.01, vpAspect) <=
            0.02;
        if (cachedL1 && cachedL1AspectOk) {
          const displayCtx = canvas.getContext('2d');
          if (displayCtx) {
            canvas.width = cachedL1.width;
            canvas.height = cachedL1.height;
            displayCtx.drawImage(cachedL1, 0, 0);
            reportLiveDisplayCanvasGpuBytes();
            if (isPrimaryPageRef.current) {
              pageRenderCache.recordFirstPagePaint(docKey);
            }
          }
          hasPaintedPageKeyRef.current = pageKey;
          hasPaintedDocRef.current = pdfDoc;
          lastBaseRenderedScaleRef.current = safeRenderScale;
          setCanvasPaintedNonce((n) => (n === 0 ? 1 : n));
          if (!isTileModeForScale) {
            markPrimaryComplete();
            prefetchAdjacentPagesAtZoom({ mode: 'base', safeRenderScale });
          }
          return;
        }

        // 2. Instant L2/L3 preview ONLY if this page has not been painted yet for the current pdfDoc;
        // if already painted from a prior zoom level, leave display canvas untouched for smooth CSS scaling.
        if (!isPaintedForCurrentDoc()) {
          const syncPreview = pageRenderCache.getCachedPreviewBlobSync(
            docKey,
            docRevision,
            pageNumber
          );
          const previewBlob =
            syncPreview ?? (await pageRenderCache.getPreviewBlob(docKey, docRevision, pageNumber));
          if (cancelSignal.cancelled) return;

          if (previewBlob && typeof createImageBitmap === 'function') {
            let previewBitmap: ImageBitmap | null = null;
            try {
              const knownL2Dims = pageRenderCache.getL2PreviewDimensions(
                docKey,
                docRevision,
                pageNumber
              );
              if (knownL2Dims && Math.max(knownL2Dims.width, knownL2Dims.height) > baseMaxDimPx) {
                const ratio = baseMaxDimPx / Math.max(1, knownL2Dims.width, knownL2Dims.height);
                previewBitmap = await createImageBitmap(previewBlob, {
                  resizeWidth: Math.max(1, Math.round(knownL2Dims.width * ratio)),
                  resizeHeight: Math.max(1, Math.round(knownL2Dims.height * ratio)),
                  resizeQuality: 'high',
                });
              } else {
                previewBitmap = await createImageBitmap(previewBlob);
                const maxBmpDim = Math.max(previewBitmap.width, previewBitmap.height);
                if (maxBmpDim > baseMaxDimPx) {
                  const ratio = baseMaxDimPx / maxBmpDim;
                  const targetW = Math.max(1, Math.round(previewBitmap.width * ratio));
                  const targetH = Math.max(1, Math.round(previewBitmap.height * ratio));
                  try {
                    previewBitmap.close();
                  } catch {
                    // ignore
                  }
                  previewBitmap = await createImageBitmap(previewBlob, {
                    resizeWidth: targetW,
                    resizeHeight: targetH,
                    resizeQuality: 'high',
                  });
                }
              }
              if (!cancelSignal.cancelled && !isPaintedForCurrentDoc()) {
                const displayCtx = canvas.getContext('2d');
                if (displayCtx) {
                  canvas.width = previewBitmap.width;
                  canvas.height = previewBitmap.height;
                  displayCtx.drawImage(previewBitmap, 0, 0);
                  reportLiveDisplayCanvasGpuBytes();
                  hasPaintedPageKeyRef.current = pageKey;
                  hasPaintedDocRef.current = pdfDoc;
                }
              }
            } catch {
              // Ignore preview decode errors
            } finally {
              try {
                previewBitmap?.close();
              } catch {
                // ignore
              }
            }
          }
        }

        // If the page now has a painted backdrop for the current pdfDoc AND tile mode
        // is active, skip the full-page render so the Hi-DPI tile sharpens immediately!
        if (isPaintedForCurrentDoc() && isTileModeForScale) {
          setCanvasPaintedNonce((n) => (n === 0 ? 1 : n));
          return;
        }

        // 3. Prevent ±2 neighbor pages from fighting the active page in PDF.js worker
        if (!isPrimaryPageRef.current) {
          // If zoomed in (>1.5x) and off-screen (>240px outside viewport), defer heavy zoomed
          // full-page renders until scrolled near view or promoted to primary.
          if (
            effectiveRenderScale > 1.5 &&
            computeVisiblePageSlicePt(240) === null
          ) {
            renderDeferredRef.current = true;
            return;
          }

          const delayMs = effectiveRenderScale > 1.5 ? 280 : 110;
          isNeighborDelayWaitingRef.current = true;
          const abortedDuringWait = await new Promise<boolean>((resolve) => {
            const vpEl = containerRef.current?.closest(
              '[data-pdf-viewport="true"]'
            ) as HTMLElement | null;
            let done = false;
            let timer = 0;
            const finish = (aborted: boolean) => {
              if (done) return;
              done = true;
              window.clearTimeout(timer);
              vpEl?.removeEventListener('scroll', onActivity);
              vpEl?.removeEventListener('hez-viewport-pan', onActivity);
              vpEl?.removeEventListener('wheel', onActivity);
              cleanupWaitListeners = null;
              resolve(aborted);
            };
            const onActivity = () => {
              if (effectiveRenderScale <= 1.5) return;
              // Abort only if this page scrolled off-screen; while visible/nearby, debounce
              // the wait so scrolling onto a page never permanently drops its render.
              if (computeVisiblePageSlicePt(320) === null) {
                finish(true);
              } else {
                window.clearTimeout(timer);
                timer = window.setTimeout(() => finish(false), delayMs);
              }
            };
            timer = window.setTimeout(() => finish(false), delayMs);
            if (effectiveRenderScale > 1.5 && vpEl) {
              vpEl.addEventListener('scroll', onActivity, { passive: true });
              vpEl.addEventListener('hez-viewport-pan', onActivity);
              vpEl.addEventListener('wheel', onActivity, { passive: true });
            }
            cleanupWaitListeners = () => finish(true);
          });
          isNeighborDelayWaitingRef.current = false;
          if (cancelSignal.cancelled) return;
          if (abortedDuringWait) {
            renderDeferredRef.current = true;
            return;
          }
        }
        renderDeferredRef.current = false;

        // 4. Serialized foreground render lock (1 visible page at a time; primary page jumps queue)
        releaseForegroundSlot = await pageRenderCache.acquireForegroundRenderSlot(
          isPrimaryPageRef.current,
          cancelSignal
        );
        if (cancelSignal.cancelled) return;

        // Offscreen double-buffered CPU-safe render (C++ PDFium primary on desktop, PDF.js fallback)
        const targetW = Math.max(1, Math.round(baseVp.width * safeRenderScale));
        const targetH = Math.max(1, Math.round(baseVp.height * safeRenderScale));
        const baseRenderStart = performance.now();

        let renderedViaPdfium = false;
        let pdfiumExplicitlyFailed = pdfiumRegistrationFailed;
        if (await pageRenderCache.waitForPdfiumDocRegistered(docKey, docRevision)) {
          if (cancelSignal.cancelled) return;
          try {
            pdfiumBitmap = await renderPageToImageBitmapViaPdfium({
              docKey,
              revision: docRevision,
              pageIndex: pageNumber - 1,
              widthPx: targetW,
              heightPx: targetH,
              tier: 'fg',
            });
            pageRenderCache.recordPdfiumRender();
            if (cancelSignal.cancelled) {
              // If the render was superseded by a fit-scale adjustment before the canvas ever painted
              // for this exact (docKey, docRevision, pageNumber), paint the bitmap immediately as a
              // 1st-paint backdrop so the page never stays blank white while the new scale renders.
              if (
                hasPaintedPageKeyRef.current !== pageKey &&
                docKeyRef.current === docKey &&
                docRevisionRef.current === docRevision &&
                pageNumberRef.current === pageNumber
              ) {
                const displayCtx = canvas.getContext('2d');
                if (displayCtx) {
                  canvas.width = pdfiumBitmap.width;
                  canvas.height = pdfiumBitmap.height;
                  displayCtx.drawImage(pdfiumBitmap, 0, 0);
                  reportLiveDisplayCanvasGpuBytes();
                  if (isPrimaryPageRef.current) {
                    pageRenderCache.recordFirstPagePaint(docKey);
                  }
                  hasPaintedPageKeyRef.current = pageKey;
                  hasPaintedDocRef.current = pdfDocRef.current;
                }
              }
              return;
            }

            const displayCtx = canvas.getContext('2d');
            if (!displayCtx) return;
            canvas.width = pdfiumBitmap.width;
            canvas.height = pdfiumBitmap.height;
            displayCtx.drawImage(pdfiumBitmap, 0, 0);
            pageRenderCache.recordPageRenderDuration(
              docKey,
              pageNumber,
              performance.now() - baseRenderStart
            );
            reportLiveDisplayCanvasGpuBytes();
            if (isPrimaryPageRef.current) {
              pageRenderCache.recordFirstPagePaint(docKey);
            }
            hasPaintedPageKeyRef.current = pageKey;
            hasPaintedDocRef.current = pdfDocRef.current;
            lastBaseRenderedScaleRef.current = safeRenderScale;

            setCanvasPaintedNonce((n) => (n === 0 ? 1 : n));
            if (!isTileModeForScale) {
              markPrimaryComplete();
            }
            const bmpForL1 = pdfiumBitmap;
            pdfiumBitmap = null;
            pageRenderCache.putL1Bitmap(
              docKey,
              docRevision,
              pageNumber,
              bmpForL1,
              safeRenderScale,
              undefined,
              {
                cappedAtMaxDim: cappedAtMaxDim || safeRenderScale < rawRenderScale - 0.001,
                targetActiveScale: effectiveRenderScale,
              }
            );
            checkedBlankWhiteDocRef.current = pdfDocRef.current;
            renderedViaPdfium = true;
            if (!isTileModeForScale) {
              prefetchAdjacentPagesAtZoom({ mode: 'base', safeRenderScale });
            }
          } catch (pdfiumErr) {
            if (pdfiumBitmap) {
              try {
                pdfiumBitmap.close();
              } catch {
                // ignore
              }
              pdfiumBitmap = null;
            }
            if (isPdfiumRevisionMismatchError(pdfiumErr)) {
              schedulePdfiumRevisionRetry(docKey, docRevision);
              return;
            }
            pdfiumExplicitlyFailed = true;
            if (!cancelSignal.cancelled) {
              const context = `base-page p${pageNumber} (${docKey} r${docRevision})`;
              console.warn('[HezPDF][PDFium fallback]', context, pdfiumErr);
              pageRenderCache.recordPdfJsFallback(context, pdfiumErr);
              if (!pdfDocRef.current) {
                needsPdfJsFallbackAfterHydrationRef.current = true;
              }
            }
          }
        } else if (desktopPdfiumAvailable && !cancelSignal.cancelled) {
          pdfiumExplicitlyFailed = true;
          const context = `base-page p${pageNumber}`;
          pageRenderCache.warnPdfiumDocNotRegistered(docKey, docRevision, context);
          pageRenderCache.recordPdfJsFallback(`PDFium skipped - doc not registered (${context})`);
          if (!pdfDocRef.current) {
            needsPdfJsFallbackAfterHydrationRef.current = true;
          }
        }

        if (!renderedViaPdfium) {
          if (desktopPdfiumAvailable && !pdfiumExplicitlyFailed) {
            return;
          }
          const liveFallbackDoc =
            pdfDocRef.current && !isPdfDocDestroyed(pdfDocRef.current)
              ? pdfDocRef.current
              : null;
          const fallbackDoc = desktopPdfiumAvailable
            ? liveFallbackDoc
            : liveFallbackDoc ??
              (await ensurePdfJsDoc(docKey, `base-page-render-fallback:p${pageNumber}`));
          if (
            cancelSignal.cancelled ||
            !fallbackDoc ||
            isPdfDocDestroyed(fallbackDoc) ||
            pageNumber < 1 ||
            pageNumber > (fallbackDoc.numPages || 0)
          ) {
            return;
          }
          if (!page) {
            page = await fallbackDoc.getPage(pageNumber);
            if (cancelSignal.cancelled) return;
          }
          const renderVp = page.getViewport({ scale: safeRenderScale });
          const fallbackW = Math.max(1, Math.round(renderVp.width));
          const fallbackH = Math.max(1, Math.round(renderVp.height));
          localScratch = createLocalForegroundScratchCanvas(fallbackW, fallbackH);
          if (!localScratch) return;
          const scratchCanvas = localScratch.canvas;
          const offCtx = scratchCanvas.getContext('2d', { alpha: false, willReadFrequently: true });
          if (!offCtx) return;
          resetCanvasContext2D(offCtx);
          offCtx.fillStyle = '#FFFFFF';
          offCtx.fillRect(0, 0, fallbackW, fallbackH);

          renderTask = page.render({
            canvas: scratchCanvas,
            canvasContext: offCtx,
            viewport: renderVp,
          });
          await renderTask.promise;
          if (cancelSignal.cancelled) return;
          pageRenderCache.recordPageRenderDuration(
            docKey,
            pageNumber,
            performance.now() - baseRenderStart
          );

          const displayCtx = canvas.getContext('2d');
          if (!displayCtx) return;
          canvas.width = scratchCanvas.width;
          canvas.height = scratchCanvas.height;
          displayCtx.drawImage(scratchCanvas, 0, 0);
          reportLiveDisplayCanvasGpuBytes();
          if (isPrimaryPageRef.current) {
            pageRenderCache.recordFirstPagePaint(docKey);
          }
          hasPaintedPageKeyRef.current = pageKey;
          hasPaintedDocRef.current = fallbackDoc;
          lastBaseRenderedScaleRef.current = safeRenderScale;

          setCanvasPaintedNonce((n) => (n === 0 ? 1 : n));
          if (!isTileModeForScale) {
            markPrimaryComplete();
          }
          // Snapshot L1 from display canvas so local scratch canvas can be disposed immediately
          void pageRenderCache.putL1FromCanvas(
            docKey,
            docRevision,
            pageNumber,
            canvas,
            safeRenderScale,
            undefined,
            {
              cappedAtMaxDim: cappedAtMaxDim || safeRenderScale < rawRenderScale - 0.001,
              targetActiveScale: effectiveRenderScale,
            }
          );

          // Check for blank-white image failures at most once per (pdfDoc, pageNumber) and only
          // when the page has no native text.
          if (checkedBlankWhiteDocRef.current !== fallbackDoc) {
            const latestTriage = pageTriageRef.current;
            const hasNativeText =
              Boolean(latestTriage?.hasNativeText) || textSpansRef.current.length > 0;
            if (!hasNativeText && (!latestTriage || latestTriage.hasImages)) {
              checkedBlankWhiteDocRef.current = fallbackDoc;
              if (isCanvasCompletelyBlankWhite(offCtx, fallbackW, fallbackH)) {
                const warnMsg = `Page ${pageNumber} image stream (JBIG2/CCITT/JPX) rendered blank.`;
                console.warn(warnMsg);
                notifyRenderProblem(warnMsg);
              }
            } else if (hasNativeText) {
              checkedBlankWhiteDocRef.current = fallbackDoc;
            }
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!cancelSignal.cancelled && !/cancelled/i.test(msg)) {
          console.error(`PDF canvas render failed on page ${pageNumber}:`, err);
          notifyRenderProblem(`Page ${pageNumber} failed to render: ${msg}`);
        }
      } finally {
        isCanvasRenderInFlightRef.current = false;
        isNeighborDelayWaitingRef.current = false;
        if (pdfiumBitmap) {
          try {
            pdfiumBitmap.close();
          } catch {
            // ignore
          }
          pdfiumBitmap = null;
        }
        if (localScratch) {
          localScratch.dispose();
          localScratch = null;
        }
        if (releaseForegroundSlot) {
          releaseForegroundSlot();
          releaseForegroundSlot = null;
        }
        if (!cancelSignal.cancelled) {
          setCanvasPaintedNonce((n) => (n === 0 ? 1 : n));
        }
      }
    }

    void renderPageCanvas();
    return () => {
      cancelSignal.cancelled = true;
      isCanvasRenderInFlightRef.current = false;
      isNeighborDelayWaitingRef.current = false;
      cleanupWaitListeners?.();
      try {
        renderTask?.cancel();
      } catch {
        // ignore
      }
    };
  }, [
    renderDocDep,
    pdfiumFallbackNonce,
    pdfiumRevRetryNonce,
    visibilityRenderNonce,
    pageNumber,
    effectiveRenderScale,
    baseMaxDimPx,
    defaultBaseMaxDimPx,
    maxTileDpr,
    docKey,
    docRevision,
    baseSize.width,
    baseSize.height,
    computeVisiblePageSlicePt,
    reportLiveDisplayCanvasGpuBytes,
    prefetchAdjacentPagesAtZoom,
    contextRecoveryNonce,
    schedulePdfiumRevisionRetry,
  ]);

  // Wake up any unrendered, canvas-evicted, or scroll-deferred page as soon as it enters/approaches the viewport
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const pageKey = `${docKey}:${docRevision}:${pageNumber}`;
    const rootEl = el.closest('[data-pdf-viewport="true"]') as HTMLElement | null;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          if (isCanvasRenderInFlightRef.current) break;
          const canvas = canvasRef.current;
          const isCanvasMissingPixels = !canvas || canvas.width === 0 || canvas.height === 0;
          const isUnpaintedForPage = hasPaintedPageKeyRef.current !== pageKey;
          if (isUnpaintedForPage || isCanvasMissingPixels || renderDeferredRef.current) {
            setVisibilityRenderNonce((n) => n + 1);
          }
          break;
        }
      },
      {
        root: rootEl,
        rootMargin: '400px 0px',
        threshold: 0,
      }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [docKey, docRevision, pageNumber]);

  // Immediately wake up an unpainted, deferred, or neighbor-waiting page when scrolling promotes it to primary
  const prevPrimaryForWakeRef = useRef<boolean>(isPrimaryPage);
  useEffect(() => {
    const becamePrimary = isPrimaryPage && !prevPrimaryForWakeRef.current;
    prevPrimaryForWakeRef.current = isPrimaryPage;
    if (!becamePrimary) return;
    const pageKey = `${docKey}:${docRevision}:${pageNumber}`;
    const canvas = canvasRef.current;
    const isCanvasMissingPixels = !canvas || canvas.width === 0 || canvas.height === 0;
    const isUnpaintedForPage = hasPaintedPageKeyRef.current !== pageKey;
    if (
      renderDeferredRef.current ||
      isNeighborDelayWaitingRef.current ||
      (!isCanvasRenderInFlightRef.current && (isUnpaintedForPage || isCanvasMissingPixels))
    ) {
      setVisibilityRenderNonce((n) => n + 1);
    }
  }, [isPrimaryPage, docKey, docRevision, pageNumber]);

  // Recover automatically if Chromium ever resets/drops the 2D canvas GPU context
  useEffect(() => {
    const baseCanvas = canvasRef.current;
    const tileCanvas = tileCanvasRef.current;
    if (!baseCanvas && !tileCanvas) return;

    const handleContextLost = (e: Event) => {
      e.preventDefault();
      pageRenderCache.notifyGpuContextLost();
    };

    const handleContextRestored = () => {
      hasPaintedPageKeyRef.current = null;
      hasPaintedDocRef.current = null;
      lastBaseRenderedScaleRef.current = 0;
      renderedTileMetaRef.current = null;
      tileRectPctRef.current = null;
      for (const entry of zoomTileCacheRef.current.values()) {
        try {
          entry.bitmap.close();
        } catch {
          // ignore
        }
      }
      zoomTileCacheRef.current.clear();
      for (const entry of inspectTileCacheRef.current.values()) {
        try {
          entry.bitmap.close();
        } catch {
          // ignore
        }
      }
      inspectTileCacheRef.current.clear();
      inspectCacheScopeRef.current = '';
      inspectCacheScaleRef.current = 0;
      inspectCacheDocRef.current = null;
      for (let i = 0; i < fallbackMipmapTilesRef.current.length; i++) {
        try {
          fallbackMipmapTilesRef.current[i].bitmap.close();
        } catch {
          // ignore
        }
      }
      fallbackMipmapTilesRef.current = [];
      zoomTileCacheScopeRef.current = '';
      zoomTileCachePageKeyRef.current = '';
      zoomTileCacheDocRef.current = null;
      reportZoomTilesGpuBytes();
      reportLiveDisplayCanvasGpuBytes();
      pageRenderCache.invalidatePageL1(docKey, docRevision, pageNumber);
      setContextRecoveryNonce((n) => n + 1);
    };

    baseCanvas?.addEventListener('contextlost', handleContextLost);
    baseCanvas?.addEventListener('contextrestored', handleContextRestored);
    tileCanvas?.addEventListener('contextlost', handleContextLost);
    tileCanvas?.addEventListener('contextrestored', handleContextRestored);
    return () => {
      baseCanvas?.removeEventListener('contextlost', handleContextLost);
      baseCanvas?.removeEventListener('contextrestored', handleContextRestored);
      tileCanvas?.removeEventListener('contextlost', handleContextLost);
      tileCanvas?.removeEventListener('contextrestored', handleContextRestored);
    };
  }, [docKey, docRevision, pageNumber, reportZoomTilesGpuBytes, reportLiveDisplayCanvasGpuBytes]);

  // Drop stale off-screen PDFium tile prefetch jobs immediately when zoom scale changes, page changes, or primary status ends
  useEffect(() => {
    if (!isPrimaryPage || !docKey) return;
    activePrefetchOwnerId = instanceIdRef.current;
    return () => {
      if (prefetchSettleTimerRef.current !== null) {
        window.clearTimeout(prefetchSettleTimerRef.current);
        prefetchSettleTimerRef.current = null;
      }
      prefetchedTileKeysRef.current.clear();
      void pageRenderCache.cancelPdfiumPrefetch(docKey);
    };
  }, [docKey, docRevision, pageNumber, scale, effectiveRenderScale, isPrimaryPage]);

  // Aggressive GPU & Worker 1 teardown on unmount
  useEffect(() => {
    return () => {
      if (prefetchSettleTimerRef.current !== null) {
        window.clearTimeout(prefetchSettleTimerRef.current);
        prefetchSettleTimerRef.current = null;
      }
      prefetchedTileKeysRef.current.clear();
      if (activePrefetchOwnerId === instanceIdRef.current || isPrimaryPageRef.current) {
        if (activePrefetchOwnerId === instanceIdRef.current) {
          activePrefetchOwnerId = null;
        }
        if (docKeyRef.current) {
          void pageRenderCache.cancelPdfiumPrefetch(docKeyRef.current);
        }
      }
      if (zoomTileCacheRef.current.size > 0) {
        const meta = zoomTileCacheMetaRef.current;
        if (meta && meta.revision === pageRenderCache.getTabRevision(meta.tabId)) {
          pageRenderCache.stashGpuZoomTiles(
            meta.tabId,
            meta.revision,
            meta.pageNumber,
            meta.scale,
            zoomTileCacheRef.current.values(),
            false
          );
        } else {
          for (const entry of zoomTileCacheRef.current.values()) {
            try {
              entry.bitmap.close();
            } catch {
              // ignore
            }
          }
        }
        zoomTileCacheRef.current.clear();
      }
      zoomTileCacheMetaRef.current = null;
      if (inspectTileCacheRef.current.size > 0) {
        const inspectMeta = inspectTileCacheMetaRef.current;
        if (
          inspectMeta &&
          inspectMeta.revision === pageRenderCache.getTabRevision(inspectMeta.tabId)
        ) {
          pageRenderCache.stashGpuZoomTiles(
            inspectMeta.tabId,
            inspectMeta.revision,
            inspectMeta.pageNumber,
            inspectMeta.scale,
            inspectTileCacheRef.current.values(),
            true
          );
        } else {
          for (const entry of inspectTileCacheRef.current.values()) {
            try {
              entry.bitmap.close();
            } catch {
              // ignore
            }
          }
        }
        inspectTileCacheRef.current.clear();
      }
      inspectTileCacheMetaRef.current = null;
      inspectCacheScopeRef.current = '';
      inspectCacheScaleRef.current = 0;
      inspectCacheDocRef.current = null;
      for (let i = 0; i < fallbackMipmapTilesRef.current.length; i++) {
        try {
          fallbackMipmapTilesRef.current[i].bitmap.close();
        } catch {
          // ignore
        }
      }
      fallbackMipmapTilesRef.current = [];
      zoomTileCacheScopeRef.current = '';
      zoomTileCachePageKeyRef.current = '';
      zoomTileCacheDocRef.current = null;
      if (activeZoomTilesOwnerId === instanceIdRef.current) {
        activeZoomTilesOwnerId = null;
        pageRenderCache.reportExternalGpuBytes('zoom-tiles', 0);
      }
      if (canvasRef.current) {
        canvasRef.current.width = 0;
        canvasRef.current.height = 0;
      }
      if (tileCanvasRef.current) {
        tileCanvasRef.current.width = 0;
        tileCanvasRef.current.height = 0;
      }
      if (displayCanvasBucketKeyRef.current) {
        pageRenderCache.reportExternalGpuBytes(displayCanvasBucketKeyRef.current, 0);
        displayCanvasBucketKeyRef.current = '';
      }
      const docToClean = pdfDocRef.current;
      const pageToClean = pageNumberRef.current;
      if (
        docToClean &&
        !isPdfDocDestroyed(docToClean) &&
        pageToClean > 0 &&
        pageToClean <= (docToClean.numPages || 0)
      ) {
        try {
          docToClean
            .getPage(pageToClean)
            .then((p) => {
              try {
                p.cleanup();
              } catch {
                // ignore
              }
            })
            .catch(() => {
              // ignore
            });
        } catch {
          // ignore if PDF.js document/transport was destroyed during unmount
        }
      }
    };
  }, []);

  // Render Hi-DPI viewport tiles using pooled scratch canvas, Mipmap fallback across zoom changes,
  // Center-Out uniform 2x2 chunking, and dynamic unified-GPU-pool LRU eviction.
  useEffect(() => {
    const TILE_CELL_CSS_PX = 512;
    const TILE_PAN_MARGIN_CSS_PX = 220;
    const MAX_TILE_CANVAS_DIM_PX = 2048;
    const MAX_IMAGE_BITMAP_HANDLES = 2048;

    const pageKey = `${docKey}:${docRevision}:${pageNumber}`;
    const cacheScope = `${pageKey}:${effectiveRenderScale.toFixed(4)}`;
    const inspectScope =
      backingInspectScale > 0 ? `${pageKey}:${backingInspectScale.toFixed(4)}` : '';
    let lastCompositeSig = '';

    const getActiveTileMap = () =>
      isAtInspectScale ? inspectTileCacheRef.current : zoomTileCacheRef.current;

    const clearInspectTileCache = (preserveAcrossTabSwitch = false) => {
      if (inspectTileCacheRef.current.size > 0) {
        const prevMeta = inspectTileCacheMetaRef.current;
        const canStash =
          preserveAcrossTabSwitch &&
          prevMeta &&
          (prevMeta.tabId !== docKey || prevMeta.pageNumber !== pageNumber || !isPrimaryPage) &&
          prevMeta.revision === pageRenderCache.getTabRevision(prevMeta.tabId);
        if (canStash && prevMeta) {
          pageRenderCache.stashGpuZoomTiles(
            prevMeta.tabId,
            prevMeta.revision,
            prevMeta.pageNumber,
            prevMeta.scale,
            inspectTileCacheRef.current.values(),
            true
          );
        } else {
          for (const entry of inspectTileCacheRef.current.values()) {
            try {
              entry.bitmap.close();
            } catch {
              // ignore
            }
          }
        }
        inspectTileCacheRef.current.clear();
      }
      inspectTileCacheMetaRef.current = null;
      inspectCacheScopeRef.current = '';
      inspectCacheScaleRef.current = 0;
      inspectCacheDocRef.current = null;
    };

    const trimInspectTileCacheToBudget = (budgetBytes: number) => {
      const inspectMap = inspectTileCacheRef.current;
      let inspectBytes = 0;
      for (const entry of inspectMap.values()) {
        inspectBytes += entry.byteSize;
      }
      while (
        (inspectBytes > budgetBytes ||
          zoomTileCacheRef.current.size + inspectMap.size > MAX_IMAGE_BITMAP_HANDLES) &&
        inspectMap.size > 1
      ) {
        let oldestKey: string | null = null;
        let oldestTs = Infinity;
        for (const [k, v] of inspectMap.entries()) {
          if (v.lastUsedAt < oldestTs) {
            oldestTs = v.lastUsedAt;
            oldestKey = k;
          }
        }
        if (!oldestKey) break;
        const victim = inspectMap.get(oldestKey);
        inspectMap.delete(oldestKey);
        if (victim) {
          pageRenderCache.recordZoomTileEviction(1);
          inspectBytes = Math.max(0, inspectBytes - victim.byteSize);
          if (victim.bitmap.width > 0 && victim.bitmap.height > 0 && backingInspectScale > 0) {
            const warmKey = `${docKey}::${docRevision}::${pageNumber}::${backingInspectScale.toFixed(4)}::${victim.gx}:${victim.gy}`;
            void pageRenderCache.putWarmZoomTileFromBitmap(
              warmKey,
              docKey,
              docRevision,
              pageNumber,
              victim.bitmap
            );
          } else {
            try {
              victim.bitmap.close();
            } catch {
              // ignore
            }
          }
        }
      }
    };

    if (
      inspectCacheScopeRef.current &&
      inspectCacheDocRef.current === null &&
      pdfDocRef.current !== null &&
      inspectCacheScopeRef.current.startsWith(`${pageKey}:`)
    ) {
      inspectCacheDocRef.current = pdfDocRef.current;
    }

    const inspectScopeValid =
      isPrimaryPage &&
      backingInspectScale > 0 &&
      (!inspectCacheScopeRef.current ||
        (inspectCacheScopeRef.current.startsWith(`${pageKey}:`) &&
          Math.abs(inspectCacheScaleRef.current - backingInspectScale) <= 0.005 &&
          (inspectCacheDocRef.current === null ||
            pdfDocRef.current === null ||
            inspectCacheDocRef.current === pdfDocRef.current)));

    if (!inspectScopeValid) {
      clearInspectTileCache(true);
      if (isPrimaryPage && backingInspectScale > 0) {
        inspectCacheScopeRef.current = inspectScope;
        inspectCacheScaleRef.current = backingInspectScale;
        inspectCacheDocRef.current = pdfDocRef.current;
        inspectTileCacheMetaRef.current = {
          tabId: docKey,
          revision: docRevision,
          pageNumber,
          scale: backingInspectScale,
        };
      }
    } else if (isPrimaryPage && backingInspectScale > 0) {
      inspectCacheScopeRef.current = inspectScope;
      inspectCacheScaleRef.current = backingInspectScale;
      inspectTileCacheMetaRef.current = {
        tabId: docKey,
        revision: docRevision,
        pageNumber,
        scale: backingInspectScale,
      };
      if (pdfDocRef.current !== null) {
        inspectCacheDocRef.current = pdfDocRef.current;
      }
      if (!isAtInspectScale && inspectTileCacheRef.current.size > 0) {
        const persistentInspectBudget = Math.max(
          24 * 1024 * 1024,
          Math.round(pageRenderCache.getAvailableZoomTileBudgetBytes() * 0.3)
        );
        trimInspectTileCacheToBudget(persistentInspectBudget);
      }
    }

    if (
      isPrimaryPage &&
      backingInspectScale > 0 &&
      inspectTileCacheRef.current.size === 0 &&
      Boolean(docKey)
    ) {
      const restoredInspectTiles = pageRenderCache.takeGpuZoomTiles(
        docKey,
        docRevision,
        pageNumber,
        backingInspectScale,
        true
      );
      if (restoredInspectTiles.length > 0) {
        for (let i = 0; i < restoredInspectTiles.length; i++) {
          const tile = restoredInspectTiles[i];
          if (tile.bitmap.width > 0 && tile.bitmap.height > 0) {
            inspectTileCacheRef.current.set(tile.key, tile);
          }
        }
        inspectTileCacheMetaRef.current = {
          tabId: docKey,
          revision: docRevision,
          pageNumber,
          scale: backingInspectScale,
        };
        reportZoomTilesGpuBytes();
      }
    }

    const clearFallbackMipmaps = () => {
      if (fallbackMipmapTilesRef.current.length === 0) return;
      for (let i = 0; i < fallbackMipmapTilesRef.current.length; i++) {
        try {
          fallbackMipmapTilesRef.current[i].bitmap.close();
        } catch {
          // ignore
        }
      }
      fallbackMipmapTilesRef.current = [];
    };

    const clearZoomTileCache = (alsoClearFallbacks = true, preserveAcrossTabSwitch = false) => {
      if (zoomTileCacheRef.current.size > 0) {
        const prevMeta = zoomTileCacheMetaRef.current;
        const canStash =
          preserveAcrossTabSwitch &&
          prevMeta &&
          (prevMeta.tabId !== docKey ||
            prevMeta.pageNumber !== pageNumber ||
            !isPrimaryPage ||
            !tileModeActive) &&
          prevMeta.revision === pageRenderCache.getTabRevision(prevMeta.tabId);
        if (canStash && prevMeta) {
          pageRenderCache.stashGpuZoomTiles(
            prevMeta.tabId,
            prevMeta.revision,
            prevMeta.pageNumber,
            prevMeta.scale,
            zoomTileCacheRef.current.values(),
            false
          );
        } else {
          for (const entry of zoomTileCacheRef.current.values()) {
            try {
              entry.bitmap.close();
            } catch {
              // ignore
            }
          }
        }
        zoomTileCacheRef.current.clear();
      }
      zoomTileCacheMetaRef.current = null;
      if (alsoClearFallbacks) {
        clearFallbackMipmaps();
      }
      reportZoomTilesGpuBytes();
    };

    const hideTileImperatively = () => {
      lastCompositeSig = '';
      renderedTileMetaRef.current = null;
      tileRectPctRef.current = null;
      const tileCanvas = tileCanvasRef.current;
      if (tileCanvas) {
        if (tileCanvas.style.display !== 'none') {
          tileCanvas.style.display = 'none';
        }
        if (tileCanvas.width > 0 || tileCanvas.height > 0) {
          tileCanvas.width = 0;
          tileCanvas.height = 0;
          reportLiveDisplayCanvasGpuBytes();
        }
      }
    };

    if (!tileModeActive) {
      triggerTileRenderRef.current = null;
      triggerTilePrefetchRef.current = null;
      tryCompositeCachedTilesRef.current = null;
      cancelActiveTileJobRef.current = null;
      if (prefetchSettleTimerRef.current !== null) {
        window.clearTimeout(prefetchSettleTimerRef.current);
        prefetchSettleTimerRef.current = null;
      }
      prefetchedTileKeysRef.current.clear();
      clearZoomTileCache(true, true);
      zoomTileCacheScopeRef.current = '';
      zoomTileCachePageKeyRef.current = '';
      zoomTileCacheDocRef.current = null;
      hideTileImperatively();
      return;
    }

    // Off-screen ±2 buffer pages must hold ZERO zoom or mipmap tiles in GPU memory
    if (
      zoomTileCachePageKeyRef.current === pageKey &&
      zoomTileCacheDocRef.current === null &&
      pdfDocRef.current !== null
    ) {
      zoomTileCacheDocRef.current = pdfDocRef.current;
    }
    if (!isPrimaryPage) {
      clearInspectTileCache(true);
      clearZoomTileCache(true, true);
      zoomTileCacheScopeRef.current = '';
      zoomTileCachePageKeyRef.current = '';
      zoomTileCacheDocRef.current = null;
    } else if (
      zoomTileCacheScopeRef.current !== cacheScope ||
      zoomTileCacheDocRef.current !== pdfDocRef.current
    ) {
      const isSamePageZoomTransition =
        zoomTileCachePageKeyRef.current === pageKey &&
        zoomTileCacheDocRef.current === pdfDocRef.current &&
        (zoomTileCacheRef.current.size > 0 || fallbackMipmapTilesRef.current.length > 0);

      if (isSamePageZoomTransition) {
        const visibleNow = computeVisiblePageSlicePt(0);
        const candidates: ZoomTileCacheEntry[] =
          zoomTileCacheRef.current.size > 0
            ? Array.from(zoomTileCacheRef.current.values())
            : fallbackMipmapTilesRef.current.slice();

        if (zoomTileCacheRef.current.size > 0) {
          clearFallbackMipmaps();
          zoomTileCacheRef.current.clear();
        } else {
          fallbackMipmapTilesRef.current = [];
        }

        const retained: ZoomTileCacheEntry[] = [];
        for (let i = 0; i < candidates.length; i++) {
          const c = candidates[i];
          const intersects =
            Boolean(visibleNow) &&
            c.bitmap.width > 0 &&
            c.bitmap.height > 0 &&
            c.xPt < visibleNow!.rightPt &&
            c.xPt + c.wPt > visibleNow!.xPt &&
            c.yPt < visibleNow!.bottomPt &&
            c.yPt + c.hPt > visibleNow!.yPt;
          if (intersects) {
            retained.push(c);
          } else {
            try {
              c.bitmap.close();
            } catch {
              // ignore
            }
          }
        }
        fallbackMipmapTilesRef.current = retained;
        renderedTileMetaRef.current = null;
        zoomTileCacheScopeRef.current = cacheScope;
        zoomTileCachePageKeyRef.current = pageKey;
        zoomTileCacheDocRef.current = pdfDocRef.current;
        zoomTileCacheMetaRef.current = {
          tabId: docKey,
          revision: docRevision,
          pageNumber,
          scale: effectiveRenderScale,
        };
        reportZoomTilesGpuBytes();
      } else {
        const docChanged =
          zoomTileCachePageKeyRef.current !== pageKey ||
          (zoomTileCacheDocRef.current !== null && zoomTileCacheDocRef.current !== pdfDocRef.current);
        clearZoomTileCache(true, true);
        if (docChanged) {
          hideTileImperatively();
        } else {
          renderedTileMetaRef.current = null;
        }
        zoomTileCacheScopeRef.current = cacheScope;
        zoomTileCachePageKeyRef.current = pageKey;
        zoomTileCacheDocRef.current = pdfDocRef.current;
        zoomTileCacheMetaRef.current = {
          tabId: docKey,
          revision: docRevision,
          pageNumber,
          scale: effectiveRenderScale,
        };
      }
    }

    // Synchronously restore stashed GPU zoom tiles on mount / tab switch back to a zoomed tab
    if (isPrimaryPage && Boolean(docKey)) {
      zoomTileCacheMetaRef.current = {
        tabId: docKey,
        revision: docRevision,
        pageNumber,
        scale: effectiveRenderScale,
      };
      if (zoomTileCacheRef.current.size === 0) {
        const restoredZoomTiles = pageRenderCache.takeGpuZoomTiles(
          docKey,
          docRevision,
          pageNumber,
          effectiveRenderScale,
          false
        );
        if (restoredZoomTiles.length > 0) {
          for (let i = 0; i < restoredZoomTiles.length; i++) {
            const tile = restoredZoomTiles[i];
            if (tile.bitmap.width > 0 && tile.bitmap.height > 0) {
              zoomTileCacheRef.current.set(tile.key, tile);
            }
          }
          reportZoomTilesGpuBytes();
        }
      }
    }

    let effectDisposed = false;
    let activeJobToken = 0;
    let activeTileTask: pdfjsLib.RenderTask | null = null;

    const cancelActiveTileJob = () => {
      activeJobToken += 1;
      activeTileJobBoundsRef.current = null;
      if (activeTileTask) {
        try {
          activeTileTask.cancel();
        } catch {
          // ignore
        }
        activeTileTask = null;
      }
    };

    const makeWarmTileKey = (gx: number, gy: number) =>
      `${docKey}::${docRevision}::${pageNumber}::${effectiveRenderScale.toFixed(4)}::${gx}:${gy}`;

    const scoreTilePriority = (
      gx: number,
      gy: number,
      visMinGx: number,
      visMaxGx: number,
      visMinGy: number,
      visMaxGy: number
    ): number => {
      const dxRing = gx < visMinGx ? visMinGx - gx : gx > visMaxGx ? gx - visMaxGx : 0;
      const dyRing = gy < visMinGy ? visMinGy - gy : gy > visMaxGy ? gy - visMaxGy : 0;
      const ringDist = Math.max(dxRing, dyRing);
      if (ringDist === 0) return -1;
      const isCardinal = dxRing === 0 || dyRing === 0;
      if (ringDist === 1) return isCardinal ? 0 : 1;
      if (ringDist === 2) return isCardinal ? 2 : 3;
      if (ringDist === 3) return isCardinal ? 4 : 6;
      if (ringDist === 4) return isCardinal ? 5 : 7;
      return 8 + ringDist;
    };

    const putCachedTile = (entry: ZoomTileCacheEntry) => {
      if (
        effectDisposed ||
        !isPrimaryPageRef.current ||
        zoomTileCacheScopeRef.current !== cacheScope ||
        zoomTileCacheDocRef.current !== pdfDocRef.current
      ) {
        try {
          entry.bitmap.close();
        } catch {
          // ignore
        }
        return;
      }
      const cache = getActiveTileMap();
      const existing = cache.get(entry.key);
      if (existing) {
        try {
          existing.bitmap.close();
        } catch {
          // ignore
        }
        cache.delete(entry.key);
      }
      cache.set(entry.key, entry);

      const maxTileBytes = pageRenderCache.getAvailableZoomTileBudgetBytes();
      let totalBytes = getZoomTileTotalBytes();
      if (
        (zoomTileCacheRef.current.size + inspectTileCacheRef.current.size >
          MAX_IMAGE_BITMAP_HANDLES ||
          totalBytes > maxTileBytes) &&
        cache.size > 1
      ) {
        const visNow = computeVisiblePageSlicePt(0);
        const safeBaseW = Math.max(1, baseSizeRef.current.width);
        const safeBaseH = Math.max(1, baseSizeRef.current.height);
        const cellPt = TILE_CELL_CSS_PX / Math.max(0.01, effectiveRenderScale);
        const vpMaxGx = Math.max(0, Math.ceil(safeBaseW / cellPt) - 1);
        const vpMaxGy = Math.max(0, Math.ceil(safeBaseH / cellPt) - 1);
        const visMinGx = visNow
          ? Math.max(0, Math.min(vpMaxGx, Math.floor(visNow.xPt / cellPt)))
          : -1;
        const visMaxGx = visNow
          ? Math.max(
              visMinGx,
              Math.min(vpMaxGx, Math.floor(Math.max(0, visNow.rightPt - 0.5) / cellPt))
            )
          : -2;
        const visMinGy = visNow
          ? Math.max(0, Math.min(vpMaxGy, Math.floor(visNow.yPt / cellPt)))
          : -1;
        const visMaxGy = visNow
          ? Math.max(
              visMinGy,
              Math.min(vpMaxGy, Math.floor(Math.max(0, visNow.bottomPt - 0.5) / cellPt))
            )
          : -2;
        const vpCenterXPt = visNow ? visNow.xPt + visNow.wPt * 0.5 : safeBaseW * 0.5;
        const vpCenterYPt = visNow ? visNow.yPt + visNow.hPt * 0.5 : safeBaseH * 0.5;

        while (
          (zoomTileCacheRef.current.size + inspectTileCacheRef.current.size >
            MAX_IMAGE_BITMAP_HANDLES ||
            totalBytes > maxTileBytes) &&
          cache.size > 1
        ) {
          let victimKey: string | null = null;
          let victimTier = -Infinity;
          let victimDistSq = -Infinity;
          let victimTs = Infinity;

          for (const [k, v] of cache.entries()) {
            if (k === entry.key) continue;
            const tier = visNow
              ? scoreTilePriority(v.gx, v.gy, visMinGx, visMaxGx, visMinGy, visMaxGy)
              : 0;
            const dx = v.xPt + v.wPt * 0.5 - vpCenterXPt;
            const dy = v.yPt + v.hPt * 0.5 - vpCenterYPt;
            const distSq = dx * dx + dy * dy;

            const isWorse =
              tier > victimTier ||
              (tier === victimTier &&
                (Math.abs(distSq - victimDistSq) > 1e-3
                  ? distSq > victimDistSq
                  : v.lastUsedAt < victimTs));

            if (isWorse) {
              victimKey = k;
              victimTier = tier;
              victimDistSq = distSq;
              victimTs = v.lastUsedAt;
            }
          }
          if (!victimKey) break;
          const victim = cache.get(victimKey);
          cache.delete(victimKey);
          if (victim) {
            pageRenderCache.recordZoomTileEviction(1);
            totalBytes = Math.max(0, totalBytes - victim.byteSize);
            if (victim.bitmap.width > 0 && victim.bitmap.height > 0) {
              // Handoff ownership of victim.bitmap to warm CPU WebP / OPFS cache (which always closes it in finally)
              void pageRenderCache.putWarmZoomTileFromBitmap(
                makeWarmTileKey(victim.gx, victim.gy),
                docKey,
                docRevision,
                pageNumber,
                victim.bitmap
              );
            } else {
              try {
                victim.bitmap.close();
              } catch {
                // ignore
              }
            }
          }
        }
      }
      reportZoomTilesGpuBytes();
    };

    const getCellBoundsPt = (
      gx: number,
      gy: number,
      cellPt: number,
      safeBaseW: number,
      safeBaseH: number
    ) => {
      const xPt = gx * cellPt;
      const yPt = gy * cellPt;
      const rightPt = Math.min(safeBaseW, (gx + 1) * cellPt);
      const bottomPt = Math.min(safeBaseH, (gy + 1) * cellPt);
      return {
        xPt,
        yPt,
        rightPt,
        bottomPt,
        wPt: Math.max(0, rightPt - xPt),
        hPt: Math.max(0, bottomPt - yPt),
      };
    };

    // Synchronous 0ms fast-path (primary page only): composite 2-layer fallbacks (inspectTileCacheRef + fallbackMipmapTilesRef) + cached 512px cells (with 1-tile Ring 1 overscan)
    const tryCompositeCachedTiles = (): 'full' | 'partial' | 'none' => {
      if (effectDisposed || !isPrimaryPageRef.current) return 'none';
      if (Math.abs(scaleRef.current - effectiveRenderScaleRef.current) > 0.002) {
        return 'none';
      }
      const tileCanvas = tileCanvasRef.current;
      if (!tileCanvas) return 'none';

      const visibleNow = computeVisiblePageSlicePt(0);
      if (!visibleNow) {
        hideTileImperatively();
        onPrimaryRenderCompleteRef.current?.(pageNumber, effectiveRenderScale);
        return 'full';
      }

      const prevMeta = renderedTileMetaRef.current;
      const eps = 1;
      if (
        prevMeta &&
        prevMeta.pageKey === pageKey &&
        Math.abs(prevMeta.renderScale - effectiveRenderScale) < 0.001 &&
        visibleNow.xPt >= prevMeta.xPt - eps &&
        visibleNow.yPt >= prevMeta.yPt - eps &&
        visibleNow.rightPt <= prevMeta.rightPt + eps &&
        visibleNow.bottomPt <= prevMeta.bottomPt + eps
      ) {
        return 'full';
      }

      const dpr = Math.min(
        maxTileDpr,
        typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
      );
      const rawScale = effectiveRenderScale * dpr;
      const safeBaseW = Math.max(1, baseSizeRef.current.width);
      const safeBaseH = Math.max(1, baseSizeRef.current.height);
      const cellPt = TILE_CELL_CSS_PX / Math.max(0.01, effectiveRenderScale);
      const maxGx = Math.max(0, Math.ceil(safeBaseW / cellPt) - 1);
      const maxGy = Math.max(0, Math.ceil(safeBaseH / cellPt) - 1);

      const visMinGx = Math.max(0, Math.min(maxGx, Math.floor(visibleNow.xPt / cellPt)));
      const visMaxGx = Math.max(
        visMinGx,
        Math.min(maxGx, Math.floor(Math.max(0, visibleNow.rightPt - 0.5) / cellPt))
      );
      const visMinGy = Math.max(0, Math.min(maxGy, Math.floor(visibleNow.yPt / cellPt)));
      const visMaxGy = Math.max(
        visMinGy,
        Math.min(maxGy, Math.floor(Math.max(0, visibleNow.bottomPt - 0.5) / cellPt))
      );

      const totalVisibleCells = (visMaxGx - visMinGx + 1) * (visMaxGy - visMinGy + 1);
      const cache = getActiveTileMap();
      const hasValidCachedTile = (gx: number, gy: number): boolean => {
        const e = cache.get(`${gx}:${gy}`);
        return Boolean(e && e.bitmap.width > 0 && e.bitmap.height > 0);
      };

      let visibleHitCount = 0;
      for (let gy = visMinGy; gy <= visMaxGy; gy++) {
        for (let gx = visMinGx; gx <= visMaxGx; gx++) {
          if (hasValidCachedTile(gx, gy)) {
            visibleHitCount++;
          }
        }
      }

      const allVisibleCached = visibleHitCount === totalVisibleCells;
      if (allVisibleCached && fallbackMipmapTilesRef.current.length > 0) {
        clearFallbackMipmaps();
        reportZoomTilesGpuBytes();
      }

      const maxViewportPhysicalEdge = Math.max(
        visibleNow.wPt * rawScale,
        visibleNow.hPt * rawScale,
        visibleNow.sliceCssW * dpr,
        visibleNow.sliceCssH * dpr
      );
      const tileOverhangPx = Math.max(1280, Math.ceil(TILE_CELL_CSS_PX * dpr * 2));
      const compositeMaxDimPx = pageRenderCache.canUseHighSinglePassCap()
        ? Math.max(4096, Math.min(8192, Math.ceil(maxViewportPhysicalEdge + tileOverhangPx)))
        : MAX_TILE_CANVAS_DIM_PX;

      let compMinGx = visMinGx;
      let compMaxGx = visMaxGx;
      let compMinGy = visMinGy;
      let compMaxGy = visMaxGy;

      const probeMinGy = Math.max(0, visMinGy - 1);
      const probeMaxGy = Math.min(maxGy, visMaxGy + 1);
      if (visMinGx > 0) {
        const candMinGx = visMinGx - 1;
        const candWPt = Math.min(safeBaseW, (compMaxGx + 1) * cellPt) - candMinGx * cellPt;
        if (candWPt * rawScale <= compositeMaxDimPx) {
          for (let gy = probeMinGy; gy <= probeMaxGy; gy++) {
            if (hasValidCachedTile(candMinGx, gy)) {
              compMinGx = candMinGx;
              break;
            }
          }
        }
      }
      if (visMaxGx < maxGx) {
        const candMaxGx = visMaxGx + 1;
        const candWPt = Math.min(safeBaseW, (candMaxGx + 1) * cellPt) - compMinGx * cellPt;
        if (candWPt * rawScale <= compositeMaxDimPx) {
          for (let gy = probeMinGy; gy <= probeMaxGy; gy++) {
            if (hasValidCachedTile(candMaxGx, gy)) {
              compMaxGx = candMaxGx;
              break;
            }
          }
        }
      }
      if (visMinGy > 0) {
        const candMinGy = visMinGy - 1;
        const candHPt = Math.min(safeBaseH, (compMaxGy + 1) * cellPt) - candMinGy * cellPt;
        if (candHPt * rawScale <= compositeMaxDimPx) {
          for (let gx = compMinGx; gx <= compMaxGx; gx++) {
            if (hasValidCachedTile(gx, candMinGy)) {
              compMinGy = candMinGy;
              break;
            }
          }
        }
      }
      if (visMaxGy < maxGy) {
        const candMaxGy = visMaxGy + 1;
        const candHPt = Math.min(safeBaseH, (candMaxGy + 1) * cellPt) - compMinGy * cellPt;
        if (candHPt * rawScale <= compositeMaxDimPx) {
          for (let gx = compMinGx; gx <= compMaxGx; gx++) {
            if (hasValidCachedTile(gx, candMaxGy)) {
              compMaxGy = candMaxGy;
              break;
            }
          }
        }
      }

      const hitEntries: ZoomTileCacheEntry[] = [];
      let hitKeySig = '';
      for (let gy = compMinGy; gy <= compMaxGy; gy++) {
        for (let gx = compMinGx; gx <= compMaxGx; gx++) {
          const entry = cache.get(`${gx}:${gy}`);
          if (entry && entry.bitmap.width > 0 && entry.bitmap.height > 0) {
            hitEntries.push(entry);
            hitKeySig += `${entry.key},`;
          }
        }
      }
      const totalCompCells = (compMaxGx - compMinGx + 1) * (compMaxGy - compMinGy + 1);
      const allCompCached = hitEntries.length === totalCompCells;

      const visUnionXPt = visMinGx * cellPt;
      const visUnionYPt = visMinGy * cellPt;
      const visUnionRightPt = Math.min(safeBaseW, (visMaxGx + 1) * cellPt);
      const visUnionBottomPt = Math.min(safeBaseH, (visMaxGy + 1) * cellPt);

      const unionXPt = compMinGx * cellPt;
      const unionYPt = compMinGy * cellPt;
      const unionRightPt = Math.min(safeBaseW, (compMaxGx + 1) * cellPt);
      const unionBottomPt = Math.min(safeBaseH, (compMaxGy + 1) * cellPt);
      const unionWPt = Math.max(1, unionRightPt - unionXPt);
      const unionHPt = Math.max(1, unionBottomPt - unionYPt);

      const visibleInspectFallbacks: ZoomTileCacheEntry[] = [];
      const visibleMipmapFallbacks: ZoomTileCacheEntry[] = [];
      let fallbackSig = '';
      if (!allVisibleCached) {
        if (!isAtInspectScale && inspectTileCacheRef.current.size > 0) {
          for (const inspTile of inspectTileCacheRef.current.values()) {
            if (
              inspTile.bitmap.width > 0 &&
              inspTile.bitmap.height > 0 &&
              inspTile.xPt < unionRightPt &&
              inspTile.xPt + inspTile.wPt > unionXPt &&
              inspTile.yPt < unionBottomPt &&
              inspTile.yPt + inspTile.hPt > unionYPt
            ) {
              visibleInspectFallbacks.push(inspTile);
              fallbackSig += `insp:${inspTile.key}@${inspTile.tileScale.toFixed(2)},`;
            }
          }
        }
        if (fallbackMipmapTilesRef.current.length > 0) {
          for (let i = 0; i < fallbackMipmapTilesRef.current.length; i++) {
            const fb = fallbackMipmapTilesRef.current[i];
            if (
              fb.bitmap.width > 0 &&
              fb.bitmap.height > 0 &&
              fb.xPt < unionRightPt &&
              fb.xPt + fb.wPt > unionXPt &&
              fb.yPt < unionBottomPt &&
              fb.yPt + fb.hPt > unionYPt
            ) {
              const coveredByInspect = visibleInspectFallbacks.some(
                (insp) =>
                  insp.xPt <= fb.xPt + 0.5 &&
                  insp.xPt + insp.wPt >= fb.xPt + fb.wPt - 0.5 &&
                  insp.yPt <= fb.yPt + 0.5 &&
                  insp.yPt + insp.hPt >= fb.yPt + fb.hPt - 0.5
              );
              if (!coveredByInspect) {
                visibleMipmapFallbacks.push(fb);
                fallbackSig += `mip:${fb.key}@${fb.tileScale.toFixed(2)},`;
              }
            }
          }
        }
      }

      if (
        hitEntries.length === 0 &&
        visibleInspectFallbacks.length === 0 &&
        visibleMipmapFallbacks.length === 0
      ) {
        return 'none';
      }

      const compositeSig = `${compMinGx}:${compMaxGx}:${compMinGy}:${compMaxGy}|${hitKeySig}|fb:${fallbackSig}`;
      if (lastCompositeSig === compositeSig && tileCanvas.style.display === 'block') {
        const nowTs = performance.now();
        for (let i = 0; i < hitEntries.length; i++) {
          hitEntries[i].lastUsedAt = nowTs;
        }
        for (let i = 0; i < visibleInspectFallbacks.length; i++) {
          visibleInspectFallbacks[i].lastUsedAt = nowTs;
        }
        if (allVisibleCached) {
          renderedTileMetaRef.current = {
            pageKey,
            renderScale: effectiveRenderScale,
            xPt: allCompCached ? unionXPt : visUnionXPt,
            yPt: allCompCached ? unionYPt : visUnionYPt,
            rightPt: allCompCached ? unionRightPt : visUnionRightPt,
            bottomPt: allCompCached ? unionBottomPt : visUnionBottomPt,
          };
          onPrimaryRenderCompleteRef.current?.(pageNumber, effectiveRenderScale);
          return 'full';
        }
        renderedTileMetaRef.current = null;
        return 'partial';
      }

      const maxUnionDimPt = Math.max(1, unionWPt, unionHPt);
      const compScale =
        maxUnionDimPt * rawScale > compositeMaxDimPx
          ? compositeMaxDimPx / maxUnionDimPt
          : rawScale;
      const compW = Math.max(1, Math.round(unionWPt * compScale));
      const compH = Math.max(1, Math.round(unionHPt * compScale));

      const displayCtx = tileCanvas.getContext('2d');
      if (!displayCtx) return 'none';

      if (allVisibleCached) {
        cancelActiveTileJob();
      }
      const nowTs = performance.now();
      if (tileCanvas.width !== compW || tileCanvas.height !== compH) {
        tileCanvas.width = compW;
        tileCanvas.height = compH;
      } else {
        // Clear to transparent without reallocating the backing GPU texture when dimensions match
        displayCtx.clearRect(0, 0, compW, compH);
      }

      // 1. Draw scaled fallback layers with high-quality smoothing (fallbackMipmapTilesRef where uncovered, then inspectTileCacheRef)
      if (visibleMipmapFallbacks.length > 0 || visibleInspectFallbacks.length > 0) {
        displayCtx.imageSmoothingEnabled = true;
        displayCtx.imageSmoothingQuality = 'high';
        for (let i = 0; i < visibleMipmapFallbacks.length; i++) {
          const fb = visibleMipmapFallbacks[i];
          const dx = Math.round((fb.xPt - unionXPt) * compScale);
          const dxEnd = Math.round((fb.xPt + fb.wPt - unionXPt) * compScale);
          const dy = Math.round((fb.yPt - unionYPt) * compScale);
          const dyEnd = Math.round((fb.yPt + fb.hPt - unionYPt) * compScale);
          const dw = Math.max(1, dxEnd - dx);
          const dh = Math.max(1, dyEnd - dy);
          displayCtx.drawImage(fb.bitmap, dx, dy, dw, dh);
        }
        for (let i = 0; i < visibleInspectFallbacks.length; i++) {
          const insp = visibleInspectFallbacks[i];
          insp.lastUsedAt = nowTs;
          const dx = Math.round((insp.xPt - unionXPt) * compScale);
          const dxEnd = Math.round((insp.xPt + insp.wPt - unionXPt) * compScale);
          const dy = Math.round((insp.yPt - unionYPt) * compScale);
          const dyEnd = Math.round((insp.yPt + insp.hPt - unionYPt) * compScale);
          const dw = Math.max(1, dxEnd - dx);
          const dh = Math.max(1, dyEnd - dy);
          displayCtx.drawImage(insp.bitmap, dx, dy, dw, dh);
        }
      }

      // 2. Draw freshly rendered current-zoom tiles on top (edge-snapped, 1:1 unsmoothed when exact, high-quality otherwise)
      if (hitEntries.length > 0) {
        pageRenderCache.recordZoomTileGpuHit(hitEntries.length);
      }
      for (let i = 0; i < hitEntries.length; i++) {
        const entry = hitEntries[i];
        entry.lastUsedAt = nowTs;
        const dx = Math.round((entry.xPt - unionXPt) * compScale);
        const dxEnd = Math.round((entry.xPt + entry.wPt - unionXPt) * compScale);
        const dy = Math.round((entry.yPt - unionYPt) * compScale);
        const dyEnd = Math.round((entry.yPt + entry.hPt - unionYPt) * compScale);
        const dw = Math.max(1, dxEnd - dx);
        const dh = Math.max(1, dyEnd - dy);
        const isExact1to1 =
          Math.abs(compScale - entry.tileScale) < 1e-4 &&
          entry.bitmap.width === dw &&
          entry.bitmap.height === dh;
        if (isExact1to1) {
          displayCtx.imageSmoothingEnabled = false;
        } else {
          displayCtx.imageSmoothingEnabled = true;
          displayCtx.imageSmoothingQuality = 'high';
        }
        displayCtx.drawImage(entry.bitmap, dx, dy, dw, dh);
      }

      const nextRect = {
        leftPct: (unionXPt / safeBaseW) * 100,
        topPct: (unionYPt / safeBaseH) * 100,
        widthPct: (unionWPt / safeBaseW) * 100,
        heightPct: (unionHPt / safeBaseH) * 100,
      };
      tileCanvas.style.left = `${nextRect.leftPct}%`;
      tileCanvas.style.top = `${nextRect.topPct}%`;
      tileCanvas.style.width = `${nextRect.widthPct}%`;
      tileCanvas.style.height = `${nextRect.heightPct}%`;
      tileCanvas.style.display = 'block';
      reportLiveDisplayCanvasGpuBytes();

      tileRectPctRef.current = nextRect;
      lastCompositeSig = compositeSig;

      if (allVisibleCached) {
        renderedTileMetaRef.current = {
          pageKey,
          renderScale: effectiveRenderScale,
          xPt: allCompCached ? unionXPt : visUnionXPt,
          yPt: allCompCached ? unionYPt : visUnionYPt,
          rightPt: allCompCached ? unionRightPt : visUnionRightPt,
          bottomPt: allCompCached ? unionBottomPt : visUnionBottomPt,
        };
        onPrimaryRenderCompleteRef.current?.(pageNumber, effectiveRenderScale);
        return 'full';
      }

      renderedTileMetaRef.current = null;
      return 'partial';
    };

    const scheduleTileRingPrefetch = (delayMs = 48) => {
      if (prefetchSettleTimerRef.current !== null) {
        window.clearTimeout(prefetchSettleTimerRef.current);
        prefetchSettleTimerRef.current = null;
      }
      if (
        effectDisposed ||
        !isPrimaryPageRef.current ||
        !tileModeActive ||
        !pageRenderCache.isPdfiumAvailable() ||
        Math.abs(scaleRef.current - effectiveRenderScaleRef.current) > 0.002
      ) {
        return;
      }
      prefetchSettleTimerRef.current = window.setTimeout(() => {
        prefetchSettleTimerRef.current = null;
        void runTileRingPrefetch();
      }, delayMs);
    };

    const runTileRingPrefetch = async () => {
      const canPrefetchWithoutDoc =
        pdfDoc === null &&
        Boolean(docKey) &&
        pageRenderCache.isPdfiumDocRegistered(docKey, docRevision) &&
        baseSizeRef.current.width > 0 &&
        baseSizeRef.current.height > 0;
      if (
        effectDisposed ||
        !isPrimaryPageRef.current ||
        !tileModeActive ||
        (!canPrefetchWithoutDoc && isPdfDocDestroyed(pdfDoc)) ||
        Math.abs(scaleRef.current - effectiveRenderScaleRef.current) > 0.002
      ) {
        return;
      }
      const sinceScrollMs = performance.now() - lastScrollActivityAtRef.current;
      if (sinceScrollMs < 90) {
        scheduleTileRingPrefetch(Math.max(40, Math.round(100 - sinceScrollMs)));
        return;
      }
      if (!docKey || !(await pageRenderCache.waitForPdfiumDocRegistered(docKey, docRevision))) {
        return;
      }
      if (
        effectDisposed ||
        !isPrimaryPageRef.current ||
        zoomTileCacheScopeRef.current !== cacheScope ||
        zoomTileCacheDocRef.current !== pdfDoc ||
        Math.abs(scaleRef.current - effectiveRenderScaleRef.current) > 0.002
      ) {
        return;
      }

      const visibleNow = computeVisiblePageSlicePt(0);
      if (!visibleNow) return;

      const dpr = Math.min(
        maxTileDpr,
        typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
      );
      const rawScale = effectiveRenderScale * dpr;
      const vpBaseW = Math.max(1, baseSizeRef.current.width);
      const vpBaseH = Math.max(1, baseSizeRef.current.height);
      const maxBaseDim = Math.max(1, vpBaseW, vpBaseH);
      const resolvedTileBaseMaxDimPx = pageRenderCache.resolveSinglePassMaxDimPx(
        vpBaseW,
        vpBaseH,
        rawScale,
        defaultBaseMaxDimPx
      );
      const baseSafe =
        maxBaseDim * rawScale > resolvedTileBaseMaxDimPx
          ? resolvedTileBaseMaxDimPx / maxBaseDim
          : rawScale;
      if (rawScale <= baseSafe * 1.05) return;

      const cellPt = TILE_CELL_CSS_PX / Math.max(0.01, effectiveRenderScale);
      const vpMaxGx = Math.max(0, Math.ceil(vpBaseW / cellPt) - 1);
      const vpMaxGy = Math.max(0, Math.ceil(vpBaseH / cellPt) - 1);
      const visMinGx = Math.max(0, Math.min(vpMaxGx, Math.floor(visibleNow.xPt / cellPt)));
      const visMaxGx = Math.max(
        visMinGx,
        Math.min(vpMaxGx, Math.floor(Math.max(0, visibleNow.rightPt - 0.5) / cellPt))
      );
      const visMinGy = Math.max(0, Math.min(vpMaxGy, Math.floor(visibleNow.yPt / cellPt)));
      const visMaxGy = Math.max(
        visMinGy,
        Math.min(vpMaxGy, Math.floor(Math.max(0, visibleNow.bottomPt - 0.5) / cellPt))
      );

      // Only prefetch off-screen ring after all currently visible 512px tiles have finished rendering
      const cache = getActiveTileMap();
      for (let gy = visMinGy; gy <= visMaxGy; gy++) {
        for (let gx = visMinGx; gx <= visMaxGx; gx++) {
          const entry = cache.get(`${gx}:${gy}`);
          if (!entry || entry.bitmap.width <= 0 || entry.bitmap.height <= 0) {
            return;
          }
        }
      }

      if (prefetchedTileScopeRef.current !== cacheScope) {
        prefetchedTileScopeRef.current = cacheScope;
        prefetchedTileKeysRef.current.clear();
      }

      const ringMinGx = Math.max(0, visMinGx - 4);
      const ringMaxGx = Math.min(vpMaxGx, visMaxGx + 4);
      const ringMinGy = Math.max(0, visMinGy - 4);
      const ringMaxGy = Math.min(vpMaxGy, visMaxGy + 4);

      const vpCenterXPt = visibleNow.xPt + visibleNow.wPt * 0.5;
      const vpCenterYPt = visibleNow.yPt + visibleNow.hPt * 0.5;
      const { dx: scrollDx, dy: scrollDy } = scrollDirRef.current;

      const candidates: Array<{
        gx: number;
        gy: number;
        ringDist: number;
        priorityTier: number;
        dirBucket: number;
        distSq: number;
      }> = [];

      for (let gy = ringMinGy; gy <= ringMaxGy; gy++) {
        for (let gx = ringMinGx; gx <= ringMaxGx; gx++) {
          if (gx >= visMinGx && gx <= visMaxGx && gy >= visMinGy && gy <= visMaxGy) {
            continue;
          }
          const dxRing = gx < visMinGx ? visMinGx - gx : gx > visMaxGx ? gx - visMaxGx : 0;
          const dyRing = gy < visMinGy ? visMinGy - gy : gy > visMaxGy ? gy - visMaxGy : 0;
          const ringDist = Math.max(dxRing, dyRing);
          const isCardinal = dxRing === 0 || dyRing === 0;
          // Keep all cells within Ring 2, and only pure cardinal corridor cells in Ring 3 & Ring 4
          if (ringDist > 2 && !isCardinal) {
            continue;
          }

          const cellKey = `${gx}:${gy}`;
          const existingGpu = cache.get(cellKey);
          if (existingGpu && existingGpu.bitmap.width > 0 && existingGpu.bitmap.height > 0) {
            continue;
          }
          if (pageRenderCache.hasWarmZoomTile(makeWarmTileKey(gx, gy))) {
            continue;
          }
          const priorityTier = scoreTilePriority(gx, gy, visMinGx, visMaxGx, visMinGy, visMaxGy);
          if (priorityTier >= 4 && prefetchedTileKeysRef.current.has(cellKey)) {
            continue;
          }

          const cell = getCellBoundsPt(gx, gy, cellPt, vpBaseW, vpBaseH);
          if (cell.wPt <= 1 || cell.hPt <= 1) continue;

          const cellCenterXPt = cell.xPt + cell.wPt * 0.5;
          const cellCenterYPt = cell.yPt + cell.hPt * 0.5;
          const dx = cellCenterXPt - vpCenterXPt;
          const dy = cellCenterYPt - vpCenterYPt;
          const dot = dx * scrollDx + dy * scrollDy;
          const dirBucket =
            scrollDx === 0 && scrollDy === 0 ? 1 : dot > 1e-3 ? 0 : dot < -1e-3 ? 2 : 1;

          candidates.push({
            gx,
            gy,
            ringDist,
            priorityTier,
            dirBucket,
            distSq: dx * dx + dy * dy,
          });
        }
      }

      if (candidates.length === 0) {
        prefetchAdjacentPagesAtZoom({
          mode: 'tile',
          visibleNow,
          vpBaseW,
          vpBaseH,
          rawScale,
          cellPt,
          maxTileCanvasDimPx: MAX_TILE_CANVAS_DIM_PX,
        });
        return;
      }

      // Order by explicit priorityTier, then directional dot-product tie-breaker (ahead of pan before behind), then distance to viewport center
      candidates.sort((a, b) =>
        a.priorityTier !== b.priorityTier
          ? a.priorityTier - b.priorityTier
          : a.dirBucket !== b.dirBucket
          ? a.dirBucket - b.dirBucket
          : a.distSq - b.distSq
      );

      const estTileBytes = Math.max(
        1,
        Math.round(TILE_CELL_CSS_PX * dpr) * Math.round(TILE_CELL_CSS_PX * dpr) * 4
      );
      const dynamicGpuPromoteCap = Math.max(
        8,
        Math.floor((pageRenderCache.getAvailableZoomTileBudgetBytes() * 0.25) / estTileBytes)
      );
      const gpuPromotedRing = candidates
        .filter((c) => c.priorityTier <= 3)
        .slice(0, dynamicGpuPromoteCap);
      const rustCorridorRing = candidates.filter((c) => c.priorityTier >= 4).slice(0, 56);
      let adjacentPrefetchQueued = false;

      // 1. GPU-Promoted Ring (priorityTier <= 3, Ring 1–2): fetch in idle batches of 2 on BG workers directly into getActiveTileMap()
      const PROMOTE_BATCH_SIZE = 2;
      let ring1OverscanComposited = !gpuPromotedRing.some((c) => c.priorityTier <= 1);
      for (let i = 0; i < gpuPromotedRing.length; i += PROMOTE_BATCH_SIZE) {
        if (
          effectDisposed ||
          !isPrimaryPageRef.current ||
          zoomTileCacheScopeRef.current !== cacheScope ||
          Math.abs(scaleRef.current - effectiveRenderScaleRef.current) > 0.002 ||
          performance.now() - lastScrollActivityAtRef.current < 90
        ) {
          return;
        }
        const pair = gpuPromotedRing.slice(i, i + PROMOTE_BATCH_SIZE);
        if (!adjacentPrefetchQueued && pair.some((c) => c.priorityTier >= 3)) {
          adjacentPrefetchQueued = true;
          prefetchAdjacentPagesAtZoom({
            mode: 'tile',
            visibleNow,
            vpBaseW,
            vpBaseH,
            rawScale,
            cellPt,
            maxTileCanvasDimPx: MAX_TILE_CANVAS_DIM_PX,
          });
        }

        await Promise.allSettled(
          pair.map(async ({ gx, gy, priorityTier }) => {
            if (
              effectDisposed ||
              !isPrimaryPageRef.current ||
              zoomTileCacheScopeRef.current !== cacheScope ||
              Math.abs(scaleRef.current - effectiveRenderScaleRef.current) > 0.002 ||
              performance.now() - lastScrollActivityAtRef.current < 90
            ) {
              return;
            }
            const cellKey = `${gx}:${gy}`;
            const existingGpu = getActiveTileMap().get(cellKey);
            if (existingGpu && existingGpu.bitmap.width > 0 && existingGpu.bitmap.height > 0) {
              return;
            }

            const cell = getCellBoundsPt(gx, gy, cellPt, vpBaseW, vpBaseH);
            if (cell.wPt <= 1 || cell.hPt <= 1) return;

            const maxTileDimPt = Math.max(1, cell.wPt, cell.hPt);
            const tileScale =
              maxTileDimPt * rawScale > MAX_TILE_CANVAS_DIM_PX
                ? MAX_TILE_CANVAS_DIM_PX / maxTileDimPt
                : rawScale;
            if (tileScale <= baseSafe * 1.02) return;

            const { fullPageW, fullPageH, clipX, clipY, clipW, clipH } =
              computeEdgeSnappedTileClip(
                cell.xPt,
                cell.yPt,
                cell.rightPt,
                cell.bottomPt,
                vpBaseW,
                vpBaseH,
                tileScale
              );

            prefetchedTileKeysRef.current.add(cellKey);
            let promotedBitmap: ImageBitmap | null = null;
            try {
              promotedBitmap = await renderPageToImageBitmapViaPdfium({
                docKey,
                revision: docRevision,
                pageIndex: pageNumber - 1,
                widthPx: fullPageW,
                heightPx: fullPageH,
                clipX,
                clipY,
                clipW,
                clipH,
                tier: priorityTier === 3 ? 'prefetch-low' : 'prefetch',
              });
              pageRenderCache.recordPdfiumRender();

              const canStore =
                !effectDisposed &&
                isPrimaryPageRef.current &&
                zoomTileCacheScopeRef.current === cacheScope &&
                zoomTileCacheDocRef.current === pdfDocRef.current &&
                Math.abs(scaleRef.current - effectiveRenderScaleRef.current) <= 0.002;
              if (!canStore) {
                try {
                  promotedBitmap.close();
                } catch {
                  // ignore
                }
                promotedBitmap = null;
                return;
              }

              const existingNow = getActiveTileMap().get(cellKey);
              if (!existingNow || existingNow.bitmap.width <= 0 || existingNow.bitmap.height <= 0) {
                const directBitmap = promotedBitmap;
                promotedBitmap = null;
                putCachedTile({
                  key: cellKey,
                  gx,
                  gy,
                  bitmap: directBitmap,
                  xPt: cell.xPt,
                  yPt: cell.yPt,
                  wPt: cell.wPt,
                  hPt: cell.hPt,
                  tileScale,
                  byteSize: directBitmap.width * directBitmap.height * 4,
                  lastUsedAt: performance.now(),
                });
              }
            } catch {
              // ignore background promotion error
            } finally {
              if (promotedBitmap) {
                try {
                  promotedBitmap.close();
                } catch {
                  // ignore
                }
              }
            }
          })
        );

        const nextIdx = i + PROMOTE_BATCH_SIZE;
        if (
          !ring1OverscanComposited &&
          (nextIdx >= gpuPromotedRing.length || gpuPromotedRing[nextIdx].priorityTier > 1)
        ) {
          ring1OverscanComposited = true;
          if (
            !effectDisposed &&
            isPrimaryPageRef.current &&
            zoomTileCacheScopeRef.current === cacheScope &&
            zoomTileCacheDocRef.current === pdfDocRef.current &&
            Math.abs(scaleRef.current - effectiveRenderScaleRef.current) <= 0.002 &&
            performance.now() - lastScrollActivityAtRef.current >= 90
          ) {
            lastCompositeSig = '';
            tryCompositeCachedTiles();
          }
        }
      }

      if (
        effectDisposed ||
        !isPrimaryPageRef.current ||
        zoomTileCacheScopeRef.current !== cacheScope ||
        Math.abs(scaleRef.current - effectiveRenderScaleRef.current) > 0.002 ||
        performance.now() - lastScrollActivityAtRef.current < 90
      ) {
        return;
      }

      if (!adjacentPrefetchQueued) {
        adjacentPrefetchQueued = true;
        prefetchAdjacentPagesAtZoom({
          mode: 'tile',
          visibleNow,
          vpBaseW,
          vpBaseH,
          rawScale,
          cellPt,
          maxTileCanvasDimPx: MAX_TILE_CANVAS_DIM_PX,
        });
      }

      // 2. Rust-Only Corridor (priorityTier >= 4, Ring 3–4 straight corridors, capped at 56): dispatch into Rust's bg_prefetch_queue
      for (let i = 0; i < rustCorridorRing.length; i++) {
        if (
          effectDisposed ||
          !isPrimaryPageRef.current ||
          zoomTileCacheScopeRef.current !== cacheScope ||
          Math.abs(scaleRef.current - effectiveRenderScaleRef.current) > 0.002 ||
          performance.now() - lastScrollActivityAtRef.current < 90
        ) {
          return;
        }
        const { gx, gy } = rustCorridorRing[i];
        const cell = getCellBoundsPt(gx, gy, cellPt, vpBaseW, vpBaseH);
        if (cell.wPt <= 1 || cell.hPt <= 1) continue;

        const maxTileDimPt = Math.max(1, cell.wPt, cell.hPt);
        const tileScale =
          maxTileDimPt * rawScale > MAX_TILE_CANVAS_DIM_PX
            ? MAX_TILE_CANVAS_DIM_PX / maxTileDimPt
            : rawScale;
        if (tileScale <= baseSafe * 1.02) continue;

        const { fullPageW, fullPageH, clipX, clipY, clipW, clipH } =
          computeEdgeSnappedTileClip(
            cell.xPt,
            cell.yPt,
            cell.rightPt,
            cell.bottomPt,
            vpBaseW,
            vpBaseH,
            tileScale
          );

        prefetchedTileKeysRef.current.add(`${gx}:${gy}`);
        void pageRenderCache.prefetchPdfiumRegion({
          docKey,
          revision: docRevision,
          pageIndex: pageNumber - 1,
          widthPx: fullPageW,
          heightPx: fullPageH,
          clipX,
          clipY,
          clipW,
          clipH,
          priority: 3,
        });
      }
    };

    const runTileRender = async () => {
      const livePdfDoc = pdfDocRef.current;
      const desktopPdfiumAvailable =
        pageRenderCache.isPdfiumAvailable() || Boolean(getDesktopBridge()?.renderPageRgba);
      let canRenderTilesViaPdfium =
        pageNumber >= 1 &&
        Boolean(docKey) &&
        pageRenderCache.isPdfiumDocRegistered(docKey, docRevision) &&
        baseSizeRef.current.width > 0 &&
        baseSizeRef.current.height > 0;
      const hasValidPdfDocForTiles =
        livePdfDoc !== null &&
        !isPdfDocDestroyed(livePdfDoc) &&
        pageNumber >= 1 &&
        pageNumber <= (livePdfDoc.numPages || 0);
      if (
        !effectDisposed &&
        !canRenderTilesViaPdfium &&
        desktopPdfiumAvailable &&
        pageNumber >= 1 &&
        Boolean(docKey) &&
        baseSizeRef.current.width > 0 &&
        baseSizeRef.current.height > 0
      ) {
        const registeredAfterWait = await pageRenderCache.waitForPdfiumDocRegistered(
          docKey,
          docRevision
        );
        if (
          effectDisposed ||
          docKeyRef.current !== docKey ||
          docRevisionRef.current !== docRevision ||
          pageNumberRef.current !== pageNumber
        ) {
          return;
        }
        if (registeredAfterWait) {
          canRenderTilesViaPdfium =
            baseSizeRef.current.width > 0 && baseSizeRef.current.height > 0;
        } else {
          schedulePdfiumRevisionRetry(docKey, docRevision);
        }
      }
      if (effectDisposed || (!hasValidPdfDocForTiles && !canRenderTilesViaPdfium)) {
        return;
      }
      // Do not start stale intermediate tile renders while live zoom is still moving
      if (Math.abs(scaleRef.current - effectiveRenderScaleRef.current) > 0.002) {
        return;
      }

      const tileCanvas = tileCanvasRef.current;
      if (!tileCanvas) return;

      const visibleNow = computeVisiblePageSlicePt(0);
      if (!visibleNow) {
        hideTileImperatively();
        if (isPrimaryPageRef.current) {
          onPrimaryRenderCompleteRef.current?.(pageNumber, effectiveRenderScale);
        }
        return;
      }

      const dpr = Math.min(
        maxTileDpr,
        typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
      );
      const rawScale = effectiveRenderScale * dpr;
      const cellPt = TILE_CELL_CSS_PX / Math.max(0.01, effectiveRenderScale);

      const prevMeta = renderedTileMetaRef.current;
      const eps = 1;
      if (
        prevMeta &&
        prevMeta.pageKey === pageKey &&
        Math.abs(prevMeta.renderScale - effectiveRenderScale) < 0.001 &&
        visibleNow.xPt >= prevMeta.xPt - eps &&
        visibleNow.yPt >= prevMeta.yPt - eps &&
        visibleNow.rightPt <= prevMeta.rightPt + eps &&
        visibleNow.bottomPt <= prevMeta.bottomPt + eps
      ) {
        if (isPrimaryPageRef.current) {
          onPrimaryRenderCompleteRef.current?.(pageNumber, effectiveRenderScale);
          scheduleTileRingPrefetch();
        }
        return;
      }

      // Fast path (0ms, primary page only): composite mipmap fallbacks & cached cells immediately; bail out if 100% cached
      if (isPrimaryPageRef.current && tryCompositeCachedTiles() === 'full') {
        scheduleTileRingPrefetch();
        return;
      }

      cancelActiveTileJob();
      const myToken = activeJobToken;
      activeTileJobBoundsRef.current = {
        pageKey,
        renderScale: effectiveRenderScale,
        xPt: visibleNow.xPt,
        yPt: visibleNow.yPt,
        rightPt: visibleNow.rightPt,
        bottomPt: visibleNow.bottomPt,
      };
      const isCancelled = () => effectDisposed || myToken !== activeJobToken;

      if (!isPrimaryPageRef.current) {
        await new Promise<void>((resolve) => window.setTimeout(resolve, 420));
        if (isCancelled()) return;
        if (Math.abs(scaleRef.current - effectiveRenderScaleRef.current) > 0.002) return;
      }

      const tileCancelSignal = {
        get cancelled() {
          return isCancelled();
        },
      };
      let completedPrimaryGridWaves = false;
      let passStoredAnyTile = false;
      try {
        let page: pdfjsLib.PDFPageProxy | null = null;
        let baseVp: { width: number; height: number } = {
          width: baseSizeRef.current.width,
          height: baseSizeRef.current.height,
        };
        if (!canRenderTilesViaPdfium && livePdfDoc !== null) {
          if (
            isPdfDocDestroyed(livePdfDoc) ||
            pageNumber < 1 ||
            pageNumber > (livePdfDoc.numPages || 0)
          ) {
            return;
          }
          page = await livePdfDoc.getPage(pageNumber);
          if (isCancelled()) return;
          const liveVp = page.getViewport({ scale: 1 });
          baseVp = { width: liveVp.width, height: liveVp.height };
        } else if (!canRenderTilesViaPdfium && (baseVp.width <= 0 || baseVp.height <= 0)) {
          return;
        }
        const vpBaseW = Math.max(1, baseVp.width);
        const vpBaseH = Math.max(1, baseVp.height);
        const maxBaseDim = Math.max(1, vpBaseW, vpBaseH);
        const resolvedTileBaseMaxDimPx = pageRenderCache.resolveSinglePassMaxDimPx(
          vpBaseW,
          vpBaseH,
          rawScale,
          defaultBaseMaxDimPx
        );
        const baseSafe =
          maxBaseDim * rawScale > resolvedTileBaseMaxDimPx
            ? resolvedTileBaseMaxDimPx / maxBaseDim
            : rawScale;

        const triage = pageTriageRef.current;
        const isPureScan = Boolean(
          triage &&
            triage.hasImages &&
            !triage.hasNativeText &&
            baseSnapTargetsRef.current !== EMPTY_TARGETS &&
            baseSnapTargetsRef.current.vectorLines.length === 0
        );
        if (isPureScan || rawScale <= baseSafe * 1.05) {
          hideTileImperatively();
          return;
        }

        const usePrimaryGridCache =
          isPrimaryPageRef.current && typeof createImageBitmap === 'function';

        if (usePrimaryGridCache) {
          const vpMaxGx = Math.max(0, Math.ceil(vpBaseW / cellPt) - 1);
          const vpMaxGy = Math.max(0, Math.ceil(vpBaseH / cellPt) - 1);
          const visMinGx = Math.max(0, Math.min(vpMaxGx, Math.floor(visibleNow.xPt / cellPt)));
          const visMaxGx = Math.max(
            visMinGx,
            Math.min(vpMaxGx, Math.floor(Math.max(0, visibleNow.rightPt - 0.5) / cellPt))
          );
          const visMinGy = Math.max(0, Math.min(vpMaxGy, Math.floor(visibleNow.yPt / cellPt)));
          const visMaxGy = Math.max(
            visMinGy,
            Math.min(vpMaxGy, Math.floor(Math.max(0, visibleNow.bottomPt - 0.5) / cellPt))
          );

          const cache = getActiveTileMap();

          // Recover any missing visible cells from warm CPU WebP / OPFS tile cache before calling PDF.js
          const missingVisibleCells: Array<{ gx: number; gy: number }> = [];
          for (let gy = visMinGy; gy <= visMaxGy; gy++) {
            for (let gx = visMinGx; gx <= visMaxGx; gx++) {
              const existing = cache.get(`${gx}:${gy}`);
              if (!existing || existing.bitmap.width <= 0 || existing.bitmap.height <= 0) {
                missingVisibleCells.push({ gx, gy });
              }
            }
          }
          if (missingVisibleCells.length > 0) {
            const recovered = await Promise.all(
              missingVisibleCells.map(async ({ gx, gy }) => ({
                gx,
                gy,
                bitmap: await pageRenderCache.getWarmZoomTileBitmap(makeWarmTileKey(gx, gy)),
              }))
            );
            let recoveredAny = false;
            const nowTs = performance.now();
            for (let ri = 0; ri < recovered.length; ri++) {
              const item = recovered[ri];
              if (!item.bitmap) continue;
              if (
                isCancelled() ||
                !isPrimaryPageRef.current ||
                zoomTileCacheScopeRef.current !== cacheScope ||
                zoomTileCacheDocRef.current !== pdfDocRef.current
              ) {
                try {
                  item.bitmap.close();
                } catch {
                  // ignore
                }
                continue;
              }
              const cell = getCellBoundsPt(item.gx, item.gy, cellPt, vpBaseW, vpBaseH);
              if (cell.wPt <= 0.1 || cell.hPt <= 0.1) {
                try {
                  item.bitmap.close();
                } catch {
                  // ignore
                }
                continue;
              }
              putCachedTile({
                key: `${item.gx}:${item.gy}`,
                gx: item.gx,
                gy: item.gy,
                bitmap: item.bitmap,
                xPt: cell.xPt,
                yPt: cell.yPt,
                wPt: cell.wPt,
                hPt: cell.hPt,
                tileScale: rawScale,
                byteSize: item.bitmap.width * item.bitmap.height * 4,
                lastUsedAt: nowTs,
              });
              recoveredAny = true;
              passStoredAnyTile = true;
            }
            if (isCancelled()) return;
            if (recoveredAny) {
              lastCompositeSig = '';
              const status = tryCompositeCachedTiles();
              if (status === 'full') {
                scheduleTileRingPrefetch();
                return;
              }
            }
          }

          // When PDFium is registered, render individual 512px cells (1x1) so foreground clip rects
          // match Rust's RustRenderCache entries from prefetchPdfiumRegion 1:1. Fall back to 2x2 chunks for PDF.js.
          const pdfiumReadyForTiles = await pageRenderCache.waitForPdfiumDocRegistered(
            docKey,
            docRevision
          );
          if (isCancelled()) return;
          const chunkStep = pdfiumReadyForTiles ? 1 : 2;

          const vpCenterXPt = visibleNow.xPt + visibleNow.wPt * 0.5;
          const vpCenterYPt = visibleNow.yPt + visibleNow.hPt * 0.5;
          const chunks: Array<{
            gxStart: number;
            gxEnd: number;
            gyStart: number;
            gyEnd: number;
            distSq: number;
          }> = [];

          for (let cy = visMinGy; cy <= visMaxGy; cy += chunkStep) {
            const blockMaxGy = Math.min(visMaxGy, cy + chunkStep - 1);
            for (let cx = visMinGx; cx <= visMaxGx; cx += chunkStep) {
              const blockMaxGx = Math.min(visMaxGx, cx + chunkStep - 1);
              let minGx = Infinity;
              let maxGx = -Infinity;
              let minGy = Infinity;
              let maxGy = -Infinity;
              for (let gy = cy; gy <= blockMaxGy; gy++) {
                for (let gx = cx; gx <= blockMaxGx; gx++) {
                  const existing = cache.get(`${gx}:${gy}`);
                  if (!existing || existing.bitmap.width <= 0 || existing.bitmap.height <= 0) {
                    if (gx < minGx) minGx = gx;
                    if (gx > maxGx) maxGx = gx;
                    if (gy < minGy) minGy = gy;
                    if (gy > maxGy) maxGy = gy;
                  }
                }
              }
              if (minGx > maxGx || minGy > maxGy) continue;

              const chunkXPt = minGx * cellPt;
              const chunkYPt = minGy * cellPt;
              const chunkRightPt = Math.min(vpBaseW, (maxGx + 1) * cellPt);
              const chunkBottomPt = Math.min(vpBaseH, (maxGy + 1) * cellPt);
              const chunkCenterXPt = (chunkXPt + chunkRightPt) * 0.5;
              const chunkCenterYPt = (chunkYPt + chunkBottomPt) * 0.5;
              const dx = chunkCenterXPt - vpCenterXPt;
              const dy = chunkCenterYPt - vpCenterYPt;
              chunks.push({
                gxStart: minGx,
                gxEnd: maxGx,
                gyStart: minGy,
                gyEnd: maxGy,
                distSq: dx * dx + dy * dy,
              });
            }
          }

          if (chunks.length === 0) {
            lastCompositeSig = '';
            if (tryCompositeCachedTiles() === 'full') {
              scheduleTileRingPrefetch();
            }
            return;
          }

          chunks.sort((a, b) => a.distSq - b.distSq);

          let serialChunks = chunks;

          if (pdfiumReadyForTiles) {
            const WAVE_SIZE = 3;
            const fallbackChunksForPdfJs: typeof chunks = [];
            let releaseWaveSlot: (() => void) | null = null;
            try {
              releaseWaveSlot = await pageRenderCache.acquireForegroundRenderSlot(
                true,
                tileCancelSignal
              );
              if (isCancelled()) return;

              for (let waveStart = 0; waveStart < chunks.length; waveStart += WAVE_SIZE) {
                if (isCancelled()) return;
                const wave = chunks.slice(waveStart, waveStart + WAVE_SIZE);
                let waveStoredAny = false;
                let waveRevisionMismatch = false;

                await Promise.allSettled(
                  wave.map(async (chunk) => {
                    if (isCancelled()) return;
                    const gx = chunk.gxStart;
                    const gy = chunk.gyStart;
                    const cellKey = `${gx}:${gy}`;
                    const ex = getActiveTileMap().get(cellKey);
                    if (ex && ex.bitmap.width > 0 && ex.bitmap.height > 0) {
                      return;
                    }

                    const regionXPt = gx * cellPt;
                    const regionYPt = gy * cellPt;
                    const regionRightPt = Math.min(vpBaseW, (gx + 1) * cellPt);
                    const regionBottomPt = Math.min(vpBaseH, (gy + 1) * cellPt);
                    const regionWPt = Math.max(1, regionRightPt - regionXPt);
                    const regionHPt = Math.max(1, regionBottomPt - regionYPt);
                    const maxTileDimPt = Math.max(1, regionWPt, regionHPt);
                    const tileScale =
                      maxTileDimPt * rawScale > MAX_TILE_CANVAS_DIM_PX
                        ? MAX_TILE_CANVAS_DIM_PX / maxTileDimPt
                        : rawScale;
                    if (tileScale <= baseSafe * 1.02) return;

                    const { fullPageW, fullPageH, clipX, clipY, clipW, clipH } =
                      computeEdgeSnappedTileClip(
                        regionXPt,
                        regionYPt,
                        regionRightPt,
                        regionBottomPt,
                        vpBaseW,
                        vpBaseH,
                        tileScale
                      );

                    const tileRenderStart = performance.now();
                    let chunkPdfiumBitmap: ImageBitmap | null = null;
                    try {
                      chunkPdfiumBitmap = await renderPageToImageBitmapViaPdfium({
                        docKey,
                        revision: docRevision,
                        pageIndex: pageNumber - 1,
                        widthPx: fullPageW,
                        heightPx: fullPageH,
                        clipX,
                        clipY,
                        clipW,
                        clipH,
                        tier: 'fg',
                      });
                      pageRenderCache.recordPdfiumRender();
                      const tileElapsedMs = performance.now() - tileRenderStart;
                      pageRenderCache.recordZoomTileRender(tileElapsedMs);
                      pageRenderCache.recordPageRenderDuration(docKey, pageNumber, tileElapsedMs);

                      const scopeStillValid =
                        !isCancelled() &&
                        !effectDisposed &&
                        isPrimaryPageRef.current &&
                        zoomTileCacheScopeRef.current === cacheScope &&
                        zoomTileCacheDocRef.current === pdfDocRef.current;
                      if (!scopeStillValid) {
                        try {
                          chunkPdfiumBitmap.close();
                        } catch {
                          // ignore
                        }
                        chunkPdfiumBitmap = null;
                        return;
                      }

                      const existingCell = getActiveTileMap().get(cellKey);
                      if (
                        !existingCell ||
                        existingCell.bitmap.width <= 0 ||
                        existingCell.bitmap.height <= 0
                      ) {
                        const cell = getCellBoundsPt(gx, gy, cellPt, vpBaseW, vpBaseH);
                        if (cell.wPt > 1 && cell.hPt > 1) {
                          const directBitmap = chunkPdfiumBitmap;
                          chunkPdfiumBitmap = null;
                          putCachedTile({
                            key: cellKey,
                            gx,
                            gy,
                            bitmap: directBitmap,
                            xPt: cell.xPt,
                            yPt: cell.yPt,
                            wPt: cell.wPt,
                            hPt: cell.hPt,
                            tileScale,
                            byteSize: directBitmap.width * directBitmap.height * 4,
                            lastUsedAt: performance.now(),
                          });
                          waveStoredAny = true;
                          passStoredAnyTile = true;
                        }
                      }
                    } catch (pdfiumErr) {
                      if (chunkPdfiumBitmap) {
                        try {
                          chunkPdfiumBitmap.close();
                        } catch {
                          // ignore
                        }
                        chunkPdfiumBitmap = null;
                      }
                      if (isPdfiumRevisionMismatchError(pdfiumErr)) {
                        waveRevisionMismatch = true;
                        schedulePdfiumRevisionRetry(docKey, docRevision);
                        return;
                      }
                      if (!isCancelled()) {
                        const context = `zoom-tile-chunk p${pageNumber} (${docKey} r${docRevision})`;
                        console.warn('[HezPDF][PDFium fallback]', context, pdfiumErr);
                        pageRenderCache.recordPdfJsFallback(context, pdfiumErr);
                        fallbackChunksForPdfJs.push(chunk);
                      }
                    } finally {
                      if (chunkPdfiumBitmap) {
                        try {
                          chunkPdfiumBitmap.close();
                        } catch {
                          // ignore
                        }
                      }
                    }
                  })
                );

                if (waveRevisionMismatch) {
                  return;
                }

                if (
                  waveStoredAny &&
                  !isCancelled() &&
                  !effectDisposed &&
                  isPrimaryPageRef.current &&
                  zoomTileCacheScopeRef.current === cacheScope &&
                  zoomTileCacheDocRef.current === pdfDocRef.current
                ) {
                  lastCompositeSig = '';
                  tryCompositeCachedTiles();
                }
              }
            } finally {
              if (releaseWaveSlot) {
                releaseWaveSlot();
                releaseWaveSlot = null;
              }
            }

            serialChunks = fallbackChunksForPdfJs;
          }

          for (let ci = 0; ci < serialChunks.length; ci++) {
            if (isCancelled()) return;
            const chunk = serialChunks[ci];

            // Skip chunk if all cells became cached
            let hasMissing = false;
            for (let gy = chunk.gyStart; gy <= chunk.gyEnd && !hasMissing; gy++) {
              for (let gx = chunk.gxStart; gx <= chunk.gxEnd; gx++) {
                const ex = getActiveTileMap().get(`${gx}:${gy}`);
                if (!ex || ex.bitmap.width <= 0 || ex.bitmap.height <= 0) {
                  hasMissing = true;
                  break;
                }
              }
            }
            if (!hasMissing) continue;

            const regionXPt = chunk.gxStart * cellPt;
            const regionYPt = chunk.gyStart * cellPt;
            const regionRightPt = Math.min(vpBaseW, (chunk.gxEnd + 1) * cellPt);
            const regionBottomPt = Math.min(vpBaseH, (chunk.gyEnd + 1) * cellPt);
            const regionWPt = Math.max(1, regionRightPt - regionXPt);
            const regionHPt = Math.max(1, regionBottomPt - regionYPt);
            const maxTileDimPt = Math.max(1, regionWPt, regionHPt);
            const tileScale =
              maxTileDimPt * rawScale > MAX_TILE_CANVAS_DIM_PX
                ? MAX_TILE_CANVAS_DIM_PX / maxTileDimPt
                : rawScale;
            if (tileScale <= baseSafe * 1.02) continue;

            const { fullPageW, fullPageH, clipX, clipY, clipW, clipH, tileW, tileH } =
              computeEdgeSnappedTileClip(
                regionXPt,
                regionYPt,
                regionRightPt,
                regionBottomPt,
                vpBaseW,
                vpBaseH,
                tileScale
              );
            const tileVp = page
              ? page.getViewport({
                  scale: tileScale,
                  offsetX: -regionXPt * tileScale,
                  offsetY: -regionYPt * tileScale,
                })
              : null;

            let releaseChunkSlot: (() => void) | null = null;
            let localChunkScratch: LocalForegroundScratchCanvas | null = null;
            let chunkPdfiumBitmap: ImageBitmap | null = null;
            try {
              releaseChunkSlot = await pageRenderCache.acquireForegroundRenderSlot(
                isPrimaryPageRef.current,
                tileCancelSignal
              );
              if (isCancelled()) return;

              const tileRenderStart = performance.now();
              let sliceSource: ImageBitmap | HTMLCanvasElement | null = null;
              let srcW = tileW;
              let srcH = tileH;

              if (await pageRenderCache.waitForPdfiumDocRegistered(docKey, docRevision)) {
                if (isCancelled()) return;
                try {
                  chunkPdfiumBitmap = await renderPageToImageBitmapViaPdfium({
                    docKey,
                    revision: docRevision,
                    pageIndex: pageNumber - 1,
                    widthPx: fullPageW,
                    heightPx: fullPageH,
                    clipX,
                    clipY,
                    clipW,
                    clipH,
                    tier: 'fg',
                  });
                  pageRenderCache.recordPdfiumRender();
                  if (isCancelled()) return;
                  sliceSource = chunkPdfiumBitmap;
                  srcW = chunkPdfiumBitmap.width;
                  srcH = chunkPdfiumBitmap.height;
                } catch (pdfiumErr) {
                  if (chunkPdfiumBitmap) {
                    try {
                      chunkPdfiumBitmap.close();
                    } catch {
                      // ignore
                    }
                    chunkPdfiumBitmap = null;
                  }
                  if (isPdfiumRevisionMismatchError(pdfiumErr)) {
                    schedulePdfiumRevisionRetry(docKey, docRevision);
                    return;
                  }
                  if (!isCancelled()) {
                    const context = `zoom-tile-chunk p${pageNumber} (${docKey} r${docRevision})`;
                    console.warn('[HezPDF][PDFium fallback]', context, pdfiumErr);
                    pageRenderCache.recordPdfJsFallback(context, pdfiumErr);
                  }
                }
              } else if (pageRenderCache.isPdfiumAvailable() && !isCancelled()) {
                const context = `zoom-tile-chunk p${pageNumber}`;
                pageRenderCache.warnPdfiumDocNotRegistered(docKey, docRevision, context);
                pageRenderCache.recordPdfJsFallback(
                  `PDFium skipped - doc not registered (${context})`
                );
              }

              if (!sliceSource) {
                if (!page) {
                  const fallbackDoc =
                    (pdfDocRef.current && !isPdfDocDestroyed(pdfDocRef.current)
                      ? pdfDocRef.current
                      : null) ?? (await ensurePdfJsDoc(docKey, `zoom-tile-chunk-fallback:p${pageNumber}`));
                  if (
                    isCancelled() ||
                    !fallbackDoc ||
                    isPdfDocDestroyed(fallbackDoc) ||
                    pageNumber < 1 ||
                    pageNumber > (fallbackDoc.numPages || 0)
                  ) {
                    return;
                  }
                  page = await fallbackDoc.getPage(pageNumber);
                }
                const resolvedTileVp =
                  tileVp ||
                  page.getViewport({
                    scale: tileScale,
                    offsetX: -regionXPt * tileScale,
                    offsetY: -regionYPt * tileScale,
                  });
                if (isCancelled() || !page || !resolvedTileVp) return;
                localChunkScratch = createLocalForegroundScratchCanvas(tileW, tileH);
                if (!localChunkScratch) return;
                const scratchCanvas = localChunkScratch.canvas;
                const scratchCtx = scratchCanvas.getContext('2d', {
                  alpha: false,
                  willReadFrequently: true,
                });
                if (!scratchCtx) return;
                resetCanvasContext2D(scratchCtx);
                scratchCtx.fillStyle = '#FFFFFF';
                scratchCtx.fillRect(0, 0, tileW, tileH);

                const task = page.render({
                  canvas: scratchCanvas,
                  canvasContext: scratchCtx,
                  viewport: resolvedTileVp,
                });
                activeTileTask = task;
                await task.promise;
                if (activeTileTask === task) {
                  activeTileTask = null;
                }
                if (isCancelled()) return;
                sliceSource = scratchCanvas;
                srcW = tileW;
                srcH = tileH;
              }

              const tileElapsedMs = performance.now() - tileRenderStart;
              pageRenderCache.recordZoomTileRender(tileElapsedMs);
              pageRenderCache.recordPageRenderDuration(docKey, pageNumber, tileElapsedMs);

              const scopeStillValid =
                !effectDisposed &&
                isPrimaryPageRef.current &&
                zoomTileCacheScopeRef.current === cacheScope &&
                zoomTileCacheDocRef.current === pdfDocRef.current;
              if (!scopeStillValid) return;

              if (
                chunkPdfiumBitmap &&
                chunk.gxStart === chunk.gxEnd &&
                chunk.gyStart === chunk.gyEnd
              ) {
                const gx = chunk.gxStart;
                const gy = chunk.gyStart;
                const cellKey = `${gx}:${gy}`;
                const existingCell = getActiveTileMap().get(cellKey);
                if (!existingCell || existingCell.bitmap.width <= 0 || existingCell.bitmap.height <= 0) {
                  const cell = getCellBoundsPt(gx, gy, cellPt, vpBaseW, vpBaseH);
                  if (cell.wPt > 1 && cell.hPt > 1) {
                    const directBitmap = chunkPdfiumBitmap;
                    chunkPdfiumBitmap = null;
                    putCachedTile({
                      key: cellKey,
                      gx,
                      gy,
                      bitmap: directBitmap,
                      xPt: cell.xPt,
                      yPt: cell.yPt,
                      wPt: cell.wPt,
                      hPt: cell.hPt,
                      tileScale,
                      byteSize: directBitmap.width * directBitmap.height * 4,
                      lastUsedAt: performance.now(),
                    });
                    passStoredAnyTile = true;
                  }
                }
              } else {
                const slicePromises: Array<Promise<void>> = [];
                const containTolPt = 0.75;
                for (let gy = chunk.gyStart; gy <= chunk.gyEnd; gy++) {
                  for (let gx = chunk.gxStart; gx <= chunk.gxEnd; gx++) {
                    const cellKey = `${gx}:${gy}`;
                    const existingCell = getActiveTileMap().get(cellKey);
                    if (existingCell && existingCell.bitmap.width > 0 && existingCell.bitmap.height > 0) {
                      continue;
                    }
                    const cell = getCellBoundsPt(gx, gy, cellPt, vpBaseW, vpBaseH);
                    if (cell.wPt <= 1 || cell.hPt <= 1) continue;
                    if (
                      cell.xPt < regionXPt - containTolPt ||
                      cell.yPt < regionYPt - containTolPt ||
                      cell.rightPt > regionRightPt + containTolPt ||
                      cell.bottomPt > regionBottomPt + containTolPt
                    ) {
                      continue;
                    }
                    const sx = Math.max(
                      0,
                      Math.min(srcW - 1, Math.round((cell.xPt - regionXPt) * tileScale))
                    );
                    const sy = Math.max(
                      0,
                      Math.min(srcH - 1, Math.round((cell.yPt - regionYPt) * tileScale))
                    );
                    const sRight = Math.max(
                      sx + 1,
                      Math.min(srcW, Math.round((cell.rightPt - regionXPt) * tileScale))
                    );
                    const sBottom = Math.max(
                      sy + 1,
                      Math.min(srcH, Math.round((cell.bottomPt - regionYPt) * tileScale))
                    );
                    const sw = sRight - sx;
                    const sh = sBottom - sy;
                    if (sw < 2 || sh < 2 || sx + sw > srcW || sy + sh > srcH) continue;

                    slicePromises.push(
                      createImageBitmap(sliceSource, sx, sy, sw, sh)
                        .then((bitmap) => {
                          if (
                            isCancelled() ||
                            effectDisposed ||
                            !isPrimaryPageRef.current ||
                            zoomTileCacheScopeRef.current !== cacheScope ||
                            zoomTileCacheDocRef.current !== pdfDocRef.current
                          ) {
                            try {
                              bitmap.close();
                            } catch {
                              // ignore
                            }
                            return;
                          }
                          putCachedTile({
                            key: cellKey,
                            gx,
                            gy,
                            bitmap,
                            xPt: cell.xPt,
                            yPt: cell.yPt,
                            wPt: cell.wPt,
                            hPt: cell.hPt,
                            tileScale,
                            byteSize: bitmap.width * bitmap.height * 4,
                            lastUsedAt: performance.now(),
                          });
                          passStoredAnyTile = true;
                        })
                        .catch(() => {
                          // ignore individual slice failures
                        })
                    );
                  }
                }
                if (slicePromises.length > 0) {
                  await Promise.allSettled(slicePromises);
                }
              }
            } finally {
              if (chunkPdfiumBitmap) {
                try {
                  chunkPdfiumBitmap.close();
                } catch {
                  // ignore
                }
                chunkPdfiumBitmap = null;
              }
              if (localChunkScratch) {
                localChunkScratch.dispose();
                localChunkScratch = null;
              }
              if (releaseChunkSlot) {
                releaseChunkSlot();
                releaseChunkSlot = null;
              }
            }

            // Immediately composite after each 2x2 chunk so center tiles sharpen first!
            if (
              !effectDisposed &&
              isPrimaryPageRef.current &&
              zoomTileCacheScopeRef.current === cacheScope &&
              zoomTileCacheDocRef.current === pdfDocRef.current
            ) {
              lastCompositeSig = '';
              tryCompositeCachedTiles();
            }
          }

          if (!effectDisposed && !isCancelled() && isPrimaryPageRef.current) {
            completedPrimaryGridWaves = true;
            if (renderedTileMetaRef.current === null) {
              onPrimaryRenderCompleteRef.current?.(pageNumber, effectiveRenderScale);
            }
            scheduleTileRingPrefetch();
          }
          return;
        }

        // Non-primary page fallback (or browsers without createImageBitmap)
        const slice = computeVisiblePageSlicePt(TILE_PAN_MARGIN_CSS_PX);
        if (!slice) {
          hideTileImperatively();
          return;
        }
        const regionXPt = slice.xPt;
        const regionYPt = slice.yPt;
        const regionRightPt = slice.rightPt;
        const regionBottomPt = slice.bottomPt;
        const regionWPt = Math.max(1, regionRightPt - regionXPt);
        const regionHPt = Math.max(1, regionBottomPt - regionYPt);
        const maxTileDimPt = Math.max(1, regionWPt, regionHPt);
        const tileScale =
          maxTileDimPt * rawScale > MAX_TILE_CANVAS_DIM_PX
            ? MAX_TILE_CANVAS_DIM_PX / maxTileDimPt
            : rawScale;
        if (tileScale <= baseSafe * 1.02) {
          hideTileImperatively();
          return;
        }

        const { fullPageW, fullPageH, clipX, clipY, clipW, clipH, tileW, tileH } =
          computeEdgeSnappedTileClip(
            regionXPt,
            regionYPt,
            regionRightPt,
            regionBottomPt,
            vpBaseW,
            vpBaseH,
            tileScale
          );
        const tileVp = page
          ? page.getViewport({
              scale: tileScale,
              offsetX: -regionXPt * tileScale,
              offsetY: -regionYPt * tileScale,
            })
          : null;

        let releaseFallbackSlot: (() => void) | null = null;
        let localFallbackScratch: LocalForegroundScratchCanvas | null = null;
        let fallbackPdfiumBitmap: ImageBitmap | null = null;
        try {
          releaseFallbackSlot = await pageRenderCache.acquireForegroundRenderSlot(
            isPrimaryPageRef.current,
            tileCancelSignal
          );
          if (isCancelled()) return;

          const fallbackTileRenderStart = performance.now();
          let drawSource: ImageBitmap | HTMLCanvasElement | null = null;
          let drawW = tileW;
          let drawH = tileH;

          if (await pageRenderCache.waitForPdfiumDocRegistered(docKey, docRevision)) {
            if (isCancelled()) return;
            try {
              fallbackPdfiumBitmap = await renderPageToImageBitmapViaPdfium({
                docKey,
                revision: docRevision,
                pageIndex: pageNumber - 1,
                widthPx: fullPageW,
                heightPx: fullPageH,
                clipX,
                clipY,
                clipW,
                clipH,
                tier: 'fg',
              });
              pageRenderCache.recordPdfiumRender();
              if (isCancelled()) return;
              drawSource = fallbackPdfiumBitmap;
              drawW = fallbackPdfiumBitmap.width;
              drawH = fallbackPdfiumBitmap.height;
            } catch (pdfiumErr) {
              if (fallbackPdfiumBitmap) {
                try {
                  fallbackPdfiumBitmap.close();
                } catch {
                  // ignore
                }
                fallbackPdfiumBitmap = null;
              }
              if (isPdfiumRevisionMismatchError(pdfiumErr)) {
                schedulePdfiumRevisionRetry(docKey, docRevision);
                return;
              }
              if (!isCancelled()) {
                const context = `zoom-tile-fallback p${pageNumber} (${docKey} r${docRevision})`;
                console.warn('[HezPDF][PDFium fallback]', context, pdfiumErr);
                pageRenderCache.recordPdfJsFallback(context, pdfiumErr);
              }
            }
          } else if (pageRenderCache.isPdfiumAvailable() && !isCancelled()) {
            const context = `zoom-tile-fallback p${pageNumber}`;
            pageRenderCache.warnPdfiumDocNotRegistered(docKey, docRevision, context);
            pageRenderCache.recordPdfJsFallback(
              `PDFium skipped - doc not registered (${context})`
            );
          }

          if (!drawSource) {
            if (!page) {
              const fallbackDoc =
                (pdfDocRef.current && !isPdfDocDestroyed(pdfDocRef.current)
                  ? pdfDocRef.current
                  : null) ?? (await ensurePdfJsDoc(docKey, `zoom-tile-render-fallback:p${pageNumber}`));
              if (
                isCancelled() ||
                !fallbackDoc ||
                isPdfDocDestroyed(fallbackDoc) ||
                pageNumber < 1 ||
                pageNumber > (fallbackDoc.numPages || 0)
              ) {
                return;
              }
              page = await fallbackDoc.getPage(pageNumber);
            }
            const resolvedTileVp =
              tileVp ||
              page.getViewport({
                scale: tileScale,
                offsetX: -regionXPt * tileScale,
                offsetY: -regionYPt * tileScale,
              });
            if (isCancelled() || !page || !resolvedTileVp) return;
            localFallbackScratch = createLocalForegroundScratchCanvas(tileW, tileH);
            if (!localFallbackScratch) return;
            const scratchCanvas = localFallbackScratch.canvas;
            const offCtx = scratchCanvas.getContext('2d', {
              alpha: false,
              willReadFrequently: true,
            });
            if (!offCtx) return;
            resetCanvasContext2D(offCtx);
            offCtx.fillStyle = '#FFFFFF';
            offCtx.fillRect(0, 0, tileW, tileH);

            const task = page.render({
              canvas: scratchCanvas,
              canvasContext: offCtx,
              viewport: resolvedTileVp,
            });
            activeTileTask = task;
            await task.promise;
            if (activeTileTask === task) {
              activeTileTask = null;
            }
            if (isCancelled()) return;
            drawSource = scratchCanvas;
            drawW = tileW;
            drawH = tileH;
          }

          const fallbackElapsedMs = performance.now() - fallbackTileRenderStart;
          pageRenderCache.recordZoomTileRender(fallbackElapsedMs);
          pageRenderCache.recordPageRenderDuration(docKey, pageNumber, fallbackElapsedMs);

          const displayCtx = tileCanvas.getContext('2d');
          if (!displayCtx) return;

          const nextRect = {
            leftPct: (regionXPt / vpBaseW) * 100,
            topPct: (regionYPt / vpBaseH) * 100,
            widthPct: (regionWPt / vpBaseW) * 100,
            heightPct: (regionHPt / vpBaseH) * 100,
          };

          // Atomic synchronous blit + CSS positioning (zero visual jitter, zero black flash)
          tileCanvas.width = drawW;
          tileCanvas.height = drawH;
          displayCtx.drawImage(drawSource, 0, 0);
          tileCanvas.style.left = `${nextRect.leftPct}%`;
          tileCanvas.style.top = `${nextRect.topPct}%`;
          tileCanvas.style.width = `${nextRect.widthPct}%`;
          tileCanvas.style.height = `${nextRect.heightPct}%`;
          tileCanvas.style.display = 'block';
          reportLiveDisplayCanvasGpuBytes();

          lastCompositeSig = '';
          tileRectPctRef.current = nextRect;
          renderedTileMetaRef.current = {
            pageKey,
            renderScale: effectiveRenderScale,
            xPt: regionXPt,
            yPt: regionYPt,
            rightPt: regionRightPt,
            bottomPt: regionBottomPt,
          };
          if (isPrimaryPageRef.current) {
            onPrimaryRenderCompleteRef.current?.(pageNumber, effectiveRenderScale);
          }
        } finally {
          if (fallbackPdfiumBitmap) {
            try {
              fallbackPdfiumBitmap.close();
            } catch {
              // ignore
            }
            fallbackPdfiumBitmap = null;
          }
          if (localFallbackScratch) {
            localFallbackScratch.dispose();
            localFallbackScratch = null;
          }
          if (releaseFallbackSlot) {
            releaseFallbackSlot();
            releaseFallbackSlot = null;
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!isCancelled() && !/cancelled/i.test(msg)) {
          console.warn(`Viewport tile render skipped on page ${pageNumber}:`, err);
        }
      } finally {
        if (myToken === activeJobToken) {
          activeTileJobBoundsRef.current = null;
        }
        if (
          completedPrimaryGridWaves &&
          passStoredAnyTile &&
          !effectDisposed &&
          !isCancelled() &&
          isPrimaryPageRef.current &&
          Math.abs(scaleRef.current - effectiveRenderScaleRef.current) <= 0.002
        ) {
          const postStatus = tryCompositeCachedTiles();
          if (postStatus !== 'full') {
            queueMicrotask(() => {
              if (
                !effectDisposed &&
                !isCancelled() &&
                isPrimaryPageRef.current &&
                Math.abs(scaleRef.current - effectiveRenderScaleRef.current) <= 0.002
              ) {
                void runTileRender();
              }
            });
          }
        }
      }
    };

    triggerTileRenderRef.current = () => {
      void runTileRender();
    };
    triggerTilePrefetchRef.current = () => {
      scheduleTileRingPrefetch();
    };
    tryCompositeCachedTilesRef.current = tryCompositeCachedTiles;
    cancelActiveTileJobRef.current = cancelActiveTileJob;

    // Immediately composite any matching GPU zoom tiles synchronously on mount / tab switch
    const mountCompositeStatus = isPrimaryPageRef.current ? tryCompositeCachedTiles() : 'none';
    if (isZoomSettled) {
      if (mountCompositeStatus === 'full') {
        scheduleTileRingPrefetch();
      } else {
        void runTileRender();
      }
    }

    return () => {
      effectDisposed = true;
      if (prefetchSettleTimerRef.current !== null) {
        window.clearTimeout(prefetchSettleTimerRef.current);
        prefetchSettleTimerRef.current = null;
      }
      if (triggerTileRenderRef.current) {
        triggerTileRenderRef.current = null;
      }
      if (triggerTilePrefetchRef.current) {
        triggerTilePrefetchRef.current = null;
      }
      if (tryCompositeCachedTilesRef.current === tryCompositeCachedTiles) {
        tryCompositeCachedTilesRef.current = null;
      }
      if (cancelActiveTileJobRef.current === cancelActiveTileJob) {
        cancelActiveTileJobRef.current = null;
      }
      cancelActiveTileJob();
    };
  }, [
    renderDocDep,
    docKey,
    docRevision,
    pageNumber,
    effectiveRenderScale,
    baseMaxDimPx,
    defaultBaseMaxDimPx,
    maxTileDpr,
    isZoomSettled,
    isPrimaryPage,
    tileModeActive,
    baseSize.width,
    baseSize.height,
    computeVisiblePageSlicePt,
    getZoomTileTotalBytes,
    reportZoomTilesGpuBytes,
    reportLiveDisplayCanvasGpuBytes,
    prefetchAdjacentPagesAtZoom,
    contextRecoveryNonce,
    pdfiumRevRetryNonce,
    schedulePdfiumRevisionRetry,
    backingInspectScale,
    isAtInspectScale,
  ]);

  // Dedicated Center-75% Idle Inspect Warming (runs even at overview / Fit Width when tileModeActive is false)
  useEffect(() => {
    const pageKey = `${docKey}:${docRevision}:${pageNumber}`;
    const inspectScope =
      backingInspectScale > 0 ? `${pageKey}:${backingInspectScale.toFixed(4)}` : '';

    if (
      inspectCacheScopeRef.current &&
      inspectCacheDocRef.current === null &&
      pdfDocRef.current !== null &&
      inspectCacheScopeRef.current.startsWith(`${pageKey}:`)
    ) {
      inspectCacheDocRef.current = pdfDocRef.current;
    }

    const inspectScopeValid =
      isPrimaryPage &&
      backingInspectScale > 0 &&
      (!inspectCacheScopeRef.current ||
        (inspectCacheScopeRef.current.startsWith(`${pageKey}:`) &&
          Math.abs(inspectCacheScaleRef.current - backingInspectScale) <= 0.005 &&
          (inspectCacheDocRef.current === null ||
            pdfDocRef.current === null ||
            inspectCacheDocRef.current === pdfDocRef.current)));

    if (!inspectScopeValid) {
      if (inspectTileCacheRef.current.size > 0) {
        const prevMeta = inspectTileCacheMetaRef.current;
        const canStash =
          prevMeta &&
          (prevMeta.tabId !== docKey || prevMeta.pageNumber !== pageNumber || !isPrimaryPage) &&
          prevMeta.revision === pageRenderCache.getTabRevision(prevMeta.tabId);
        if (canStash && prevMeta) {
          pageRenderCache.stashGpuZoomTiles(
            prevMeta.tabId,
            prevMeta.revision,
            prevMeta.pageNumber,
            prevMeta.scale,
            inspectTileCacheRef.current.values(),
            true
          );
        } else {
          for (const entry of inspectTileCacheRef.current.values()) {
            try {
              entry.bitmap.close();
            } catch {
              // ignore
            }
          }
        }
        inspectTileCacheRef.current.clear();
        reportZoomTilesGpuBytes();
      }
      inspectCacheScopeRef.current = isPrimaryPage && backingInspectScale > 0 ? inspectScope : '';
      inspectCacheScaleRef.current =
        isPrimaryPage && backingInspectScale > 0 ? backingInspectScale : 0;
      inspectCacheDocRef.current =
        isPrimaryPage && backingInspectScale > 0 ? pdfDocRef.current : null;
      inspectTileCacheMetaRef.current =
        isPrimaryPage && backingInspectScale > 0
          ? { tabId: docKey, revision: docRevision, pageNumber, scale: backingInspectScale }
          : null;
    } else if (isPrimaryPage && backingInspectScale > 0) {
      inspectCacheScopeRef.current = inspectScope;
      inspectCacheScaleRef.current = backingInspectScale;
      inspectTileCacheMetaRef.current = {
        tabId: docKey,
        revision: docRevision,
        pageNumber,
        scale: backingInspectScale,
      };
      if (pdfDocRef.current !== null) {
        inspectCacheDocRef.current = pdfDocRef.current;
      }
    }

    if (
      isPrimaryPage &&
      backingInspectScale > 0 &&
      inspectTileCacheRef.current.size === 0 &&
      Boolean(docKey)
    ) {
      const restoredInspectTiles = pageRenderCache.takeGpuZoomTiles(
        docKey,
        docRevision,
        pageNumber,
        backingInspectScale,
        true
      );
      if (restoredInspectTiles.length > 0) {
        for (let i = 0; i < restoredInspectTiles.length; i++) {
          const tile = restoredInspectTiles[i];
          if (tile.bitmap.width > 0 && tile.bitmap.height > 0) {
            inspectTileCacheRef.current.set(tile.key, tile);
          }
        }
        inspectTileCacheMetaRef.current = {
          tabId: docKey,
          revision: docRevision,
          pageNumber,
          scale: backingInspectScale,
        };
        reportZoomTilesGpuBytes();
      }
    }

    if (
      !isPrimaryPage ||
      canvasPaintedNonce <= 0 ||
      !isZoomSettled ||
      effectiveInspectPeekActive ||
      isAtInspectScale ||
      backingInspectScale <= 0 ||
      !docKey ||
      !pageRenderCache.isPdfiumDocRegistered(docKey, docRevision)
    ) {
      return;
    }

    let disposed = false;
    let settleTimer: number | null = null;

    const scheduleIdleWarm = (delayMs = 250) => {
      if (disposed) return;
      if (settleTimer !== null) {
        window.clearTimeout(settleTimer);
      }
      settleTimer = window.setTimeout(() => {
        settleTimer = null;
        void runIdleInspectWarm();
      }, delayMs);
    };

    const isBusyOrInterrupted = () => {
      if (disposed || !isPrimaryPageRef.current || isInspectHoldActiveRef.current) return true;
      if (Math.abs(scaleRef.current - effectiveRenderScaleRef.current) > 0.002) return true;
      if (activeTileJobBoundsRef.current !== null) return true;
      if (performance.now() - lastScrollActivityAtRef.current < 250) return true;
      return false;
    };

    const runIdleInspectWarm = async () => {
      if (disposed || !isPrimaryPageRef.current || isInspectHoldActiveRef.current) return;
      const sinceScroll = performance.now() - lastScrollActivityAtRef.current;
      if (sinceScroll < 250 || activeTileJobBoundsRef.current !== null) {
        scheduleIdleWarm(Math.max(80, Math.round(255 - Math.min(250, sinceScroll))));
        return;
      }

      const safeBaseW = Math.max(1, baseSizeRef.current.width);
      const safeBaseH = Math.max(1, baseSizeRef.current.height);
      const dpr = Math.min(
        maxTileDpr,
        typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
      );
      const inspectRawScale = backingInspectScale * dpr;
      const maxBaseDim = Math.max(1, safeBaseW, safeBaseH);
      const inspectResolvedBaseMaxDimPx = pageRenderCache.resolveSinglePassMaxDimPx(
        safeBaseW,
        safeBaseH,
        inspectRawScale,
        defaultBaseMaxDimPx
      );
      let inspectCappedAtMaxDim = maxBaseDim * inspectRawScale > inspectResolvedBaseMaxDimPx;
      let inspectBaseSafeScale = inspectCappedAtMaxDim
        ? inspectResolvedBaseMaxDimPx / maxBaseDim
        : inspectRawScale;
      const estBaseW = Math.max(1, Math.round(safeBaseW * inspectBaseSafeScale));
      const estBaseH = Math.max(1, Math.round(safeBaseH * inspectBaseSafeScale));
      if (estBaseW * estBaseH > 16_777_216) {
        inspectCappedAtMaxDim = maxBaseDim * inspectRawScale > defaultBaseMaxDimPx;
        inspectBaseSafeScale = inspectCappedAtMaxDim
          ? defaultBaseMaxDimPx / maxBaseDim
          : inspectRawScale;
      }

      const inspectNeedsTiles =
        inspectRawScale > inspectBaseSafeScale * 1.05 && !isPureScanForTile;

      if (!inspectNeedsTiles) {
        // Below tile threshold (e.g., Letter pages at 200%): do NOT tile; enqueue ONE full-page base prefetch into RustRenderCache
        if (backingInspectScale > effectiveRenderScale * 1.05) {
          const targetScale = isPureScanForTile
            ? Math.min(inspectBaseSafeScale, 2.5)
            : inspectBaseSafeScale;
          const targetW = Math.max(1, Math.round(safeBaseW * targetScale));
          const targetH = Math.max(1, Math.round(safeBaseH * targetScale));
          if (
            targetW * targetH <= 16_777_216 &&
            pageRenderCache.getL1Bitmap(docKey, docRevision, pageNumber, targetScale) === null
          ) {
            void pageRenderCache.prefetchPdfiumRegion({
              docKey,
              revision: docRevision,
              pageIndex: pageNumber - 1,
              widthPx: targetW,
              heightPx: targetH,
            });
          }
        }
        return;
      }

      // Tiled Inspect scale (e.g., blueprints): warm 512px tiles covering center 75% (x in [12.5%, 87.5%], y in [12.5%, 87.5%]) ordered center-out
      const TILE_CELL_CSS_PX = 512;
      const MAX_TILE_CANVAS_DIM_PX = 2048;
      const MAX_IMAGE_BITMAP_HANDLES = 2048;
      const cellPt = TILE_CELL_CSS_PX / Math.max(0.01, backingInspectScale);
      const maxGx = Math.max(0, Math.ceil(safeBaseW / cellPt) - 1);
      const maxGy = Math.max(0, Math.ceil(safeBaseH / cellPt) - 1);

      const minXPt = safeBaseW * 0.125;
      const maxXPt = safeBaseW * 0.875;
      const minYPt = safeBaseH * 0.125;
      const maxYPt = safeBaseH * 0.875;

      const cMinGx = Math.max(0, Math.min(maxGx, Math.floor(minXPt / cellPt)));
      const cMaxGx = Math.max(cMinGx, Math.min(maxGx, Math.floor(Math.max(0, maxXPt - 0.5) / cellPt)));
      const cMinGy = Math.max(0, Math.min(maxGy, Math.floor(minYPt / cellPt)));
      const cMaxGy = Math.max(cMinGy, Math.min(maxGy, Math.floor(Math.max(0, maxYPt - 0.5) / cellPt)));

      const visibleSlice = computeVisiblePageSlicePt(0);
      const centerXPt = visibleSlice
        ? visibleSlice.xPt + visibleSlice.wPt * 0.5
        : safeBaseW * 0.5;
      const centerYPt = visibleSlice
        ? visibleSlice.yPt + visibleSlice.hPt * 0.5
        : safeBaseH * 0.5;

      const warmCandidates: Array<{
        gx: number;
        gy: number;
        xPt: number;
        yPt: number;
        wPt: number;
        hPt: number;
        distSq: number;
      }> = [];

      for (let gy = cMinGy; gy <= cMaxGy; gy++) {
        for (let gx = cMinGx; gx <= cMaxGx; gx++) {
          const cellKey = `${gx}:${gy}`;
          const existing = inspectTileCacheRef.current.get(cellKey);
          if (existing && existing.bitmap.width > 0 && existing.bitmap.height > 0) {
            continue;
          }
          const xPt = gx * cellPt;
          const yPt = gy * cellPt;
          const rightPt = Math.min(safeBaseW, (gx + 1) * cellPt);
          const bottomPt = Math.min(safeBaseH, (gy + 1) * cellPt);
          const wPt = Math.max(0, rightPt - xPt);
          const hPt = Math.max(0, bottomPt - yPt);
          if (wPt <= 1 || hPt <= 1) continue;

          const dx = xPt + wPt * 0.5 - centerXPt;
          const dy = yPt + hPt * 0.5 - centerYPt;
          warmCandidates.push({
            gx,
            gy,
            xPt,
            yPt,
            wPt,
            hPt,
            distSq: dx * dx + dy * dy,
          });
        }
      }

      if (warmCandidates.length === 0) return;
      warmCandidates.sort((a, b) => a.distSq - b.distSq);

      const persistentBudgetBytes = Math.max(
        24 * 1024 * 1024,
        Math.round(pageRenderCache.getAvailableZoomTileBudgetBytes() * 0.3)
      );
      const getInspectCacheBytes = () => {
        let b = 0;
        for (const e of inspectTileCacheRef.current.values()) {
          b += e.byteSize;
        }
        return b;
      };

      let nextCandidateIdx = 0;
      const BATCH_SIZE = 2;
      while (nextCandidateIdx < warmCandidates.length) {
        if (isBusyOrInterrupted()) return;
        const curInspectBytes = getInspectCacheBytes();
        const totalHandles =
          zoomTileCacheRef.current.size + inspectTileCacheRef.current.size;
        if (
          curInspectBytes >= persistentBudgetBytes ||
          totalHandles >= MAX_IMAGE_BITMAP_HANDLES
        ) {
          break;
        }

        const pair = warmCandidates.slice(nextCandidateIdx, nextCandidateIdx + BATCH_SIZE);
        nextCandidateIdx += pair.length;

        await Promise.allSettled(
          pair.map(async (item) => {
            if (isBusyOrInterrupted()) return;
            const cellKey = `${item.gx}:${item.gy}`;
            const existing = inspectTileCacheRef.current.get(cellKey);
            if (existing && existing.bitmap.width > 0 && existing.bitmap.height > 0) {
              return;
            }
            const maxTileDimPt = Math.max(1, item.wPt, item.hPt);
            const tileScale =
              maxTileDimPt * inspectRawScale > MAX_TILE_CANVAS_DIM_PX
                ? MAX_TILE_CANVAS_DIM_PX / maxTileDimPt
                : inspectRawScale;
            if (tileScale <= inspectBaseSafeScale * 1.02) return;

            const { fullPageW, fullPageH, clipX, clipY, clipW, clipH } =
              computeEdgeSnappedTileClip(
                item.xPt,
                item.yPt,
                item.xPt + item.wPt,
                item.yPt + item.hPt,
                safeBaseW,
                safeBaseH,
                tileScale
              );

            let bmp: ImageBitmap | null = null;
            try {
              bmp = await renderPageToImageBitmapViaPdfium({
                docKey,
                revision: docRevision,
                pageIndex: pageNumber - 1,
                widthPx: fullPageW,
                heightPx: fullPageH,
                clipX,
                clipY,
                clipW,
                clipH,
                tier: 'prefetch',
              });
              pageRenderCache.recordPdfiumRender();

              if (
                disposed ||
                !isPrimaryPageRef.current ||
                inspectCacheScopeRef.current !== inspectScope
              ) {
                try {
                  bmp.close();
                } catch {
                  // ignore
                }
                bmp = null;
                return;
              }

              const byteSize = bmp.width * bmp.height * 4;
              if (
                getInspectCacheBytes() + byteSize > persistentBudgetBytes &&
                inspectTileCacheRef.current.size > 0
              ) {
                try {
                  bmp.close();
                } catch {
                  // ignore
                }
                bmp = null;
                return;
              }

              const existingNow = inspectTileCacheRef.current.get(cellKey);
              if (existingNow) {
                try {
                  existingNow.bitmap.close();
                } catch {
                  // ignore
                }
              }
              const storedBmp = bmp;
              bmp = null;
              inspectTileCacheRef.current.set(cellKey, {
                key: cellKey,
                gx: item.gx,
                gy: item.gy,
                bitmap: storedBmp,
                xPt: item.xPt,
                yPt: item.yPt,
                wPt: item.wPt,
                hPt: item.hPt,
                tileScale,
                byteSize,
                lastUsedAt: performance.now(),
                isInspectPin: true,
              });
              reportZoomTilesGpuBytes();
            } catch {
              // ignore background warm error
            } finally {
              if (bmp) {
                try {
                  bmp.close();
                } catch {
                  // ignore
                }
              }
            }
          })
        );
      }

      if (isBusyOrInterrupted()) return;

      // Queue any remaining center-75% tiles into RustRenderCache via prefetchPdfiumRegion (capped at 56)
      const remaining = warmCandidates.slice(nextCandidateIdx, nextCandidateIdx + 56);
      for (let i = 0; i < remaining.length; i++) {
        if (isBusyOrInterrupted()) return;
        const item = remaining[i];
        const cellKey = `${item.gx}:${item.gy}`;
        if (inspectTileCacheRef.current.has(cellKey)) continue;

        const maxTileDimPt = Math.max(1, item.wPt, item.hPt);
        const tileScale =
          maxTileDimPt * inspectRawScale > MAX_TILE_CANVAS_DIM_PX
            ? MAX_TILE_CANVAS_DIM_PX / maxTileDimPt
            : inspectRawScale;
        if (tileScale <= inspectBaseSafeScale * 1.02) continue;

        const { fullPageW, fullPageH, clipX, clipY, clipW, clipH } =
          computeEdgeSnappedTileClip(
            item.xPt,
            item.yPt,
            item.xPt + item.wPt,
            item.yPt + item.hPt,
            safeBaseW,
            safeBaseH,
            tileScale
          );

        void pageRenderCache.prefetchPdfiumRegion({
          docKey,
          revision: docRevision,
          pageIndex: pageNumber - 1,
          widthPx: fullPageW,
          heightPx: fullPageH,
          clipX,
          clipY,
          clipW,
          clipH,
        });
      }
    };

    scheduleIdleWarm(250);

    return () => {
      disposed = true;
      if (settleTimer !== null) {
        window.clearTimeout(settleTimer);
        settleTimer = null;
      }
    };
  }, [
    isPrimaryPage,
    canvasPaintedNonce,
    isZoomSettled,
    effectiveInspectPeekActive,
    isAtInspectScale,
    backingInspectScale,
    effectiveRenderScale,
    docKey,
    docRevision,
    pageNumber,
    renderDocDep,
    baseSize.width,
    baseSize.height,
    maxTileDpr,
    defaultBaseMaxDimPx,
    isPureScanForTile,
    computeVisiblePageSlicePt,
    reportZoomTilesGpuBytes,
  ]);

  // Passive scroll/resize observer for Hi-DPI viewport tile panning (pauses background cache 1200ms)
  useEffect(() => {
    if (!tileModeActive) return;
    const container = containerRef.current;
    const vpEl = container?.closest('[data-pdf-viewport="true"]') as HTMLElement | null;
    const pageKey = `${docKey}:${docRevision}:${pageNumber}`;
    let debounceTimer: number | null = null;
    let throttleTimer: number | null = null;
    let lastScrollFetchAt = 0;
    let rafId: number | null = null;

    const checkTileCoverage = () => {
      if (Math.abs(scaleRef.current - effectiveRenderScaleRef.current) > 0.002) {
        return;
      }
      const visibleNow = computeVisiblePageSlicePt(0);
      if (!visibleNow) {
        if (renderedTileMetaRef.current !== null) {
          renderedTileMetaRef.current = null;
          tileRectPctRef.current = null;
          if (tileCanvasRef.current) {
            tileCanvasRef.current.style.display = 'none';
          }
        }
        return;
      }
      const meta = renderedTileMetaRef.current;
      const eps = 1;
      if (
        meta &&
        meta.pageKey === pageKey &&
        Math.abs(meta.renderScale - effectiveRenderScale) < 0.001 &&
        visibleNow.xPt >= meta.xPt - eps &&
        visibleNow.yPt >= meta.yPt - eps &&
        visibleNow.rightPt <= meta.rightPt + eps &&
        visibleNow.bottomPt <= meta.bottomPt + eps
      ) {
        return;
      }
      triggerTileRenderRef.current?.();
    };

    const scheduleCheck = () => {
      const now = performance.now();
      lastScrollActivityAtRef.current = now;
      if (vpEl) {
        const curLeft = container
          ? Math.round(
              vpEl.getBoundingClientRect().left - container.getBoundingClientRect().left
            )
          : vpEl.scrollLeft;
        const curTop = vpEl.scrollTop;
        const prevPos = lastScrollPosRef.current;
        if (prevPos) {
          const dLeft = curLeft - prevPos.left;
          const dTop = curTop - prevPos.top;
          if (Math.abs(dLeft) > 0.5 || Math.abs(dTop) > 0.5) {
            scrollDirRef.current = { dx: dLeft, dy: dTop };
          }
        }
        lastScrollPosRef.current = { left: curLeft, top: curTop };
      }
      if (prefetchSettleTimerRef.current !== null) {
        window.clearTimeout(prefetchSettleTimerRef.current);
        prefetchSettleTimerRef.current = null;
      }
      const pdfiumActive = pageRenderCache.isPdfiumAvailable();
      if (pdfiumActive) {
        // Do NOT cancel an in-flight visible-tile fetch on micro scroll ticks if it still intersects the current viewport
        const inFlight = activeTileJobBoundsRef.current;
        if (inFlight) {
          const visNow = computeVisiblePageSlicePt(0);
          const stillIntersects =
            Boolean(visNow) &&
            inFlight.pageKey === pageKey &&
            Math.abs(inFlight.renderScale - effectiveRenderScale) < 0.001 &&
            inFlight.xPt < visNow!.rightPt &&
            inFlight.rightPt > visNow!.xPt &&
            inFlight.yPt < visNow!.bottomPt &&
            inFlight.bottomPt > visNow!.yPt;
          if (!stillIntersects) {
            cancelActiveTileJobRef.current?.();
          }
        }
      } else {
        cancelActiveTileJobRef.current?.();
      }
      pageRenderCache.notifyUserActivity(1200);
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer);
      }
      const scrollDebounceMs = pdfiumActive ? 35 : 60;
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null;
        if (throttleTimer !== null) {
          window.clearTimeout(throttleTimer);
          throttleTimer = null;
        }
        lastScrollFetchAt = performance.now();
        checkTileCoverage();
      }, scrollDebounceMs);

      // 0ms RAF fast-path: composite full OR partial cached 512px cells immediately on next paint frame
      if (rafId === null && isPrimaryPageRef.current && tryCompositeCachedTilesRef.current) {
        rafId = window.requestAnimationFrame(() => {
          rafId = null;
          const hitStatus = tryCompositeCachedTilesRef.current?.();
          if (hitStatus === 'full') {
            if (debounceTimer !== null) {
              window.clearTimeout(debounceTimer);
              debounceTimer = null;
            }
            if (throttleTimer !== null) {
              window.clearTimeout(throttleTimer);
              throttleTimer = null;
            }
            triggerTilePrefetchRef.current?.();
          } else if (pdfiumActive) {
            // 80ms leading/trailing throttle so scrolling past Ring 2 pulls Rust-cached Ring 3–4 corridor tiles onto the GPU mid-scroll
            const elapsed = performance.now() - lastScrollFetchAt;
            if (elapsed >= 80) {
              if (throttleTimer !== null) {
                window.clearTimeout(throttleTimer);
                throttleTimer = null;
              }
              lastScrollFetchAt = performance.now();
              if (!activeTileJobBoundsRef.current) {
                checkTileCoverage();
              }
            } else if (throttleTimer === null) {
              throttleTimer = window.setTimeout(() => {
                throttleTimer = null;
                lastScrollFetchAt = performance.now();
                if (!activeTileJobBoundsRef.current) {
                  checkTileCoverage();
                }
              }, Math.max(1, Math.round(80 - elapsed)));
            }
          }
        });
      }
    };

    vpEl?.addEventListener('scroll', scheduleCheck, { passive: true });
    vpEl?.addEventListener('hez-viewport-pan', scheduleCheck);
    window.addEventListener('resize', scheduleCheck, { passive: true });
    return () => {
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer);
      }
      if (throttleTimer !== null) {
        window.clearTimeout(throttleTimer);
      }
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      vpEl?.removeEventListener('scroll', scheduleCheck);
      vpEl?.removeEventListener('hez-viewport-pan', scheduleCheck);
      window.removeEventListener('resize', scheduleCheck);
    };
  }, [
    tileModeActive,
    docKey,
    docRevision,
    pageNumber,
    effectiveRenderScale,
    computeVisiblePageSlicePt,
  ]);

  const widthPx = Math.max(1, baseSize.width * scale);
  const heightPx = Math.max(1, baseSize.height * scale);

  const clientToPt = useCallback(
    (clientX: number, clientY: number) => {
      const el = containerRef.current;
      if (!el) return { xPt: 0, yPt: 0 };
      const rect = el.getBoundingClientRect();
      const xPt = Math.max(0, Math.min(baseSize.width, (clientX - rect.left) / Math.max(0.01, scale)));
      const yPt = Math.max(0, Math.min(baseSize.height, (clientY - rect.top) / Math.max(0.01, scale)));
      return { xPt, yPt };
    },
    [baseSize.width, baseSize.height, scale]
  );

  // Live hover ghost preview for Typewriter and Stamp/Signature tools
  const typewriterPreview = useMemo(() => {
    if (
      activeTool !== 'typewriter' ||
      !cursorPt ||
      drawDraft ||
      dragActionRef.current ||
      pendingCursorPaste ||
      inspectorPickActive
    ) {
      return null;
    }
    const cfg = resolveEffectiveSnapConfig({
      tool: 'typewriter',
      settingsMap: toolSnapSettings,
      globalSnapEnabled,
      ctrlPressed,
      shiftPressed,
    });
    return solveSmartTypewriterSnap({
      rawXPt: cursorPt.xPt,
      rawYPt: cursorPt.yPt,
      pageWidthPt: baseSize.width,
      pageHeightPt: baseSize.height,
      scale,
      fontSizePt: activeStyle.fontSize || 12,
      fontFamily: activeStyle.fontFamily,
      fontWeight: activeStyle.fontWeight,
      fontStyle: activeStyle.fontStyle,
      lineHeight: activeStyle.lineHeight ?? 1,
      spaceBefore: activeStyle.spaceBefore,
      spaceAfter: activeStyle.spaceAfter,
      charScaleX: activeStyle.charScaleX,
      letterSpacing: activeStyle.letterSpacing,
      wordSpacing: activeStyle.wordSpacing,
      baselinePaddingPct: activeStyle.baselinePaddingPct ?? DEFAULT_TYPEWRITER_BASELINE_PAD_PCT,
      customPlaceholderText: pendingTypewriterText || undefined,
      defaultTextAlign:
        activeStyle.textAlign === 'center' || activeStyle.textAlign === 'right'
          ? activeStyle.textAlign
          : 'left',
      strokeWidth: activeStyle.strokeWidth,
      borderPt: getTypewriterBorderPt(activeStyle),
      padSidePt: getTypewriterPaddingPt(activeStyle),
      targets: effectiveTargets,
      useBaseline: cfg.snapBaseline,
      useBelowText: cfg.snapBelowText,
      useTopOfText: cfg.snapTopOfText,
      useLineSnap: cfg.lineSnap,
      useHorizontalLines: cfg.snapHorizontalLines,
      useCellCenter: cfg.snapCellCenter,
      smartAlign: cfg.smartAlign,
      proximity: snapProximity,
      snapOffsetSettings,
      visibleBoundsPt: getVisibleBoundsPt(),
    });
  }, [
    activeTool,
    cursorPt,
    drawDraft,
    pendingCursorPaste,
    inspectorPickActive,
    toolSnapSettings,
    globalSnapEnabled,
    ctrlPressed,
    shiftPressed,
    baseSize.width,
    baseSize.height,
    scale,
    activeStyle,
    pendingTypewriterText,
    effectiveTargets,
    snapProximity,
    snapOffsetSettings,
    getVisibleBoundsPt,
  ]);

  const stampPreview = useMemo(() => {
    if (
      (activeTool !== 'stamp' && activeTool !== 'signature') ||
      !activeStamp ||
      !cursorPt ||
      drawDraft ||
      dragActionRef.current ||
      pendingCursorPaste ||
      inspectorPickActive
    ) {
      return null;
    }
    const cfg = resolveEffectiveSnapConfig({
      tool: activeTool,
      settingsMap: toolSnapSettings,
      globalSnapEnabled,
      ctrlPressed,
      shiftPressed,
    });
    const baseW =
      activeStamp.defaultWidthPt ||
      (activeStamp.kind === 'symbol-stamp' ? 36 : 130);
    const baseH =
      activeStamp.defaultHeightPt ||
      (activeStamp.kind === 'symbol-stamp' ? 36 : 44);
    const effAutoShrink = Boolean(activeStamp.autoShrink);
    const effAutoExpand = Boolean(activeStamp.autoExpand);

    const isSymbolStamp = activeStamp.kind === 'symbol-stamp';
    const cellCenterOffsetX = isSymbolStamp ? (activeStamp.cellCenterOffsetX ?? 0.5) : 0.5;
    const cellCenterOffsetY = isSymbolStamp ? (activeStamp.cellCenterOffsetY ?? 0.5) : 0.5;

    const resolvedWritingLineOffsetY =
      activeStamp.writingLineOffsetY ??
      (activeStamp.kind === 'text-stamp'
        ? 0.68
        : activeStamp.kind === 'symbol-stamp'
        ? 1.0
        : 0.85);
    const isTextStamp = activeStamp.kind === 'text-stamp';

    return solveSmartStampSnap({
      rawXPt: cursorPt.xPt,
      rawYPt: cursorPt.yPt,
      pageWidthPt: baseSize.width,
      pageHeightPt: baseSize.height,
      scale,
      baseWidthPt: baseW,
      baseHeightPt: baseH,
      writingLineOffsetY: resolvedWritingLineOffsetY,
      centerOffsetX: activeStamp.centerOffsetX ?? 0.5,
      cellCenterOffsetX,
      cellCenterOffsetY,
      ...(isTextStamp
        ? {
            isTextStamp: true,
            textStampFontSizePt: activeStyle.fontSize || 12,
            snapWritingLine: activeStamp.snapWritingLine !== false,
            snapBorders:
              activeStamp.snapBorders ??
              Boolean(
                activeStamp.borderColor !== 'transparent' &&
                  (activeStamp.borderOpacity ?? 1) > 0 &&
                  (activeStamp.borderWidth ?? 2) > 0
              ),
            borderSnapAlign: activeStamp.borderSnapAlign ?? 'outer-edge',
            borderWidthPt:
              activeStamp.borderColor === 'transparent' || (activeStamp.borderOpacity ?? 1) <= 0
                ? 0
                : activeStamp.borderWidth ?? 2,
          }
        : {}),
      autoShrink: effAutoShrink,
      autoExpand: effAutoExpand,
      targets: effectiveTargets,
      useBaseline: cfg.snapBaseline,
      useBelowText: cfg.snapBelowText,
      useTopOfText: cfg.snapTopOfText,
      useLineSnap: cfg.lineSnap,
      useHorizontalLines: cfg.snapHorizontalLines,
      useCellCenter: cfg.snapCellCenter,
      smartAlign: cfg.smartAlign,
      proximity: snapProximity,
      snapOffsetSettings,
      visibleBoundsPt: getVisibleBoundsPt(),
    });
  }, [
    activeTool,
    activeStamp,
    activeStyle.fontSize,
    cursorPt,
    drawDraft,
    pendingCursorPaste,
    inspectorPickActive,
    toolSnapSettings,
    globalSnapEnabled,
    ctrlPressed,
    shiftPressed,
    baseSize.width,
    baseSize.height,
    scale,
    effectiveTargets,
    snapProximity,
    snapOffsetSettings,
    getVisibleBoundsPt,
  ]);

  const computeFormFieldPlacementPreview = useCallback(
    (
      tool: ToolId,
      rawXPt: number,
      rawYPt: number,
      ctrl: boolean,
      shift: boolean
    ): {
      tool: ToolId;
      boxLeftPt: number;
      boxTopPt: number;
      boxWidthPt: number;
      boxHeightPt: number;
      textAlign: 'left' | 'center' | 'right';
      snapped: boolean;
      snappedX: boolean;
      snappedY: boolean;
      isPointMode: boolean;
      guides: SnapGuideLine[];
      underlineWidthPt?: number;
    } | null => {
      if (!isFormFieldType(tool)) return null;
      const cfg = resolveEffectiveSnapConfig({
        tool,
        settingsMap: toolSnapSettings,
        globalSnapEnabled,
        ctrlPressed: ctrl,
        shiftPressed: shift,
      });
      const rawBorderStyle: FormBorderStyle =
        activeStyle.formBorderStyle ??
        (activeStyle.lineStyle === 'dashed' ? 'dashed' : 'solid');
      const effStrokeW =
        activeStyle.strokeColor &&
        activeStyle.strokeColor !== 'transparent' &&
        (activeStyle.borderOpacity ?? 1) > 0 &&
        (activeStyle.strokeWidth ?? 0) > 0
          ? activeStyle.strokeWidth
          : 0;
      const hasAuthorBorder = effStrokeW > 0;
      const isUnderlineBorder = hasAuthorBorder && rawBorderStyle === 'underline';

      if (tool === 'form-textfield' || tool === 'form-dropdown') {
        const tfToolDef = tool === 'form-textfield' ? toolFormFieldDefaults?.['form-textfield'] : undefined;
        const isSingleLineAutoTextField =
          tool === 'form-textfield' &&
          !tfToolDef?.multiline &&
          (Boolean(tfToolDef?.shrinkToFit) || activeStyle.fontSize === 0);
        const fsPt =
          activeStyle.fontSize && activeStyle.fontSize > 0
            ? activeStyle.fontSize
            : isSingleLineAutoTextField
            ? 11
            : 12;
        const topBorderPt = hasAuthorBorder && !isUnderlineBorder ? effStrokeW : 0;
        const bottomBorderPt = hasAuthorBorder ? effStrokeW : 0;
        const autoBorderW = getEffectiveFieldBorderWidthPt(activeStyle);
        const tightContentH = Math.max(10, Math.round(fsPt * 1.25 * 10) / 10);
        const hPt = isSingleLineAutoTextField
          ? computeBoxHeightPtForAutoMaxFont(fsPt, autoBorderW)
          : Math.round((tightContentH + topBorderPt + bottomBorderPt) * 10) / 10;
        const baselineFromBoxTopPt = isSingleLineAutoTextField
          ? hPt - getSingleLineBaselineOffsetFromBottomPt(hPt, autoBorderW)
          : topBorderPt +
            (tightContentH - fsPt) / 2 +
            getTypewriterBaselineOffsetPt(
              fsPt,
              1,
              activeStyle.fontFamily,
              activeStyle.fontWeight,
              activeStyle.fontStyle
            );
        const defaultAlign: 'left' | 'center' | 'right' =
          activeStyle.textAlign === 'center' || activeStyle.textAlign === 'right'
            ? activeStyle.textAlign
            : 'left';

        const twSnap = solveSmartTypewriterSnap({
          rawXPt,
          rawYPt,
          pageWidthPt: baseSize.width,
          pageHeightPt: baseSize.height,
          scale,
          fontSizePt: fsPt,
          fontFamily: activeStyle.fontFamily,
          fontWeight: activeStyle.fontWeight,
          fontStyle: activeStyle.fontStyle,
          lineHeight: 1,
          defaultTextAlign: defaultAlign,
          strokeWidth: effStrokeW,
          borderPt: topBorderPt,
          targets: effectiveTargets,
          useBaseline: cfg.snapBaseline,
          useBelowText: cfg.snapBelowText,
          useTopOfText: cfg.snapTopOfText,
          useLineSnap: cfg.lineSnap,
          useHorizontalLines: cfg.snapHorizontalLines,
          useCellCenter: cfg.snapCellCenter,
          smartAlign: cfg.smartAlign,
          proximity: snapProximity,
          snapOffsetSettings,
          visibleBoundsPt: getVisibleBoundsPt(),
        });

        let boxWidthPt = Math.min(160, Math.max(24, baseSize.width));
        let boxLeftPt = 0;
        let boxHeightPt = hPt;
        if (twSnap.gridCellRect) {
          const cell = twSnap.gridCellRect;
          boxLeftPt = Math.max(0, cell.leftX);
          boxWidthPt = Math.max(16, Math.min(baseSize.width - boxLeftPt, cell.rightX - cell.leftX));
          const cellH = cell.bottomY - cell.topY;
          if (cellH >= 10 && cellH < boxHeightPt) {
            boxHeightPt = cellH;
          }
        } else if (
          twSnap.targetLineStartPt !== undefined &&
          twSnap.targetLineEndPt !== undefined
        ) {
          const resolvedStartXPt =
            twSnap.zone === 'tab'
              ? Math.max(twSnap.targetLineStartPt, twSnap.anchorXPt)
              : twSnap.targetLineStartPt;
          boxLeftPt = Math.max(0, resolvedStartXPt);
          boxWidthPt = Math.max(
            24,
            Math.min(baseSize.width - boxLeftPt, twSnap.targetLineEndPt - boxLeftPt)
          );
        } else if (twSnap.textAlign === 'center') {
          boxLeftPt = Math.max(
            0,
            Math.min(baseSize.width - boxWidthPt, twSnap.anchorXPt - boxWidthPt / 2)
          );
        } else if (twSnap.textAlign === 'right') {
          boxLeftPt = Math.max(
            0,
            Math.min(baseSize.width - boxWidthPt, twSnap.anchorXPt - boxWidthPt)
          );
        } else {
          boxLeftPt = Math.max(0, Math.min(baseSize.width - boxWidthPt, twSnap.anchorXPt));
        }

        const innerH = Math.max(8, boxHeightPt - topBorderPt - bottomBorderPt);
        const effBaselineOffset = isSingleLineAutoTextField
          ? boxHeightPt - getSingleLineBaselineOffsetFromBottomPt(boxHeightPt, autoBorderW)
          : topBorderPt +
            (innerH - fsPt) / 2 +
            getTypewriterBaselineOffsetPt(
              fsPt,
              1,
              activeStyle.fontFamily,
              activeStyle.fontWeight,
              activeStyle.fontStyle
            );
        const boxTopPt = Math.max(
          0,
          Math.min(baseSize.height - boxHeightPt, twSnap.baselineYPt - effBaselineOffset)
        );

        return {
          tool,
          boxLeftPt,
          boxTopPt,
          boxWidthPt,
          boxHeightPt,
          textAlign: twSnap.textAlign,
          snapped: twSnap.snapped,
          snappedX: twSnap.guides.some((g) => g.kind === 'v' || g.kind === 'point'),
          snappedY: twSnap.guides.some(
            (g) => g.kind === 'h' || g.kind === 'target-line' || g.kind === 'point'
          ),
          isPointMode: false,
          guides: twSnap.guides,
          underlineWidthPt: isUnderlineBorder ? effStrokeW : undefined,
        };
      }

      if (tool === 'form-checkbox' || tool === 'form-radio') {
        const stSnap = solveSmartStampSnap({
          rawXPt,
          rawYPt,
          pageWidthPt: baseSize.width,
          pageHeightPt: baseSize.height,
          scale,
          baseWidthPt: 14,
          baseHeightPt: 14,
          writingLineOffsetY: 0.82,
          centerOffsetX: 0.5,
          cellCenterOffsetX: 0.5,
          cellCenterOffsetY: 0.5,
          autoShrink: cfg.autoShrink,
          autoExpand: cfg.autoExpand,
          constrainAutoExpandToSquareCell: true,
          minFitBoxPt: 8,
          cellMarginPt: hasAuthorBorder ? 2 : 0,
          targets: effectiveTargets,
          useBaseline: cfg.snapBaseline,
          useBelowText: cfg.snapBelowText,
          useTopOfText: cfg.snapTopOfText,
          useLineSnap: cfg.lineSnap,
          useHorizontalLines: cfg.snapHorizontalLines,
          useCellCenter: cfg.snapCellCenter,
          smartAlign: false,
          proximity: snapProximity,
          snapOffsetSettings,
          visibleBoundsPt: getVisibleBoundsPt(),
        });

        let boxLeftPt = stSnap.boxLeftPt;
        let boxTopPt = stSnap.boxTopPt;
        let boxWidthPt = stSnap.boxWidthPt;
        let boxHeightPt = stSnap.boxHeightPt;

        if (
          !hasAuthorBorder &&
          stSnap.gridCellIsSmallSquare &&
          stSnap.gridCellAutoFitted &&
          cfg.borderlessOversizePct > 0
        ) {
          const factor = 1 + cfg.borderlessOversizePct / 100;
          const cx = boxLeftPt + boxWidthPt / 2;
          const cy = boxTopPt + boxHeightPt / 2;
          boxWidthPt = Math.min(baseSize.width, boxWidthPt * factor);
          boxHeightPt = Math.min(baseSize.height, boxHeightPt * factor);
          boxLeftPt = Math.max(0, Math.min(baseSize.width - boxWidthPt, cx - boxWidthPt / 2));
          boxTopPt = Math.max(0, Math.min(baseSize.height - boxHeightPt, cy - boxHeightPt / 2));
        }

        return {
          tool,
          boxLeftPt,
          boxTopPt,
          boxWidthPt,
          boxHeightPt,
          textAlign: 'center',
          snapped: stSnap.snapped,
          snappedX: stSnap.guides.some((g) => g.kind === 'v' || g.kind === 'point'),
          snappedY: stSnap.guides.some(
            (g) => g.kind === 'h' || g.kind === 'target-line' || g.kind === 'point'
          ),
          isPointMode: false,
          guides: stSnap.guides,
        };
      }

      if (tool === 'form-signature') {
        const twSnap = solveSmartTypewriterSnap({
          rawXPt,
          rawYPt,
          pageWidthPt: baseSize.width,
          pageHeightPt: baseSize.height,
          scale,
          fontSizePt: 11,
          fontFamily: activeStyle.fontFamily,
          fontWeight: activeStyle.fontWeight,
          fontStyle: activeStyle.fontStyle,
          lineHeight: 1,
          defaultTextAlign: 'left',
          strokeWidth: effStrokeW,
          borderPt: hasAuthorBorder && !isUnderlineBorder ? effStrokeW : 0,
          targets: effectiveTargets,
          useBaseline: true,
          useBelowText: cfg.snapBelowText,
          useTopOfText: cfg.snapTopOfText,
          useLineSnap: true,
          useHorizontalLines: cfg.snapHorizontalLines,
          useCellCenter: cfg.snapCellCenter,
          smartAlign: cfg.smartAlign,
          proximity: snapProximity,
          snapOffsetSettings,
          visibleBoundsPt: getVisibleBoundsPt(),
        });

        let boxWidthPt = Math.min(180, Math.max(40, baseSize.width));
        let boxHeightPt = 28;
        let boxLeftPt = 0;
        if (twSnap.gridCellRect) {
          const cell = twSnap.gridCellRect;
          boxLeftPt = Math.max(0, cell.leftX);
          boxWidthPt = Math.max(24, Math.min(baseSize.width - boxLeftPt, cell.rightX - cell.leftX));
          const cellH = cell.bottomY - cell.topY;
          if (cellH >= 14 && cellH <= 44) {
            boxHeightPt = cellH;
          }
        } else if (
          twSnap.targetLineStartPt !== undefined &&
          twSnap.targetLineEndPt !== undefined
        ) {
          const resolvedStartXPt =
            twSnap.zone === 'tab'
              ? Math.max(twSnap.targetLineStartPt, twSnap.anchorXPt)
              : twSnap.targetLineStartPt;
          boxLeftPt = Math.max(0, resolvedStartXPt);
          boxWidthPt = Math.max(
            36,
            Math.min(baseSize.width - boxLeftPt, twSnap.targetLineEndPt - boxLeftPt)
          );
        } else {
          boxLeftPt = Math.max(0, Math.min(baseSize.width - boxWidthPt, twSnap.anchorXPt));
        }

        const boxTopPt = Math.max(
          0,
          Math.min(baseSize.height - boxHeightPt, twSnap.baselineYPt - boxHeightPt + 2)
        );

        return {
          tool,
          boxLeftPt,
          boxTopPt,
          boxWidthPt,
          boxHeightPt,
          textAlign: 'center',
          snapped: twSnap.snapped,
          snappedX: twSnap.guides.some((g) => g.kind === 'v' || g.kind === 'point'),
          snappedY: twSnap.guides.some(
            (g) => g.kind === 'h' || g.kind === 'target-line' || g.kind === 'point'
          ),
          isPointMode: false,
          guides: twSnap.guides,
        };
      }

      // form-listbox / form-button: point-snapped top-left placement preview
      const thickOff = getToolBorderOffsetPt(tool, activeStyle.strokeWidth ?? 1, scale);
      const boxInsetPt =
        !isUnderlineBorder ? getBorderBoxCenterInsetPt(tool, activeStyle, scale) : 0;
      const printMarginInsetPt = Math.max(
        getPrintMarginHalfStrokePt(tool, activeStyle, 1.5),
        boxInsetPt
      );
      const ptSnap = solvePointSnap({
        rawXPt,
        rawYPt,
        pageWidthPt: baseSize.width,
        pageHeightPt: baseSize.height,
        scale,
        targets: effectiveTargets,
        useBaseline: cfg.snapBaseline,
        useBelowText: cfg.snapBelowText,
        useTopOfText: cfg.snapTopOfText,
        useLineSnap: cfg.lineSnap,
        useUnderscoreLines: cfg.snapUnderscoreLines,
        thicknessOffsetPt: thickOff,
        printMarginInsetPt,
        proximity: snapProximity,
        emitPointGuide: true,
        visibleBoundsPt: getVisibleBoundsPt(),
      });
      const defW = tool === 'form-button' ? 96 : 160;
      const defH = tool === 'form-button' ? 26 : 64;
      const boxLeftPt = Math.max(
        0,
        Math.min(baseSize.width - defW, ptSnap.xPt - boxInsetPt)
      );
      const boxTopPt = Math.max(
        0,
        Math.min(baseSize.height - defH, ptSnap.yPt - boxInsetPt)
      );

      return {
        tool,
        boxLeftPt,
        boxTopPt,
        boxWidthPt: defW,
        boxHeightPt: defH,
        textAlign:
          tool === 'form-button'
            ? activeStyle.textAlign === 'left' || activeStyle.textAlign === 'right'
              ? activeStyle.textAlign
              : 'center'
            : activeStyle.textAlign === 'center' || activeStyle.textAlign === 'right'
            ? activeStyle.textAlign
            : 'left',
        snapped: ptSnap.snappedX || ptSnap.snappedY,
        snappedX: ptSnap.snappedX,
        snappedY: ptSnap.snappedY,
        isPointMode: true,
        guides: ptSnap.guides,
      };
    },
    [
      activeStyle,
      baseSize.height,
      baseSize.width,
      effectiveTargets,
      getVisibleBoundsPt,
      globalSnapEnabled,
      scale,
      snapOffsetSettings,
      snapProximity,
      toolFormFieldDefaults,
      toolSnapSettings,
    ]
  );

  const formPreview = useMemo(() => {
    if (
      !isFormFieldType(activeTool) ||
      !cursorPt ||
      drawDraft ||
      dragActionRef.current ||
      pendingCursorPaste ||
      inspectorPickActive
    ) {
      return null;
    }
    return computeFormFieldPlacementPreview(
      activeTool,
      cursorPt.xPt,
      cursorPt.yPt,
      ctrlPressed,
      shiftPressed
    );
  }, [
    activeTool,
    computeFormFieldPlacementPreview,
    ctrlPressed,
    cursorPt,
    drawDraft,
    inspectorPickActive,
    pendingCursorPaste,
    shiftPressed,
  ]);

  const isColumnSelectArmed =
    activeTool === 'text-select' &&
    (columnSelectMode !== 'none' || altPressed || drawDraft?.kind === 'column-select');

  const firstPointHoverSnap = useMemo(() => {
    const hoverSnapTool: ToolId | null = isColumnSelectArmed
      ? 'area-select'
      : FIRST_POINT_SNAP_HOVER_TOOLS.has(activeTool) && !isFormFieldType(activeTool)
      ? activeTool
      : null;
    if (
      !hoverSnapTool ||
      !cursorPt ||
      drawDraft ||
      dragActionRef.current ||
      pendingCursorPaste ||
      inspectorPickActive
    ) {
      return null;
    }
    const cfg = resolveEffectiveSnapConfig({
      tool: hoverSnapTool,
      settingsMap: toolSnapSettings,
      globalSnapEnabled,
      ctrlPressed,
      shiftPressed,
    });
    const thickOff =
      hoverSnapTool === 'area-select'
        ? 0
        : getToolBorderOffsetPt(hoverSnapTool, activeStyle.strokeWidth ?? 1, scale);
    const tbInsetPt =
      hoverSnapTool === 'textbox'
        ? getBorderBoxCenterInsetPt('textbox', activeStyle, scale)
        : 0;
    const printMarginInsetPt =
      hoverSnapTool === 'area-select'
        ? 0
        : hoverSnapTool === 'textbox'
        ? Math.max(getPrintMarginHalfStrokePt('textbox', activeStyle), tbInsetPt)
        : getPrintMarginHalfStrokePt(hoverSnapTool, activeStyle, 1.5);
    return solvePointSnap({
      rawXPt: cursorPt.xPt,
      rawYPt: cursorPt.yPt,
      pageWidthPt: baseSize.width,
      pageHeightPt: baseSize.height,
      scale,
      targets: effectiveTargets,
      useBaseline: cfg.snapBaseline,
      useBelowText: cfg.snapBelowText,
      useTopOfText: cfg.snapTopOfText,
      useLineSnap: cfg.lineSnap,
      useUnderscoreLines: cfg.snapUnderscoreLines,
      thicknessOffsetPt: thickOff,
      printMarginInsetPt,
      proximity: snapProximity,
      emitPointGuide: true,
      visibleBoundsPt: getVisibleBoundsPt(),
    });
  }, [
    activeTool,
    isColumnSelectArmed,
    cursorPt,
    drawDraft,
    pendingCursorPaste,
    inspectorPickActive,
    toolSnapSettings,
    globalSnapEnabled,
    ctrlPressed,
    shiftPressed,
    activeStyle,
    baseSize.width,
    baseSize.height,
    scale,
    effectiveTargets,
    snapProximity,
    getVisibleBoundsPt,
  ]);

  const getAnnotFullBoundsNorm = useCallback((a: PdfAnnotation) => {
    const b = getAnnotBoundsNorm(a);
    let minX = b.minX;
    let minY = b.minY;
    let maxX = b.maxX;
    let maxY = b.maxY;
    if (a.rects && a.rects.length > 0) {
      for (const r of a.rects) {
        minX = Math.min(minX, r.x);
        minY = Math.min(minY, r.y);
        maxX = Math.max(maxX, r.x + r.width);
        maxY = Math.max(maxY, r.y + r.height);
      }
    }
    if (a.inkPaths && a.inkPaths.length > 0) {
      for (const path of a.inkPaths) {
        for (const pt of path) {
          minX = Math.min(minX, pt.x);
          minY = Math.min(minY, pt.y);
          maxX = Math.max(maxX, pt.x);
          maxY = Math.max(maxY, pt.y);
        }
      }
    }
    const extraPoints = (a as PdfAnnotation & { points?: Array<{ x: number; y: number }> }).points;
    if (extraPoints && extraPoints.length > 0) {
      for (const pt of extraPoints) {
        minX = Math.min(minX, pt.x);
        minY = Math.min(minY, pt.y);
        maxX = Math.max(maxX, pt.x);
        maxY = Math.max(maxY, pt.y);
      }
    }
    return { minX, minY, maxX, maxY };
  }, []);

  const getMarqueeHitIds = useCallback(
    (annots: PdfAnnotation[], x1: number, y1: number, x2: number, y2: number): string[] => {
      const hits: string[] = [];
      for (const a of annots) {
        if (!isFormMode && isFormFieldType(a.type)) continue;
        if (isFormMode && formModeOtherMarkupsMode === 'locked' && !isFormFieldType(a.type)) {
          continue;
        }
        if (a.type === 'highlight' && a.rects && a.rects.length > 0) {
          const hitsAnyRect = a.rects.some(
            (r) =>
              r.x <= x2 &&
              r.x + r.width >= x1 &&
              r.y <= y2 &&
              r.y + r.height >= y1
          );
          if (hitsAnyRect) {
            hits.push(a.id);
          }
          continue;
        }
        const b = getAnnotFullBoundsNorm(a);
        if (b.minX <= x2 && b.maxX >= x1 && b.minY <= y2 && b.maxY >= y1) {
          hits.push(a.id);
        }
      }
      return hits;
    },
    [getAnnotFullBoundsNorm, isFormMode, formModeOtherMarkupsMode]
  );

  const resolveMarqueeResultIds = useCallback(
    (mode: 'replace' | 'add' | 'toggle', baseSelectedIds: string[], hitIds: string[]): string[] => {
      if (mode === 'replace') return hitIds;
      if (mode === 'add') {
        const seen = new Set<string>(baseSelectedIds);
        const result = [...baseSelectedIds];
        for (const id of hitIds) {
          if (!seen.has(id)) {
            seen.add(id);
            result.push(id);
          }
        }
        return result;
      }
      // toggle: symmetric difference (baseSelectedIds XOR hitIds)
      const hitSet = new Set<string>(hitIds);
      const baseSet = new Set<string>(baseSelectedIds);
      const result: string[] = [];
      for (const id of baseSelectedIds) {
        if (!hitSet.has(id)) result.push(id);
      }
      for (const id of hitIds) {
        if (!baseSet.has(id)) result.push(id);
      }
      return result;
    },
    []
  );

  const marqueePreview = useMemo(() => {
    if (!drawDraft || drawDraft.kind !== 'marquee') return null;
    const x1 = Math.min(drawDraft.startXPt, drawDraft.curXPt) / Math.max(1, baseSize.width);
    const y1 = Math.min(drawDraft.startYPt, drawDraft.curYPt) / Math.max(1, baseSize.height);
    const x2 = Math.max(drawDraft.startXPt, drawDraft.curXPt) / Math.max(1, baseSize.width);
    const y2 = Math.max(drawDraft.startYPt, drawDraft.curYPt) / Math.max(1, baseSize.height);
    if (x2 - x1 <= 0.002 && y2 - y1 <= 0.002) return null;
    const hitIds = getMarqueeHitIds(pageAnnotations, x1, y1, x2, y2);
    const resultIds = resolveMarqueeResultIds(drawDraft.mode, drawDraft.baseSelectedIds, hitIds);
    return {
      mode: drawDraft.mode,
      baseSet: new Set<string>(drawDraft.baseSelectedIds),
      hitSet: new Set<string>(hitIds),
      resultSet: new Set<string>(resultIds),
    };
  }, [
    drawDraft,
    baseSize.width,
    baseSize.height,
    pageAnnotations,
    getMarqueeHitIds,
    resolveMarqueeResultIds,
  ]);

  // Unified placement + tool-native snapping solver for pendingCursorPaste (shared by live ghost preview & click-to-place)
  const computeCursorPastePlacement = useCallback(
    (xPt: number, yPt: number, bypassSnap: boolean) => {
      if (!pendingCursorPaste) return null;
      const normX = xPt / Math.max(1, baseSize.width);
      const normY = yPt / Math.max(1, baseSize.height);

      if (pendingCursorPaste.kind === 'external-image') {
        const wNorm = Math.min(0.95, pendingCursorPaste.widthPt / Math.max(1, baseSize.width));
        const hNorm = Math.min(0.95, pendingCursorPaste.heightPt / Math.max(1, baseSize.height));
        const xNorm = Math.max(0, Math.min(1 - wNorm, normX - wNorm / 2));
        const yNorm = Math.max(0, Math.min(1 - hNorm, normY - hNorm / 2));
        return {
          kind: 'external-image' as const,
          imageDataUrl: pendingCursorPaste.imageDataUrl,
          xNorm,
          yNorm,
          wNorm,
          hNorm,
          guides: [] as SnapGuideLine[],
        };
      }

      const items = pendingCursorPaste.items;
      if (items.length === 0) return null;
      const gb = getGroupBoundsNorm(items);
      const gCx = (gb.minX + gb.maxX) / 2;
      const gCy = (gb.minY + gb.maxY) / 2;
      const baseDx = Math.max(-gb.minX, Math.min(1 - gb.maxX, normX - gCx));
      const baseDy = Math.max(-gb.minY, Math.min(1 - gb.maxY, normY - gCy));

      let snapDxPt = 0;
      let snapDyPt = 0;
      let guides: SnapGuideLine[] = [];

      if (!bypassSnap && globalSnapEnabled) {
        const snapTargets = augmentSnapTargetsWithPrintMargins(
          augmentSnapTargetsWithAnnotations(
            targetsWithRaster,
            pageAnnotations,
            pageNumber,
            baseSize.width,
            baseSize.height
          ),
          baseSize.width,
          baseSize.height,
          resolvedPrintMarginsPt,
          snapToPrintMarginsEnabled
        );
        const visibleBoundsPt = getVisibleBoundsPt();

        if (items.length === 1) {
          const item = items[0];
          const candXPt = (item.x + baseDx) * baseSize.width;
          const candYPt = (item.y + baseDy) * baseSize.height;
          const origWPt = item.width * baseSize.width;
          const origHPt = item.height * baseSize.height;
          const cfg = resolveEffectiveSnapConfig({
            tool: item.type,
            settingsMap: toolSnapSettings,
            globalSnapEnabled,
            ctrlPressed: false,
            shiftPressed,
          });
          const thickOff = getToolBorderOffsetPt(item.type, item.style.strokeWidth ?? 1, scale);

          if (item.type === 'typewriter') {
            const twSize = resolveTypewriterLocalSizePt(item, baseSize.width, baseSize.height);
            const moveFitScale = computeTypewriterFitScale(
              item,
              twSize.localWidthPt,
              twSize.localHeightPt
            );
            const res = solveTextAnnotationMoveSnap({
              xPt: candXPt,
              yPt: candYPt,
              wPt: origWPt,
              hPt: origHPt,
              fontSizePt: (item.style.fontSize || 12) * moveFitScale,
              fontFamily: item.style.fontFamily,
              fontWeight: item.style.fontWeight,
              fontStyle: item.style.fontStyle,
              lineHeight: item.style.lineHeight ?? 1,
              spaceBefore: (item.style.spaceBefore ?? 0) * moveFitScale,
              baselinePaddingPct:
                item.style.baselinePaddingPct ?? DEFAULT_TYPEWRITER_BASELINE_PAD_PCT,
              textAlign: item.style.textAlign || item.textAlign || 'left',
              borderPt: getTypewriterBorderPt(item.style),
              padPt: getTypewriterPaddingPt(item.style),
              pageWidthPt: baseSize.width,
              pageHeightPt: baseSize.height,
              scale,
              targets: snapTargets,
              useBaseline: cfg.snapBaseline,
              useBelowText: cfg.snapBelowText,
              useTopOfText: cfg.snapTopOfText,
              useLineSnap: cfg.lineSnap,
              useHorizontalLines: cfg.snapHorizontalLines,
              useCellCenter: cfg.snapCellCenter,
              smartAlign: cfg.smartAlign,
              thicknessOffsetPt: thickOff,
              proximity: snapProximity,
              snapOffsetSettings,
              visibleBoundsPt,
            });
            snapDxPt = res.xPt - candXPt;
            snapDyPt = res.yPt - candYPt;
            guides = res.guides;
          } else if (item.type === 'form-textfield' || item.type === 'form-dropdown') {
            const effFontPt = getFormFieldEffectiveFontPt(item, origHPt);
            const borderW = getEffectiveFieldBorderWidthPt(item.style);
            const isMultilineField =
              item.type === 'form-textfield' && Boolean(item.formField?.multiline);
            const res = solveTextAnnotationMoveSnap({
              xPt: candXPt,
              yPt: candYPt,
              wPt: origWPt,
              hPt: origHPt,
              fontSizePt: effFontPt,
              fontFamily: item.style.fontFamily,
              fontWeight: item.style.fontWeight,
              fontStyle: item.style.fontStyle,
              lineHeight: isMultilineField ? 1.12 : 1,
              baselineOffsetPtOverride: getFormFieldBaselineOffsetPt(item, origHPt),
              textAlign: item.style.textAlign || item.textAlign || 'left',
              borderPt: borderW,
              pageWidthPt: baseSize.width,
              pageHeightPt: baseSize.height,
              scale,
              targets: snapTargets,
              useBaseline: cfg.snapBaseline,
              useBelowText: cfg.snapBelowText,
              useTopOfText: cfg.snapTopOfText,
              useLineSnap: cfg.lineSnap,
              useHorizontalLines: cfg.snapHorizontalLines,
              useCellCenter: cfg.snapCellCenter,
              smartAlign: cfg.smartAlign,
              thicknessOffsetPt: thickOff,
              proximity: snapProximity,
              snapOffsetSettings,
              visibleBoundsPt,
            });
            snapDxPt = res.xPt - candXPt;
            snapDyPt = res.yPt - candYPt;
            guides = res.guides;
          } else if (item.type === 'signature' || item.type === 'image-stamp') {
            const res = solveStampMoveSnap({
              xPt: candXPt,
              yPt: candYPt,
              wPt: origWPt,
              hPt: origHPt,
              writingLineOffsetY: item.writingLineOffsetY ?? 0.85,
              centerOffsetX: item.centerOffsetX ?? 0.5,
              pageWidthPt: baseSize.width,
              pageHeightPt: baseSize.height,
              scale,
              targets: snapTargets,
              useBaseline: cfg.snapBaseline,
              useBelowText: cfg.snapBelowText,
              useTopOfText: cfg.snapTopOfText,
              useLineSnap: cfg.lineSnap,
              useHorizontalLines: cfg.snapHorizontalLines,
              useCellCenter: cfg.snapCellCenter,
              proximity: snapProximity,
              snapOffsetSettings,
              visibleBoundsPt,
            });
            snapDxPt = res.xPt - candXPt;
            snapDyPt = res.yPt - candYPt;
            guides = res.guides;
          } else if (item.type === 'line' || item.type === 'arrow' || item.type === 'distance') {
            const x1Pt = candXPt;
            const y1Pt = candYPt;
            const x2Pt = ((item.x2 ?? item.x + item.width) + baseDx) * baseSize.width;
            const y2Pt = ((item.y2 ?? item.y + item.height) + baseDy) * baseSize.height;
            const marginInsetPt = getPrintMarginHalfStrokePt(item.type, item.style, 1.5);
            const p1 = solvePointSnap({
              rawXPt: x1Pt,
              rawYPt: y1Pt,
              pageWidthPt: baseSize.width,
              pageHeightPt: baseSize.height,
              scale,
              targets: snapTargets,
              useBaseline: cfg.snapBaseline,
              useBelowText: cfg.snapBelowText,
              useTopOfText: cfg.snapTopOfText,
              useLineSnap: cfg.lineSnap,
              useUnderscoreLines: cfg.snapUnderscoreLines,
              thicknessOffsetPt: thickOff,
              printMarginInsetPt: marginInsetPt,
              proximity: snapProximity,
              visibleBoundsPt,
            });
            const p2 = solvePointSnap({
              rawXPt: x2Pt,
              rawYPt: y2Pt,
              pageWidthPt: baseSize.width,
              pageHeightPt: baseSize.height,
              scale,
              targets: snapTargets,
              useBaseline: cfg.snapBaseline,
              useBelowText: cfg.snapBelowText,
              useTopOfText: cfg.snapTopOfText,
              useLineSnap: cfg.lineSnap,
              useUnderscoreLines: cfg.snapUnderscoreLines,
              thicknessOffsetPt: thickOff,
              printMarginInsetPt: marginInsetPt,
              proximity: snapProximity,
              visibleBoundsPt,
            });
            const dx1 = p1.snappedX ? p1.xPt - x1Pt : null;
            const dx2 = p2.snappedX ? p2.xPt - x2Pt : null;
            if (dx1 !== null && (dx2 === null || Math.abs(dx1) <= Math.abs(dx2))) {
              snapDxPt = dx1;
              guides.push(...p1.guides.filter((g) => g.kind === 'v'));
            } else if (dx2 !== null) {
              snapDxPt = dx2;
              guides.push(...p2.guides.filter((g) => g.kind === 'v'));
            }
            const dy1 = p1.snappedY ? p1.yPt - y1Pt : null;
            const dy2 = p2.snappedY ? p2.yPt - y2Pt : null;
            if (dy1 !== null && (dy2 === null || Math.abs(dy1) <= Math.abs(dy2))) {
              snapDyPt = dy1;
              guides.push(...p1.guides.filter((g) => g.kind === 'h'));
            } else if (dy2 !== null) {
              snapDyPt = dy2;
              guides.push(...p2.guides.filter((g) => g.kind === 'h'));
            }
          } else {
            const borderInsetPt =
              item.type === 'textbox' || isFormFieldType(item.type)
                ? getBorderBoxCenterInsetPt(item.type, item.style, scale)
                : 0;
            const printMarginInsetPt =
              item.type === 'textbox' || isFormFieldType(item.type)
                ? Math.max(getPrintMarginHalfStrokePt(item.type, item.style), borderInsetPt)
                : getPrintMarginHalfStrokePt(item.type, item.style, 1.5);
            const res = solveBoxMoveSnap({
              xPt: candXPt,
              yPt: candYPt,
              wPt: origWPt,
              hPt: origHPt,
              pageWidthPt: baseSize.width,
              pageHeightPt: baseSize.height,
              scale,
              targets: snapTargets,
              useBaseline: cfg.snapBaseline,
              useBelowText: cfg.snapBelowText,
              useTopOfText: cfg.snapTopOfText,
              useLineSnap: cfg.lineSnap,
              useUnderscoreLines: cfg.snapUnderscoreLines,
              thicknessOffsetPt: thickOff,
              borderInsetPt,
              printMarginInsetPt,
              proximity: snapProximity,
              visibleBoundsPt,
            });
            snapDxPt = res.xPt - candXPt;
            snapDyPt = res.yPt - candYPt;
            guides = res.guides;
          }
        } else {
          // Multi-annotation group: collect each item's tool-native edges and snap ONLY the 4 outermost edges
          const verticalEdges: MultiAnnotationSnapVerticalEdge[] = [];
          const horizontalEdges: MultiAnnotationSnapHorizontalEdge[] = [];

          for (const item of items) {
            const candXPt = (item.x + baseDx) * baseSize.width;
            const candYPt = (item.y + baseDy) * baseSize.height;
            const origWPt = item.width * baseSize.width;
            const origHPt = item.height * baseSize.height;
            const cfg = resolveEffectiveSnapConfig({
              tool: item.type,
              settingsMap: toolSnapSettings,
              globalSnapEnabled,
              ctrlPressed: false,
              shiftPressed,
            });
            const thickOff = getToolBorderOffsetPt(item.type, item.style.strokeWidth ?? 1, scale);
            const useTextEdges = cfg.snapBaseline || cfg.snapBelowText || cfg.snapTopOfText;

            if (item.type === 'typewriter') {
              const twSize = resolveTypewriterLocalSizePt(item, baseSize.width, baseSize.height);
              const moveFitScale = computeTypewriterFitScale(
                item,
                twSize.localWidthPt,
                twSize.localHeightPt
              );
              const fontSizePt = (item.style.fontSize || 12) * moveFitScale;
              const lineHeight = item.style.lineHeight ?? 1;
              const spaceBefore = (item.style.spaceBefore ?? 0) * moveFitScale;
              const borderPt = getTypewriterBorderPt(item.style);
              const twMarginInsetPt = Math.max(0, borderPt) / 2;
              const baselineYPt =
                candYPt + getTypewriterBaselineOffsetFromTopPt(item, moveFitScale);

              horizontalEdges.push({
                posPt: baselineYPt,
                refXMinPt: candXPt,
                refXMaxPt: candXPt + origWPt,
                kind: 'typewriter-baseline',
                useBaseline: cfg.snapBaseline,
                useBelowText: cfg.snapBelowText,
                useTopOfText: cfg.snapTopOfText,
                useLineSnap: cfg.lineSnap,
                useHorizontalLines: cfg.snapHorizontalLines,
                useUnderscoreLines: cfg.snapUnderscoreLines,
                thicknessOffsetPt: thickOff,
                printMarginInsetPt: twMarginInsetPt,
                fontSizePt,
                fontFamily: item.style.fontFamily,
                fontWeight: item.style.fontWeight,
                fontStyle: item.style.fontStyle,
                lineHeight,
              });
              verticalEdges.push(
                {
                  posPt: candXPt,
                  refYMinPt: candYPt,
                  refYMaxPt: candYPt + origHPt,
                  useLineSnap: cfg.lineSnap,
                  useUnderscoreLines: cfg.lineSnap,
                  useTextEdges,
                  thicknessOffsetPt: thickOff,
                  printMarginInsetPt: twMarginInsetPt,
                },
                {
                  posPt: candXPt + origWPt,
                  refYMinPt: candYPt,
                  refYMaxPt: candYPt + origHPt,
                  useLineSnap: cfg.lineSnap,
                  useUnderscoreLines: cfg.lineSnap,
                  useTextEdges,
                  thicknessOffsetPt: thickOff,
                  printMarginInsetPt: twMarginInsetPt,
                }
              );
            } else if (item.type === 'form-textfield' || item.type === 'form-dropdown') {
              const effFontPt = getFormFieldEffectiveFontPt(item, origHPt);
              const borderW = getEffectiveFieldBorderWidthPt(item.style);
              const fieldMarginInsetPt = Math.max(0, borderW) / 2;
              const isMultilineField =
                item.type === 'form-textfield' && Boolean(item.formField?.multiline);
              const baselineYPt = candYPt + getFormFieldBaselineOffsetPt(item, origHPt);

              horizontalEdges.push({
                posPt: baselineYPt,
                refXMinPt: candXPt,
                refXMaxPt: candXPt + origWPt,
                kind: 'typewriter-baseline',
                useBaseline: cfg.snapBaseline,
                useBelowText: cfg.snapBelowText,
                useTopOfText: cfg.snapTopOfText,
                useLineSnap: cfg.lineSnap,
                useHorizontalLines: cfg.snapHorizontalLines,
                useUnderscoreLines: cfg.snapUnderscoreLines,
                thicknessOffsetPt: thickOff,
                printMarginInsetPt: fieldMarginInsetPt,
                fontSizePt: effFontPt,
                fontFamily: item.style.fontFamily,
                fontWeight: item.style.fontWeight,
                fontStyle: item.style.fontStyle,
                lineHeight: isMultilineField ? 1.12 : 1,
              });
              verticalEdges.push(
                {
                  posPt: candXPt,
                  refYMinPt: candYPt,
                  refYMaxPt: candYPt + origHPt,
                  useLineSnap: cfg.lineSnap,
                  useUnderscoreLines: cfg.lineSnap,
                  useTextEdges,
                  thicknessOffsetPt: thickOff,
                  printMarginInsetPt: fieldMarginInsetPt,
                },
                {
                  posPt: candXPt + origWPt,
                  refYMinPt: candYPt,
                  refYMaxPt: candYPt + origHPt,
                  useLineSnap: cfg.lineSnap,
                  useUnderscoreLines: cfg.lineSnap,
                  useTextEdges,
                  thicknessOffsetPt: thickOff,
                  printMarginInsetPt: fieldMarginInsetPt,
                }
              );
            } else if (item.type === 'signature' || item.type === 'image-stamp') {
              const wy = Math.max(0.05, Math.min(1.2, item.writingLineOffsetY ?? 0.85));
              horizontalEdges.push({
                posPt: candYPt + wy * origHPt,
                refXMinPt: candXPt,
                refXMaxPt: candXPt + origWPt,
                kind: 'stamp-writing-line',
                useBaseline: cfg.snapBaseline,
                useBelowText: cfg.snapBelowText,
                useTopOfText: cfg.snapTopOfText,
                useLineSnap: cfg.lineSnap,
                useHorizontalLines: cfg.snapHorizontalLines,
                useUnderscoreLines: cfg.snapUnderscoreLines,
                thicknessOffsetPt: 0,
              });
              verticalEdges.push(
                {
                  posPt: candXPt,
                  refYMinPt: candYPt,
                  refYMaxPt: candYPt + origHPt,
                  useLineSnap: cfg.lineSnap,
                  useUnderscoreLines: cfg.lineSnap,
                  useTextEdges,
                  thicknessOffsetPt: 0,
                },
                {
                  posPt: candXPt + origWPt,
                  refYMinPt: candYPt,
                  refYMaxPt: candYPt + origHPt,
                  useLineSnap: cfg.lineSnap,
                  useUnderscoreLines: cfg.lineSnap,
                  useTextEdges,
                  thicknessOffsetPt: 0,
                }
              );
            } else if (item.type === 'line' || item.type === 'arrow' || item.type === 'distance') {
              const x1Pt = candXPt;
              const y1Pt = candYPt;
              const x2Pt = ((item.x2 ?? item.x + item.width) + baseDx) * baseSize.width;
              const y2Pt = ((item.y2 ?? item.y + item.height) + baseDy) * baseSize.height;
              const minXPt = Math.min(x1Pt, x2Pt);
              const maxXPt = Math.max(x1Pt, x2Pt);
              const minYPt = Math.min(y1Pt, y2Pt);
              const maxYPt = Math.max(y1Pt, y2Pt);
              const marginInsetPt = getPrintMarginHalfStrokePt(item.type, item.style, 1.5);
              horizontalEdges.push(
                {
                  posPt: y1Pt,
                  refXMinPt: minXPt,
                  refXMaxPt: maxXPt,
                  kind: 'standard',
                  useBaseline: cfg.snapBaseline,
                  useBelowText: cfg.snapBelowText,
                  useTopOfText: cfg.snapTopOfText,
                  useLineSnap: cfg.lineSnap,
                  useHorizontalLines: cfg.snapHorizontalLines,
                  useUnderscoreLines: cfg.snapUnderscoreLines,
                  thicknessOffsetPt: thickOff,
                  printMarginInsetPt: marginInsetPt,
                },
                {
                  posPt: y2Pt,
                  refXMinPt: minXPt,
                  refXMaxPt: maxXPt,
                  kind: 'standard',
                  useBaseline: cfg.snapBaseline,
                  useBelowText: cfg.snapBelowText,
                  useTopOfText: cfg.snapTopOfText,
                  useLineSnap: cfg.lineSnap,
                  useHorizontalLines: cfg.snapHorizontalLines,
                  useUnderscoreLines: cfg.snapUnderscoreLines,
                  thicknessOffsetPt: thickOff,
                  printMarginInsetPt: marginInsetPt,
                }
              );
              verticalEdges.push(
                {
                  posPt: x1Pt,
                  refYMinPt: minYPt,
                  refYMaxPt: maxYPt,
                  useLineSnap: cfg.lineSnap,
                  useUnderscoreLines: cfg.snapUnderscoreLines,
                  useTextEdges,
                  thicknessOffsetPt: thickOff,
                  printMarginInsetPt: marginInsetPt,
                },
                {
                  posPt: x2Pt,
                  refYMinPt: minYPt,
                  refYMaxPt: maxYPt,
                  useLineSnap: cfg.lineSnap,
                  useUnderscoreLines: cfg.snapUnderscoreLines,
                  useTextEdges,
                  thicknessOffsetPt: thickOff,
                  printMarginInsetPt: marginInsetPt,
                }
              );
            } else {
              const borderInsetPt =
                item.type === 'textbox' || isFormFieldType(item.type)
                  ? getBorderBoxCenterInsetPt(item.type, item.style, scale)
                  : 0;
              const safeInsetX = Math.min(Math.max(0, borderInsetPt), origWPt / 4);
              const safeInsetY = Math.min(Math.max(0, borderInsetPt), origHPt / 4);
              const printMarginInsetPt =
                item.type === 'textbox' || isFormFieldType(item.type)
                  ? Math.max(getPrintMarginHalfStrokePt(item.type, item.style), borderInsetPt)
                  : getPrintMarginHalfStrokePt(item.type, item.style, 1.5);
              horizontalEdges.push(
                {
                  posPt: candYPt + safeInsetY,
                  refXMinPt: candXPt + safeInsetX,
                  refXMaxPt: candXPt + origWPt - safeInsetX,
                  kind: 'standard',
                  useBaseline: cfg.snapBaseline,
                  useBelowText: cfg.snapBelowText,
                  useTopOfText: cfg.snapTopOfText,
                  useLineSnap: cfg.lineSnap,
                  useHorizontalLines: cfg.snapHorizontalLines,
                  useUnderscoreLines: cfg.snapUnderscoreLines,
                  thicknessOffsetPt: thickOff,
                  printMarginInsetPt,
                },
                {
                  posPt: candYPt + origHPt - safeInsetY,
                  refXMinPt: candXPt + safeInsetX,
                  refXMaxPt: candXPt + origWPt - safeInsetX,
                  kind: 'standard',
                  useBaseline: cfg.snapBaseline,
                  useBelowText: cfg.snapBelowText,
                  useTopOfText: cfg.snapTopOfText,
                  useLineSnap: cfg.lineSnap,
                  useHorizontalLines: cfg.snapHorizontalLines,
                  useUnderscoreLines: cfg.snapUnderscoreLines,
                  thicknessOffsetPt: thickOff,
                  printMarginInsetPt,
                }
              );
              verticalEdges.push(
                {
                  posPt: candXPt + safeInsetX,
                  refYMinPt: candYPt + safeInsetY,
                  refYMaxPt: candYPt + origHPt - safeInsetY,
                  useLineSnap: cfg.lineSnap,
                  useUnderscoreLines: cfg.snapUnderscoreLines,
                  useTextEdges,
                  thicknessOffsetPt: thickOff,
                  printMarginInsetPt,
                },
                {
                  posPt: candXPt + origWPt - safeInsetX,
                  refYMinPt: candYPt + safeInsetY,
                  refYMaxPt: candYPt + origHPt - safeInsetY,
                  useLineSnap: cfg.lineSnap,
                  useUnderscoreLines: cfg.snapUnderscoreLines,
                  useTextEdges,
                  thicknessOffsetPt: thickOff,
                  printMarginInsetPt,
                }
              );
            }
          }

          const multiRes = solveMultiAnnotationOuterEdgesSnap({
            verticalEdges,
            horizontalEdges,
            pageWidthPt: baseSize.width,
            pageHeightPt: baseSize.height,
            scale,
            targets: snapTargets,
            proximity: snapProximity,
            snapOffsetSettings,
            visibleBoundsPt,
          });
          snapDxPt = multiRes.snapDxPt;
          snapDyPt = multiRes.snapDyPt;
          guides = multiRes.guides;
        }
      }

      const finalDx = Math.max(
        -gb.minX,
        Math.min(1 - gb.maxX, baseDx + snapDxPt / Math.max(1, baseSize.width))
      );
      const finalDy = Math.max(
        -gb.minY,
        Math.min(1 - gb.maxY, baseDy + snapDyPt / Math.max(1, baseSize.height))
      );
      const shiftedItems = items.map((item, idx) =>
        shiftAndCloneAnnotation(
          item,
          pageNumber,
          finalDx,
          finalDy,
          `ghost-paste-${idx}-${item.id}`,
          item.createdAt
        )
      );
      return {
        kind: 'annotations' as const,
        items: shiftedItems,
        placeNormX: gCx + finalDx,
        placeNormY: gCy + finalDy,
        guides,
      };
    },
    [
      pendingCursorPaste,
      baseSize.width,
      baseSize.height,
      globalSnapEnabled,
      targetsWithRaster,
      pageAnnotations,
      pageNumber,
      resolvedPrintMarginsPt,
      snapToPrintMarginsEnabled,
      getVisibleBoundsPt,
      toolSnapSettings,
      shiftPressed,
      scale,
      snapProximity,
      snapOffsetSettings,
    ]
  );

  // Live cursor-following ghost preview for pendingCursorPaste (annotations & external images)
  const cursorPastePreview = useMemo(() => {
    if (
      !pendingCursorPaste ||
      !cursorPt ||
      drawDraft ||
      dragActionRef.current ||
      inspectorPickActive
    ) {
      return null;
    }
    return computeCursorPastePlacement(cursorPt.xPt, cursorPt.yPt, ctrlPressed);
  }, [
    pendingCursorPaste,
    cursorPt,
    drawDraft,
    inspectorPickActive,
    ctrlPressed,
    computeCursorPastePlacement,
  ]);

  const liveHoverMarginSeams = useMemo<TextboxPrintMarginBump[]>(() => {
    if (!snapToPrintMarginsEnabled || ctrlPressed || drawDraft || dragActionRef.current) {
      return [];
    }
    const minSpanPt = 18 / Math.max(0.25, scale);
    const buildSeams = (
      edges: PrintMarginEdge[],
      box: { xMinPt: number; yMinPt: number; xMaxPt: number; yMaxPt: number }
    ): TextboxPrintMarginBump[] =>
      edges.map((edge) => {
        if (edge === 'left' || edge === 'right') {
          const s = Math.min(box.yMinPt, box.yMaxPt);
          const e = Math.max(box.yMinPt, box.yMaxPt);
          if (e - s >= minSpanPt) return { edge, startPt: s, endPt: e };
          const mid = (s + e) / 2;
          return {
            edge,
            startPt: Math.max(0, mid - minSpanPt / 2),
            endPt: Math.min(baseSize.height, mid + minSpanPt / 2),
          };
        }
        const s = Math.min(box.xMinPt, box.xMaxPt);
        const e = Math.max(box.xMinPt, box.xMaxPt);
        if (e - s >= minSpanPt) return { edge, startPt: s, endPt: e };
        const mid = (s + e) / 2;
        return {
          edge,
          startPt: Math.max(0, mid - minSpanPt / 2),
          endPt: Math.min(baseSize.width, mid + minSpanPt / 2),
        };
      });

    if (typewriterPreview) {
      const edges = extractSnappedPrintMarginEdges(typewriterPreview.guides);
      if (edges.length > 0) {
        return buildSeams(edges, {
          xMinPt: typewriterPreview.boxLeftPt,
          yMinPt: typewriterPreview.boxTopPt,
          xMaxPt: typewriterPreview.boxLeftPt + typewriterPreview.boxWidthPt,
          yMaxPt: Math.max(
            typewriterPreview.baselineYPt,
            typewriterPreview.boxTopPt + Math.max(12, activeStyle.fontSize || 12)
          ),
        });
      }
    }
    if (stampPreview) {
      const edges = extractSnappedPrintMarginEdges(stampPreview.guides);
      if (edges.length > 0) {
        return buildSeams(edges, {
          xMinPt: stampPreview.boxLeftPt,
          yMinPt: stampPreview.boxTopPt,
          xMaxPt: stampPreview.boxLeftPt + stampPreview.boxWidthPt,
          yMaxPt: stampPreview.boxTopPt + stampPreview.boxHeightPt,
        });
      }
    }
    if (formPreview) {
      const edges = extractSnappedPrintMarginEdges(formPreview.guides);
      if (edges.length > 0) {
        return buildSeams(edges, {
          xMinPt: formPreview.boxLeftPt,
          yMinPt: formPreview.boxTopPt,
          xMaxPt: formPreview.boxLeftPt + formPreview.boxWidthPt,
          yMaxPt: formPreview.boxTopPt + formPreview.boxHeightPt,
        });
      }
    }
    if (firstPointHoverSnap) {
      const edges = extractSnappedPrintMarginEdges(firstPointHoverSnap.guides);
      if (edges.length > 0) {
        return buildSeams(edges, {
          xMinPt: firstPointHoverSnap.xPt,
          yMinPt: firstPointHoverSnap.yPt,
          xMaxPt: firstPointHoverSnap.xPt,
          yMaxPt: firstPointHoverSnap.yPt,
        });
      }
    }
    return [];
  }, [
    snapToPrintMarginsEnabled,
    ctrlPressed,
    drawDraft,
    typewriterPreview,
    stampPreview,
    formPreview,
    firstPointHoverSnap,
    scale,
    baseSize.width,
    baseSize.height,
    activeStyle.fontSize,
  ]);

  useEffect(() => {
    if (!snapToPrintMarginsEnabled || ctrlPressed || drawDraft || dragActionRef.current) {
      return;
    }
    if (liveHoverMarginSeams.length > 0) {
      setMarginGuideLatchedForInteraction((prev) => (prev ? prev : true));
      return;
    }
    if (!cursorPt) return;
    let probeBox: { xMinPt: number; yMinPt: number; xMaxPt: number; yMaxPt: number } | null = null;
    if (typewriterPreview) {
      probeBox = {
        xMinPt: typewriterPreview.boxLeftPt,
        yMinPt: typewriterPreview.boxTopPt,
        xMaxPt: typewriterPreview.boxLeftPt + typewriterPreview.boxWidthPt,
        yMaxPt: Math.max(
          typewriterPreview.baselineYPt,
          typewriterPreview.boxTopPt + Math.max(12, activeStyle.fontSize || 12)
        ),
      };
    } else if (stampPreview) {
      probeBox = {
        xMinPt: stampPreview.boxLeftPt,
        yMinPt: stampPreview.boxTopPt,
        xMaxPt: stampPreview.boxLeftPt + stampPreview.boxWidthPt,
        yMaxPt: stampPreview.boxTopPt + stampPreview.boxHeightPt,
      };
    } else if (formPreview) {
      probeBox = {
        xMinPt: formPreview.boxLeftPt,
        yMinPt: formPreview.boxTopPt,
        xMaxPt: formPreview.boxLeftPt + formPreview.boxWidthPt,
        yMaxPt: formPreview.boxTopPt + formPreview.boxHeightPt,
      };
    } else if (firstPointHoverSnap) {
      probeBox = {
        xMinPt: firstPointHoverSnap.xPt,
        yMinPt: firstPointHoverSnap.yPt,
        xMaxPt: firstPointHoverSnap.xPt,
        yMaxPt: firstPointHoverSnap.yPt,
      };
    }
    if (!probeBox) return;
    const prox = detectPrintMarginProximity({
      ...probeBox,
      pageWidthPt: baseSize.width,
      pageHeightPt: baseSize.height,
      marginsPt: resolvedPrintMarginsPt,
      scale,
      proximity: snapProximity,
      enabled: true,
    });
    if (prox.nearPrintMargin) {
      setMarginGuideLatchedForInteraction((prev) => (prev ? prev : true));
    }
  }, [
    snapToPrintMarginsEnabled,
    ctrlPressed,
    drawDraft,
    liveHoverMarginSeams.length,
    cursorPt,
    typewriterPreview,
    stampPreview,
    formPreview,
    firstPointHoverSnap,
    baseSize.width,
    baseSize.height,
    resolvedPrintMarginsPt,
    scale,
    snapProximity,
    activeStyle.fontSize,
  ]);

  const liveMarginSeams = useMemo<TextboxPrintMarginBump[]>(
    () => [...activeSnapMarginSeams, ...liveHoverMarginSeams, ...autoGrowMarginBumps],
    [activeSnapMarginSeams, liveHoverMarginSeams, autoGrowMarginBumps]
  );
  const isActivelyRevealingMargin = marginGuideLatchedForInteraction || liveMarginSeams.length > 0;

  useEffect(() => {
    if (liveMarginSeams.length > 0) {
      lastNonEmptyMarginSeamsRef.current = liveMarginSeams;
      setHeldMarginSeams(liveMarginSeams);
    }
    if (isActivelyRevealingMargin) {
      cancelMarginHoldTimers();
      setMarginHoldVisible(false);
      wasRevealingMarginRef.current = true;
    } else if (wasRevealingMarginRef.current) {
      wasRevealingMarginRef.current = false;
      startMarginHoldTimer();
    }
  }, [isActivelyRevealingMargin, liveMarginSeams, cancelMarginHoldTimers, startMarginHoldTimer]);

  // Helper to commit text selection copy or highlight in text layer
  const handleTextLayerMouseUp = useCallback(() => {
    isTextSelectingInHandRef.current = false;
    setIsTextSelectingInHand(false);
    syncHandTextSelection();
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
    const textLayerEl = textLayerRef.current;
    const containerEl = containerRef.current;
    if (!textLayerEl || !containerEl) return;

    const range = sel.getRangeAt(0);
    if (!textLayerEl.contains(range.commonAncestorContainer)) return;

    const normalizedSel = extractNormalizedTextLayerSelection(sel);
    const selectedText = (normalizedSel ?? sel.toString()).trim();
    if (!selectedText) return;

    if (activeTool === 'highlight' && !isDocumentReadOnly) {
      const containerRect = containerEl.getBoundingClientRect();
      const merged = convertClientRectsToNormalizedHighlightRects(
        Array.from(range.getClientRects()),
        containerRect,
        widthPx,
        heightPx
      );
      if (merged.length === 0) return;

      const minX = Math.min(...merged.map((m) => m.x));
      const minY = Math.min(...merged.map((m) => m.y));
      const maxX = Math.max(...merged.map((m) => m.x + m.width));
      const maxY = Math.max(...merged.map((m) => m.y + m.height));

      const id = `hl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      onAddAnnotation({
        id,
        type: 'highlight',
        pageNumber,
        x: minX,
        y: minY,
        width: Math.max(0.005, maxX - minX),
        height: Math.max(0.005, maxY - minY),
        rects: merged,
        text: selectedText,
        style: { ...activeStyle },
        createdAt: Date.now(),
      });
      onSelectAnnotations([id]);
      sel.removeAllRanges();
      return;
    }
    if (activeTool === 'hand') {
      onHandInteractionTarget?.('text');
    }
    const pageData = getPageUniversalData(docKey, docRevision, pageNumber);
    if (textSelectCopyFormat === 'rich' && !pageData?.colorsHydrated && pdfDoc && !isPdfDocDestroyed(pdfDoc)) {
      void (async () => {
        try {
          const doc = pdfDoc && !isPdfDocDestroyed(pdfDoc) ? pdfDoc : null;
          if (!doc || isPdfDocDestroyed(doc) || pageNumber < 1 || pageNumber > (doc.numPages || 0)) {
            return;
          }
          const page = await doc.getPage(pageNumber);
          await ensurePageTextColors(page, docKey, docRevision, pageNumber);
        } catch {
          // Ignore background rich-style hydration errors
        }
      })();
    }
  }, [
    activeTool,
    activeStyle,
    docKey,
    docRevision,
    heightPx,
    isDocumentReadOnly,
    onAddAnnotation,
    onHandInteractionTarget,
    onSelectAnnotations,
    pageNumber,
    pdfDoc,
    syncHandTextSelection,
    textSelectCopyFormat,
    widthPx,
  ]);

  // Eagerly hydrate text colors & faux-bold rendering modes in background when Rich Text copy format is active
  useEffect(() => {
    if (textSelectCopyFormat !== 'rich' || !isPrimaryPage) return;
    if (!pdfDoc || isPdfDocDestroyed(pdfDoc)) return;
    const pageData = getPageUniversalData(docKey, docRevision, pageNumber);
    if (pageData?.colorsHydrated) return;
    let cancelled = false;
    void (async () => {
      try {
        const doc = pdfDoc && !isPdfDocDestroyed(pdfDoc) ? pdfDoc : null;
        if (
          cancelled ||
          !doc ||
          isPdfDocDestroyed(doc) ||
          pageNumber < 1 ||
          pageNumber > (doc.numPages || 0)
        ) {
          return;
        }
        const page = await doc.getPage(pageNumber);
        if (cancelled) return;
        await ensurePageTextColors(page, docKey, docRevision, pageNumber);
      } catch {
        // Ignore background rich-style hydration errors
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [textSelectCopyFormat, isPrimaryPage, pdfDoc, docKey, docRevision, pageNumber]);

  const handleTextLayerCopy = useCallback(
    (e: React.ClipboardEvent<HTMLDivElement>) => {
      const sel = window.getSelection();
      const normalizedText = extractNormalizedTextLayerSelection(sel);
      if (normalizedText === null || normalizedText.trim().length === 0) return;

      e.preventDefault();
      e.stopPropagation();
      if (e.clipboardData) {
        e.clipboardData.setData('text/plain', normalizedText);
        if (textSelectCopyFormat === 'rich') {
          const styledHtml = buildStyledSelectionHtml(
            sel,
            (pNum) => getPageUniversalData(docKey, docRevision, pNum)?.textItems
          );
          e.clipboardData.setData(
            'text/html',
            styledHtml || buildCleanClipboardHtml(normalizedText)
          );
        }
      }
      onTextCopied?.(normalizedText);
    },
    [docKey, docRevision, onTextCopied, textSelectCopyFormat]
  );

  const handleTextLayerMouseUpRef = useRef(handleTextLayerMouseUp);
  handleTextLayerMouseUpRef.current = handleTextLayerMouseUp;
  const handleTextLayerCopyRef = useRef(handleTextLayerCopy);
  handleTextLayerCopyRef.current = handleTextLayerCopy;
  const stableTextLayerMouseUp = useCallback(() => {
    handleTextLayerMouseUpRef.current();
  }, []);
  const stableTextLayerCopy = useCallback((e: React.ClipboardEvent<HTMLDivElement>) => {
    handleTextLayerCopyRef.current(e);
  }, []);

  // Clear hover cursor & pending RAF when switching away from snap-hover tools and cursor paste
  useEffect(() => {
    if (!isHoverSnapTool(activeTool) && !isColumnSelectArmed && !isArmedCursorPaste) {
      if (cursorMoveRafRef.current !== null) {
        cancelAnimationFrame(cursorMoveRafRef.current);
        cursorMoveRafRef.current = null;
      }
      pendingCursorClientRef.current = null;
      setCursorPt((prev) => (prev === null ? null : null));
    }
  }, [activeTool, isColumnSelectArmed, isArmedCursorPaste]);

  // Global window pointer move/up during drag, resize, or shape creation
  useEffect(() => {
    const handleWindowPointerMove = (e: PointerEvent) => {
      if (!dragActionRef.current && !drawDraft) return;
      const { xPt, yPt } = clientToPt(e.clientX, e.clientY);

      if (dragActionRef.current) {
        const drag = dragActionRef.current;
        const primary = drag.origById[drag.targetId];
        if (!primary) return;

        const dxPt = xPt - drag.startXPt;
        const dyPt = yPt - drag.startYPt;

        if (drag.kind === 'move') {
          if (drag.movePhase === 'pending') {
            const screenDistPx = Math.hypot(
              e.clientX - (drag.downClientX ?? e.clientX),
              e.clientY - (drag.downClientY ?? e.clientY)
            );
            if (screenDistPx < (drag.thresholdPx ?? 4)) {
              return;
            }
            clearDragArmTimer(drag);
            drag.movePhase = 'moving';
          } else if (drag.movePhase === 'armed') {
            const screenDistPx = Math.hypot(
              e.clientX - (drag.downClientX ?? e.clientX),
              e.clientY - (drag.downClientY ?? e.clientY)
            );
            if (screenDistPx < 1) {
              return;
            }
            drag.movePhase = 'moving';
          }
        } else if (!drag.hasRecordedHistory && Math.hypot(dxPt, dyPt) < 0.25) {
          return;
        }

        const draggedIds = Object.keys(drag.origById);

        if (drag.kind === 'move') {
          const origXPt = primary.x * baseSize.width;
          const origYPt = primary.y * baseSize.height;
          const origWPt = primary.width * baseSize.width;
          const origHPt = primary.height * baseSize.height;
          const candXPt = primary.horizontalCenterLocked ? origXPt : origXPt + dxPt;
          const candYPt = origYPt + dyPt;

          let snappedXPt = candXPt;
          let snappedYPt = candYPt;
          let nextGuides: SnapGuideLine[] = [];
          let movedStampResizeAnchor:
            | { resizeAnchorX: number | undefined; resizeAnchorY: number | undefined }
            | null = null;

          const snapTargets = augmentSnapTargetsWithPrintMargins(
            augmentSnapTargetsWithAnnotations(
              targetsWithRaster,
              pageAnnotations,
              pageNumber,
              baseSize.width,
              baseSize.height,
              draggedIds
            ),
            baseSize.width,
            baseSize.height,
            resolvedPrintMarginsPt,
            snapToPrintMarginsEnabled && !e.ctrlKey
          );

          if (primary.type === 'line' || primary.type === 'arrow' || primary.type === 'distance') {
            const origX2Pt = (primary.x2 ?? primary.x + primary.width) * baseSize.width;
            const origY2Pt = (primary.y2 ?? primary.y + primary.height) * baseSize.height;
            const spanX = origX2Pt - origXPt;
            const spanY = origY2Pt - origYPt;
            snappedXPt = Math.max(0, Math.min(baseSize.width - Math.max(0, spanX), candXPt));
            snappedYPt = Math.max(0, Math.min(baseSize.height - Math.max(0, spanY), candYPt));
          } else {
            const cfg = resolveEffectiveSnapConfig({
              tool: primary.type,
              settingsMap: toolSnapSettings,
              globalSnapEnabled,
              ctrlPressed: e.ctrlKey,
              shiftPressed: e.shiftKey,
            });
            const thickOff = getToolBorderOffsetPt(primary.type, primary.style.strokeWidth ?? 1, scale);

            if (primary.type === 'typewriter') {
              const twSize = resolveTypewriterLocalSizePt(
                primary,
                baseSize.width,
                baseSize.height
              );
              const moveFitScale = computeTypewriterFitScale(
                primary,
                twSize.localWidthPt,
                twSize.localHeightPt
              );
              const res = solveTextAnnotationMoveSnap({
                xPt: candXPt,
                yPt: candYPt,
                wPt: origWPt,
                hPt: origHPt,
                fontSizePt: (primary.style.fontSize || 12) * moveFitScale,
                fontFamily: primary.style.fontFamily,
                fontWeight: primary.style.fontWeight,
                fontStyle: primary.style.fontStyle,
                lineHeight: primary.style.lineHeight ?? 1,
                spaceBefore: (primary.style.spaceBefore ?? 0) * moveFitScale,
                baselinePaddingPct:
                  primary.style.baselinePaddingPct ?? DEFAULT_TYPEWRITER_BASELINE_PAD_PCT,
                textAlign: primary.style.textAlign || primary.textAlign || 'left',
                borderPt: getTypewriterBorderPt(primary.style),
                padPt: getTypewriterPaddingPt(primary.style),
                pageWidthPt: baseSize.width,
                pageHeightPt: baseSize.height,
                scale,
                targets: snapTargets,
                useBaseline: cfg.snapBaseline,
                useBelowText: cfg.snapBelowText,
                useTopOfText: cfg.snapTopOfText,
                useLineSnap: cfg.lineSnap,
                useHorizontalLines: cfg.snapHorizontalLines,
                useCellCenter: cfg.snapCellCenter,
                smartAlign: cfg.smartAlign,
                thicknessOffsetPt: thickOff,
                proximity: snapProximity,
                snapOffsetSettings,
                visibleBoundsPt: getVisibleBoundsPt(),
              });
              snappedXPt = res.xPt;
              snappedYPt = res.yPt;
              nextGuides = res.guides;
            } else if (primary.type === 'form-textfield' || primary.type === 'form-dropdown') {
              const effFontPt = getFormFieldEffectiveFontPt(primary, origHPt);
              const borderW = getEffectiveFieldBorderWidthPt(primary.style);
              const isMultilineField =
                primary.type === 'form-textfield' && Boolean(primary.formField?.multiline);
              const res = solveTextAnnotationMoveSnap({
                xPt: candXPt,
                yPt: candYPt,
                wPt: origWPt,
                hPt: origHPt,
                fontSizePt: effFontPt,
                fontFamily: primary.style.fontFamily,
                fontWeight: primary.style.fontWeight,
                fontStyle: primary.style.fontStyle,
                lineHeight: isMultilineField ? 1.12 : 1,
                baselineOffsetPtOverride: getFormFieldBaselineOffsetPt(primary, origHPt),
                textAlign: primary.style.textAlign || primary.textAlign || 'left',
                borderPt: borderW,
                pageWidthPt: baseSize.width,
                pageHeightPt: baseSize.height,
                scale,
                targets: snapTargets,
                useBaseline: cfg.snapBaseline,
                useBelowText: cfg.snapBelowText,
                useTopOfText: cfg.snapTopOfText,
                useLineSnap: cfg.lineSnap,
                useHorizontalLines: cfg.snapHorizontalLines,
                useCellCenter: cfg.snapCellCenter,
                smartAlign: cfg.smartAlign,
                thicknessOffsetPt: thickOff,
                proximity: snapProximity,
                snapOffsetSettings,
                visibleBoundsPt: getVisibleBoundsPt(),
              });
              snappedXPt = res.xPt;
              snappedYPt = res.yPt;
              nextGuides = res.guides;
            } else if (primary.type === 'signature' || primary.type === 'image-stamp') {
              const res = solveStampMoveSnap({
                xPt: candXPt,
                yPt: candYPt,
                wPt: origWPt,
                hPt: origHPt,
                writingLineOffsetY: primary.writingLineOffsetY ?? 0.85,
                centerOffsetX: primary.centerOffsetX ?? 0.5,
                pageWidthPt: baseSize.width,
                pageHeightPt: baseSize.height,
                scale,
                targets: snapTargets,
                useBaseline: cfg.snapBaseline,
                useBelowText: cfg.snapBelowText,
                useTopOfText: cfg.snapTopOfText,
                useLineSnap: cfg.lineSnap,
                useHorizontalLines: cfg.snapHorizontalLines,
                useCellCenter: cfg.snapCellCenter,
                proximity: snapProximity,
                snapOffsetSettings,
                visibleBoundsPt: getVisibleBoundsPt(),
              });
              snappedXPt = res.xPt;
              snappedYPt = res.yPt;
              nextGuides = res.guides;
              movedStampResizeAnchor = {
                resizeAnchorX: res.resizeAnchorX,
                resizeAnchorY: res.resizeAnchorY,
              };
            } else {
              const borderInsetPt =
                primary.type === 'textbox' || isFormFieldType(primary.type)
                  ? getBorderBoxCenterInsetPt(primary.type, primary.style, scale)
                  : 0;
              const printMarginInsetPt =
                primary.type === 'textbox' || isFormFieldType(primary.type)
                  ? Math.max(getPrintMarginHalfStrokePt(primary.type, primary.style), borderInsetPt)
                  : getPrintMarginHalfStrokePt(primary.type, primary.style, 1.5);
              const res = solveBoxMoveSnap({
                xPt: candXPt,
                yPt: candYPt,
                wPt: origWPt,
                hPt: origHPt,
                pageWidthPt: baseSize.width,
                pageHeightPt: baseSize.height,
                scale,
                targets: snapTargets,
                useBaseline: cfg.snapBaseline,
                useBelowText: cfg.snapBelowText,
                useTopOfText: cfg.snapTopOfText,
                useLineSnap: cfg.lineSnap,
                useUnderscoreLines: cfg.snapUnderscoreLines,
                thicknessOffsetPt: thickOff,
                borderInsetPt,
                printMarginInsetPt,
                proximity: snapProximity,
                visibleBoundsPt: getVisibleBoundsPt(),
              });
              snappedXPt = res.xPt;
              snappedYPt = res.yPt;
              nextGuides = res.guides;
            }
          }

          if (primary.horizontalCenterLocked) {
            snappedXPt = origXPt;
            nextGuides = nextGuides.filter((g) => !(g.x1Pt === g.x2Pt));
          }

          setSnapGuides(nextGuides);
          updateMarginSnapInteractionState(
            nextGuides,
            {
              xMinPt: snappedXPt,
              yMinPt: snappedYPt,
              xMaxPt: snappedXPt + origWPt,
              yMaxPt: snappedYPt + origHPt,
            },
            e.ctrlKey
          );
          const appliedDxNorm = (snappedXPt - origXPt) / Math.max(1, baseSize.width);
          const appliedDyNorm = (snappedYPt - origYPt) / Math.max(1, baseSize.height);

          const updates: Array<{ id: string; patch: Partial<PdfAnnotation> }> = [];
          Object.values(drag.origById).forEach((orig) => {
            const nextX = orig.horizontalCenterLocked
              ? Math.max(0, Math.min(1 - orig.width, (1 - orig.width) / 2))
              : Math.max(0, Math.min(1 - orig.width, orig.x + appliedDxNorm));
            const nextY = Math.max(0, Math.min(1 - orig.height, orig.y + appliedDyNorm));
            const actualDxNorm = nextX - orig.x;
            const actualDyNorm = nextY - orig.y;
            const patch: Partial<PdfAnnotation> = {
              x: nextX,
              y: nextY,
            };
            if (orig.id === primary.id && movedStampResizeAnchor) {
              patch.resizeAnchorX = movedStampResizeAnchor.resizeAnchorX;
              patch.resizeAnchorY = movedStampResizeAnchor.resizeAnchorY;
            } else if (orig.type === 'signature' || orig.type === 'image-stamp') {
              patch.resizeAnchorX = undefined;
              patch.resizeAnchorY = undefined;
            }
            if (orig.x2 !== undefined && orig.y2 !== undefined) {
              patch.x2 = Math.max(0, Math.min(1, orig.x2 + appliedDxNorm));
              patch.y2 = Math.max(0, Math.min(1, orig.y2 + appliedDyNorm));
            }
            if (orig.pointerX !== undefined && orig.pointerY !== undefined) {
              patch.pointerX = Math.max(0, Math.min(1, orig.pointerX + appliedDxNorm));
              patch.pointerY = Math.max(0, Math.min(1, orig.pointerY + appliedDyNorm));
            }
            if (orig.rects && orig.rects.length > 0) {
              patch.rects = orig.rects.map((r) => ({
                ...r,
                x: Math.max(0, Math.min(1 - r.width, r.x + actualDxNorm)),
                y: Math.max(0, Math.min(1 - r.height, r.y + actualDyNorm)),
              }));
            }
            if (orig.inkPaths && orig.inkPaths.length > 0) {
              patch.inkPaths = orig.inkPaths.map((path) =>
                path.map((pt) => ({
                  x: Math.max(0, Math.min(1, pt.x + actualDxNorm)),
                  y: Math.max(0, Math.min(1, pt.y + actualDyNorm)),
                }))
              );
            }
            updates.push({ id: orig.id, patch });
          });

          if (!drag.hasRecordedHistory) {
            onBeginAnnotationEdit?.();
            drag.hasRecordedHistory = true;
          }

          if (updates.length === 1) {
            onUpdateAnnotation(updates[0].id, updates[0].patch, { skipHistory: true });
          } else if (updates.length > 1) {
            onBatchUpdateAnnotations(updates, { skipHistory: true });
          }
          return;
        }

        // Resize handle interaction
        const handle = drag.handle;
        if (!handle) return;
        const snapTargets = augmentSnapTargetsWithPrintMargins(
          augmentSnapTargetsWithAnnotations(
            baseSnapTargets,
            pageAnnotations,
            pageNumber,
            baseSize.width,
            baseSize.height,
            [primary.id]
          ),
          baseSize.width,
          baseSize.height,
          resolvedPrintMarginsPt,
          snapToPrintMarginsEnabled && !e.ctrlKey
        );
        const cfg = resolveEffectiveSnapConfig({
          tool: primary.type,
          settingsMap: toolSnapSettings,
          globalSnapEnabled,
          ctrlPressed: e.ctrlKey,
          shiftPressed: e.shiftKey,
        });
        const thickOff = getToolBorderOffsetPt(primary.type, primary.style.strokeWidth ?? 1, scale);

        if (handle === 'p1' || handle === 'p2') {
          const anchorXPt =
            handle === 'p1'
              ? (primary.x2 ?? primary.x + primary.width) * baseSize.width
              : primary.x * baseSize.width;
          const anchorYPt =
            handle === 'p1'
              ? (primary.y2 ?? primary.y + primary.height) * baseSize.height
              : primary.y * baseSize.height;
          const res = solveLineEndpointSnap({
            anchorXPt,
            anchorYPt,
            rawXPt: xPt,
            rawYPt: yPt,
            pageWidthPt: baseSize.width,
            pageHeightPt: baseSize.height,
            scale,
            targets: snapTargets,
            useBaseline: cfg.snapBaseline,
            useBelowText: cfg.snapBelowText,
            useTopOfText: cfg.snapTopOfText,
            useLineSnap: cfg.lineSnap,
            useUnderscoreLines: cfg.snapUnderscoreLines,
            angleSnap: cfg.angleSnap,
            angleStep: cfg.angleStep,
            thicknessOffsetPt: thickOff,
            printMarginInsetPt: getPrintMarginHalfStrokePt(primary.type, primary.style, 1.5),
            proximity: snapProximity,
            visibleBoundsPt: getVisibleBoundsPt(),
          });
          setSnapGuides(res.guides);
          updateMarginSnapInteractionState(
            res.guides,
            {
              xMinPt: Math.min(anchorXPt, res.xPt),
              yMinPt: Math.min(anchorYPt, res.yPt),
              xMaxPt: Math.max(anchorXPt, res.xPt),
              yMaxPt: Math.max(anchorYPt, res.yPt),
            },
            e.ctrlKey
          );
          const nx = res.xPt / Math.max(1, baseSize.width);
          const ny = res.yPt / Math.max(1, baseSize.height);
          const nextX = handle === 'p1' ? nx : primary.x;
          const nextY = handle === 'p1' ? ny : primary.y;
          const nextX2 = handle === 'p2' ? nx : (primary.x2 ?? primary.x + primary.width);
          const nextY2 = handle === 'p2' ? ny : (primary.y2 ?? primary.y + primary.height);
          if (!drag.hasRecordedHistory) {
            onBeginAnnotationEdit?.();
            drag.hasRecordedHistory = true;
          }
          onUpdateAnnotation(
            primary.id,
            {
              x: nextX,
              y: nextY,
              x2: nextX2,
              y2: nextY2,
              width: Math.max(0.005, Math.abs(nextX2 - nextX)),
              height: Math.max(0.005, Math.abs(nextY2 - nextY)),
            },
            { skipHistory: true }
          );
          return;
        }

        if (handle === 'ptr') {
          const ptSnap = solvePointSnap({
            rawXPt: xPt,
            rawYPt: yPt,
            pageWidthPt: baseSize.width,
            pageHeightPt: baseSize.height,
            scale,
            targets: snapTargets,
            useBaseline: cfg.snapBaseline,
            useBelowText: cfg.snapBelowText,
            useTopOfText: cfg.snapTopOfText,
            useLineSnap: cfg.lineSnap,
            useUnderscoreLines: cfg.snapUnderscoreLines,
            thicknessOffsetPt: 0,
            printMarginInsetPt: getPrintMarginHalfStrokePt('callout', primary.style, 1.5),
            proximity: snapProximity,
            emitPointGuide: true,
            visibleBoundsPt: getVisibleBoundsPt(),
          });
          setSnapGuides(ptSnap.guides);
          if (!drag.hasRecordedHistory) {
            onBeginAnnotationEdit?.();
            drag.hasRecordedHistory = true;
          }
          onUpdateAnnotation(
            primary.id,
            {
              pointerX: ptSnap.xPt / Math.max(1, baseSize.width),
              pointerY: ptSnap.yPt / Math.max(1, baseSize.height),
            },
            { skipHistory: true }
          );
          return;
        }

        if (primary.type === 'typewriter') {
          const twRot = normalizeTypewriterRotationDeg(primary.rotation);
          const isQuarter = twRot === 90 || twRot === 270;
          const snapInline = isQuarter
            ? handle.includes('n') || handle.includes('s')
            : handle.includes('e') || handle.includes('w');
          const ptSnap = snapInline
            ? solvePointSnap({
                rawXPt: xPt,
                rawYPt: yPt,
                pageWidthPt: baseSize.width,
                pageHeightPt: baseSize.height,
                scale,
                targets: snapTargets,
                useBaseline: cfg.snapBaseline,
                useBelowText: cfg.snapBelowText,
                useTopOfText: cfg.snapTopOfText,
                useLineSnap: cfg.lineSnap,
                useUnderscoreLines: cfg.snapUnderscoreLines,
                thicknessOffsetPt: thickOff,
                printMarginInsetPt: getTypewriterBorderPt(primary.style) / 2,
                proximity: snapProximity,
                snapX: !isQuarter,
                snapY: isQuarter,
                visibleBoundsPt: getVisibleBoundsPt(),
              })
            : null;
          setSnapGuides(ptSnap ? ptSnap.guides : []);
          const twPatch = computeTypewriterResizePatch(primary, {
            handle,
            dxPt,
            dyPt,
            snappedXPt: ptSnap && !isQuarter ? ptSnap.xPt : null,
            snappedYPt: ptSnap && isQuarter ? ptSnap.yPt : null,
            pageWidthPt: baseSize.width,
            pageHeightPt: baseSize.height,
          });
          if (!drag.hasRecordedHistory) {
            onBeginAnnotationEdit?.();
            drag.hasRecordedHistory = true;
          }
          onUpdateAnnotation(primary.id, twPatch, { skipHistory: true });
          return;
        }

        const ox1 = primary.x * baseSize.width;
        const oy1 = primary.y * baseSize.height;
        const ox2 = (primary.x + primary.width) * baseSize.width;
        const oy2 = (primary.y + primary.height) * baseSize.height;
        const borderInsetPt =
          primary.type === 'textbox' || isFormFieldType(primary.type)
            ? getBorderBoxCenterInsetPt(primary.type, primary.style, scale)
            : 0;
        const printMarginInsetPt =
          primary.type === 'textbox' || isFormFieldType(primary.type)
            ? Math.max(getPrintMarginHalfStrokePt(primary.type, primary.style), borderInsetPt)
            : getPrintMarginHalfStrokePt(primary.type, primary.style, 1.5);
        const snapXDir = handle.includes('w') ? 1 : handle.includes('e') ? -1 : 0;
        const snapYDir = handle.includes('n') ? 1 : handle.includes('s') ? -1 : 0;

        const ptSnap = solvePointSnap({
          rawXPt: xPt + snapXDir * borderInsetPt,
          rawYPt: yPt + snapYDir * borderInsetPt,
          pageWidthPt: baseSize.width,
          pageHeightPt: baseSize.height,
          scale,
          targets: snapTargets,
          useBaseline: cfg.snapBaseline,
          useBelowText: cfg.snapBelowText,
          useTopOfText: cfg.snapTopOfText,
          useLineSnap: cfg.lineSnap,
          useUnderscoreLines: cfg.snapUnderscoreLines,
          thicknessOffsetPt: thickOff,
          printMarginInsetPt,
          proximity: snapProximity,
          snapX: handle.includes('e') || handle.includes('w'),
          snapY: handle.includes('n') || handle.includes('s'),
          visibleBoundsPt: getVisibleBoundsPt(),
        });
        setSnapGuides(ptSnap.guides);

        const minResizePt =
          primary.type === 'textbox' || primary.type === 'callout'
            ? TEXTBOX_MIN_SIZE_PT
            : 8;
        let left = ox1;
        let right = ox2;
        let top = oy1;
        let bottom = oy2;
        if (handle.includes('w')) left = Math.min(ox2 - minResizePt, ptSnap.xPt - borderInsetPt);
        if (handle.includes('e')) right = Math.max(ox1 + minResizePt, ptSnap.xPt + borderInsetPt);
        if (handle.includes('n')) top = Math.min(oy2 - minResizePt, ptSnap.yPt - borderInsetPt);
        if (handle.includes('s')) bottom = Math.max(oy1 + minResizePt, ptSnap.yPt + borderInsetPt);

        updateMarginSnapInteractionState(
          ptSnap.guides,
          { xMinPt: left, yMinPt: top, xMaxPt: right, yMaxPt: bottom },
          e.ctrlKey
        );

        let wPt = Math.max(minResizePt, right - left);
        let hPt = Math.max(minResizePt, bottom - top);

        const isCornerHandle =
          handle === 'nw' || handle === 'ne' || handle === 'sw' || handle === 'se';
        const useAnchoredStampResize =
          primary.type === 'signature' ||
          (primary.type === 'image-stamp' &&
            (primary.resizeAnchorX !== undefined || primary.resizeAnchorY !== undefined));

        if (
          cfg.circleSnap &&
          (primary.type === 'rect' ||
            primary.type === 'oval' ||
            primary.type === 'textbox' ||
            primary.type === 'form-checkbox' ||
            primary.type === 'form-radio')
        ) {
          const isHorzEdge = handle === 'e' || handle === 'w';
          let side = isCornerHandle ? Math.max(wPt, hPt) : isHorzEdge ? wPt : hPt;
          const maxWAvail = handle.includes('w') ? right : baseSize.width - left;
          const maxHAvail = handle.includes('n') ? bottom : baseSize.height - top;
          const maxSideAvail = Math.max(minResizePt, Math.min(maxWAvail, maxHAvail));
          side = Math.max(minResizePt, Math.min(side, maxSideAvail));
          if (isCornerHandle) {
            if (handle.includes('w')) left = right - side;
            if (handle.includes('n')) top = bottom - side;
          } else if (isHorzEdge) {
            if (handle === 'w') left = right - side;
          } else {
            if (handle === 'n') top = bottom - side;
          }
          wPt = side;
          hPt = side;
        } else if (useAnchoredStampResize) {
          const origW = Math.max(8, ox2 - ox1);
          const origH = Math.max(6, oy2 - oy1);
          const isSig = primary.type === 'signature';

          const hasPinX = isSig ? true : primary.resizeAnchorX !== undefined;
          const hasPinY = isSig ? true : primary.resizeAnchorY !== undefined;

          const pinAx = isSig
            ? primary.resizeAnchorX !== undefined
              ? primary.resizeAnchorX
              : handle.includes('e')
              ? 0
              : handle.includes('w')
              ? 1
              : primary.centerOffsetX ?? 0.5
            : (primary.resizeAnchorX ?? 0.5);
          const pinAy = isSig
            ? primary.resizeAnchorY ?? primary.writingLineOffsetY ?? 0.85
            : (primary.resizeAnchorY ?? 0.5);

          const pinX = ox1 + pinAx * origW;
          const pinY = oy1 + pinAy * origH;

          const effAx = hasPinX ? pinAx : handle.includes('w') ? 1 : 0;
          const effAy = hasPinY ? pinAy : handle.includes('n') ? 1 : 0;
          const effPinX = hasPinX ? pinX : handle.includes('w') ? ox2 : ox1;
          const effPinY = hasPinY ? pinY : handle.includes('n') ? oy2 : oy1;

          if (isCornerHandle) {
            const cornerX0 = handle.includes('e') ? ox2 : ox1;
            const cornerY0 = handle.includes('s') ? oy2 : oy1;
            const vx = cornerX0 - effPinX;
            const vy = cornerY0 - effPinY;
            const px = ptSnap.xPt - effPinX;
            const py = ptSnap.yPt - effPinY;
            const canUseX = Math.abs(vx) >= 0.05 * origW;
            const canUseY = Math.abs(vy) >= 0.05 * origH;
            const vLenSq = vx * vx + vy * vy;

            let rawK = 1;
            if (vLenSq >= 1e-3) {
              const hasVGuide = ptSnap.guides.some((g) => g.kind === 'v');
              const hasHGuide = ptSnap.guides.some((g) => g.kind === 'h' || g.kind === 'target-line');
              if (hasVGuide && canUseX) {
                rawK = px / vx;
              } else if (hasHGuide && canUseY) {
                rawK = py / vy;
              } else if (canUseX && !canUseY) {
                rawK = px / vx;
              } else if (canUseY && !canUseX) {
                rawK = py / vy;
              } else {
                rawK = (px * vx + py * vy) / vLenSq;
              }
            }

            const kMin = Math.max(8 / origW, 6 / origH);
            let kMax = Math.min(baseSize.width / origW, baseSize.height / origH);
            if (effAx > 1e-6) {
              kMax = Math.min(kMax, effPinX / (effAx * origW));
            }
            if (1 - effAx > 1e-6) {
              kMax = Math.min(kMax, (baseSize.width - effPinX) / ((1 - effAx) * origW));
            }
            if (effAy > 1e-6) {
              kMax = Math.min(kMax, effPinY / (effAy * origH));
            }
            if (1 - effAy > 1e-6) {
              kMax = Math.min(kMax, (baseSize.height - effPinY) / ((1 - effAy) * origH));
            }
            const safeKMax = Math.max(kMin, kMax);
            const k = Math.max(kMin, Math.min(safeKMax, rawK));
            wPt = origW * k;
            hPt = origH * k;
            left = hasPinX ? pinX - pinAx * wPt : handle.includes('w') ? ox2 - wPt : ox1;
            top = hasPinY ? pinY - pinAy * hPt : handle.includes('n') ? oy2 - hPt : oy1;
          } else if (handle === 'e' || handle === 'w') {
            top = oy1;
            hPt = origH;
            const maxWLeft = effAx > 1e-6 ? effPinX / effAx : baseSize.width;
            const maxWRight = 1 - effAx > 1e-6 ? (baseSize.width - effPinX) / (1 - effAx) : baseSize.width;
            const maxW = Math.max(8, Math.min(baseSize.width, maxWLeft, maxWRight));
            if (handle === 'e') {
              const frac = 1 - effAx;
              if (frac >= 0.05) {
                wPt = Math.max(8, Math.min(maxW, (ptSnap.xPt - effPinX) / frac));
                left = effPinX - effAx * wPt;
              } else {
                left = ox1;
                wPt = origW;
              }
            } else {
              const frac = effAx;
              if (frac >= 0.05) {
                wPt = Math.max(8, Math.min(maxW, (effPinX - ptSnap.xPt) / frac));
                left = effPinX - effAx * wPt;
              } else {
                left = ox1;
                wPt = origW;
              }
            }
          } else if (handle === 'n' || handle === 's') {
            left = ox1;
            wPt = origW;
            const maxHTop = effAy > 1e-6 ? effPinY / effAy : baseSize.height;
            const maxHBot = 1 - effAy > 1e-6 ? (baseSize.height - effPinY) / (1 - effAy) : baseSize.height;
            const maxH = Math.max(6, Math.min(baseSize.height, maxHTop, maxHBot));
            if (handle === 's') {
              const frac = 1 - effAy;
              if (frac >= 0.05) {
                hPt = Math.max(6, Math.min(maxH, (ptSnap.yPt - effPinY) / frac));
                top = effPinY - effAy * hPt;
              } else {
                top = oy1;
                hPt = origH;
              }
            } else {
              const frac = effAy;
              if (frac >= 0.05) {
                hPt = Math.max(6, Math.min(maxH, (effPinY - ptSnap.yPt) / frac));
                top = effPinY - effAy * hPt;
              } else {
                top = oy1;
                hPt = origH;
              }
            }
          }
        } else if (primary.type === 'image-stamp' && isCornerHandle) {
          const aspect =
            Math.max(0.05, primary.width * baseSize.width) /
            Math.max(0.05, primary.height * baseSize.height);
          hPt = Math.max(8, wPt / aspect);
          if (handle.includes('n')) top = bottom - hPt;
        }

        if (!drag.hasRecordedHistory) {
          onBeginAnnotationEdit?.();
          drag.hasRecordedHistory = true;
        }
        const newXNorm = Math.max(0, left / Math.max(1, baseSize.width));
        const newYNorm = Math.max(0, top / Math.max(1, baseSize.height));
        const newWNorm = Math.min(1, wPt / Math.max(1, baseSize.width));
        const newHNorm = Math.min(1, hPt / Math.max(1, baseSize.height));
        const resizePatch: Partial<PdfAnnotation> = {
          x: newXNorm,
          y: newYNorm,
          width: newWNorm,
          height: newHNorm,
          ...(primary.type === 'textbox' && cfg.circleSnap ? { squareWrap: true } : {}),
          ...(primary.type === 'form-dropdown'
            ? {
                formField: {
                  ...(primary.formField || {}),
                  autoWidth: false,
                },
              }
            : {}),
        };
        if (primary.rects && primary.rects.length > 0) {
          const oldW = Math.max(1e-6, primary.width);
          const oldH = Math.max(1e-6, primary.height);
          resizePatch.rects = primary.rects.map((r) => ({
            x: newXNorm + ((r.x - primary.x) / oldW) * newWNorm,
            y: newYNorm + ((r.y - primary.y) / oldH) * newHNorm,
            width: Math.max(0.002, (r.width / oldW) * newWNorm),
            height: Math.max(0.002, (r.height / oldH) * newHNorm),
          }));
        }
        if (primary.inkPaths && primary.inkPaths.length > 0) {
          const oldW = Math.max(1e-6, primary.width);
          const oldH = Math.max(1e-6, primary.height);
          resizePatch.inkPaths = primary.inkPaths.map((path) =>
            path.map((pt) => ({
              x: newXNorm + ((pt.x - primary.x) / oldW) * newWNorm,
              y: newYNorm + ((pt.y - primary.y) / oldH) * newHNorm,
            }))
          );
        }
        onUpdateAnnotation(primary.id, resizePatch, { skipHistory: true });
        return;
      }

      if (!drawDraft) return;

      if (drawDraft.kind === 'marquee') {
        setDrawDraft((prev) =>
          prev && prev.kind === 'marquee' ? { ...prev, curXPt: xPt, curYPt: yPt } : prev
        );
        return;
      }

      if (drawDraft.kind === 'column-select') {
        const areaCfg = resolveEffectiveSnapConfig({
          tool: 'area-select',
          settingsMap: toolSnapSettings,
          globalSnapEnabled,
          ctrlPressed: e.ctrlKey,
          shiftPressed: e.shiftKey,
        });
        const snapRes = solvePointSnap({
          rawXPt: xPt,
          rawYPt: yPt,
          pageWidthPt: baseSize.width,
          pageHeightPt: baseSize.height,
          scale,
          targets: effectiveTargets,
          useBaseline: areaCfg.snapBaseline,
          useBelowText: areaCfg.snapBelowText,
          useTopOfText: areaCfg.snapTopOfText,
          useLineSnap: areaCfg.lineSnap,
          useUnderscoreLines: areaCfg.snapUnderscoreLines,
          thicknessOffsetPt: 0,
          printMarginInsetPt: 0,
          proximity: snapProximity,
          emitPointGuide: true,
          visibleBoundsPt: getVisibleBoundsPt(),
        });
        setSnapGuides(snapRes.guides);
        const clampedX = Math.max(0, Math.min(baseSize.width, snapRes.xPt));
        const clampedY = Math.max(0, Math.min(baseSize.height, snapRes.yPt));
        setDrawDraft((prev) =>
          prev && prev.kind === 'column-select'
            ? { ...prev, curXPt: clampedX, curYPt: clampedY }
            : prev
        );
        return;
      }

      const cfg = resolveEffectiveSnapConfig({
        tool: drawDraft.tool,
        settingsMap: toolSnapSettings,
        globalSnapEnabled,
        ctrlPressed: e.ctrlKey,
        shiftPressed: e.shiftKey,
      });
      const thickOff = getToolBorderOffsetPt(drawDraft.tool, activeStyle.strokeWidth ?? 1, scale);
      const draftTbInsetPt =
        drawDraft.tool === 'textbox' || isFormFieldType(drawDraft.tool)
          ? getBorderBoxCenterInsetPt(drawDraft.tool, activeStyle, scale)
          : 0;
      const draftPrintMarginInsetPt =
        drawDraft.tool === 'textbox' || isFormFieldType(drawDraft.tool)
          ? Math.max(getPrintMarginHalfStrokePt(drawDraft.tool, activeStyle), draftTbInsetPt)
          : getPrintMarginHalfStrokePt(drawDraft.tool, activeStyle, 1.5);

      if (drawDraft.kind === 'line') {
        const res = solveLineEndpointSnap({
          anchorXPt: drawDraft.x1Pt,
          anchorYPt: drawDraft.y1Pt,
          rawXPt: xPt,
          rawYPt: yPt,
          pageWidthPt: baseSize.width,
          pageHeightPt: baseSize.height,
          scale,
          targets: effectiveTargets,
          useBaseline: cfg.snapBaseline,
          useBelowText: cfg.snapBelowText,
          useTopOfText: cfg.snapTopOfText,
          useLineSnap: cfg.lineSnap,
          useUnderscoreLines: cfg.snapUnderscoreLines,
          angleSnap: cfg.angleSnap,
          angleStep: cfg.angleStep,
          thicknessOffsetPt: thickOff,
          printMarginInsetPt: draftPrintMarginInsetPt,
          proximity: snapProximity,
          visibleBoundsPt: getVisibleBoundsPt(),
        });
        setSnapGuides(res.guides);
        updateMarginSnapInteractionState(
          res.guides,
          {
            xMinPt: Math.min(drawDraft.x1Pt, res.xPt),
            yMinPt: Math.min(drawDraft.y1Pt, res.yPt),
            xMaxPt: Math.max(drawDraft.x1Pt, res.xPt),
            yMaxPt: Math.max(drawDraft.y1Pt, res.yPt),
          },
          e.ctrlKey
        );
        setDrawDraft((prev) =>
          prev && prev.kind === 'line' ? { ...prev, x2Pt: res.xPt, y2Pt: res.yPt } : prev
        );
        return;
      }

      if (drawDraft.kind === 'box') {
        const res = solvePointSnap({
          rawXPt: xPt,
          rawYPt: yPt,
          pageWidthPt: baseSize.width,
          pageHeightPt: baseSize.height,
          scale,
          targets: effectiveTargets,
          useBaseline: cfg.snapBaseline,
          useBelowText: cfg.snapBelowText,
          useTopOfText: cfg.snapTopOfText,
          useLineSnap: cfg.lineSnap,
          useUnderscoreLines: cfg.snapUnderscoreLines,
          thicknessOffsetPt: thickOff,
          printMarginInsetPt: draftPrintMarginInsetPt,
          proximity: snapProximity,
          emitPointGuide: drawDraft.tool !== 'snapshot',
          visibleBoundsPt: getVisibleBoundsPt(),
        });
        setSnapGuides(res.guides);
        updateMarginSnapInteractionState(
          res.guides,
          {
            xMinPt: Math.min(drawDraft.startXPt, res.xPt),
            yMinPt: Math.min(drawDraft.startYPt, res.yPt),
            xMaxPt: Math.max(drawDraft.startXPt, res.xPt),
            yMaxPt: Math.max(drawDraft.startYPt, res.yPt),
          },
          e.ctrlKey
        );

        const tbInsetPt =
          drawDraft.tool === 'textbox' || isFormFieldType(drawDraft.tool)
            ? getBorderBoxCenterInsetPt(drawDraft.tool, activeStyle, scale)
            : 0;
        let rx = Math.min(drawDraft.startXPt, res.xPt) - tbInsetPt;
        let ry = Math.min(drawDraft.startYPt, res.yPt) - tbInsetPt;
        let rw = Math.abs(res.xPt - drawDraft.startXPt) + tbInsetPt * 2;
        let rh = Math.abs(res.yPt - drawDraft.startYPt) + tbInsetPt * 2;
        if (
          cfg.circleSnap &&
          (drawDraft.tool === 'rect' ||
            drawDraft.tool === 'oval' ||
            drawDraft.tool === 'textbox' ||
            drawDraft.tool === 'form-checkbox' ||
            drawDraft.tool === 'form-radio')
        ) {
          const side = Math.max(rw, rh);
          rx =
            res.xPt < drawDraft.startXPt
              ? drawDraft.startXPt + tbInsetPt - side
              : drawDraft.startXPt - tbInsetPt;
          ry =
            res.yPt < drawDraft.startYPt
              ? drawDraft.startYPt + tbInsetPt - side
              : drawDraft.startYPt - tbInsetPt;
          rw = side;
          rh = side;
        }
        setDrawDraft((prev) =>
          prev && prev.kind === 'box'
            ? {
                ...prev,
                curXPt: res.xPt,
                curYPt: res.yPt,
                xPt: Math.max(0, rx),
                yPt: Math.max(0, ry),
                wPt: rw,
                hPt: rh,
              }
            : prev
        );
      }
    };

    const handleWindowPointerUp = (e: PointerEvent) => {
      if (dragActionRef.current) {
        const drag = dragActionRef.current;
        clearDragArmTimer(drag);
        if (drag.kind === 'move') {
          if (drag.movePhase === 'moving') {
            lastMovedAnnotsRef.current = {
              ids: new Set(Object.keys(drag.origById)),
              at: performance.now(),
            };
          } else if (drag.collapseToTargetOnUp && !drag.hasRecordedHistory) {
            onSelectAnnotations([drag.targetId]);
            lastSelectionAnchorIdRef.current = drag.targetId;
          }
        } else if (drag.kind === 'resize') {
          const updated = pageAnnotations.find((a) => a.id === drag.targetId);
          if (updated && updated.stampId) {
            onCommitStampSize(
              updated.stampId,
              Math.max(8, updated.width * baseSize.width),
              Math.max(6, updated.height * baseSize.height)
            );
          }
        }
        dragActionRef.current = null;
        setSnapGuides([]);
        clearMarginSnapInteraction();
        return;
      }

      if (!drawDraft) return;
      setSnapGuides([]);
      clearMarginSnapInteraction();

      if (drawDraft.kind === 'marquee') {
        const x1 = Math.min(drawDraft.startXPt, drawDraft.curXPt) / Math.max(1, baseSize.width);
        const y1 = Math.min(drawDraft.startYPt, drawDraft.curYPt) / Math.max(1, baseSize.height);
        const x2 = Math.max(drawDraft.startXPt, drawDraft.curXPt) / Math.max(1, baseSize.width);
        const y2 = Math.max(drawDraft.startYPt, drawDraft.curYPt) / Math.max(1, baseSize.height);
        if (x2 - x1 > 0.005 || y2 - y1 > 0.005) {
          const hitIds = getMarqueeHitIds(pageAnnotations, x1, y1, x2, y2);
          const nextIds = resolveMarqueeResultIds(drawDraft.mode, drawDraft.baseSelectedIds, hitIds);
          onSelectAnnotations(nextIds);
          if (nextIds.length > 0) {
            lastSelectionAnchorIdRef.current = nextIds[nextIds.length - 1];
          }
        }
        setDrawDraft(null);
        return;
      }

      if (drawDraft.kind === 'column-select') {
        const shouldRestorePreview = restoreColumnPreviewOnDrawEndRef.current;
        restoreColumnPreviewOnDrawEndRef.current = false;
        const rectPt: ColumnSelectRectPt = {
          left: Math.max(0, Math.min(drawDraft.startXPt, drawDraft.curXPt)),
          top: Math.max(0, Math.min(drawDraft.startYPt, drawDraft.curYPt)),
          right: Math.min(baseSize.width, Math.max(drawDraft.startXPt, drawDraft.curXPt)),
          bottom: Math.min(baseSize.height, Math.max(drawDraft.startYPt, drawDraft.curYPt)),
        };
        const dragMode = drawDraft.mode;
        const clickStartXPt = drawDraft.startXPt;
        const clickStartYPt = drawDraft.startYPt;
        setDrawDraft(null);

        const boxWidthPx = (rectPt.right - rectPt.left) * scale;
        const boxHeightPx = (rectPt.bottom - rectPt.top) * scale;
        const dragDistPx = Math.hypot(boxWidthPx, boxHeightPx);
        if (dragDistPx < 4) {
          let dismissedSingleBox = false;
          const curSel = columnSelectionRef.current;
          if (
            curSel &&
            curSel.pageNumber === pageNumber &&
            curSel.mode === 'single' &&
            curSel.columns.length === 1 &&
            columnSelectMode !== 'multi'
          ) {
            const r = curSel.columns[0].rectPt;
            const clickedOutsideBox =
              clickStartXPt < r.left ||
              clickStartXPt > r.right ||
              clickStartYPt < r.top ||
              clickStartYPt > r.bottom;
            if (clickedOutsideBox) {
              dismissedSingleBox = true;
              onChangeColumnSelection?.(null);
            }
          }
          if (!dismissedSingleBox && shouldRestorePreview) {
            onChangeColumnSelection?.((prev) => (prev ? { ...prev, compareOpen: true } : prev));
          }
          return;
        }
        if (boxWidthPx <= 6 || boxHeightPx <= 6) {
          if (shouldRestorePreview) {
            onChangeColumnSelection?.((prev) => (prev ? { ...prev, compareOpen: true } : prev));
          }
          return;
        }

        void (async () => {
          let hubData = getPageUniversalData(docKey, docRevision, pageNumber);
          if (!hubData || hubData.isTitleBlockOnly) {
            hubData =
              (await fetchPageUniversalDataViaDesktop(docKey, docRevision, pageNumber)) ??
              undefined;
          }
          if (!hubData) {
            try {
              const doc =
                (pdfDoc && !isPdfDocDestroyed(pdfDoc) ? pdfDoc : null) ??
                (await ensurePdfJsDoc(docKey, 'column-select-text-fallback'));
              if (doc && !isPdfDocDestroyed(doc) && pageNumber >= 1 && pageNumber <= (doc.numPages || 0)) {
                const page = await doc.getPage(pageNumber);
                hubData = await buildPageUniversalData(page, pageNumber, docKey, docRevision);
              }
            } catch {
              hubData = undefined;
            }
          }

          let textItems = hubData?.textItems;
          if (textSelectCopyFormat === 'rich' && !hubData?.colorsHydrated) {
            try {
              const doc =
                (pdfDoc && !isPdfDocDestroyed(pdfDoc) ? pdfDoc : null) ??
                (await ensurePdfJsDoc(docKey, 'area-select-rich-colors'));
              if (doc && !isPdfDocDestroyed(doc) && pageNumber >= 1 && pageNumber <= (doc.numPages || 0)) {
                const page = await doc.getPage(pageNumber);
                textItems = await ensurePageTextColors(page, docKey, docRevision, pageNumber);
              }
            } catch {
              // Fall back to existing hub textItems
            }
          }

          const pageOcr = ocrBlocks.filter((b) => b.pageNumber === pageNumber);
          const includeTextAnnots = textSelectIncludeTextAnnots
            ? pageAnnotations.filter(
                (a) => a.type === 'typewriter' || a.type === 'textbox'
              )
            : undefined;
          const atoms = collectColumnTextAtoms(
            textItems,
            pageOcr,
            baseSize.width,
            baseSize.height,
            includeTextAnnots
          );
          const persistedCopyOpts = getColumnCopyOptions();

          if (dragMode === 'single') {
            const box = extractColumnBoxFromRect(atoms, rectPt, {
              verticalLines: pageColumnVerticalLines,
            });
            const nextSelection: ColumnSelectionState = {
              pageNumber,
              mode: 'single',
              columns: [box],
              compareOpen: shouldRestorePreview ? true : false,
              cleanNumbers: persistedCopyOpts.cleanEnabled,
              keepBlankRows: persistedCopyOpts.lineHandling === 'blanks',
              manualEdits: {},
              dismissedBlankKeys: {},
              lastSplitGroup: null,
            };
            const immediateGrid = buildAlignedColumnGrid(nextSelection, persistedCopyOpts);
            const hasNonEmptyText =
              immediateGrid.rowCount > 0 && buildPlainExcelTsv(immediateGrid).trim().length > 0;
            onChangeColumnSelection?.(nextSelection);
            if (hasNonEmptyText) {
              setAutoCopyNonce((n) => n + 1);
            }
          } else {
            const splitRects = detectMultiColumnSplits(atoms, rectPt, baseSize.width);
            const isAutoSplit = splitRects.length >= 2;
            const splitGroupId = isAutoSplit
              ? `split-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
              : undefined;
            const newBoxes = splitRects.map((sr, i) =>
              extractColumnBoxFromRect(atoms, sr, {
                boxId: `col-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`,
                splitGroupId,
                verticalLines: pageColumnVerticalLines,
              })
            );

            const prevSel = columnSelectionRef.current;
            const samePagePrev = prevSel && prevSel.pageNumber === pageNumber ? prevSel : null;
            const existingCols = samePagePrev ? samePagePrev.columns : [];
            const nextSelection: ColumnSelectionState = {
              pageNumber,
              mode: 'multi',
              columns: [...existingCols, ...newBoxes],
              compareOpen: shouldRestorePreview
                ? true
                : samePagePrev && samePagePrev.mode === 'multi'
                ? samePagePrev.compareOpen
                : true,
              cleanNumbers: persistedCopyOpts.cleanEnabled,
              keepBlankRows: persistedCopyOpts.lineHandling === 'blanks',
              manualEdits: samePagePrev ? samePagePrev.manualEdits : {},
              dismissedBlankKeys: samePagePrev ? samePagePrev.dismissedBlankKeys : {},
              lastSplitGroup:
                isAutoSplit && splitGroupId
                  ? {
                      id: splitGroupId,
                      sourceRectPt: rectPt,
                      boxIds: newBoxes.map((b) => b.id),
                    }
                  : samePagePrev?.lastSplitGroup ?? null,
            };

            const immediateGrid = buildAlignedColumnGrid(nextSelection, persistedCopyOpts);
            const hasNonEmptyText =
              newBoxes.some((b) => b.rows.some((r) => r.rawText.trim().length > 0)) &&
              immediateGrid.rowCount > 0 &&
              buildPlainExcelTsv(immediateGrid).trim().length > 0;

            onChangeColumnSelection?.(nextSelection);

            if (hasNonEmptyText) {
              setAutoCopyNonce((n) => n + 1);
            } else if (isAutoSplit) {
              onColumnSelectionToast?.(
                `Auto-split into ${newBoxes.length} columns (click Merge Last Split to combine).`
              );
            }
          }
        })();
        return;
      }

      if (drawDraft.kind === 'line') {
        const lenPt = Math.hypot(drawDraft.x2Pt - drawDraft.x1Pt, drawDraft.y2Pt - drawDraft.y1Pt);
        if (lenPt >= 4) {
          const id = `annot-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          const x = drawDraft.x1Pt / Math.max(1, baseSize.width);
          const y = drawDraft.y1Pt / Math.max(1, baseSize.height);
          const x2 = drawDraft.x2Pt / Math.max(1, baseSize.width);
          const y2 = drawDraft.y2Pt / Math.max(1, baseSize.height);
          const type = drawDraft.tool as 'line' | 'arrow' | 'distance';
          onAddAnnotation({
            id,
            type,
            pageNumber,
            x,
            y,
            x2,
            y2,
            width: Math.max(0.005, Math.abs(x2 - x)),
            height: Math.max(0.005, Math.abs(y2 - y)),
            ...(type === 'distance' ? { distanceScale: { ...distanceScale }, measureSettings: { ...measureSettings } } : {}),
            style: { ...activeStyle },
            createdAt: Date.now(),
          });
          onSelectAnnotations([id]);
        }
        setDrawDraft(null);
        return;
      }

      if (drawDraft.kind === 'box') {
        if (drawDraft.tool === 'snapshot') {
          if (drawDraft.wPt >= 6 && drawDraft.hPt >= 6 && canvasRef.current) {
            const srcCanvas = canvasRef.current;
            const sx = Math.max(0, Math.round((drawDraft.xPt / baseSize.width) * srcCanvas.width));
            const sy = Math.max(0, Math.round((drawDraft.yPt / baseSize.height) * srcCanvas.height));
            const sw = Math.max(1, Math.round((drawDraft.wPt / baseSize.width) * srcCanvas.width));
            const sh = Math.max(1, Math.round((drawDraft.hPt / baseSize.height) * srcCanvas.height));
            const out = document.createElement('canvas');
            out.width = sw;
            out.height = sh;
            const oCtx = out.getContext('2d');
            if (oCtx) {
              oCtx.drawImage(srcCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
              onSnapshotCaptured({
                dataUrl: out.toDataURL('image/png'),
                pdfWidth: drawDraft.wPt,
                pdfHeight: drawDraft.hPt,
              });
            }
          }
          setDrawDraft(null);
          return;
        }

        const isClick =
          Math.abs(drawDraft.curXPt - drawDraft.startXPt) < 6 &&
          Math.abs(drawDraft.curYPt - drawDraft.startYPt) < 6;
        const isTextual =
          drawDraft.tool === 'textbox' ||
          drawDraft.tool === 'callout' ||
          drawDraft.tool === 'form-textfield' ||
          drawDraft.tool === 'form-dropdown' ||
          drawDraft.tool === 'form-listbox';
        const isCheckboxOrRadioTool =
          drawDraft.tool === 'form-checkbox' || drawDraft.tool === 'form-radio';
        const isButtonTool = drawDraft.tool === 'form-button';
        const isSignatureFieldTool = drawDraft.tool === 'form-signature';

        if (!isClick || isTextual || isCheckboxOrRadioTool || isButtonTool || isSignatureFieldTool) {
          const upCfg = resolveEffectiveSnapConfig({
            tool: drawDraft.tool,
            settingsMap: toolSnapSettings,
            globalSnapEnabled,
            ctrlPressed: e.ctrlKey,
            shiftPressed: e.shiftKey,
          });
          const clickFormPreview =
            isClick && isFormFieldType(drawDraft.tool)
              ? computeFormFieldPlacementPreview(
                  drawDraft.tool,
                  drawDraft.rawXPt ?? drawDraft.startXPt,
                  drawDraft.rawYPt ?? drawDraft.startYPt,
                  e.ctrlKey,
                  e.shiftKey
                )
              : null;
          const isSquareTextboxDrop = drawDraft.tool === 'textbox' && upCfg.circleSnap;
          const wPt = clickFormPreview
            ? clickFormPreview.boxWidthPt
            : isClick
            ? isCheckboxOrRadioTool
              ? 14
              : isButtonTool
              ? 96
              : isSignatureFieldTool
              ? 180
              : isSquareTextboxDrop
              ? 80
              : 160
            : Math.max(isCheckboxOrRadioTool ? 8 : 12, drawDraft.wPt);
          const tfClickDef =
            drawDraft.tool === 'form-textfield'
              ? toolFormFieldDefaults?.['form-textfield']
              : undefined;
          const isClickSingleLineAutoTextField =
            drawDraft.tool === 'form-textfield' &&
            !tfClickDef?.multiline &&
            (Boolean(tfClickDef?.shrinkToFit) || activeStyle.fontSize === 0);
          const hPt = clickFormPreview
            ? clickFormPreview.boxHeightPt
            : isClick
            ? isCheckboxOrRadioTool
              ? 14
              : isButtonTool
              ? 26
              : isSignatureFieldTool
              ? 28
              : isClickSingleLineAutoTextField
              ? computeBoxHeightPtForAutoMaxFont(
                  activeStyle.fontSize && activeStyle.fontSize > 0 ? activeStyle.fontSize : 11,
                  getEffectiveFieldBorderWidthPt(activeStyle)
                )
              : drawDraft.tool === 'form-textfield' || drawDraft.tool === 'form-dropdown'
              ? 24
              : drawDraft.tool === 'form-listbox'
              ? 64
              : isSquareTextboxDrop
              ? 80
              : 56
            : Math.max(isCheckboxOrRadioTool ? 8 : 12, drawDraft.hPt);
          const rightMarginX = baseSize.width - resolvedPrintMarginsPt.right;
          const snappedToRightPrintMargin =
            isClick &&
            drawDraft.tool === 'textbox' &&
            snapToPrintMarginsEnabled &&
            !e.ctrlKey &&
            resolvedPrintMarginsPt.right > 0 &&
            Math.abs(drawDraft.startXPt - rightMarginX) <= 1.5;
          const rawDropXPt = clickFormPreview
            ? clickFormPreview.boxLeftPt
            : snappedToRightPrintMargin
            ? Math.max(0, rightMarginX - wPt)
            : isClick && isCheckboxOrRadioTool
            ? Math.max(0, drawDraft.startXPt - wPt / 2)
            : drawDraft.xPt;
          const rawDropYPt = clickFormPreview
            ? clickFormPreview.boxTopPt
            : isClick && isCheckboxOrRadioTool
            ? Math.max(0, drawDraft.startYPt - hPt / 2)
            : drawDraft.yPt;
          const xPt = Math.min(Math.max(0, rawDropXPt), Math.max(0, baseSize.width - wPt));
          const yPt = Math.min(Math.max(0, rawDropYPt), Math.max(0, baseSize.height - hPt));
          const id = `annot-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          const normX = xPt / Math.max(1, baseSize.width);
          const normY = yPt / Math.max(1, baseSize.height);
          const normW = wPt / Math.max(1, baseSize.width);
          const normH = hPt / Math.max(1, baseSize.height);
          const formBorderStyleValue: FormBorderStyle =
            activeStyle.formBorderStyle ??
            (activeStyle.lineStyle === 'dashed' ? 'dashed' : 'solid');
          const formBorderWidthValue =
            activeStyle.strokeColor &&
            activeStyle.strokeColor !== 'transparent' &&
            (activeStyle.borderOpacity ?? 1) > 0 &&
            (activeStyle.strokeWidth ?? 0) > 0
              ? activeStyle.strokeWidth
              : 0;
          const createdFormTextAlign: 'left' | 'center' | 'right' = clickFormPreview
            ? clickFormPreview.textAlign
            : activeStyle.textAlign === 'center' || activeStyle.textAlign === 'right'
            ? activeStyle.textAlign
            : 'left';

          const newAnnot: PdfAnnotation = {
            id,
            type: drawDraft.tool as PdfAnnotation['type'],
            pageNumber,
            x: normX,
            y: normY,
            width: normW,
            height: normH,
            ...(drawDraft.tool === 'textbox' && upCfg.circleSnap ? { squareWrap: true } : {}),
            ...(snappedToRightPrintMargin
              ? { textAlign: 'right', snapAnchorAlign: 'right' }
              : clickFormPreview && (drawDraft.tool === 'form-textfield' || drawDraft.tool === 'form-dropdown')
              ? { textAlign: createdFormTextAlign, snapAnchorAlign: createdFormTextAlign }
              : {}),
            ...(drawDraft.tool === 'callout'
              ? {
                  pointerX: Math.max(0, normX - 0.06),
                  pointerY: Math.min(1, normY + normH * 0.5),
                  text: '',
                }
              : isTextual
              ? { text: '' }
              : {}),
            ...(drawDraft.tool === 'form-textfield'
              ? (() => {
                  const docAnnots = allAnnotationsRef?.current ?? annotations;
                  const existingNames = new Set<string>();
                  for (const a of docAnnots) {
                    if (isFormFieldType(a.type) && a.fieldName) {
                      existingNames.add(a.fieldName.trim());
                    }
                  }
                  let nextIdx = 1;
                  while (existingNames.has(`TextField_${nextIdx}`)) {
                    nextIdx++;
                  }
                  const fn = `TextField_${nextIdx}`;
                  const toolDef = toolFormFieldDefaults?.['form-textfield'] || {};
                  return {
                    fieldName: fn,
                    formField: {
                      multiline: false,
                      ...toolDef,
                      shrinkToFit: Boolean(toolDef.shrinkToFit) || activeStyle.fontSize === 0,
                      borderWidth: formBorderWidthValue,
                      borderStyle: formBorderStyleValue,
                      mappingName: toExcelSafeMappingName(fn),
                      mappingNameAutoSync: true,
                    },
                  };
                })()
              : drawDraft.tool === 'form-checkbox'
              ? (() => {
                  const docAnnots = allAnnotationsRef?.current ?? annotations;
                  const existingNames = new Set<string>();
                  for (const a of docAnnots) {
                    if (isFormFieldType(a.type) && a.fieldName) {
                      existingNames.add(a.fieldName.trim());
                    }
                  }
                  let nextIdx = 1;
                  while (existingNames.has(`Checkbox_${nextIdx}`)) {
                    nextIdx++;
                  }
                  const fn = `Checkbox_${nextIdx}`;
                  const toolDef = toolFormFieldDefaults?.['form-checkbox'] || {};
                  return {
                    fieldName: fn,
                    formField: {
                      exportValue: 'Yes',
                      markStyle: 'check' as FormCheckMarkStyle,
                      ...toolDef,
                      checked: false,
                      defaultChecked: false,
                      borderWidth: formBorderWidthValue,
                      borderStyle: formBorderStyleValue,
                      mappingName: toExcelSafeMappingName(fn),
                      mappingNameAutoSync: true,
                    },
                  };
                })()
              : drawDraft.tool === 'form-radio'
              ? (() => {
                  const docAnnots = allAnnotationsRef?.current ?? annotations;
                  const groupName = (activeRadioGroupName || '').trim() || 'RadioGroup_1';
                  const usedOptions = new Set<string>();
                  let groupMappingName: string | undefined;
                  let groupMappingAutoSync = true;
                  for (const a of docAnnots) {
                    if (a.type === 'form-radio' && (a.fieldName || '').trim() === groupName) {
                      const ev = (a.formField?.exportValue || '').trim();
                      if (ev) usedOptions.add(ev);
                      if (groupMappingName === undefined && a.formField?.mappingName) {
                        groupMappingName = a.formField.mappingName;
                        groupMappingAutoSync = a.formField.mappingNameAutoSync !== false;
                      }
                    }
                  }
                  let optIdx = usedOptions.size + 1;
                  while (usedOptions.has(`Option_${optIdx}`)) {
                    optIdx++;
                  }
                  const toolDef = toolFormFieldDefaults?.['form-radio'] || {};
                  return {
                    fieldName: groupName,
                    formField: {
                      markStyle: 'circle' as FormCheckMarkStyle,
                      ...toolDef,
                      checked: false,
                      defaultChecked: false,
                      exportValue: `Option_${optIdx}`,
                      borderWidth: formBorderWidthValue,
                      borderStyle: formBorderStyleValue,
                      mappingName: groupMappingName ?? toExcelSafeMappingName(groupName),
                      mappingNameAutoSync: groupMappingAutoSync,
                    },
                  };
                })()
              : drawDraft.tool === 'form-dropdown' || drawDraft.tool === 'form-listbox'
              ? (() => {
                  const isDropdown = drawDraft.tool === 'form-dropdown';
                  const prefix = isDropdown ? 'Dropdown' : 'ListBox';
                  const docAnnots = allAnnotationsRef?.current ?? annotations;
                  const existingNames = new Set<string>();
                  for (const a of docAnnots) {
                    if (isFormFieldType(a.type) && a.fieldName) {
                      existingNames.add(a.fieldName.trim());
                    }
                  }
                  let nextIdx = 1;
                  while (existingNames.has(`${prefix}_${nextIdx}`)) {
                    nextIdx++;
                  }
                  const fn = `${prefix}_${nextIdx}`;
                  const toolDef =
                    toolFormFieldDefaults?.[drawDraft.tool as FormFieldToolId] || {};
                  const defaultOptions =
                    Array.isArray(toolDef.options) && toolDef.options.length > 0
                      ? toolDef.options.map((o) => ({ ...o }))
                      : [
                          { label: 'Option 1' },
                          { label: 'Option 2' },
                          { label: 'Option 3' },
                        ];
                  return {
                    fieldName: fn,
                    formField: {
                      shrinkToFit: false,
                      ...(isDropdown
                        ? { allowCustomText: false, autoWidth: true }
                        : { multiSelect: false }),
                      ...toolDef,
                      options: defaultOptions,
                      borderWidth: formBorderWidthValue,
                      borderStyle: formBorderStyleValue,
                      mappingName: toExcelSafeMappingName(fn),
                      mappingNameAutoSync: true,
                    },
                  };
                })()
              : drawDraft.tool === 'form-button'
              ? (() => {
                  const docAnnots = allAnnotationsRef?.current ?? annotations;
                  const existingNames = new Set<string>();
                  for (const a of docAnnots) {
                    if (isFormFieldType(a.type) && a.fieldName) {
                      existingNames.add(a.fieldName.trim());
                    }
                  }
                  let nextIdx = 1;
                  while (existingNames.has(`Button_${nextIdx}`)) {
                    nextIdx++;
                  }
                  const fn = `Button_${nextIdx}`;
                  const toolDef = toolFormFieldDefaults?.['form-button'] || {};
                  return {
                    fieldName: fn,
                    formField: {
                      buttonCaption: 'Button',
                      buttonActionType: 'none' as const,
                      ...toolDef,
                      borderWidth:
                        formBorderWidthValue > 0 ? formBorderWidthValue : 1,
                      borderStyle: formBorderStyleValue,
                      mappingName: toExcelSafeMappingName(fn),
                      mappingNameAutoSync: true,
                    },
                  };
                })()
              : drawDraft.tool === 'form-signature'
              ? (() => {
                  const docAnnots = allAnnotationsRef?.current ?? annotations;
                  const existingNames = new Set<string>();
                  for (const a of docAnnots) {
                    if (isFormFieldType(a.type) && a.fieldName) {
                      existingNames.add(a.fieldName.trim());
                    }
                  }
                  let nextIdx = 1;
                  while (existingNames.has(`Signature_${nextIdx}`)) {
                    nextIdx++;
                  }
                  const fn = `Signature_${nextIdx}`;
                  const toolDef = toolFormFieldDefaults?.['form-signature'] || {};
                  return {
                    fieldName: fn,
                    formField: {
                      ...toolDef,
                      borderWidth: formBorderWidthValue,
                      borderStyle: formBorderStyleValue,
                      mappingName: toExcelSafeMappingName(fn),
                      mappingNameAutoSync: true,
                    },
                  };
                })()
              : {}),
            style: {
              ...activeStyle,
              ...(snappedToRightPrintMargin ? { textAlign: 'right' } : {}),
              ...(drawDraft.tool === 'form-button'
                ? {
                    strokeColor:
                      activeStyle.strokeColor && activeStyle.strokeColor !== 'transparent'
                        ? activeStyle.strokeColor
                        : '#94A3B8',
                    strokeWidth: activeStyle.strokeWidth > 0 ? activeStyle.strokeWidth : 1,
                    borderOpacity:
                      (activeStyle.borderOpacity ?? 1) > 0 ? (activeStyle.borderOpacity ?? 1) : 1,
                    fillColor:
                      activeStyle.fillColor && activeStyle.fillColor !== 'transparent'
                        ? activeStyle.fillColor
                        : '#F1F5F9',
                    fillOpacity:
                      (activeStyle.fillOpacity ?? 1) > 0 ? (activeStyle.fillOpacity ?? 1) : 1,
                    lineStyle: formBorderStyleValue === 'dashed' ? 'dashed' : 'solid',
                    formBorderStyle: formBorderStyleValue,
                    textAlign: activeStyle.textAlign || 'center',
                  }
                : isFormFieldType(drawDraft.tool)
                ? {
                    strokeColor:
                      formBorderWidthValue > 0 ? activeStyle.strokeColor : 'transparent',
                    strokeWidth: formBorderWidthValue,
                    borderOpacity:
                      formBorderWidthValue > 0 ? (activeStyle.borderOpacity ?? 1) : 0,
                    fillColor:
                      activeStyle.fillColor &&
                      activeStyle.fillColor !== 'transparent' &&
                      (activeStyle.fillOpacity ?? 0) > 0
                        ? activeStyle.fillColor
                        : 'transparent',
                    fillOpacity:
                      activeStyle.fillColor && activeStyle.fillColor !== 'transparent'
                        ? (activeStyle.fillOpacity ?? 0)
                        : 0,
                    lineStyle: formBorderStyleValue === 'dashed' ? 'dashed' : 'solid',
                    formBorderStyle: formBorderStyleValue,
                    ...(drawDraft.tool === 'form-textfield' || drawDraft.tool === 'form-dropdown'
                      ? { textAlign: createdFormTextAlign }
                      : {}),
                  }
                : {}),
            },
            createdAt: Date.now(),
          };
          onAddAnnotation(newAnnot);
          if (
            drawDraft.tool === 'textbox' ||
            drawDraft.tool === 'callout' ||
            drawDraft.tool === 'form-textfield' ||
            drawDraft.tool === 'form-dropdown' ||
            drawDraft.tool === 'form-listbox' ||
            drawDraft.tool === 'form-button' ||
            drawDraft.tool === 'form-signature'
          ) {
            onRevertToolStyleToActivePreset?.(drawDraft.tool);
          }
          onSelectAnnotations([id]);
          if (drawDraft.tool === 'textbox' || drawDraft.tool === 'callout') {
            setEditingAnnotId(id);
          }
        }
        setDrawDraft(null);
      }
    };

    const handleWindowPointerCancel = () => {
      if (dragActionRef.current) {
        const drag = dragActionRef.current;
        clearDragArmTimer(drag);
        if (drag.kind === 'move' && drag.movePhase === 'moving') {
          lastMovedAnnotsRef.current = {
            ids: new Set(Object.keys(drag.origById)),
            at: performance.now(),
          };
        }
        dragActionRef.current = null;
        setSnapGuides([]);
        clearMarginSnapInteraction();
      }
      if (drawDraft && drawDraft.kind === 'column-select') {
        setSnapGuides([]);
        clearMarginSnapInteraction();
        setDrawDraft(null);
        if (restoreColumnPreviewOnDrawEndRef.current) {
          restoreColumnPreviewOnDrawEndRef.current = false;
          onChangeColumnSelection?.((prev) => (prev ? { ...prev, compareOpen: true } : prev));
        }
      }
    };

    window.addEventListener('pointermove', handleWindowPointerMove);
    window.addEventListener('pointerup', handleWindowPointerUp);
    window.addEventListener('pointercancel', handleWindowPointerCancel);
    return () => {
      window.removeEventListener('pointermove', handleWindowPointerMove);
      window.removeEventListener('pointerup', handleWindowPointerUp);
      window.removeEventListener('pointercancel', handleWindowPointerCancel);
    };
  }, [
    activeStyle,
    baseSize.height,
    baseSize.width,
    targetsWithRaster,
    clientToPt,
    distanceScale,
    drawDraft,
    effectiveTargets,
    globalSnapEnabled,
    measureSettings,
    onAddAnnotation,
    onRevertToolStyleToActivePreset,
    onBatchUpdateAnnotations,
    onBeginAnnotationEdit,
    onCommitStampSize,
    onSelectAnnotations,
    onSnapshotCaptured,
    onUpdateAnnotation,
    pageAnnotations,
    pageNumber,
    scale,
    snapOffsetSettings,
    snapProximity,
    toolSnapSettings,
    toolFormFieldDefaults,
    getVisibleBoundsPt,
    docKey,
    docRevision,
    pdfDoc,
    ocrBlocks,
    onChangeColumnSelection,
    onColumnSelectionToast,
    textSelectIncludeTextAnnots,
    textSelectCopyFormat,
    resolvedPrintMarginsPt,
    snapToPrintMarginsEnabled,
    updateMarginSnapInteractionState,
    clearMarginSnapInteraction,
  ]);

  const [autoCopyNonce, setAutoCopyNonce] = useState<number>(0);
  const [textSelectHitZone, setTextSelectHitZone] = useState<'direct' | 'near' | 'none'>('none');
  const [nearTextHintVisible, setNearTextHintVisible] = useState<boolean>(false);
  const nearTextHintVisibleRef = useRef<boolean>(false);
  const [nearTextHintPos, setNearTextHintPos] = useState<{ x: number; y: number } | null>(null);
  const nearTextHintTimerRef = useRef<number | null>(null);
  const nearTextHintClientRef = useRef<{ x: number; y: number } | null>(null);
  const lastCanvasPointerRef = useRef<{ clientX: number; clientY: number } | null>(null);
  const prevAltPressedRef = useRef<boolean>(altPressed);

  const hideNearTextHint = useCallback(() => {
    if (nearTextHintTimerRef.current !== null) {
      window.clearTimeout(nearTextHintTimerRef.current);
      nearTextHintTimerRef.current = null;
    }
    nearTextHintClientRef.current = null;
    nearTextHintVisibleRef.current = false;
    setNearTextHintVisible((prev) => (prev ? false : prev));
  }, []);

  useEffect(() => {
    if (
      !showNearTextAltHint ||
      activeTool !== 'text-select' ||
      columnSelectMode !== 'none' ||
      altPressed ||
      drawDraft
    ) {
      hideNearTextHint();
    }
  }, [showNearTextAltHint, activeTool, columnSelectMode, altPressed, drawDraft, hideNearTextHint]);

  useEffect(() => {
    return () => {
      if (nearTextHintTimerRef.current !== null) {
        window.clearTimeout(nearTextHintTimerRef.current);
        nearTextHintTimerRef.current = null;
      }
    };
  }, []);

  const pageAnnotationsById = useMemo(
    () => new Map(pageAnnotations.map((a) => [a.id, a])),
    [pageAnnotations]
  );

  const pageAnnotationsIndexById = useMemo(
    () => new Map(pageAnnotations.map((a, idx) => [a.id, idx])),
    [pageAnnotations]
  );

  const getOverlappingAnnotationsAtPoint = useCallback(
    (clientX: number, clientY: number): PdfAnnotation[] => {
      if (
        typeof document === 'undefined' ||
        typeof document.elementsFromPoint !== 'function'
      ) {
        return [];
      }
      const container = containerRef.current;
      const elements = document.elementsFromPoint(clientX, clientY);
      const seenIds = new Set<string>();
      const hits: PdfAnnotation[] = [];
      for (const el of elements) {
        const hitEl = el.hasAttribute('data-annot-hit-id')
          ? el
          : typeof el.closest === 'function'
          ? el.closest('[data-annot-hit-id]')
          : null;
        if (!hitEl) continue;
        if (container && !container.contains(hitEl)) continue;
        const id = hitEl.getAttribute('data-annot-hit-id');
        if (!id || seenIds.has(id)) continue;
        seenIds.add(id);
        const annot = pageAnnotationsById.get(id);
        if (!annot) continue;
        if (!isFormMode && isFormFieldType(annot.type)) continue;
        if (shouldBypassAnnotationHit(annot)) continue;
        hits.push(annot);
      }
      // Sort strictly in true top-to-bottom document z-order (highest pageAnnotations index first)
      // so temporary selection lifting or editing layers never invert the reported stack order.
      hits.sort(
        (a, b) =>
          (pageAnnotationsIndexById.get(b.id) ?? -1) -
          (pageAnnotationsIndexById.get(a.id) ?? -1)
      );
      return hits;
    },
    [pageAnnotationsById, pageAnnotationsIndexById, isFormMode, shouldBypassAnnotationHit]
  );

  const [overlapBehindHint, setOverlapBehindHint] = useState<{
    label: string;
    x: number;
    y: number;
  } | null>(null);
  const overlapBehindHintVisibleRef = useRef<boolean>(false);
  const overlapBehindHintTimerRef = useRef<number | null>(null);
  const overlapBehindClientRef = useRef<{ x: number; y: number } | null>(null);

  const hideOverlapBehindHint = useCallback(() => {
    if (overlapBehindHintTimerRef.current !== null) {
      window.clearTimeout(overlapBehindHintTimerRef.current);
      overlapBehindHintTimerRef.current = null;
    }
    overlapBehindClientRef.current = null;
    if (overlapBehindHintVisibleRef.current) {
      overlapBehindHintVisibleRef.current = false;
      setOverlapBehindHint(null);
    }
  }, []);

  const evaluateOverlapBehindHintAt = useCallback(
    (clientX: number, clientY: number) => {
      const hits = getOverlappingAnnotationsAtPoint(clientX, clientY);
      if (hits.length < 2) {
        if (overlapBehindHintVisibleRef.current) {
          overlapBehindHintVisibleRef.current = false;
          setOverlapBehindHint(null);
        }
        return;
      }
      const topBounds = getAnnotFullBoundsNorm(hits[0]);
      const topArea =
        Math.max(0, topBounds.maxX - topBounds.minX) *
        Math.max(0, topBounds.maxY - topBounds.minY);
      const smallerUnder = hits.slice(1).filter((a) => {
        const b = getAnnotFullBoundsNorm(a);
        const area = Math.max(0, b.maxX - b.minX) * Math.max(0, b.maxY - b.minY);
        return area < topArea;
      });
      if (smallerUnder.length === 0) {
        if (overlapBehindHintVisibleRef.current) {
          overlapBehindHintVisibleRef.current = false;
          setOverlapBehindHint(null);
        }
        return;
      }
      const label =
        smallerUnder.length === 1
          ? `Right-click to select ${formatReadableAnnotationTypeName(smallerUnder[0])} behind`
          : 'Right-click to select behind';
      overlapBehindHintVisibleRef.current = true;
      setOverlapBehindHint({ label, x: clientX, y: clientY });
    },
    [getOverlappingAnnotationsAtPoint, getAnnotFullBoundsNorm]
  );

  const updateOverlapBehindHintForPointerMove = useCallback(
    (clientX: number, clientY: number) => {
      if (
        !hoveredAnnotId ||
        (activeTool !== 'annot-select' && activeTool !== 'hand') ||
        Boolean(editingAnnotId) ||
        Boolean(drawDraft) ||
        Boolean(dragActionRef.current) ||
        Boolean(pendingCursorPaste) ||
        inspectorPickActive ||
        isViewportHandPanningRef.current
      ) {
        hideOverlapBehindHint();
        return;
      }
      overlapBehindClientRef.current = { x: clientX, y: clientY };
      if (overlapBehindHintVisibleRef.current) {
        evaluateOverlapBehindHintAt(clientX, clientY);
        return;
      }
      if (overlapBehindHintTimerRef.current !== null) {
        window.clearTimeout(overlapBehindHintTimerRef.current);
      }
      overlapBehindHintTimerRef.current = window.setTimeout(() => {
        overlapBehindHintTimerRef.current = null;
        const pos = overlapBehindClientRef.current;
        if (!pos) return;
        evaluateOverlapBehindHintAt(pos.x, pos.y);
      }, 220);
    },
    [
      hoveredAnnotId,
      activeTool,
      editingAnnotId,
      drawDraft,
      pendingCursorPaste,
      inspectorPickActive,
      hideOverlapBehindHint,
      evaluateOverlapBehindHintAt,
    ]
  );

  useEffect(() => {
    if (
      !hoveredAnnotId ||
      (activeTool !== 'annot-select' && activeTool !== 'hand') ||
      Boolean(editingAnnotId) ||
      Boolean(drawDraft) ||
      Boolean(pendingCursorPaste) ||
      inspectorPickActive ||
      isViewportHandPanning
    ) {
      hideOverlapBehindHint();
      return;
    }
    const lastPos = lastCanvasPointerRef.current;
    if (lastPos) {
      updateOverlapBehindHintForPointerMove(lastPos.clientX, lastPos.clientY);
    }
  }, [
    hoveredAnnotId,
    activeTool,
    editingAnnotId,
    drawDraft,
    pendingCursorPaste,
    inspectorPickActive,
    isViewportHandPanning,
    hideOverlapBehindHint,
    updateOverlapBehindHintForPointerMove,
  ]);

  useEffect(() => {
    return () => {
      if (overlapBehindHintTimerRef.current !== null) {
        window.clearTimeout(overlapBehindHintTimerRef.current);
        overlapBehindHintTimerRef.current = null;
      }
    };
  }, []);

  const triggerAnnotationContextMenu = useCallback(
    (e: React.MouseEvent, annot: PdfAnnotation, bypassHit: boolean) => {
      if (bypassHit) return;
      e.preventDefault();
      e.stopPropagation();
      hideOverlapBehindHint();
      const hits = getOverlappingAnnotationsAtPoint(e.clientX, e.clientY);
      const stack = hits.some((h) => h.id === annot.id) ? hits : [...hits, annot];
      stack.sort(
        (a, b) =>
          (pageAnnotationsIndexById.get(b.id) ?? -1) -
          (pageAnnotationsIndexById.get(a.id) ?? -1)
      );
      const overlappingStack = stack.length > 0 ? stack : [annot];
      const isMod = e.ctrlKey || e.metaKey;
      if (!isMod) {
        const anyInStackSelected = overlappingStack.some((item) => selectedSet.has(item.id));
        if (!anyInStackSelected) {
          onSelectAnnotations([overlappingStack[0].id]);
        }
      }
      onAnnotationContextMenu(e, overlappingStack[0], overlappingStack);
    },
    [
      hideOverlapBehindHint,
      getOverlappingAnnotationsAtPoint,
      pageAnnotationsIndexById,
      selectedSet,
      onSelectAnnotations,
      onAnnotationContextMenu,
    ]
  );

  const hitTestSelectableTextAt = useCallback(
    (
      clientX: number,
      clientY: number,
      targetEl: HTMLElement | null
    ): 'direct' | 'near' | 'none' => {
      const directSpan = targetEl?.closest('.pdf-text-layer span[data-text-span]');
      if (directSpan && directSpan.textContent && directSpan.textContent.trim().length > 0) {
        return 'direct';
      }
      if (textSelectIncludeTextAnnots && targetEl?.closest('[contenteditable]')) {
        return 'direct';
      }

      let isNear = false;
      let checkedDomSpans = 0;

      // Primary check: inspect all rendered text spans (both native embedded & OCR spans,
      // regardless of PDFium vs PDF.js rendering) using screen-space bounding rects.
      if (textLayerRef.current) {
        const spans = textLayerRef.current.querySelectorAll('span[data-text-span]');
        for (let i = 0; i < spans.length; i++) {
          const span = spans[i];
          if (!span.textContent || !span.textContent.trim()) continue;
          const r = span.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          checkedDomSpans++;
          if (
            clientX >= r.left &&
            clientX <= r.right &&
            clientY >= r.top &&
            clientY <= r.bottom
          ) {
            return 'direct';
          }
          if (
            !isNear &&
            clientX >= r.left - 14 &&
            clientX <= r.right + 14 &&
            clientY >= r.top - 14 &&
            clientY <= r.bottom + 14
          ) {
            isNear = true;
          }
        }
      }

      const { xPt, yPt } = clientToPt(clientX, clientY);
      const nearBufferPt = 14 / Math.max(0.1, scale);

      if (textSelectIncludeTextAnnots) {
        for (let i = 0; i < pageAnnotations.length; i++) {
          const annot = pageAnnotations[i];
          if (!annot || (annot.type !== 'typewriter' && annot.type !== 'textbox')) continue;
          const rawText =
            annot.runs && annot.runs.length > 0
              ? annot.runs.map((r) => r.text).join('')
              : annot.text || '';
          if (!rawText.trim()) continue;
          const left = annot.x * baseSize.width;
          const top = annot.y * baseSize.height;
          const right = left + Math.max(4, annot.width * baseSize.width);
          const bottom = top + Math.max(4, annot.height * baseSize.height);
          if (xPt >= left && xPt <= right && yPt >= top && yPt <= bottom) {
            return 'direct';
          }
          if (
            !isNear &&
            xPt >= left - nearBufferPt &&
            xPt <= right + nearBufferPt &&
            yPt >= top - nearBufferPt &&
            yPt <= bottom + nearBufferPt
          ) {
            isNear = true;
          }
        }
      }

      // Fallback when DOM text spans haven't mounted yet: inspect universal textItems + OCR blocks
      if (checkedDomSpans === 0) {
        const hubData = getPageUniversalData(docKey, docRevision, pageNumber);
        const textItems = hubData?.textItems;
        if (textItems && textItems.length > 0) {
          for (let i = 0; i < textItems.length; i++) {
            const item = textItems[i];
            if (!item || !item.str || !item.str.trim()) continue;
            const fontHeight = Math.max(4, Number.isFinite(item.height) ? item.height : 10);
            const rawLeft = Number.isFinite(item.x) ? item.x : 0;
            const rawTop = (Number.isFinite(item.y) ? item.y : 0) - fontHeight * 0.85;
            const totalWidth =
              item.rawWidth > 0
                ? item.rawWidth
                : Math.max(2, item.str.length * fontHeight * 0.52);
            const rawRight = rawLeft + totalWidth;
            const bottom = rawTop + fontHeight * 1.05;
            if (xPt >= rawLeft && xPt <= rawRight && yPt >= rawTop && yPt <= bottom) {
              return 'direct';
            }
            if (
              !isNear &&
              xPt >= rawLeft - nearBufferPt &&
              xPt <= rawRight + nearBufferPt &&
              yPt >= rawTop - nearBufferPt &&
              yPt <= bottom + nearBufferPt
            ) {
              isNear = true;
            }
          }
        }

        for (let i = 0; i < ocrBlocks.length; i++) {
          const b = ocrBlocks[i];
          if (!b || b.pageNumber !== pageNumber || !b.text || !b.text.trim()) continue;
          const left = b.x * baseSize.width;
          const top = b.y * baseSize.height;
          const right = left + Math.max(2, b.width * baseSize.width);
          const bottom = top + Math.max(4, b.height * baseSize.height);
          if (xPt >= left && xPt <= right && yPt >= top && yPt <= bottom) {
            return 'direct';
          }
          if (
            !isNear &&
            xPt >= left - nearBufferPt &&
            xPt <= right + nearBufferPt &&
            yPt >= top - nearBufferPt &&
            yPt <= bottom + nearBufferPt
          ) {
            isNear = true;
          }
        }
      }

      return isNear ? 'near' : 'none';
    },
    [
      clientToPt,
      scale,
      docKey,
      docRevision,
      pageNumber,
      ocrBlocks,
      baseSize.width,
      baseSize.height,
      textSelectIncludeTextAnnots,
      pageAnnotations,
    ]
  );

  const updateNearTextHintForHover = useCallback(
    (
      zone: 'direct' | 'near' | 'none',
      clientX: number,
      clientY: number,
      targetEl: HTMLElement | null
    ) => {
      if (
        !showNearTextAltHint ||
        zone !== 'near' ||
        activeTool !== 'text-select' ||
        columnSelectMode !== 'none' ||
        altPressed ||
        drawDraft ||
        Boolean(targetEl?.closest('[data-column-selection-overlay]'))
      ) {
        hideNearTextHint();
        return;
      }

      nearTextHintClientRef.current = { x: clientX, y: clientY };
      if (nearTextHintVisibleRef.current) {
        setNearTextHintPos({ x: clientX, y: clientY });
      } else if (nearTextHintTimerRef.current === null) {
        nearTextHintTimerRef.current = window.setTimeout(() => {
          nearTextHintTimerRef.current = null;
          const pos = nearTextHintClientRef.current;
          if (!pos) return;
          nearTextHintVisibleRef.current = true;
          setNearTextHintPos(pos);
          setNearTextHintVisible(true);
        }, 150);
      }
    },
    [showNearTextAltHint, activeTool, columnSelectMode, altPressed, drawDraft, hideNearTextHint]
  );

  // Immediately re-evaluate hit zone & restore I-beam cursor when Alt is released over the page
  useEffect(() => {
    const wasAltPressed = prevAltPressedRef.current;
    prevAltPressedRef.current = altPressed;
    if (
      wasAltPressed &&
      !altPressed &&
      activeTool === 'text-select' &&
      columnSelectMode === 'none' &&
      !drawDraft &&
      lastCanvasPointerRef.current
    ) {
      const { clientX, clientY } = lastCanvasPointerRef.current;
      const el = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
      const zone = hitTestSelectableTextAt(clientX, clientY, el);
      setTextSelectHitZone(zone);
      updateNearTextHintForHover(zone, clientX, clientY, el);
    }
  }, [
    altPressed,
    activeTool,
    columnSelectMode,
    drawDraft,
    hitTestSelectableTextAt,
    updateNearTextHintForHover,
  ]);

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;

    hideNearTextHint();
    hideOverlapBehindHint();

    if (focusedFillFormFieldId) {
      onChangeFocusedFillFormFieldId?.(null);
    }
    if (openEditableDropdownId) {
      setOpenEditableDropdownId(null);
    }
    if (focusedFormFieldId) {
      setFocusedFormFieldId(null);
    }

    const { xPt, yPt } = clientToPt(e.clientX, e.clientY);

    if (inspectorPickActive) {
      e.stopPropagation();
      onDebugCanvasPick(pageNumber, xPt, yPt);
      return;
    }

    if (pendingCursorPaste) {
      if (isDocumentReadOnly) return;
      e.stopPropagation();
      const placement = computeCursorPastePlacement(xPt, yPt, e.ctrlKey);
      setCursorPt(null);
      if (placement && placement.kind === 'annotations') {
        onPlaceCursorPaste(pageNumber, placement.placeNormX, placement.placeNormY);
      } else {
        onPlaceCursorPaste(
          pageNumber,
          xPt / Math.max(1, baseSize.width),
          yPt / Math.max(1, baseSize.height)
        );
      }
      return;
    }

    if (activeTool === 'text-select') {
      const targetEl = e.target as HTMLElement | null;
      const hitZone: 'direct' | 'near' | 'none' =
        columnSelectMode === 'none' && !e.altKey
          ? hitTestSelectableTextAt(e.clientX, e.clientY, targetEl)
          : 'none';
      const overSelectableText = hitZone !== 'none';
      const effectiveColumnMode: 'none' | 'single' | 'multi' =
        columnSelectMode !== 'none'
          ? columnSelectMode
          : e.altKey || !overSelectableText
          ? 'single'
          : 'none';
      if (effectiveColumnMode !== 'none') {
        e.preventDefault();
        e.stopPropagation();
        setTextSelectHitZone('none');
        window.getSelection()?.removeAllRanges();
        if (selectedAnnotationIds.length > 0) {
          onSelectAnnotations([]);
        }
        setEditingAnnotId(null);
        const prevColSel = columnSelectionRef.current;
        if (prevColSel && prevColSel.compareOpen) {
          restoreColumnPreviewOnDrawEndRef.current = true;
          onChangeColumnSelection?.((prev) => (prev ? { ...prev, compareOpen: false } : prev));
        } else {
          restoreColumnPreviewOnDrawEndRef.current = false;
        }
        const areaCfg = resolveEffectiveSnapConfig({
          tool: 'area-select',
          settingsMap: toolSnapSettings,
          globalSnapEnabled,
          ctrlPressed: e.ctrlKey,
          shiftPressed: e.shiftKey,
        });
        const startSnap = solvePointSnap({
          rawXPt: xPt,
          rawYPt: yPt,
          pageWidthPt: baseSize.width,
          pageHeightPt: baseSize.height,
          scale,
          targets: effectiveTargets,
          useBaseline: areaCfg.snapBaseline,
          useBelowText: areaCfg.snapBelowText,
          useTopOfText: areaCfg.snapTopOfText,
          useLineSnap: areaCfg.lineSnap,
          useUnderscoreLines: areaCfg.snapUnderscoreLines,
          thicknessOffsetPt: 0,
          printMarginInsetPt: 0,
          proximity: snapProximity,
          emitPointGuide: true,
          visibleBoundsPt: getVisibleBoundsPt(),
        });
        setSnapGuides(startSnap.guides);
        const startX = Math.max(0, Math.min(baseSize.width, startSnap.xPt));
        const startY = Math.max(0, Math.min(baseSize.height, startSnap.yPt));
        setDrawDraft({
          kind: 'column-select',
          mode: effectiveColumnMode,
          startXPt: startX,
          startYPt: startY,
          curXPt: startX,
          curYPt: startY,
        });
        return;
      }

      // Single-click dismiss when clicking on/near text outside an active single-box Area Selection
      const curSel = columnSelectionRef.current;
      if (
        curSel &&
        curSel.pageNumber === pageNumber &&
        curSel.mode === 'single' &&
        curSel.columns.length === 1 &&
        columnSelectMode !== 'multi' &&
        !targetEl?.closest('[data-column-selection-overlay]')
      ) {
        const boxRect = curSel.columns[0].rectPt;
        const clickedOutsideBox =
          xPt < boxRect.left ||
          xPt > boxRect.right ||
          yPt < boxRect.top ||
          yPt > boxRect.bottom;
        if (clickedOutsideBox) {
          const downClientX = e.clientX;
          const downClientY = e.clientY;
          const onPointerUpDismiss = (upEv: PointerEvent) => {
            const dist = Math.hypot(upEv.clientX - downClientX, upEv.clientY - downClientY);
            if (dist < 4) {
              const latest = columnSelectionRef.current;
              if (
                latest &&
                latest.pageNumber === pageNumber &&
                latest.mode === 'single' &&
                latest.columns.length === 1
              ) {
                onChangeColumnSelection?.(null);
              }
            }
          };
          window.addEventListener('pointerup', onPointerUpDismiss, { once: true });
        }
      }

      setTextSelectHitZone(hitZone);
      return;
    }

    if (activeTool === 'highlight') {
      return;
    }

    if (activeTool === 'hand') {
      const targetEl = e.target as HTMLElement | null;
      const hitTextSpan = targetEl?.closest<HTMLElement>('.pdf-text-layer span[data-text-span]');
      if (
        hitTextSpan &&
        isHandTextHoverSettledRef.current &&
        !isViewportHandPanningRef.current &&
        !hoveredAnnotId
      ) {
        isTextSelectingInHandRef.current = true;
        setIsTextSelectingInHand(true);
        textLayerRef.current?.setAttribute('data-hand-text-ready', 'true');
        textLayerRef.current?.classList.add('hand-text-ready', 'selecting');
        onHandTextHoverChangeRef.current?.(pageNumber, true);
        onHandInteractionTarget?.('text');
        if (selectedAnnotationIds.length > 0) {
          onSelectAnnotations([]);
        }
        setEditingAnnotId(null);
        return;
      }
      clearPdfTextLayerSelection();
      if (hitTextSpan) {
        e.preventDefault();
      }
      cancelHandTextHover(true);
      if (selectedAnnotationIds.length > 0) {
        onSelectAnnotations([]);
      }
      setEditingAnnotId(null);
      return;
    }

    if (activeTool === 'annot-select') {
      e.stopPropagation();
      const isToggle = e.ctrlKey || e.metaKey;
      const isAdd = !isToggle && e.shiftKey;
      const mode: 'replace' | 'add' | 'toggle' = isToggle ? 'toggle' : isAdd ? 'add' : 'replace';
      const baseSelectedIds = mode === 'replace' ? [] : [...selectedAnnotationIds];
      if (mode === 'replace') {
        if (selectedAnnotationIds.length > 0) {
          onSelectAnnotations([]);
        }
        lastSelectionAnchorIdRef.current = null;
      }
      setEditingAnnotId(null);
      setDrawDraft({
        kind: 'marquee',
        mode,
        baseSelectedIds,
        startXPt: xPt,
        startYPt: yPt,
        curXPt: xPt,
        curYPt: yPt,
      });
      return;
    }

    if (activeTool === 'flat-edit') {
      // FlatPdfEditOverlay owns pointer interactions for flat PDF objects and marquee selection.
      return;
    }

    if (isDocumentReadOnly) {
      return;
    }

    if (
      isFormMode &&
      formModeOtherMarkupsMode === 'locked' &&
      !isFormFieldType(activeTool) &&
      activeTool !== 'snapshot' &&
      ((activeTool !== 'stamp' && activeTool !== 'signature') || Boolean(activeStamp))
    ) {
      onAutoUnlockOtherMarkupsForTool?.(activeTool);
    }

    if (activeTool === 'typewriter') {
      e.stopPropagation();
      const cfg = resolveEffectiveSnapConfig({
        tool: 'typewriter',
        settingsMap: toolSnapSettings,
        globalSnapEnabled,
        ctrlPressed: e.ctrlKey,
        shiftPressed: e.shiftKey,
      });
      const res = solveSmartTypewriterSnap({
        rawXPt: xPt,
        rawYPt: yPt,
        pageWidthPt: baseSize.width,
        pageHeightPt: baseSize.height,
        scale,
        fontSizePt: activeStyle.fontSize || 12,
        fontFamily: activeStyle.fontFamily,
        fontWeight: activeStyle.fontWeight,
        fontStyle: activeStyle.fontStyle,
        lineHeight: activeStyle.lineHeight ?? 1,
        spaceBefore: activeStyle.spaceBefore,
        spaceAfter: activeStyle.spaceAfter,
        charScaleX: activeStyle.charScaleX,
        letterSpacing: activeStyle.letterSpacing,
        wordSpacing: activeStyle.wordSpacing,
        baselinePaddingPct: activeStyle.baselinePaddingPct ?? DEFAULT_TYPEWRITER_BASELINE_PAD_PCT,
        customPlaceholderText: pendingTypewriterText || undefined,
        defaultTextAlign:
          activeStyle.textAlign === 'center' || activeStyle.textAlign === 'right'
            ? activeStyle.textAlign
            : 'left',
        strokeWidth: activeStyle.strokeWidth,
        borderPt: getTypewriterBorderPt(activeStyle),
        padSidePt: getTypewriterPaddingPt(activeStyle),
        targets: effectiveTargets,
        useBaseline: cfg.snapBaseline,
        useBelowText: cfg.snapBelowText,
        useTopOfText: cfg.snapTopOfText,
        useLineSnap: cfg.lineSnap,
        useHorizontalLines: cfg.snapHorizontalLines,
        useCellCenter: cfg.snapCellCenter,
        smartAlign: cfg.smartAlign,
        proximity: snapProximity,
        snapOffsetSettings,
        visibleBoundsPt: getVisibleBoundsPt(),
      });

      const id = `tw-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const textVal = pendingTypewriterText || '';
      const initialHPt = computeTypewriterInitialHeightPt(activeStyle, textVal);
      const initialWPt = res.boxWidthPt;
      const snapAlign: 'left' | 'center' | 'right' =
        res.textAlign === 'center' || res.textAlign === 'right' ? res.textAlign : 'left';
      onAddAnnotation({
        id,
        type: 'typewriter',
        pageNumber,
        x: res.boxLeftPt / Math.max(1, baseSize.width),
        y: res.boxTopPt / Math.max(1, baseSize.height),
        width: Math.min(1, initialWPt / Math.max(1, baseSize.width)),
        height: Math.min(1, initialHPt / Math.max(1, baseSize.height)),
        text: textVal,
        textAlign: snapAlign,
        snapAnchorAlign: snapAlign,
        style: {
          ...activeStyle,
          textAlign: snapAlign,
        },
        createdAt: Date.now(),
      });
      onConsumePendingTypewriterText();
      typewriterEditedInSessionRef.current = id;
      onSelectAnnotations([id]);
      setEditingAnnotId(id);
      return;
    }

    if ((activeTool === 'stamp' || activeTool === 'signature') && activeStamp) {
      e.stopPropagation();
      const cfg = resolveEffectiveSnapConfig({
        tool: activeTool,
        settingsMap: toolSnapSettings,
        globalSnapEnabled,
        ctrlPressed: e.ctrlKey,
        shiftPressed: e.shiftKey,
      });
      const baseW =
        activeStamp.defaultWidthPt ||
        (activeStamp.kind === 'symbol-stamp' ? 36 : 130);
      const baseH =
        activeStamp.defaultHeightPt ||
        (activeStamp.kind === 'symbol-stamp' ? 36 : 44);
      const effAutoShrink = Boolean(activeStamp.autoShrink);
      const effAutoExpand = Boolean(activeStamp.autoExpand);

      const isSymbolStamp = activeStamp.kind === 'symbol-stamp';
      const cellCenterOffsetX = isSymbolStamp ? (activeStamp.cellCenterOffsetX ?? 0.5) : 0.5;
      const cellCenterOffsetY = isSymbolStamp ? (activeStamp.cellCenterOffsetY ?? 0.5) : 0.5;

      const resolvedWritingLineOffsetY =
        activeStamp.writingLineOffsetY ??
        (activeStamp.kind === 'text-stamp'
          ? 0.68
          : activeStamp.kind === 'symbol-stamp'
          ? 1.0
          : 0.85);
      const isTextStamp = activeStamp.kind === 'text-stamp';

      const res = solveSmartStampSnap({
        rawXPt: xPt,
        rawYPt: yPt,
        pageWidthPt: baseSize.width,
        pageHeightPt: baseSize.height,
        scale,
        baseWidthPt: baseW,
        baseHeightPt: baseH,
        writingLineOffsetY: resolvedWritingLineOffsetY,
        centerOffsetX: activeStamp.centerOffsetX ?? 0.5,
        cellCenterOffsetX,
        cellCenterOffsetY,
        ...(isTextStamp
          ? {
              isTextStamp: true,
              textStampFontSizePt: activeStyle.fontSize || 12,
              snapWritingLine: activeStamp.snapWritingLine !== false,
              snapBorders:
                activeStamp.snapBorders ??
                Boolean(
                  activeStamp.borderColor !== 'transparent' &&
                    (activeStamp.borderOpacity ?? 1) > 0 &&
                    (activeStamp.borderWidth ?? 2) > 0
                ),
              borderSnapAlign: activeStamp.borderSnapAlign ?? 'outer-edge',
              borderWidthPt:
                activeStamp.borderColor === 'transparent' || (activeStamp.borderOpacity ?? 1) <= 0
                  ? 0
                  : activeStamp.borderWidth ?? 2,
            }
          : {}),
        autoShrink: effAutoShrink,
        autoExpand: effAutoExpand,
        targets: effectiveTargets,
        useBaseline: cfg.snapBaseline,
        useBelowText: cfg.snapBelowText,
        useTopOfText: cfg.snapTopOfText,
        useLineSnap: cfg.lineSnap,
        useHorizontalLines: cfg.snapHorizontalLines,
        useCellCenter: cfg.snapCellCenter,
        smartAlign: cfg.smartAlign,
        proximity: snapProximity,
        snapOffsetSettings,
        visibleBoundsPt: getVisibleBoundsPt(),
      });

      const id = `stamp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const isSig = activeStamp.kind === 'signature-image';
      onAddAnnotation({
        id,
        type: isSig ? 'signature' : 'image-stamp',
        pageNumber,
        x: res.boxLeftPt / Math.max(1, baseSize.width),
        y: res.boxTopPt / Math.max(1, baseSize.height),
        width: res.boxWidthPt / Math.max(1, baseSize.width),
        height: res.boxHeightPt / Math.max(1, baseSize.height),
        imageDataUrl: activeStamp.imageDataUrl,
        stampId: activeStamp.id,
        stampSymbolId: activeStamp.symbolId,
        text: activeStamp.text || activeStamp.label,
        writingLineOffsetY: resolvedWritingLineOffsetY,
        centerOffsetX: activeStamp.centerOffsetX,
        snapAnchorAlign: res.align,
        resizeAnchorX: res.resizeAnchorX,
        resizeAnchorY: res.resizeAnchorY,
        style: {
          ...activeStyle,
          strokeColor: activeStamp.borderColor || activeStamp.color || activeStyle.strokeColor,
          fillColor: activeStamp.fillColor || 'transparent',
          textColor: activeStamp.textColor || activeStamp.color || activeStyle.textColor,
          borderOpacity: activeStamp.borderOpacity ?? activeStyle.borderOpacity,
          fillOpacity: activeStamp.fillOpacity ?? activeStyle.fillOpacity,
          textOpacity: activeStamp.textOpacity ?? activeStyle.textOpacity,
          strokeWidth: activeStamp.borderWidth ?? activeStyle.strokeWidth,
        },
        createdAt: Date.now(),
      });
      onSelectAnnotations([id]);
      return;
    }

    if (LINE_CREATION_TOOLS.has(activeTool)) {
      e.stopPropagation();
      const cfg = resolveEffectiveSnapConfig({
        tool: activeTool,
        settingsMap: toolSnapSettings,
        globalSnapEnabled,
        ctrlPressed: e.ctrlKey,
        shiftPressed: e.shiftKey,
      });
      const thickOff = getToolBorderOffsetPt(activeTool, activeStyle.strokeWidth ?? 1, scale);
      const startSnap = solvePointSnap({
        rawXPt: xPt,
        rawYPt: yPt,
        pageWidthPt: baseSize.width,
        pageHeightPt: baseSize.height,
        scale,
        targets: effectiveTargets,
        useBaseline: cfg.snapBaseline,
        useBelowText: cfg.snapBelowText,
        useTopOfText: cfg.snapTopOfText,
        useLineSnap: cfg.lineSnap,
        useUnderscoreLines: cfg.snapUnderscoreLines,
        thicknessOffsetPt: thickOff,
        printMarginInsetPt: getPrintMarginHalfStrokePt(activeTool, activeStyle, 1.5),
        proximity: snapProximity,
        emitPointGuide: true,
        visibleBoundsPt: getVisibleBoundsPt(),
      });
      setSnapGuides(startSnap.guides);
      updateMarginSnapInteractionState(
        startSnap.guides,
        {
          xMinPt: startSnap.xPt,
          yMinPt: startSnap.yPt,
          xMaxPt: startSnap.xPt,
          yMaxPt: startSnap.yPt,
        },
        e.ctrlKey
      );
      setDrawDraft({
        kind: 'line',
        tool: activeTool,
        x1Pt: startSnap.xPt,
        y1Pt: startSnap.yPt,
        x2Pt: startSnap.xPt,
        y2Pt: startSnap.yPt,
      });
      return;
    }

    if (BOX_CREATION_TOOLS.has(activeTool)) {
      e.stopPropagation();
      const cfg = resolveEffectiveSnapConfig({
        tool: activeTool,
        settingsMap: toolSnapSettings,
        globalSnapEnabled,
        ctrlPressed: e.ctrlKey,
        shiftPressed: e.shiftKey,
      });
      const thickOff = getToolBorderOffsetPt(activeTool, activeStyle.strokeWidth ?? 1, scale);
      const tbInsetPt =
        activeTool === 'textbox' || isFormFieldType(activeTool)
          ? getBorderBoxCenterInsetPt(activeTool, activeStyle, scale)
          : 0;
      const startPrintMarginInsetPt =
        activeTool === 'textbox' || isFormFieldType(activeTool)
          ? Math.max(getPrintMarginHalfStrokePt(activeTool, activeStyle), tbInsetPt)
          : getPrintMarginHalfStrokePt(activeTool, activeStyle, 1.5);
      const startSnap = solvePointSnap({
        rawXPt: xPt,
        rawYPt: yPt,
        pageWidthPt: baseSize.width,
        pageHeightPt: baseSize.height,
        scale,
        targets: effectiveTargets,
        useBaseline: cfg.snapBaseline,
        useBelowText: cfg.snapBelowText,
        useTopOfText: cfg.snapTopOfText,
        useLineSnap: cfg.lineSnap,
        useUnderscoreLines: cfg.snapUnderscoreLines,
        thicknessOffsetPt: thickOff,
        printMarginInsetPt: startPrintMarginInsetPt,
        proximity: snapProximity,
        emitPointGuide: activeTool !== 'snapshot',
        visibleBoundsPt: getVisibleBoundsPt(),
      });
      setSnapGuides(startSnap.guides);
      updateMarginSnapInteractionState(
        startSnap.guides,
        {
          xMinPt: startSnap.xPt,
          yMinPt: startSnap.yPt,
          xMaxPt: startSnap.xPt,
          yMaxPt: startSnap.yPt,
        },
        e.ctrlKey
      );
      setDrawDraft({
        kind: 'box',
        tool: activeTool,
        startXPt: startSnap.xPt,
        startYPt: startSnap.yPt,
        curXPt: startSnap.xPt,
        curYPt: startSnap.yPt,
        xPt: Math.max(0, startSnap.xPt - tbInsetPt),
        yPt: Math.max(0, startSnap.yPt - tbInsetPt),
        wPt: tbInsetPt * 2,
        hPt: tbInsetPt * 2,
        rawXPt: xPt,
        rawYPt: yPt,
      });
    }
  };

  const startMoveAnnotation = (e: React.PointerEvent, annot: PdfAnnotation) => {
    hideOverlapBehindHint();
    if (e.button !== 0 || inspectorPickActive || pendingCursorPaste) return;
    if (!isFormMode && isFormFieldType(annot.type)) return;
    if (shouldBypassAnnotationHit(annot)) return;
    if (editingAnnotId === annot.id) return;
    e.stopPropagation();
    if (activeTool === 'hand') {
      clearPdfTextLayerSelection();
      onHandInteractionTarget?.('annotation');
    }

    const wasAlreadySelected = selectedSet.has(annot.id);
    const isMod = (e.ctrlKey || e.metaKey) && !e.altKey;
    const isShiftAdd = e.shiftKey && !e.altKey;
    let nextSelected: string[];
    let collapseToTargetOnUp = false;

    if (isMod) {
      // Ctrl/Cmd+click: toggle item in/out of selection; do NOT start drag if toggled off
      lastSelectionAnchorIdRef.current = annot.id;
      if (wasAlreadySelected) {
        nextSelected = selectedAnnotationIds.filter((id) => id !== annot.id);
        onSelectAnnotations(nextSelected);
        return;
      }
      nextSelected = [...selectedAnnotationIds, annot.id];
      onSelectAnnotations(nextSelected);
    } else if (isShiftAdd) {
      // Shift+click: add item to selection without discarding existing selection
      lastSelectionAnchorIdRef.current = annot.id;
      nextSelected = wasAlreadySelected
        ? selectedAnnotationIds
        : [...selectedAnnotationIds, annot.id];
      onSelectAnnotations(nextSelected);
    } else if (wasAlreadySelected) {
      // Plain click on an already-selected annotation: keep group intact for dragging; collapse on pointer-up if not moved
      nextSelected = selectedAnnotationIds;
      collapseToTargetOnUp = selectedAnnotationIds.length > 1;
      if (selectedAnnotationIds.length <= 1) {
        lastSelectionAnchorIdRef.current = annot.id;
      }
    } else {
      // Plain click on unselected annotation: select single item and set anchor
      nextSelected = [annot.id];
      lastSelectionAnchorIdRef.current = annot.id;
      onSelectAnnotations(nextSelected);
    }

    if (isDocumentReadOnly) {
      return;
    }

    const { xPt, yPt } = clientToPt(e.clientX, e.clientY);
    const origById: Record<string, PdfAnnotation> = {};
    const activeIds = new Set(nextSelected.length > 0 ? nextSelected : [annot.id]);
    pageAnnotations.forEach((a) => {
      if (activeIds.has(a.id)) {
        origById[a.id] = { ...a, style: { ...a.style } };
      }
    });

    clearDragArmTimer();
    const { thresholdPx, armDelayMs } = resolveMoveDragThresholds(annot.id, wasAlreadySelected);
    const nextDrag: NonNullable<typeof dragActionRef.current> = {
      kind: 'move',
      targetId: annot.id,
      startXPt: xPt,
      startYPt: yPt,
      origById,
      hasRecordedHistory: false,
      collapseToTargetOnUp,
      movePhase: 'pending',
      downClientX: e.clientX,
      downClientY: e.clientY,
      thresholdPx,
      armTimerId: null,
    };
    nextDrag.armTimerId = window.setTimeout(() => {
      if (dragActionRef.current === nextDrag && nextDrag.movePhase === 'pending') {
        nextDrag.movePhase = 'armed';
        nextDrag.armTimerId = null;
      }
    }, armDelayMs);
    dragActionRef.current = nextDrag;
  };

  const startResizeHandle = (e: React.PointerEvent, annot: PdfAnnotation, handle: HandleDir) => {
    if (isDocumentReadOnly) return;
    if (e.button !== 0 || inspectorPickActive || shouldBypassAnnotationHit(annot)) return;
    if (!isFormMode && isFormFieldType(annot.type)) return;
    e.stopPropagation();
    clearDragArmTimer();
    const { xPt, yPt } = clientToPt(e.clientX, e.clientY);
    dragActionRef.current = {
      kind: 'resize',
      targetId: annot.id,
      handle,
      startXPt: xPt,
      startYPt: yPt,
      origById: { [annot.id]: { ...annot, style: { ...annot.style } } },
      hasRecordedHistory: false,
    };
  };

  const getPageColumnAtoms = useCallback((): ColumnTextAtom[] => {
    const hubData = getPageUniversalData(docKey, docRevision, pageNumber);
    const pageOcr = ocrBlocks.filter((b) => b.pageNumber === pageNumber);
    const includeTextAnnots = textSelectIncludeTextAnnots
      ? pageAnnotations.filter((a) => a.type === 'typewriter' || a.type === 'textbox')
      : undefined;
    return collectColumnTextAtoms(
      hubData?.textItems,
      pageOcr,
      baseSize.width,
      baseSize.height,
      includeTextAnnots
    );
  }, [
    docKey,
    docRevision,
    pageNumber,
    ocrBlocks,
    textSelectIncludeTextAnnots,
    pageAnnotations,
    baseSize.width,
    baseSize.height,
  ]);

  const handleMergeLastSplit = useCallback(() => {
    if (!columnSelection || columnSelection.pageNumber !== pageNumber) return;
    const splitGroup = columnSelection.lastSplitGroup;
    if (!splitGroup) return;

    void (async () => {
      let hubData = getPageUniversalData(docKey, docRevision, pageNumber);
      if (!hubData || hubData.isTitleBlockOnly) {
        hubData =
          (await fetchPageUniversalDataViaDesktop(docKey, docRevision, pageNumber)) ?? undefined;
      }
      if (!hubData) {
        try {
          const doc =
            (pdfDoc && !isPdfDocDestroyed(pdfDoc) ? pdfDoc : null) ??
            (await ensurePdfJsDoc(docKey, 'column-merge-text-fallback'));
          if (doc && !isPdfDocDestroyed(doc) && pageNumber >= 1 && pageNumber <= (doc.numPages || 0)) {
            const page = await doc.getPage(pageNumber);
            hubData = await buildPageUniversalData(page, pageNumber, docKey, docRevision);
          }
        } catch {
          hubData = undefined;
        }
      }
      const pageOcr = ocrBlocks.filter((b) => b.pageNumber === pageNumber);
      const includeTextAnnots = textSelectIncludeTextAnnots
        ? pageAnnotations.filter(
            (a) => a.type === 'typewriter' || a.type === 'textbox'
          )
        : undefined;
      const atoms = collectColumnTextAtoms(
        hubData?.textItems,
        pageOcr,
        baseSize.width,
        baseSize.height,
        includeTextAnnots
      );
      const mergedBox = extractColumnBoxFromRect(atoms, splitGroup.sourceRectPt, {
        verticalLines: pageColumnVerticalLines,
      });
      const splitIdSet = new Set(splitGroup.boxIds);

      onChangeColumnSelection?.((prev) => {
        if (!prev || prev.pageNumber !== pageNumber) return prev;
        const firstIdx = prev.columns.findIndex((c) => splitIdSet.has(c.id));
        if (firstIdx < 0) return { ...prev, lastSplitGroup: null };
        const nextCols = prev.columns.filter((c) => !splitIdSet.has(c.id));
        nextCols.splice(firstIdx, 0, mergedBox);
        return {
          ...prev,
          columns: nextCols,
          lastSplitGroup: null,
        };
      });
      onColumnSelectionToast?.('Merged last auto-split into 1 column.');
    })();
  }, [
    columnSelection,
    pageNumber,
    docKey,
    docRevision,
    pdfDoc,
    ocrBlocks,
    pageAnnotations,
    textSelectIncludeTextAnnots,
    baseSize.width,
    baseSize.height,
    pageColumnVerticalLines,
    onChangeColumnSelection,
    onColumnSelectionToast,
  ]);

  const hydrateSelectionRichStyles = useCallback(async (): Promise<ColumnSelectionState | null> => {
    const currentSel = columnSelectionRef.current;
    if (!currentSel || currentSel.pageNumber !== pageNumber || currentSel.columns.length === 0) {
      return null;
    }

    let pageData = getPageUniversalData(docKey, docRevision, pageNumber);
    if (!pageData || pageData.isTitleBlockOnly) {
      pageData =
        (await fetchPageUniversalDataViaDesktop(docKey, docRevision, pageNumber)) ?? undefined;
    }
    let hydratedTextItems = pageData?.textItems;
    if (!pageData?.colorsHydrated) {
      try {
        const doc =
          (pdfDoc && !isPdfDocDestroyed(pdfDoc) ? pdfDoc : null) ??
          (await ensurePdfJsDoc(docKey, 'rich-column-copy'));
        if (doc && !isPdfDocDestroyed(doc) && pageNumber >= 1 && pageNumber <= (doc.numPages || 0)) {
          const page = await doc.getPage(pageNumber);
          hydratedTextItems = await ensurePageTextColors(page, docKey, docRevision, pageNumber);
        }
      } catch {
        // Fall back to existing hub textItems
      }
    }

    const latestSel = columnSelectionRef.current;
    if (!latestSel || latestSel.pageNumber !== pageNumber || latestSel.columns.length === 0) {
      return null;
    }

    const pageOcr = ocrBlocks.filter((b) => b.pageNumber === pageNumber);
    const includeTextAnnots = textSelectIncludeTextAnnots
      ? pageAnnotations.filter(
          (a) => a.type === 'typewriter' || a.type === 'textbox'
        )
      : undefined;
    const atoms = collectColumnTextAtoms(
      hydratedTextItems,
      pageOcr,
      baseSize.width,
      baseSize.height,
      includeTextAnnots
    );

    let changed = false;
    const hydratedColumns = latestSel.columns.map((col) => {
      const reextracted = extractColumnBoxFromRect(atoms, col.rectPt, {
        boxId: col.id,
        splitGroupId: col.splitGroupId,
        verticalLines: pageColumnVerticalLines,
      });
      if (reextracted.rows.length === col.rows.length) {
        return {
          ...col,
          rows: col.rows.map((oldRow, rIdx) => {
            const fresh = reextracted.rows[rIdx] as ColumnExtractedRowWithAtoms;
            const oldWithAtoms = oldRow as ColumnExtractedRowWithAtoms;
            const nextFam = fresh.fontFamily || oldRow.fontFamily;
            const nextSize = fresh.fontSizePt ?? oldRow.fontSizePt;
            const nextBold = Boolean(fresh.isBold || oldRow.isBold);
            const nextItalic = Boolean(fresh.isItalic || oldRow.isItalic);
            const nextColor = fresh.color || oldRow.color;
            if (
              nextFam !== oldRow.fontFamily ||
              nextSize !== oldRow.fontSizePt ||
              nextBold !== Boolean(oldRow.isBold) ||
              nextItalic !== Boolean(oldRow.isItalic) ||
              nextColor !== oldRow.color
            ) {
              changed = true;
            }
            const nextRow: ColumnExtractedRowWithAtoms = {
              ...oldRow,
              ...(nextFam ? { fontFamily: nextFam } : {}),
              ...(nextSize !== undefined ? { fontSizePt: nextSize } : {}),
              ...(nextBold ? { isBold: true } : {}),
              ...(nextItalic ? { isItalic: true } : {}),
              ...(nextColor ? { color: nextColor } : {}),
              ...(fresh.capturedAtoms ?? oldWithAtoms.capturedAtoms
                ? { capturedAtoms: fresh.capturedAtoms ?? oldWithAtoms.capturedAtoms }
                : {}),
              ...((fresh.leftPt ?? oldWithAtoms.leftPt) !== undefined
                ? { leftPt: fresh.leftPt ?? oldWithAtoms.leftPt }
                : {}),
              ...((fresh.rightPt ?? oldWithAtoms.rightPt) !== undefined
                ? { rightPt: fresh.rightPt ?? oldWithAtoms.rightPt }
                : {}),
              ...(typeof (fresh.isSpilloverRow ?? oldWithAtoms.isSpilloverRow) === 'boolean'
                ? { isSpilloverRow: fresh.isSpilloverRow ?? oldWithAtoms.isSpilloverRow }
                : {}),
              ...(fresh.spilloverReason ?? oldWithAtoms.spilloverReason
                ? { spilloverReason: fresh.spilloverReason ?? oldWithAtoms.spilloverReason }
                : {}),
            };
            return nextRow;
          }),
        };
      }
      if (reextracted.rows.length === 0 && col.rows.length > 0) {
        return col;
      }
      changed = true;
      return reextracted;
    });

    const hydratedSelection: ColumnSelectionState = {
      ...latestSel,
      columns: hydratedColumns,
    };
    if (changed) {
      onChangeColumnSelection?.(hydratedSelection);
    }
    return hydratedSelection;
  }, [
    pageNumber,
    docKey,
    docRevision,
    pdfDoc,
    ocrBlocks,
    pageAnnotations,
    textSelectIncludeTextAnnots,
    baseSize.width,
    baseSize.height,
    pageColumnVerticalLines,
    onChangeColumnSelection,
  ]);

  // Keep Preview sidecar rows hydrated with full rich-text attributes when Rich Text format is active
  useEffect(() => {
    if (textSelectCopyFormat !== 'rich') return;
    if (!columnSelection || columnSelection.pageNumber !== pageNumber) return;
    void hydrateSelectionRichStyles();
  }, [textSelectCopyFormat, columnSelection?.pageNumber, pageNumber, hydrateSelectionRichStyles]);

  const handleCopyRichColumnSelection = useCallback(
    async (options?: {
      silentToast?: boolean;
      copyOptions?: ColumnCopyOptions;
      previewLeftByColId?: Record<string, number>;
    }): Promise<boolean> => {
      const hydratedSelection = await hydrateSelectionRichStyles();
      if (!hydratedSelection || hydratedSelection.columns.length === 0) {
        return false;
      }

      const richGrid = buildAlignedColumnGrid(hydratedSelection, {
        ...options?.copyOptions,
        previewLeftByColId: options?.previewLeftByColId,
      });
      const res = await copyColumnSelectionToClipboard(richGrid, 'rich');
      if (!res.ok) {
        if (!options?.silentToast) {
          onColumnSelectionToast?.('Unable to copy to clipboard.');
        }
        return false;
      }
      if (!options?.silentToast) {
        onColumnSelectionToast?.(
          `Copied Rich Table (${res.rowCount} ${res.rowCount === 1 ? 'row' : 'rows'}${
            res.colCount > 1 ? ` × ${res.colCount} cols` : ''
          })`
        );
      }
      return true;
    },
    [hydrateSelectionRichStyles, onColumnSelectionToast]
  );

  const [isRunningColumnOcr, setIsRunningColumnOcr] = useState(false);
  const isRunningColumnOcrRef = useRef(false);

  const handleRunColumnOcr = useCallback(async () => {
    if (isRunningColumnOcrRef.current) return;
    const startSel = columnSelectionRef.current;
    if (!startSel || startSel.pageNumber !== pageNumber || startSel.columns.length === 0) {
      return;
    }

    const canUsePdfium = Boolean(
      docKey &&
        baseSize.width > 0 &&
        baseSize.height > 0 &&
        pageRenderCache.isPdfiumAvailable() &&
        getDesktopBridge()?.renderPageRgba &&
        (isDesktopPdfiumActiveForDoc(docKey) ||
          pageRenderCache.isPdfiumDocRegistered(docKey, docRevision))
    );

    let fallbackPagePromise: Promise<PDFPageProxy | null> | null = null;
    const resolveFallbackPage = (): Promise<PDFPageProxy | null> => {
      if (!fallbackPagePromise) {
        fallbackPagePromise = (async () => {
          const doc =
            (pdfDoc && !isPdfDocDestroyed(pdfDoc) ? pdfDoc : null) ??
            (await ensurePdfJsDoc(docKey, 'column-ocr'));
          if (
            !doc ||
            isPdfDocDestroyed(doc) ||
            pageNumber < 1 ||
            pageNumber > (doc.numPages || 0)
          ) {
            return null;
          }
          return await doc.getPage(pageNumber);
        })();
      }
      return fallbackPagePromise;
    };

    let eagerFallbackPage: PDFPageProxy | null = null;
    if (!canUsePdfium) {
      eagerFallbackPage = await resolveFallbackPage();
      if (!eagerFallbackPage) {
        onColumnSelectionToast?.('Page is not ready for OCR.');
        return;
      }
    }

    isRunningColumnOcrRef.current = true;
    setIsRunningColumnOcr(true);
    try {
      const engine = getOcrGeometryEngine();
      const targetColumns = startSel.columns;
      const oldRowIds = new Set<string>();
      for (const col of targetColumns) {
        for (const r of col.rows) {
          oldRowIds.add(r.id);
        }
      }

      const ocrColumns = [];
      for (let i = 0; i < targetColumns.length; i++) {
        const col = targetColumns[i];
        const regionBlocks = await engine.recognizePdfRegion({
          page: eagerFallbackPage,
          pageNumber,
          rectPt: col.rectPt,
          ...(canUsePdfium
            ? {
                pdfiumSource: {
                  docKey,
                  revision: docRevision,
                  pageWidthPt: baseSize.width,
                  pageHeightPt: baseSize.height,
                },
              }
            : {}),
          resolveFallbackPage,
        });
        const ocrAtoms = collectColumnTextAtoms(
          null,
          regionBlocks,
          baseSize.width,
          baseSize.height
        );
        const extracted = extractColumnBoxFromRect(ocrAtoms, col.rectPt, {
          boxId: col.id,
          splitGroupId: col.splitGroupId,
          verticalLines: pageColumnVerticalLines,
        });
        ocrColumns.push(extracted);
      }

      const latestSel = columnSelectionRef.current;
      if (!latestSel || latestSel.pageNumber !== pageNumber) return;

      const cleanedManualEdits: Record<string, string> = {};
      for (const [k, v] of Object.entries(latestSel.manualEdits)) {
        const belongsToReplacedCol = targetColumns.some(
          (c) => k.startsWith(`${c.id}::`) || oldRowIds.has(k)
        );
        if (!belongsToReplacedCol) {
          cleanedManualEdits[k] = v;
        }
      }

      const nextSelection: ColumnSelectionState = {
        ...latestSel,
        columns: ocrColumns,
        compareOpen: true,
        manualEdits: cleanedManualEdits,
        dismissedBlankKeys: {},
      };
      onChangeColumnSelection?.(nextSelection);

      const ocrGrid = buildAlignedColumnGrid(nextSelection);
      if (ocrGrid.rowCount === 0) {
        onColumnSelectionToast?.('OCR found no text in the selected region.');
        return;
      }

      if (nextSelection.mode === 'single') {
        const copyRes = await copyColumnSelectionToClipboard(ocrGrid, 'plain');
        if (copyRes.ok) {
          onColumnSelectionToast?.(
            `OCR extracted & copied ${copyRes.rowCount} ${copyRes.rowCount === 1 ? 'row' : 'rows'}`
          );
        } else {
          onColumnSelectionToast?.(
            `OCR extracted ${ocrGrid.rowCount} ${ocrGrid.rowCount === 1 ? 'row' : 'rows'}`
          );
        }
      } else {
        onColumnSelectionToast?.(
          `OCR extracted ${ocrGrid.rowCount} ${ocrGrid.rowCount === 1 ? 'row' : 'rows'} across ${ocrColumns.length} ${ocrColumns.length === 1 ? 'column' : 'columns'}`
        );
      }
    } catch (err) {
      console.error('[ColumnOCR] Cropped OCR failed:', err);
      onColumnSelectionToast?.('OCR failed for the selected column.');
    } finally {
      isRunningColumnOcrRef.current = false;
      setIsRunningColumnOcr(false);
    }
  }, [
    docKey,
    docRevision,
    pageNumber,
    pdfDoc,
    baseSize.width,
    baseSize.height,
    pageColumnVerticalLines,
    onChangeColumnSelection,
    onColumnSelectionToast,
  ]);

  const hlSelectionBg = useMemo(() => {
    const raw = activeStyle.fillColor?.trim();
    if (!raw || raw === 'transparent' || raw.toUpperCase() === '#FFF300') {
      return 'rgba(255, 243, 0, 0.55)';
    }
    const hexMatch = /^#([0-9a-fA-F]{6})$/.exec(raw);
    if (hexMatch) {
      const hex = hexMatch[1];
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      return `rgba(${r}, ${g}, ${b}, 0.55)`;
    }
    return raw;
  }, [activeStyle.fillColor]);

  // Primary-only, motion-gated Blueprint text layer (0ms wake for text-select/highlight/search, 700ms idle wake otherwise)
  const [blueprintViewportMoving, setBlueprintViewportMoving] = useState<boolean>(false);
  const blueprintViewportMovingRef = useRef<boolean>(false);
  const [blueprintTextIdleReady, setBlueprintTextIdleReady] = useState<boolean>(false);

  useEffect(() => {
    if (!isBlueprintMode || !isPrimaryPage) {
      blueprintViewportMovingRef.current = false;
      setBlueprintViewportMoving(false);
      return;
    }
    const vpEl = containerRef.current?.closest(
      '[data-pdf-viewport="true"]'
    ) as HTMLElement | null;
    if (!vpEl) return;

    let settleTimer: number | null = null;
    const onScroll = () => {
      if (hasActiveLayerSelectionRef.current || hasNonCollapsedSelectionInLayer()) {
        return;
      }
      if (!blueprintViewportMovingRef.current) {
        blueprintViewportMovingRef.current = true;
        setBlueprintViewportMoving(true);
      }
      if (settleTimer !== null) {
        window.clearTimeout(settleTimer);
      }
      settleTimer = window.setTimeout(() => {
        settleTimer = null;
        blueprintViewportMovingRef.current = false;
        setBlueprintViewportMoving(false);
      }, 120);
    };

    vpEl.addEventListener('scroll', onScroll, { passive: true });
    vpEl.addEventListener('hez-viewport-pan', onScroll);
    return () => {
      vpEl.removeEventListener('scroll', onScroll);
      vpEl.removeEventListener('hez-viewport-pan', onScroll);
      if (settleTimer !== null) {
        window.clearTimeout(settleTimer);
      }
    };
  }, [isBlueprintMode, isPrimaryPage, hasNonCollapsedSelectionInLayer]);

  const isBlueprintTextFastWake =
    activeTool === 'text-select' ||
    activeTool === 'highlight' ||
    pageSearchMatches.length > 0;
  const canMountBlueprintTextNow =
    isBlueprintMode &&
    isPrimaryPage &&
    isZoomSettled &&
    !blueprintViewportMoving &&
    canvasPaintedNonce > 0;

  useEffect(() => {
    if (!canMountBlueprintTextNow || isBlueprintTextFastWake || scale < 0.75) {
      setBlueprintTextIdleReady(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setBlueprintTextIdleReady(true);
    }, 700);
    return () => window.clearTimeout(timer);
  }, [canMountBlueprintTextNow, isBlueprintTextFastWake, scale]);

  const liveHasLayerSelection =
    hasActiveLayerSelection || hasHandTextSelection || hasNonCollapsedSelectionInLayer();

  const shouldMountTextLayer = !isBlueprintMode
    ? true
    : liveHasLayerSelection ||
      (canMountBlueprintTextNow &&
        (isBlueprintTextFastWake || (scale >= 0.75 && blueprintTextIdleReady)));

  const hasMountedTextSpans = useMemo(
    () =>
      shouldMountTextLayer &&
      (visibleNativeSpans.some((sp) => !sp.isSeparator && !sp.isLineBreak) ||
        ocrTextSpans.some((sp) => !sp.isSeparator && !sp.isLineBreak)),
    [shouldMountTextLayer, visibleNativeSpans, ocrTextSpans]
  );

  // Cancel pending Hand text-hover dwell timer immediately when a viewport pan drag begins
  useEffect(() => {
    const vpEl = containerRef.current?.closest(
      '[data-pdf-viewport="true"]'
    ) as HTMLElement | null;
    if (!vpEl) return;

    const onPanStart = () => {
      isViewportHandPanningRef.current = true;
      setIsViewportHandPanning(true);
      isTextSelectingInHandRef.current = false;
      setIsTextSelectingInHand(false);
      clearPdfTextLayerSelection();
      cancelHandTextHover(true);
    };
    const onPanEnd = () => {
      isViewportHandPanningRef.current = false;
      setIsViewportHandPanning(false);
    };

    if (vpEl.hasAttribute('data-hand-panning')) {
      onPanStart();
    }

    vpEl.addEventListener('hez-hand-pan-start', onPanStart);
    vpEl.addEventListener('hez-hand-pan-end', onPanEnd);
    return () => {
      vpEl.removeEventListener('hez-hand-pan-start', onPanStart);
      vpEl.removeEventListener('hez-hand-pan-end', onPanEnd);
    };
  }, [cancelHandTextHover, clearPdfTextLayerSelection]);

  // Keep active non-collapsed DOM text selection tracked in text layer so scrolling or leaving the text span keeps it highlighted and mounted
  useEffect(() => {
    if (!hasMountedTextSpans) {
      if (hasHandTextSelectionRef.current) {
        hasHandTextSelectionRef.current = false;
        setHasHandTextSelection(false);
      }
      if (hasActiveLayerSelectionRef.current) {
        hasActiveLayerSelectionRef.current = false;
        setHasActiveLayerSelection(false);
      }
      textLayerRef.current?.classList.remove('has-selection');
      return;
    }
    syncHandTextSelection();
    document.addEventListener('selectionchange', syncHandTextSelection);
    return () => {
      document.removeEventListener('selectionchange', syncHandTextSelection);
    };
  }, [activeTool, hasMountedTextSpans, syncHandTextSelection]);

  // Reset Hand text-hover / selection state when leaving Hand mode, unmounting text spans, or hovering an annotation
  useEffect(() => {
    if (
      activeTool !== 'hand' ||
      !hasMountedTextSpans ||
      hoveredAnnotId !== null ||
      Boolean(pendingCursorPaste) ||
      inspectorPickActive
    ) {
      cancelHandTextHover(true);
      if (isTextSelectingInHandRef.current) {
        isTextSelectingInHandRef.current = false;
        setIsTextSelectingInHand(false);
      }
    }
  }, [
    activeTool,
    hasMountedTextSpans,
    hoveredAnnotId,
    pendingCursorPaste,
    inspectorPickActive,
    cancelHandTextHover,
  ]);

  // Clean up Hand text-selection drag on global pointerup/pointercancel
  useEffect(() => {
    if (!isTextSelectingInHand) return;
    const onWindowPointerUp = (e: PointerEvent) => {
      isTextSelectingInHandRef.current = false;
      setIsTextSelectingInHand(false);
      syncHandTextSelection();
      textLayerRef.current?.classList.remove('selecting');
      const targetEl = e.target as HTMLElement | null;
      const stillOnSpan =
        targetEl &&
        containerRef.current?.contains(targetEl) &&
        Boolean(targetEl.closest('.pdf-text-layer span[data-text-span]'));
      if (!stillOnSpan) {
        cancelHandTextHover(true);
      }
    };
    window.addEventListener('pointerup', onWindowPointerUp);
    window.addEventListener('pointercancel', onWindowPointerUp);
    return () => {
      window.removeEventListener('pointerup', onWindowPointerUp);
      window.removeEventListener('pointercancel', onWindowPointerUp);
    };
  }, [isTextSelectingInHand, cancelHandTextHover, syncHandTextSelection]);

  const handleHandTextPointerEvent = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (activeTool !== 'hand') return;
      const vpPanning =
        isViewportHandPanningRef.current ||
        Boolean(
          containerRef.current
            ?.closest('[data-pdf-viewport="true"]')
            ?.hasAttribute('data-hand-panning')
        );
      if (
        !hasMountedTextSpans ||
        vpPanning ||
        hoveredAnnotId !== null ||
        Boolean(pendingCursorPaste) ||
        inspectorPickActive ||
        ((e.buttons & 1) !== 0 && !isTextSelectingInHandRef.current)
      ) {
        cancelHandTextHover(!isTextSelectingInHandRef.current);
        return;
      }

      const spanEl =
        (e.target as HTMLElement | null)?.closest<HTMLElement>(
          '.pdf-text-layer span[data-text-span]'
        ) ?? null;

      if (!spanEl) {
        cancelHandTextHover(!isTextSelectingInHandRef.current);
        return;
      }

      if (isHandTextHoverSettledRef.current) {
        hoveredTextSpanRef.current = spanEl;
        return;
      }

      if (hoveredTextSpanRef.current !== spanEl || handTextHoverTimerRef.current === null) {
        hoveredTextSpanRef.current = spanEl;
        if (handTextHoverTimerRef.current !== null) {
          window.clearTimeout(handTextHoverTimerRef.current);
        }
        handTextHoverTimerRef.current = window.setTimeout(() => {
          handTextHoverTimerRef.current = null;
          const activeVpPanning =
            isViewportHandPanningRef.current ||
            Boolean(
              containerRef.current
                ?.closest('[data-pdf-viewport="true"]')
                ?.hasAttribute('data-hand-panning')
            );
          if (
            activeToolRef.current !== 'hand' ||
            activeVpPanning ||
            !hoveredTextSpanRef.current ||
            !hoveredTextSpanRef.current.isConnected
          ) {
            return;
          }
          isHandTextHoverSettledRef.current = true;
          setIsHandTextHoverSettled(true);
          textLayerRef.current?.setAttribute('data-hand-text-ready', 'true');
          textLayerRef.current?.classList.add('hand-text-ready');
          onHandTextHoverChangeRef.current?.(pageNumberRef.current, true);
        }, 500);
      }
    },
    [
      activeTool,
      hasMountedTextSpans,
      hoveredAnnotId,
      pendingCursorPaste,
      inspectorPickActive,
      cancelHandTextHover,
    ]
  );

  const isHandTextModeActive =
    activeTool === 'hand' &&
    hasMountedTextSpans &&
    !isViewportHandPanning &&
    !hoveredAnnotId &&
    !pendingCursorPaste &&
    !inspectorPickActive &&
    (isHandTextHoverSettled || isTextSelectingInHand);

  const isHandTextSelectionPreserved =
    activeTool === 'hand' &&
    hasMountedTextSpans &&
    !isViewportHandPanning &&
    hasHandTextSelection;

  const cursorClass =
    inspectorPickActive || pendingCursorPaste || isColumnSelectArmed
      ? 'cursor-crosshair'
      : activeTool === 'text-select'
      ? textSelectHitZone !== 'none'
        ? 'cursor-text'
        : 'cursor-crosshair'
      : activeTool === 'highlight'
      ? 'cursor-text'
      : activeTool === 'hand'
      ? isHandTextModeActive
        ? 'cursor-text'
        : ''
      : activeTool === 'flat-edit'
      ? 'cursor-default'
      : 'cursor-crosshair';

  const textLayerClassNames = [
    'pdf-text-layer',
    activeTool === 'hand' ? 'hand-mode' : '',
    activeTool === 'highlight' ? 'highlight-mode' : '',
    activeTool === 'text-select' && columnSelectMode === 'none' && !altPressed && !drawDraft
      ? textSelectHitZone !== 'none'
        ? 'cursor-text'
        : 'cursor-crosshair'
      : '',
    isHandTextModeActive ? 'hand-text-ready' : '',
    isTextSelectingInHand && isHandTextModeActive ? 'selecting' : '',
    isHandTextSelectionPreserved ? 'has-selection' : '',
    activeTool === 'hand' && !isHandTextModeActive
      ? isHandTextSelectionPreserved
        ? '[&_span]:!cursor-inherit'
        : '[&_span]:!cursor-inherit !select-none [&_span]:!select-none'
      : '',
    activeTool === 'hand' && isViewportHandPanning
      ? '!pointer-events-none [&_span]:!pointer-events-none'
      : '',
    hoveredAnnotId ? 'annot-hover' : '',
    Boolean(pendingCursorPaste) ||
    isColumnSelectArmed ||
    (activeTool !== 'hand' && activeTool !== 'text-select' && activeTool !== 'highlight')
      ? 'disabled'
      : '',
  ]
    .filter(Boolean)
    .join(' ');

  const isLinkLayerInteractive =
    activeTool === 'hand' &&
    !isViewportHandPanning &&
    !pendingCursorPaste &&
    !inspectorPickActive &&
    !isColumnSelectArmed &&
    !drawDraft;

  useEffect(() => {
    if (!isLinkLayerInteractive) {
      setHoveredPdfLinkPill(null);
    }
  }, [isLinkLayerInteractive]);

  const vectorDebugLines = useMemo(() => {
    if (!showVectorLineDebugOverlay) return [];
    return baseSnapTargets.vectorLines.filter(
      (vl) => vl.source === 'vector' && (vl.origin === 'vector' || !vl.origin)
    );
  }, [showVectorLineDebugOverlay, baseSnapTargets.vectorLines]);

  const lineEquivDebugLines = useMemo(() => {
    if (!showLineEquivDebugOverlay) return [];
    return baseSnapTargets.vectorLines.filter((vl) => vl.origin === 'line-equiv-text');
  }, [showLineEquivDebugOverlay, baseSnapTargets.vectorLines]);

  const shouldRenderDraftAndGuideSvg =
    drawDraft !== null ||
    snapGuides.length > 0 ||
    firstPointHoverSnap !== null ||
    (formPreview?.isPointMode ?? false) ||
    (typewriterPreview?.guides?.length ?? 0) > 0 ||
    (stampPreview?.guides?.length ?? 0) > 0 ||
    (formPreview?.guides?.length ?? 0) > 0 ||
    (cursorPastePreview?.guides?.length ?? 0) > 0 ||
    (showRasterLineDebugOverlay && (detectedRasterLines?.length ?? 0) > 0) ||
    (showVectorLineDebugOverlay && vectorDebugLines.length > 0) ||
    (showLineEquivDebugOverlay && lineEquivDebugLines.length > 0) ||
    Boolean(activeDebugHighlight && activeDebugHighlight.pageNumber === pageNumber);

  const hasSelectedLineAnnotation = useMemo(() => {
    if (selectedSet.size === 0) return false;
    for (let i = 0; i < pageAnnotations.length; i++) {
      const annot = pageAnnotations[i];
      if (
        selectedSet.has(annot.id) &&
        (annot.type === 'line' || annot.type === 'arrow' || annot.type === 'distance')
      ) {
        return true;
      }
    }
    return false;
  }, [pageAnnotations, selectedSet]);

  return (
    <div
      ref={containerRef}
      data-page-number={pageNumber}
      data-pdf-paper="true"
      className={`relative bg-white shadow-md select-none ${cursorClass}`}
      style={{
        width: `${widthPx}px`,
        height: `${heightPx}px`,
        isolation: 'isolate',
      }}
      onFocusCapture={(e) => {
        const target = e.target as HTMLElement | null;
        if (!target) return;
        resetHiddenAncestorScroll(target);
        requestAnimationFrame(() => resetHiddenAncestorScroll(target));
      }}
      onPointerDown={handleCanvasPointerDown}
      onContextMenu={(e) => {
        if (e.defaultPrevented || (!hasClipboardContent && !canGoBack) || !onPageContextMenu) return;
        const targetEl = e.target as HTMLElement | null;
        const tag = targetEl?.tagName;
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          targetEl?.isContentEditable ||
          Boolean(targetEl?.closest('input, textarea, select, [contenteditable="true"]'))
        ) {
          return;
        }
        const nativeSel = window.getSelection()?.toString().trim() ?? '';
        if (nativeSel.length > 0) return;
        e.preventDefault();
        const { xPt, yPt } = clientToPt(e.clientX, e.clientY);
        const normX = Math.max(0, Math.min(1, xPt / Math.max(1, baseSize.width)));
        const normY = Math.max(0, Math.min(1, yPt / Math.max(1, baseSize.height)));
        onPageContextMenu(e, pageNumber, normX, normY);
      }}
      onPointerOver={(e) => {
        lastCanvasPointerRef.current = { clientX: e.clientX, clientY: e.clientY };
        handleHandTextPointerEvent(e);
        if (
          activeTool === 'text-select' &&
          columnSelectMode === 'none' &&
          !altPressed &&
          !drawDraft &&
          (e.buttons & 1) === 0
        ) {
          const targetEl = e.target as HTMLElement | null;
          const zone = hitTestSelectableTextAt(e.clientX, e.clientY, targetEl);
          if (zone !== textSelectHitZone) {
            setTextSelectHitZone(zone);
          }
          updateNearTextHintForHover(zone, e.clientX, e.clientY, targetEl);
        }
      }}
      onPointerMove={(e) => {
        lastCanvasPointerRef.current = { clientX: e.clientX, clientY: e.clientY };
        handleHandTextPointerEvent(e);
        if ((e.buttons & 1) === 0) {
          updateOverlapBehindHintForPointerMove(e.clientX, e.clientY);
        } else {
          hideOverlapBehindHint();
        }
        if (
          activeTool === 'text-select' &&
          columnSelectMode === 'none' &&
          !altPressed &&
          !drawDraft &&
          (e.buttons & 1) === 0
        ) {
          const targetEl = e.target as HTMLElement | null;
          const zone = hitTestSelectableTextAt(e.clientX, e.clientY, targetEl);
          if (zone !== textSelectHitZone) {
            setTextSelectHitZone(zone);
          }
          updateNearTextHintForHover(zone, e.clientX, e.clientY, targetEl);
        } else {
          hideNearTextHint();
        }
        if (
          (isHoverSnapTool(activeTool) || isColumnSelectArmed || Boolean(pendingCursorPaste)) &&
          !drawDraft &&
          !dragActionRef.current &&
          !inspectorPickActive
        ) {
          pendingCursorClientRef.current = { x: e.clientX, y: e.clientY };
          if (cursorMoveRafRef.current === null) {
            cursorMoveRafRef.current = requestAnimationFrame(() => {
              cursorMoveRafRef.current = null;
              const pending = pendingCursorClientRef.current;
              if (!pending) return;
              pendingCursorClientRef.current = null;
              setCursorPt(clientToPt(pending.x, pending.y));
            });
          }
        }
      }}
      onPointerOut={(e) => {
        if (activeTool !== 'hand') return;
        const fromSpan =
          (e.target as HTMLElement | null)?.closest<HTMLElement>(
            '.pdf-text-layer span[data-text-span]'
          ) ?? null;
        if (!fromSpan) return;
        const related = e.relatedTarget as HTMLElement | null;
        const toSpan =
          related && typeof related.closest === 'function'
            ? related.closest<HTMLElement>('.pdf-text-layer span[data-text-span]')
            : null;
        if (!toSpan) {
          cancelHandTextHover(!isTextSelectingInHandRef.current);
        } else if (toSpan !== fromSpan && !isHandTextHoverSettledRef.current) {
          if (handTextHoverTimerRef.current !== null) {
            window.clearTimeout(handTextHoverTimerRef.current);
            handTextHoverTimerRef.current = null;
          }
          hoveredTextSpanRef.current = null;
        }
      }}
      onPointerLeave={() => {
        lastCanvasPointerRef.current = null;
        cancelHandTextHover(!isTextSelectingInHandRef.current);
        hideNearTextHint();
        hideOverlapBehindHint();
        if (textSelectHitZone !== 'none') {
          setTextSelectHitZone('none');
        }
        if (cursorMoveRafRef.current !== null) {
          cancelAnimationFrame(cursorMoveRafRef.current);
          cursorMoveRafRef.current = null;
        }
        pendingCursorClientRef.current = null;
        if (cursorPt !== null) {
          setCursorPt(null);
        }
        if (hoveredAnnotId !== null) {
          setHoveredAnnotId(null);
        }
        if (!dragActionRef.current && !drawDraft) {
          clearMarginSnapInteraction();
        }
      }}
      onKeyDown={(e) => {
        if (isDocumentReadOnly) return;
        if (
          (e.key === 'Delete' || e.key === 'Backspace') &&
          !editingAnnotId &&
          selectedAnnotationIds.length === 1 &&
          selectedSet.has(selectedAnnotationIds[0])
        ) {
          const targetAnnot = pageAnnotations.find((a) => a.id === selectedAnnotationIds[0]);
          if (!isFormMode && isFormFieldType(targetAnnot?.type)) return;
          if (
            isFormMode &&
            formModeOtherMarkupsMode === 'locked' &&
            targetAnnot &&
            !isFormFieldType(targetAnnot.type)
          ) {
            return;
          }
          const activeEl = document.activeElement as HTMLElement | null;
          const activeTag = activeEl?.tagName;
          if (activeTag !== 'INPUT' && activeTag !== 'TEXTAREA' && !activeEl?.isContentEditable) {
            e.preventDefault();
            onDeleteAnnotation(selectedAnnotationIds[0]);
          }
        }
      }}
    >
      {/* 1. PDF Raster Canvas */}
      <canvas
        ref={canvasRef}
        className="block w-full h-full pointer-events-none"
        style={{ width: `${widthPx}px`, height: `${heightPx}px` }}
      />

      {/* 1b. High-DPI Viewport Tile Overlay Canvas (active only when zoomed past 4800px cap) */}
      <canvas
        ref={tileCanvasRef}
        className="absolute pointer-events-none block"
        style={
          tileRectPctRef.current
            ? {
                display: 'block',
                left: `${tileRectPctRef.current.leftPct}%`,
                top: `${tileRectPctRef.current.topPct}%`,
                width: `${tileRectPctRef.current.widthPct}%`,
                height: `${tileRectPctRef.current.heightPct}%`,
              }
            : { display: 'none' }
        }
      />

      {/* 2. Search Match & Post-OCR Heads-Up Overlays */}
      {pageSearchMatches.map((m) => {
        const isActive = m.id === activeSearchMatchId;
        return (
          <div
            key={m.id}
            data-search-match-id={m.id}
            className="absolute pointer-events-none rounded-[2px]"
            style={{
              left: `${m.x * 100}%`,
              top: `${m.y * 100}%`,
              width: `${m.width * 100}%`,
              height: `${m.height * 100}%`,
              backgroundColor: isActive ? 'rgba(249, 115, 22, 0.45)' : 'rgba(250, 204, 21, 0.35)',
              outline: isActive ? '2px solid #EA580C' : undefined,
              zIndex: BASE_TIER_Z.CANVAS.SEARCH_MATCH,
            }}
          />
        );
      })}

      {pageOcrHighlightBlocks.map((b) => (
        <div
          key={b.id}
          title={b.text}
          className="absolute pointer-events-none rounded-[2px] border border-amber-500/65 bg-amber-300/30"
          style={{
            left: `${b.x * 100}%`,
            top: `${b.y * 100}%`,
            width: `${b.width * 100}%`,
            height: `${b.height * 100}%`,
            zIndex: BASE_TIER_Z.CANVAS.OCR_BLOCK,
          }}
        />
      ))}

      {/* 3. Selectable Native + OCR Text Layer (primary-only & motion-gated in Blueprint Mode; unchanged in Default Mode) */}
      {shouldMountTextLayer && (
        <MemoizedPdfTextLayer
          textLayerRef={textLayerRef}
          className={textLayerClassNames}
          handTextReady={isHandTextModeActive}
          hlSelectionBg={hlSelectionBg}
          visibleNativeSpans={visibleNativeSpans}
          ocrTextSpans={ocrTextSpans}
          pageNumber={pageNumber}
          baseWidth={baseSize.width}
          baseHeight={baseSize.height}
          scale={scale}
          onMouseUp={stableTextLayerMouseUp}
          onCopy={stableTextLayerCopy}
        />
      )}

      {/* 3a. Internal PDF /Link Hitbox Layer (above text spans, below user annotations; interactive & cued only in Hand mode) */}
      {pageLinks.length > 0 && (
        <div
          className="absolute inset-0 pointer-events-none"
          style={{ zIndex: BASE_TIER_Z.CANVAS.LINK_LAYER }}
        >
          {pageLinks.map((link, idx) => {
            const pxW = link.width * widthPx;
            const pxH = link.height * heightPx;
            const isWideOrTextLink = pxW / Math.max(1, pxH) >= 1.8 || pxH <= 32;
            const baselineOffsetPx = Math.min(5, Math.max(1, Math.round(pxH * 0.16)));
            const isHovered = isLinkLayerInteractive && hoveredPdfLinkPill?.idx === idx;
            const showRestCue = isLinkLayerInteractive && !isBlueprintMode;

            const cueStyle: React.CSSProperties = !isLinkLayerInteractive
              ? {}
              : isWideOrTextLink
                ? isHovered
                  ? {
                      backgroundColor: 'rgba(37, 99, 235, 0.12)',
                      borderRadius: '2px',
                    }
                  : {}
                : isHovered
                  ? {
                      border: '2.5px solid rgba(37, 99, 235, 0.90)',
                      backgroundColor: 'rgba(37, 99, 235, 0.10)',
                      borderRadius: '3px',
                    }
                  : showRestCue
                    ? {
                        border: '1.5px solid rgba(37, 99, 235, 0.60)',
                        borderRadius: '3px',
                      }
                    : {
                        borderRadius: '3px',
                      };

            const isExternalUri = isUriPageLink(link);
            const gotoTargetPage = isGotoPageLink(link) ? link.targetPage : undefined;
            const linkKey = isExternalUri
              ? `${pageNumber}-uri-link-${idx}`
              : `${pageNumber}-link-${idx}-${gotoTargetPage ?? 0}`;
            const linkAriaLabel = isExternalUri
              ? formatUriHoverLabel(link.uri)
              : `Go to Page ${gotoTargetPage ?? 1}`;

            return (
              <div
                key={linkKey}
                role="link"
                aria-label={linkAriaLabel}
                data-pdf-link-target-page={gotoTargetPage}
                onPointerEnter={(e) => {
                  if (!isLinkLayerInteractive) return;
                  const rect = e.currentTarget.getBoundingClientRect();
                  let label: string;
                  if (isExternalUri) {
                    label = formatUriHoverLabel(link.uri);
                  } else if (gotoTargetPage !== undefined) {
                    const sheetLabel =
                      getCachedBlueprintSheetMeta(docKey || 'default', docRevision)?.get(
                        gotoTargetPage
                      )?.sheetNumber ?? null;
                    label = sheetLabel
                      ? `${sheetLabel} (Page ${gotoTargetPage})`
                      : `Page ${gotoTargetPage}`;
                  } else {
                    return;
                  }
                  setHoveredPdfLinkPill({
                    idx,
                    targetPage: gotoTargetPage,
                    label,
                    anchorX: rect.left + rect.width / 2,
                    anchorTop: rect.top,
                    anchorBottom: rect.bottom,
                  });
                }}
                onPointerLeave={() => {
                  setHoveredPdfLinkPill((prev) => (prev?.idx === idx ? null : prev));
                }}
                onPointerDown={(e) => handlePdfLinkPointerDown(e, link)}
                onContextMenu={(e) => {
                  setHoveredPdfLinkPill(null);
                  if (!isLinkLayerInteractive || !onLinkContextMenu) return;
                  e.preventDefault();
                  e.stopPropagation();
                  onLinkContextMenu(e, link);
                }}
                className={`absolute box-border transition-colors duration-100 ${
                  isLinkLayerInteractive ? 'pointer-events-auto cursor-pointer' : 'pointer-events-none'
                }`}
                style={{
                  left: `${link.x * 100}%`,
                  top: `${link.y * 100}%`,
                  width: `${link.width * 100}%`,
                  height: `${link.height * 100}%`,
                  ...cueStyle,
                }}
              >
                {isLinkLayerInteractive && isWideOrTextLink && (isHovered || showRestCue) && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute left-0 right-0"
                    style={{
                      bottom: `${baselineOffsetPx}px`,
                      borderBottom: isHovered
                        ? '2.5px solid rgba(37, 99, 235, 0.95)'
                        : '1.5px solid rgba(37, 99, 235, 0.88)',
                    }}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}

      {isLinkLayerInteractive &&
        hoveredPdfLinkPill &&
        typeof document !== 'undefined' &&
        createPortal(
          (() => {
            const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
            const estHalfW = Math.min(140, Math.max(36, hoveredPdfLinkPill.label.length * 3.8 + 12));
            const clampedCenterX = Math.max(
              estHalfW + 8,
              Math.min(vw - estHalfW - 8, Math.round(hoveredPdfLinkPill.anchorX))
            );
            const placeBelow = hoveredPdfLinkPill.anchorTop < 38;
            const topPx = placeBelow
              ? Math.round(hoveredPdfLinkPill.anchorBottom + 6)
              : Math.round(hoveredPdfLinkPill.anchorTop - 26);

            return (
              <div
                style={{
                  left: clampedCenterX,
                  top: topPx,
                  transform: 'translateX(-50%)',
                  zIndex: OVERLAY_TIER_Z.TOAST,
                }}
                className="fixed pointer-events-none select-none px-2 py-0.5 rounded bg-slate-900/95 text-white text-[11px] font-medium shadow-md border border-slate-700/80 whitespace-nowrap leading-tight"
              >
                {hoveredPdfLinkPill.label}
              </div>
            );
          })(),
          document.body
        )}

      {/* 3b. Shared Hidden SVG Defs for Hover Glow Filter (mounted only while hovering an SVG glow annotation) */}
      {hoveredSvgGlow && (
        <svg
          width={0}
          height={0}
          className="absolute pointer-events-none overflow-hidden"
          aria-hidden="true"
        >
          <defs>
            <filter
              id={hoverGlowFilterId}
              filterUnits="userSpaceOnUse"
              x={-hoveredSvgGlow.svgFilterPadPx}
              y={-hoveredSvgGlow.svgFilterPadPx}
              width={widthPx + hoveredSvgGlow.svgFilterPadPx * 2}
              height={heightPx + hoveredSvgGlow.svgFilterPadPx * 2}
            >
              <feGaussianBlur
                in="SourceGraphic"
                stdDeviation={hoveredSvgGlow.svgBlurStdDevPx}
              />
            </filter>
          </defs>
        </svg>
      )}

      {/* 4. Unified Placed Annotations Layer (exact pageAnnotations[] z-order across all vector, highlight, callout & HTML types) */}
      {(() => {
        const docAnnotsForCounts = allAnnotationsRef?.current ?? pageAnnotations;
        const fieldNameCountMap = new Map<string, number>();
        const checkedRadioGroupNames = new Set<string>();
        for (const a of docAnnotsForCounts) {
          if (isFormFieldType(a.type)) {
            const fn = (a.fieldName || '').trim();
            if (fn) {
              fieldNameCountMap.set(fn, (fieldNameCountMap.get(fn) || 0) + 1);
              if (a.type === 'form-radio' && a.formField?.checked) {
                checkedRadioGroupNames.add(fn);
              }
            }
          }
        }
        const activeLinkedFieldNames = new Set<string>();
        if (isFormMode) {
          for (const a of docAnnotsForCounts) {
            if (!isFormFieldType(a.type)) continue;
            const fn = (a.fieldName || '').trim();
            if (!fn || (fieldNameCountMap.get(fn) || 0) < 2) continue;
            if (
              selectedSet.has(a.id) ||
              effectiveHoveredAnnotId === a.id ||
              hoveredFormFieldId === a.id
            ) {
              activeLinkedFieldNames.add(fn);
            }
          }
        }

        const EXTERNAL_HOVER_GLOW_Z = BASE_TIER_Z.CANVAS.ANNOTATION_SELECTION_LINE - 2;
        const LIFTED_SELECTED_HIT_Z = BASE_TIER_Z.CANVAS.ANNOTATION_SELECTION_LINE - 1;

        const renderPlacedAnnotation = (annot: PdfAnnotation, isGhostPreview = false) => {
        if (
          !isFormMode &&
          isFormFieldType(annot.type) &&
          (annot.formField?.hidden || annot.formField?.noView)
        ) {
          return null;
        }
        const isLockedFormField = !isFormMode && isFormFieldType(annot.type);
        const isNonFormLockedOrDimmedInFormMode =
          isFormMode && formModeOtherMarkupsMode === 'locked' && !isFormFieldType(annot.type);
        const isNonFormDimmedInFormMode =
          isFormMode &&
          (formModeOtherMarkupsMode === 'locked' || formModeOtherMarkupsMode === 'dimmed') &&
          !isFormFieldType(annot.type);
        const isSelected =
          !isGhostPreview &&
          !isLockedFormField &&
          !isNonFormLockedOrDimmedInFormMode &&
          selectedSet.has(annot.id);
        const isEditing =
          !isGhostPreview && !isNonFormLockedOrDimmedInFormMode && editingAnnotId === annot.id;
        const bypassHit = isGhostPreview || (shouldBypassAnnotationHit(annot) && !isEditing);
        const isExternallyHovered =
          !isGhostPreview &&
          !isLockedFormField &&
          !isNonFormLockedOrDimmedInFormMode &&
          externalHoveredAnnotId === annot.id &&
          !shouldBypassAnnotationHit(annot);
        const isHovered =
          !isGhostPreview &&
          !isLockedFormField &&
          !isNonFormLockedOrDimmedInFormMode &&
          effectiveHoveredAnnotId === annot.id &&
          !shouldBypassAnnotationHit(annot);
        const isHoveredBody =
          !bypassHit &&
          !isLockedFormField &&
          !isNonFormLockedOrDimmedInFormMode &&
          effectiveHoveredAnnotId === annot.id;
        const isHighlightedSelection = isSelected;

        const x = annot.x * widthPx;
        const y = annot.y * heightPx;
        const wRaw = annot.width * widthPx;
        const hRaw = annot.height * heightPx;
        const minAnnotPx = isFormFieldType(annot.type) || annot.type === 'typewriter' ? 4 : 12;
        const w = Math.max(minAnnotPx, wRaw);
        const h = Math.max(minAnnotPx, hRaw);

        const isHtmlWrapperAnnot =
          annot.type === 'textbox' ||
          annot.type === 'callout' ||
          annot.type === 'typewriter' ||
          isFormFieldType(annot.type) ||
          annot.type === 'signature' ||
          annot.type === 'image-stamp';
        const svgDimMultiplier = isNonFormDimmedInFormMode && !isHtmlWrapperAnnot ? 0.3 : 1;
        const htmlWrapperDimOpacity = isNonFormDimmedInFormMode && isHtmlWrapperAnnot ? 0.3 : undefined;
        const opacity = (annot.style.opacity ?? 1) * svgDimMultiplier;
        const borderOp = (annot.style.borderOpacity ?? 1) * opacity;
        const stroke =
          annot.style.strokeColor && annot.style.strokeColor !== 'transparent'
            ? annot.style.strokeColor
            : 'none';
        const fill =
          annot.style.fillColor && annot.style.fillColor !== 'transparent'
            ? annot.style.fillColor
            : 'none';
        const sw = (annot.style.strokeWidth ?? 2) * scale;
        const dashArr = getStrokeDashArray(annot.style.lineStyle, sw);

        const glow = isHovered ? getAnnotationHoverGlowMetrics(annot, scale, 'svg') : null;
        const glowStrokes = glow ? getSvgHoverGlowStrokeProps(glow) : null;
        const glowFilterUrl = `url(#${hoverGlowFilterId})`;

        const isLineLike =
          annot.type === 'line' || annot.type === 'arrow' || annot.type === 'distance';
        const isSvgGlowHandled =
          isLineLike ||
          annot.type === 'rect' ||
          annot.type === 'oval' ||
          annot.type === 'cloud' ||
          annot.type === 'highlight' ||
          annot.type === 'area-highlight' ||
          annot.type === 'ink';
        const hideWrapperOutline = isLineLike || isEditing;

        const hasBorder =
          Boolean(annot.style.strokeColor && annot.style.strokeColor !== 'transparent') &&
          (annot.style.borderOpacity ?? 1) > 0 &&
          (annot.style.strokeWidth ?? 0) > 0;
        const hasFill =
          Boolean(annot.style.fillColor && annot.style.fillColor !== 'transparent') &&
          (annot.style.fillOpacity ?? 1) > 0;

        const isPendingDeselect = isSelected && isAnnotPendingDeselect(annot.id);
        const htmlHoverGlow =
          isHoveredBody && !isSvgGlowHandled
            ? getAnnotationHoverGlowMetrics(annot, scale, 'html').cssBoxShadow
            : undefined;
        const boxSelShadow =
          isHighlightedSelection && !isPendingDeselect
            ? '0 0 0 3px rgba(37, 99, 235, 0.14)'
            : undefined;
        const boxShadowStyle = htmlHoverGlow ?? boxSelShadow;

        const boxOutlineStyle = hideWrapperOutline
          ? undefined
          : isHighlightedSelection
          ? isPendingDeselect
            ? '1.5px dashed rgba(100, 116, 139, 0.32)'
            : '1.5px dashed #2563EB'
          : undefined;
        const boxOutlineOffset =
          !hideWrapperOutline && isHighlightedSelection ? '2px' : undefined;
        const selectionChromeTransition = 'outline-color 120ms ease, box-shadow 120ms ease';

        const toRgba = (hex: string | undefined, a: number): string | undefined => {
          if (!hex || hex === 'transparent') return undefined;
          const clean = hex.replace('#', '');
          const full =
            clean.length === 3
              ? clean
                  .split('')
                  .map((c) => c + c)
                  .join('')
              : clean;
          const num = parseInt(full, 16);
          if (Number.isNaN(num)) return hex;
          return `rgba(${(num >> 16) & 255}, ${(num >> 8) & 255}, ${num & 255}, ${Math.max(
            0,
            Math.min(1, a)
          )})`;
        };

        // --- Highlight & Area Highlight ---
        if (annot.type === 'highlight' || annot.type === 'area-highlight') {
          const hlFill = fill === 'none' ? '#FFF300' : fill;
          const bgOpacity = Math.max(0, Math.min(1, (annot.style.fillOpacity ?? 1) * opacity));
          const textOverlayOpacity = Math.max(
            0,
            Math.min(1, (annot.style.highlightTextOpacity ?? 0) * opacity)
          );
          const hasRects = Boolean(annot.rects && annot.rects.length > 0);
          return (
            <React.Fragment key={annot.id}>
              {bgOpacity > 0.001 && (
                <svg
                  width={widthPx}
                  height={heightPx}
                  viewBox={`0 0 ${widthPx} ${heightPx}`}
                  className="absolute inset-0 pointer-events-none overflow-visible"
                  style={{
                    zIndex: BASE_TIER_Z.CANVAS.VECTOR_ANNOTATIONS,
                    mixBlendMode: 'multiply',
                  }}
                >
                  {hasRects ? (
                    <g opacity={bgOpacity}>
                      {annot.rects!.map((r, idx) => (
                        <rect
                          key={idx}
                          x={r.x * widthPx}
                          y={r.y * heightPx}
                          width={Math.max(2, r.width * widthPx)}
                          height={Math.max(2, r.height * heightPx)}
                          fill={hlFill}
                        />
                      ))}
                    </g>
                  ) : (
                    <rect
                      x={x}
                      y={y}
                      width={Math.max(2, wRaw)}
                      height={Math.max(2, hRaw)}
                      fill={hlFill}
                      opacity={bgOpacity}
                    />
                  )}
                </svg>
              )}
              {textOverlayOpacity > 0.001 && (
                <svg
                  width={widthPx}
                  height={heightPx}
                  viewBox={`0 0 ${widthPx} ${heightPx}`}
                  className="absolute inset-0 pointer-events-none overflow-visible"
                  style={{ zIndex: BASE_TIER_Z.CANVAS.VECTOR_ANNOTATIONS }}
                >
                  {hasRects ? (
                    <g opacity={textOverlayOpacity} style={{ mixBlendMode: 'normal' }}>
                      {annot.rects!.map((r, idx) => (
                        <rect
                          key={idx}
                          x={r.x * widthPx}
                          y={r.y * heightPx}
                          width={Math.max(2, r.width * widthPx)}
                          height={Math.max(2, r.height * heightPx)}
                          fill={hlFill}
                        />
                      ))}
                    </g>
                  ) : (
                    <rect
                      x={x}
                      y={y}
                      width={Math.max(2, wRaw)}
                      height={Math.max(2, hRaw)}
                      fill={hlFill}
                      opacity={textOverlayOpacity}
                      style={{ mixBlendMode: 'normal' }}
                    />
                  )}
                </svg>
              )}
              {glowStrokes && (
                <svg
                  width={widthPx}
                  height={heightPx}
                  viewBox={`0 0 ${widthPx} ${heightPx}`}
                  className="absolute inset-0 pointer-events-none overflow-visible"
                  style={{
                    zIndex: isExternallyHovered
                      ? EXTERNAL_HOVER_GLOW_Z
                      : BASE_TIER_Z.CANVAS.VECTOR_ANNOTATIONS,
                  }}
                >
                  <g filter={glowFilterUrl}>
                    {hasRects ? (
                      annot.rects!.map((r, idx) => (
                        <React.Fragment key={`hl-glow-${idx}`}>
                          <rect
                            x={r.x * widthPx}
                            y={r.y * heightPx}
                            width={Math.max(2, r.width * widthPx)}
                            height={Math.max(2, r.height * heightPx)}
                            strokeLinejoin="round"
                            {...glowStrokes.outer}
                          />
                          <rect
                            x={r.x * widthPx}
                            y={r.y * heightPx}
                            width={Math.max(2, r.width * widthPx)}
                            height={Math.max(2, r.height * heightPx)}
                            strokeLinejoin="round"
                            {...glowStrokes.inner}
                          />
                        </React.Fragment>
                      ))
                    ) : (
                      <>
                        <rect
                          x={x}
                          y={y}
                          width={Math.max(2, wRaw)}
                          height={Math.max(2, hRaw)}
                          strokeLinejoin="round"
                          {...glowStrokes.outer}
                        />
                        <rect
                          x={x}
                          y={y}
                          width={Math.max(2, wRaw)}
                          height={Math.max(2, hRaw)}
                          strokeLinejoin="round"
                          {...glowStrokes.inner}
                        />
                      </>
                    )}
                  </g>
                </svg>
              )}
              {annot.type === 'highlight' && hasRects ? (
                <>
                  {!bypassHit && (
                    <svg
                      width={widthPx}
                      height={heightPx}
                      viewBox={`0 0 ${widthPx} ${heightPx}`}
                      className="absolute inset-0 pointer-events-none overflow-visible"
                      style={{
                        zIndex: isSelected
                          ? LIFTED_SELECTED_HIT_Z
                          : BASE_TIER_Z.CANVAS.VECTOR_ANNOTATIONS,
                      }}
                    >
                      {annot.rects!.map((r, idx) => (
                        <rect
                          key={`hl-hit-${idx}`}
                          data-annot-hit-id={annot.id}
                          x={r.x * widthPx}
                          y={r.y * heightPx}
                          width={Math.max(2, r.width * widthPx)}
                          height={Math.max(2, r.height * heightPx)}
                          fill="transparent"
                          pointerEvents="fill"
                          style={{ pointerEvents: 'fill', cursor: 'move' }}
                          onPointerEnter={() => setHoveredAnnotId(annot.id)}
                          onPointerLeave={() =>
                            setHoveredAnnotId((prev) => (prev === annot.id ? null : prev))
                          }
                          onPointerDown={(e) => startMoveAnnotation(e, annot)}
                          onContextMenu={(e) =>
                            triggerAnnotationContextMenu(e, annot, bypassHit)
                          }
                        />
                      ))}
                    </svg>
                  )}
                  {isHighlightedSelection && (
                    <div
                      className="absolute pointer-events-none"
                      style={{
                        boxSizing: 'border-box',
                        left: `${x}px`,
                        top: `${y}px`,
                        width: `${w}px`,
                        height: `${h}px`,
                        zIndex: LIFTED_SELECTED_HIT_Z,
                        boxShadow: boxSelShadow,
                        outline: boxOutlineStyle,
                        outlineOffset: boxOutlineOffset,
                        transition: selectionChromeTransition,
                      }}
                    />
                  )}
                </>
              ) : (
                <div
                  data-annot-hit-id={bypassHit ? undefined : annot.id}
                  className={`absolute ${bypassHit ? 'pointer-events-none' : 'pointer-events-auto'}`}
                  style={{
                    boxSizing: 'border-box',
                    left: `${x}px`,
                    top: `${y}px`,
                    width: `${w}px`,
                    height: `${h}px`,
                    zIndex: isSelected
                      ? LIFTED_SELECTED_HIT_Z
                      : BASE_TIER_Z.CANVAS.VECTOR_ANNOTATIONS,
                    boxShadow: boxShadowStyle,
                    outline: boxOutlineStyle,
                    outlineOffset: boxOutlineOffset,
                    transition: selectionChromeTransition,
                    cursor: bypassHit ? undefined : 'move',
                  }}
                  onPointerEnter={() => {
                    if (!bypassHit) setHoveredAnnotId(annot.id);
                  }}
                  onPointerLeave={() =>
                    setHoveredAnnotId((prev) => (prev === annot.id ? null : prev))
                  }
                  onPointerDown={(e) => startMoveAnnotation(e, annot)}
                  onContextMenu={(e) => triggerAnnotationContextMenu(e, annot, bypassHit)}
                />
              )}
            </React.Fragment>
          );
        }

        // --- Line, Arrow & Measure (Distance) ---
        if (isLineLike) {
          const x1 = annot.x * widthPx;
          const y1 = annot.y * heightPx;
          const x2 = (annot.x2 ?? annot.x + annot.width) * widthPx;
          const y2 = (annot.y2 ?? annot.y + annot.height) * heightPx;
          const startCap = getEffectiveAnnotStartCap(annot);
          const endCap = getEffectiveAnnotEndCap(annot);
          const startAlign = annot.style.lineStartCapAlign;
          const endAlign = annot.style.lineEndCapAlign;
          const strokeColor = stroke === 'none' ? '#2563EB' : stroke;
          const linearSwPt = annot.style.strokeWidth ?? 2;
          const clipped = computeClippedLineEndpoints(
            x1,
            y1,
            x2,
            y2,
            startCap,
            startAlign,
            endCap,
            endAlign,
            linearSwPt,
            scale
          );
          const angle = Math.atan2(y2 - y1, x2 - x1);
          const len = Math.max(8, Math.hypot(x2 - x1, y2 - y1));
          const angleDeg = (angle * 180) / Math.PI;
          const lineEffSwPx = Math.max(0, linearSwPt * scale);
          const hitHalfH = Math.max(8, lineEffSwPx / 2 + 5);

          let distanceBadgeLayout:
            | {
                midX: number;
                midY: number;
                rotDeg: number;
                boxW: number;
                boxH: number;
                labelFs: number;
                label: string;
              }
            | null = null;
          if (annot.type === 'distance') {
            const mCfg = annot.measureSettings || measureSettings;
            const label = computeScaledDistanceLabel(
              annot.x * baseSize.width,
              annot.y * baseSize.height,
              (annot.x2 ?? annot.x + annot.width) * baseSize.width,
              (annot.y2 ?? annot.y + annot.height) * baseSize.height,
              annot.distanceScale || distanceScale,
              annot.distanceUnit,
              mCfg
            );
            const midX = (x1 + x2) / 2;
            const midY = (y1 + y2) / 2;
            const rotDeg = computeMeasureTextAngleDeg(
              x1,
              y1,
              x2,
              y2,
              mCfg.textRotationMode,
              annot.lockedTextAngleDeg
            );
            const labelFs = Math.max(
              8,
              (mCfg.fontSize || 12) * (mCfg.scaleWithZoom ? scale : 1)
            );
            const boxW = Math.max(labelFs * 3, label.length * labelFs * 0.64 + 10);
            const boxH = labelFs * 1.45;
            distanceBadgeLayout = { midX, midY, rotDeg, boxW, boxH, labelFs, label };
          }

          const lineGlowGroup =
            glow && glowStrokes ? (
              <g filter={glowFilterUrl}>
                <line
                  x1={clipped.sx1}
                  y1={clipped.sy1}
                  x2={clipped.sx2}
                  y2={clipped.sy2}
                  strokeLinecap="round"
                  {...glowStrokes.outer}
                />
                <line
                  x1={clipped.sx1}
                  y1={clipped.sy1}
                  x2={clipped.sx2}
                  y2={clipped.sy2}
                  strokeLinecap="round"
                  {...glowStrokes.inner}
                />
                {renderSvgLineCap(
                  `${annot.id}-start-glow-outer`,
                  x1,
                  y1,
                  angle + Math.PI,
                  startCap,
                  startAlign,
                  strokeColor,
                  linearSwPt,
                  scale,
                  1,
                  { color: HOVER_GLOW_OUTER_COLOR, expandPx: glow.capOuterExpandPx }
                )}
                {renderSvgLineCap(
                  `${annot.id}-end-glow-outer`,
                  x2,
                  y2,
                  angle,
                  endCap,
                  endAlign,
                  strokeColor,
                  linearSwPt,
                  scale,
                  1,
                  { color: HOVER_GLOW_OUTER_COLOR, expandPx: glow.capOuterExpandPx }
                )}
                {renderSvgLineCap(
                  `${annot.id}-start-glow-inner`,
                  x1,
                  y1,
                  angle + Math.PI,
                  startCap,
                  startAlign,
                  strokeColor,
                  linearSwPt,
                  scale,
                  1,
                  { color: HOVER_GLOW_INNER_COLOR, expandPx: glow.capInnerExpandPx }
                )}
                {renderSvgLineCap(
                  `${annot.id}-end-glow-inner`,
                  x2,
                  y2,
                  angle,
                  endCap,
                  endAlign,
                  strokeColor,
                  linearSwPt,
                  scale,
                  1,
                  { color: HOVER_GLOW_INNER_COLOR, expandPx: glow.capInnerExpandPx }
                )}
                {distanceBadgeLayout && (
                  <g
                    transform={`translate(${distanceBadgeLayout.midX}, ${distanceBadgeLayout.midY}) rotate(${distanceBadgeLayout.rotDeg})`}
                  >
                    <rect
                      x={-distanceBadgeLayout.boxW / 2}
                      y={-distanceBadgeLayout.boxH / 2}
                      width={distanceBadgeLayout.boxW}
                      height={distanceBadgeLayout.boxH}
                      rx={2}
                      fill="none"
                      stroke={HOVER_GLOW_OUTER_COLOR}
                      strokeWidth={glow.badgeOuterStrokePx}
                    />
                    <rect
                      x={-distanceBadgeLayout.boxW / 2}
                      y={-distanceBadgeLayout.boxH / 2}
                      width={distanceBadgeLayout.boxW}
                      height={distanceBadgeLayout.boxH}
                      rx={2}
                      fill="none"
                      stroke={HOVER_GLOW_INNER_COLOR}
                      strokeWidth={glow.badgeInnerStrokePx}
                    />
                  </g>
                )}
              </g>
            ) : null;

          return (
            <React.Fragment key={annot.id}>
              <svg
                width={widthPx}
                height={heightPx}
                viewBox={`0 0 ${widthPx} ${heightPx}`}
                className="absolute inset-0 pointer-events-none overflow-visible"
                style={{ zIndex: BASE_TIER_Z.CANVAS.VECTOR_ANNOTATIONS }}
              >
                {!isExternallyHovered && lineGlowGroup}
                <line
                  x1={clipped.sx1}
                  y1={clipped.sy1}
                  x2={clipped.sx2}
                  y2={clipped.sy2}
                  stroke={strokeColor}
                  strokeWidth={sw}
                  strokeDasharray={dashArr}
                  opacity={borderOp}
                />
                {renderSvgLineCap(
                  `${annot.id}-start`,
                  x1,
                  y1,
                  angle + Math.PI,
                  startCap,
                  startAlign,
                  strokeColor,
                  linearSwPt,
                  scale,
                  borderOp
                )}
                {renderSvgLineCap(
                  `${annot.id}-end`,
                  x2,
                  y2,
                  angle,
                  endCap,
                  endAlign,
                  strokeColor,
                  linearSwPt,
                  scale,
                  borderOp
                )}
                {distanceBadgeLayout && (
                  <g
                    transform={`translate(${distanceBadgeLayout.midX}, ${distanceBadgeLayout.midY}) rotate(${distanceBadgeLayout.rotDeg})`}
                  >
                    <rect
                      x={-distanceBadgeLayout.boxW / 2}
                      y={-distanceBadgeLayout.boxH / 2}
                      width={distanceBadgeLayout.boxW}
                      height={distanceBadgeLayout.boxH}
                      rx={2}
                      fill="#FFFFFF"
                      stroke={strokeColor}
                      strokeWidth={1}
                    />
                    <text
                      x={0}
                      y={distanceBadgeLayout.labelFs * 0.34}
                      textAnchor="middle"
                      fontSize={distanceBadgeLayout.labelFs}
                      fontFamily="JetBrains Mono, monospace"
                      fontWeight="bold"
                      fill={strokeColor}
                    >
                      {distanceBadgeLayout.label}
                    </text>
                  </g>
                )}
              </svg>
              {isExternallyHovered && lineGlowGroup && (
                <svg
                  width={widthPx}
                  height={heightPx}
                  viewBox={`0 0 ${widthPx} ${heightPx}`}
                  className="absolute inset-0 pointer-events-none overflow-visible"
                  style={{ zIndex: EXTERNAL_HOVER_GLOW_Z }}
                >
                  {lineGlowGroup}
                </svg>
              )}
              <div
                data-annot-hit-id={bypassHit ? undefined : annot.id}
                className={`absolute ${
                  bypassHit ? 'pointer-events-none' : 'pointer-events-auto cursor-move'
                }`}
                style={{
                  left: `${x1}px`,
                  top: `${y1 - hitHalfH}px`,
                  width: `${len}px`,
                  height: `${hitHalfH * 2}px`,
                  transformOrigin: `0 ${hitHalfH}px`,
                  transform: `rotate(${angleDeg}deg)`,
                  zIndex: isSelected
                    ? LIFTED_SELECTED_HIT_Z
                    : BASE_TIER_Z.CANVAS.VECTOR_ANNOTATIONS,
                }}
                onPointerEnter={() => {
                  if (!bypassHit) setHoveredAnnotId(annot.id);
                }}
                onPointerLeave={() =>
                  setHoveredAnnotId((prev) => (prev === annot.id ? null : prev))
                }
                onPointerDown={(e) => startMoveAnnotation(e, annot)}
                onContextMenu={(e) => triggerAnnotationContextMenu(e, annot, bypassHit)}
              />
              {distanceBadgeLayout && (
                <div
                  data-annot-hit-id={bypassHit ? undefined : annot.id}
                  className={`absolute ${
                    bypassHit ? 'pointer-events-none' : 'pointer-events-auto cursor-move'
                  }`}
                  style={{
                    left: `${distanceBadgeLayout.midX - distanceBadgeLayout.boxW / 2}px`,
                    top: `${distanceBadgeLayout.midY - distanceBadgeLayout.boxH / 2}px`,
                    width: `${distanceBadgeLayout.boxW}px`,
                    height: `${distanceBadgeLayout.boxH}px`,
                    transform: `rotate(${distanceBadgeLayout.rotDeg}deg)`,
                    zIndex: isSelected
                      ? LIFTED_SELECTED_HIT_Z
                      : BASE_TIER_Z.CANVAS.VECTOR_ANNOTATIONS,
                  }}
                  onPointerEnter={() => {
                    if (!bypassHit) setHoveredAnnotId(annot.id);
                  }}
                  onPointerLeave={() =>
                    setHoveredAnnotId((prev) => (prev === annot.id ? null : prev))
                  }
                  onPointerDown={(e) => startMoveAnnotation(e, annot)}
                  onContextMenu={(e) => triggerAnnotationContextMenu(e, annot, bypassHit)}
                />
              )}
            </React.Fragment>
          );
        }

        // --- Vector Shapes (Rect, Oval, Cloud, Ink) ---
        if (
          annot.type === 'rect' ||
          annot.type === 'oval' ||
          annot.type === 'cloud' ||
          annot.type === 'ink'
        ) {
          const isPerimeterShape =
            annot.type === 'rect' || annot.type === 'oval' || annot.type === 'cloud';
          const shapeDefaultFillOp = annot.type === 'rect' ? 1 : 0.35;
          const shapeFillOp = (annot.style.fillOpacity ?? shapeDefaultFillOp) * opacity;
          const isUnfilled =
            isPerimeterShape && (fill === 'none' || !hasFill || shapeFillOp <= 0.001);
          const hasInkPaths = Boolean(annot.inkPaths && annot.inkPaths.length > 0);
          const usesSvgGeometryHit =
            isUnfilled ||
            annot.type === 'oval' ||
            annot.type === 'cloud' ||
            (annot.type === 'ink' && hasInkPaths);
          const perimeterHitStrokeWidth = Math.max(12, sw + 10);
          const handlePerimeterPointerEnter = () => {
            if (!bypassHit) setHoveredAnnotId(annot.id);
          };
          const handlePerimeterPointerLeave = () => {
            setHoveredAnnotId((prev) => (prev === annot.id ? null : prev));
          };
          const handlePerimeterPointerDown = (e: React.PointerEvent<SVGElement>) => {
            startMoveAnnotation(e, annot);
          };
          const handlePerimeterContextMenu = (e: React.MouseEvent<SVGElement>) => {
            triggerAnnotationContextMenu(e, annot, bypassHit);
          };

          let shapeSvgBody: React.ReactNode = null;
          let shapeGlowSvgBody: React.ReactNode = null;
          let shapeHitSvgBody: React.ReactNode = null;
          if (annot.type === 'rect') {
            const fillOp = (annot.style.fillOpacity ?? 1) * opacity;
            const hasVisibleStroke = borderOp > 0 && sw > 0 && stroke !== 'none';
            if (glowStrokes) {
              shapeGlowSvgBody = (
                <g filter={glowFilterUrl}>
                  <rect
                    x={x}
                    y={y}
                    width={Math.max(2, wRaw)}
                    height={Math.max(2, hRaw)}
                    strokeLinejoin="round"
                    {...glowStrokes.outer}
                  />
                  <rect
                    x={x}
                    y={y}
                    width={Math.max(2, wRaw)}
                    height={Math.max(2, hRaw)}
                    strokeLinejoin="round"
                    {...glowStrokes.inner}
                  />
                </g>
              );
            }
            shapeSvgBody = (
              <rect
                x={x}
                y={y}
                width={Math.max(2, wRaw)}
                height={Math.max(2, hRaw)}
                stroke={hasVisibleStroke ? stroke : 'none'}
                strokeWidth={sw}
                strokeDasharray={dashArr}
                strokeOpacity={borderOp}
                fill={fill}
                fillOpacity={fill !== 'none' ? fillOp : 0}
              />
            );
            if (isUnfilled && !bypassHit) {
              shapeHitSvgBody = (
                <rect
                  data-annot-hit-id={annot.id}
                  x={x}
                  y={y}
                  width={Math.max(2, wRaw)}
                  height={Math.max(2, hRaw)}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={perimeterHitStrokeWidth}
                  pointerEvents="stroke"
                  style={{ pointerEvents: 'stroke', cursor: 'move' }}
                  onPointerEnter={handlePerimeterPointerEnter}
                  onPointerLeave={handlePerimeterPointerLeave}
                  onPointerDown={handlePerimeterPointerDown}
                  onContextMenu={handlePerimeterContextMenu}
                />
              );
            }
          } else if (annot.type === 'oval') {
            const fillOp = (annot.style.fillOpacity ?? 0.35) * opacity;
            const hasVisibleStroke = borderOp > 0 && sw > 0 && stroke !== 'none';
            if (glowStrokes) {
              shapeGlowSvgBody = (
                <g filter={glowFilterUrl}>
                  <ellipse
                    cx={x + wRaw / 2}
                    cy={y + hRaw / 2}
                    rx={Math.max(1, wRaw / 2)}
                    ry={Math.max(1, hRaw / 2)}
                    {...glowStrokes.outer}
                  />
                  <ellipse
                    cx={x + wRaw / 2}
                    cy={y + hRaw / 2}
                    rx={Math.max(1, wRaw / 2)}
                    ry={Math.max(1, hRaw / 2)}
                    {...glowStrokes.inner}
                  />
                </g>
              );
            }
            shapeSvgBody = (
              <ellipse
                cx={x + wRaw / 2}
                cy={y + hRaw / 2}
                rx={Math.max(1, wRaw / 2)}
                ry={Math.max(1, hRaw / 2)}
                stroke={hasVisibleStroke ? stroke : 'none'}
                strokeWidth={sw}
                strokeDasharray={dashArr}
                strokeOpacity={borderOp}
                fill={fill}
                fillOpacity={fill !== 'none' ? fillOp : 0}
              />
            );
            if (!bypassHit) {
              shapeHitSvgBody = (
                <ellipse
                  data-annot-hit-id={annot.id}
                  cx={x + wRaw / 2}
                  cy={y + hRaw / 2}
                  rx={Math.max(1, wRaw / 2)}
                  ry={Math.max(1, hRaw / 2)}
                  fill={isUnfilled ? 'none' : 'transparent'}
                  stroke="transparent"
                  strokeWidth={perimeterHitStrokeWidth}
                  pointerEvents={isUnfilled ? 'stroke' : 'all'}
                  style={{
                    pointerEvents: isUnfilled ? 'stroke' : 'all',
                    cursor: 'move',
                  }}
                  onPointerEnter={handlePerimeterPointerEnter}
                  onPointerLeave={handlePerimeterPointerLeave}
                  onPointerDown={handlePerimeterPointerDown}
                  onContextMenu={handlePerimeterContextMenu}
                />
              );
            }
          } else if (annot.type === 'cloud') {
            const fillOp = (annot.style.fillOpacity ?? 0.35) * opacity;
            const hasVisibleStroke = borderOp > 0 && sw > 0 && stroke !== 'none';
            const cloudD = buildCloudPath(x, y, wRaw, hRaw);
            if (glowStrokes) {
              shapeGlowSvgBody = (
                <g filter={glowFilterUrl}>
                  <path d={cloudD} strokeLinejoin="round" {...glowStrokes.outer} />
                  <path d={cloudD} strokeLinejoin="round" {...glowStrokes.inner} />
                </g>
              );
            }
            shapeSvgBody = (
              <path
                d={cloudD}
                stroke={hasVisibleStroke ? stroke : 'none'}
                strokeWidth={sw}
                strokeDasharray={dashArr}
                strokeOpacity={borderOp}
                fill={fill}
                fillOpacity={fill !== 'none' ? fillOp : 0}
              />
            );
            if (!bypassHit) {
              shapeHitSvgBody = (
                <path
                  data-annot-hit-id={annot.id}
                  d={cloudD}
                  fill={isUnfilled ? 'none' : 'transparent'}
                  stroke="transparent"
                  strokeWidth={perimeterHitStrokeWidth}
                  pointerEvents={isUnfilled ? 'stroke' : 'all'}
                  style={{
                    pointerEvents: isUnfilled ? 'stroke' : 'all',
                    cursor: 'move',
                  }}
                  onPointerEnter={handlePerimeterPointerEnter}
                  onPointerLeave={handlePerimeterPointerLeave}
                  onPointerDown={handlePerimeterPointerDown}
                  onContextMenu={handlePerimeterContextMenu}
                />
              );
            }
          } else if (annot.type === 'ink' && annot.inkPaths) {
            const strokeColor = stroke === 'none' ? '#2563EB' : stroke;
            if (glowStrokes) {
              shapeGlowSvgBody = (
                <g filter={glowFilterUrl}>
                  {annot.inkPaths.map((path, idx) => (
                    <React.Fragment key={`ink-glow-${idx}`}>
                      <polyline
                        points={path.map((p) => `${p.x * widthPx},${p.y * heightPx}`).join(' ')}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        {...glowStrokes.outer}
                      />
                      <polyline
                        points={path.map((p) => `${p.x * widthPx},${p.y * heightPx}`).join(' ')}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        {...glowStrokes.inner}
                      />
                    </React.Fragment>
                  ))}
                </g>
              );
            }
            shapeSvgBody = annot.inkPaths.map((path, idx) => (
              <polyline
                key={idx}
                points={path.map((p) => `${p.x * widthPx},${p.y * heightPx}`).join(' ')}
                fill="none"
                stroke={strokeColor}
                strokeWidth={sw}
                strokeLinecap="round"
                strokeLinejoin="round"
                opacity={borderOp}
              />
            ));
            if (!bypassHit) {
              shapeHitSvgBody = annot.inkPaths.map((path, idx) => (
                <polyline
                  key={`ink-hit-${idx}`}
                  data-annot-hit-id={annot.id}
                  points={path.map((p) => `${p.x * widthPx},${p.y * heightPx}`).join(' ')}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={Math.max(12, sw + 10)}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  pointerEvents="stroke"
                  style={{ pointerEvents: 'stroke', cursor: 'move' }}
                  onPointerEnter={handlePerimeterPointerEnter}
                  onPointerLeave={handlePerimeterPointerLeave}
                  onPointerDown={handlePerimeterPointerDown}
                  onContextMenu={handlePerimeterContextMenu}
                />
              ));
            }
          }

          return (
            <React.Fragment key={annot.id}>
              {shapeSvgBody && (
                <svg
                  width={widthPx}
                  height={heightPx}
                  viewBox={`0 0 ${widthPx} ${heightPx}`}
                  className="absolute inset-0 pointer-events-none overflow-visible"
                  style={{ zIndex: BASE_TIER_Z.CANVAS.VECTOR_ANNOTATIONS }}
                >
                  {!isExternallyHovered && shapeGlowSvgBody}
                  {shapeSvgBody}
                </svg>
              )}
              {isExternallyHovered && shapeGlowSvgBody && (
                <svg
                  width={widthPx}
                  height={heightPx}
                  viewBox={`0 0 ${widthPx} ${heightPx}`}
                  className="absolute inset-0 pointer-events-none overflow-visible"
                  style={{ zIndex: EXTERNAL_HOVER_GLOW_Z }}
                >
                  {shapeGlowSvgBody}
                </svg>
              )}
              {shapeHitSvgBody && (
                <svg
                  width={widthPx}
                  height={heightPx}
                  viewBox={`0 0 ${widthPx} ${heightPx}`}
                  className="absolute inset-0 pointer-events-none overflow-visible"
                  style={{
                    zIndex: isSelected
                      ? LIFTED_SELECTED_HIT_Z
                      : BASE_TIER_Z.CANVAS.VECTOR_ANNOTATIONS,
                  }}
                >
                  {shapeHitSvgBody}
                </svg>
              )}
              {usesSvgGeometryHit ? (
                isHighlightedSelection ? (
                  <div
                    className="absolute pointer-events-none"
                    style={{
                      boxSizing: 'border-box',
                      left: `${x}px`,
                      top: `${y}px`,
                      width: `${w}px`,
                      height: `${h}px`,
                      zIndex: LIFTED_SELECTED_HIT_Z,
                      boxShadow: boxSelShadow,
                      outline: boxOutlineStyle,
                      outlineOffset: boxOutlineOffset,
                      transition: selectionChromeTransition,
                    }}
                  />
                ) : null
              ) : (
                <div
                  data-annot-hit-id={bypassHit ? undefined : annot.id}
                  className={`absolute ${bypassHit ? 'pointer-events-none' : 'pointer-events-auto'}`}
                  style={{
                    boxSizing: 'border-box',
                    left: `${x}px`,
                    top: `${y}px`,
                    width: `${w}px`,
                    height: `${h}px`,
                    zIndex: isSelected
                      ? LIFTED_SELECTED_HIT_Z
                      : BASE_TIER_Z.CANVAS.VECTOR_ANNOTATIONS,
                    boxShadow: boxShadowStyle,
                    outline: boxOutlineStyle,
                    outlineOffset: boxOutlineOffset,
                    transition: selectionChromeTransition,
                    cursor: bypassHit ? undefined : 'move',
                  }}
                  onPointerEnter={() => {
                    if (!bypassHit) setHoveredAnnotId(annot.id);
                  }}
                  onPointerLeave={() =>
                    setHoveredAnnotId((prev) => (prev === annot.id ? null : prev))
                  }
                  onPointerDown={(e) => startMoveAnnotation(e, annot)}
                  onContextMenu={(e) => triggerAnnotationContextMenu(e, annot, bypassHit)}
                />
              )}
            </React.Fragment>
          );
        }

        // --- Textbox & Callout ---
        if (annot.type === 'textbox' || annot.type === 'callout') {
          const fillOp =
            (annot.style.fillOpacity ?? (annot.type === 'callout' ? 0.95 : 1)) * opacity;
          const geom = resolveRotatedBoxGeometry(annot, baseSize.width, baseSize.height);
          const boxM = computeTextboxBoxMetrics(annot, geom.localWidthPt, geom.localHeightPt);
          const localW = Math.max(TEXTBOX_MIN_SIZE_PT * scale, geom.localWidthPt * scale);
          const localH = Math.max(TEXTBOX_MIN_SIZE_PT * scale, geom.localHeightPt * scale);
          const localLeft = geom.centerXPt * scale - localW / 2;
          const localTop = geom.centerYPt * scale - localH / 2;
          const rotDeg = geom.rotationCwDeg;

          let calloutLeaderSvg: React.ReactNode = null;
          let calloutLeaderExternalGlowSvg: React.ReactNode = null;
          let calloutLeaderHits: React.ReactNode = null;
          if (
            annot.type === 'callout' &&
            annot.pointerX !== undefined &&
            annot.pointerY !== undefined
          ) {
            const px = annot.pointerX * widthPx;
            const py = annot.pointerY * heightPx;
            const svgBoxMidX = x + wRaw / 2;
            const svgBoxMidY = y + hRaw / 2;
            const svgAnchorX = px < svgBoxMidX ? x : x + wRaw;
            const svgAnchorY = svgBoxMidY;
            const svgKneeX = svgAnchorX + (px < svgBoxMidX ? -14 * scale : 14 * scale);
            const leaderColor = stroke === 'none' ? '#DC2626' : stroke;
            const calloutSwPt = annot.style.strokeWidth ?? 1.5;
            const angle = Math.atan2(py - svgAnchorY, px - svgKneeX);
            const calloutGlowGroup =
              glow && glowStrokes ? (
                <g filter={glowFilterUrl}>
                  <polyline
                    points={`${svgAnchorX},${svgAnchorY} ${svgKneeX},${svgAnchorY} ${px},${py}`}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    {...glowStrokes.outer}
                  />
                  <polyline
                    points={`${svgAnchorX},${svgAnchorY} ${svgKneeX},${svgAnchorY} ${px},${py}`}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    {...glowStrokes.inner}
                  />
                  {renderSvgLineCap(
                    `${annot.id}-callout-tip-glow-outer`,
                    px,
                    py,
                    angle,
                    'closed-arrow',
                    'edge',
                    leaderColor,
                    calloutSwPt,
                    scale,
                    1,
                    { color: HOVER_GLOW_OUTER_COLOR, expandPx: glow.capOuterExpandPx }
                  )}
                  {renderSvgLineCap(
                    `${annot.id}-callout-tip-glow-inner`,
                    px,
                    py,
                    angle,
                    'closed-arrow',
                    'edge',
                    leaderColor,
                    calloutSwPt,
                    scale,
                    1,
                    { color: HOVER_GLOW_INNER_COLOR, expandPx: glow.capInnerExpandPx }
                  )}
                </g>
              ) : null;

            calloutLeaderSvg = (
              <svg
                width={widthPx}
                height={heightPx}
                viewBox={`0 0 ${widthPx} ${heightPx}`}
                className="absolute inset-0 pointer-events-none overflow-visible"
                style={{
                  zIndex: BASE_TIER_Z.CANVAS.VECTOR_ANNOTATIONS,
                  opacity: htmlWrapperDimOpacity,
                }}
              >
                {!isExternallyHovered && calloutGlowGroup}
                <polyline
                  points={`${svgAnchorX},${svgAnchorY} ${svgKneeX},${svgAnchorY} ${px},${py}`}
                  fill="none"
                  stroke={leaderColor}
                  strokeWidth={sw}
                  opacity={borderOp}
                />
                {renderSvgLineCap(
                  `${annot.id}-callout-tip`,
                  px,
                  py,
                  angle,
                  'closed-arrow',
                  'edge',
                  leaderColor,
                  calloutSwPt,
                  scale,
                  borderOp
                )}
              </svg>
            );

            if (isExternallyHovered && calloutGlowGroup) {
              calloutLeaderExternalGlowSvg = (
                <svg
                  width={widthPx}
                  height={heightPx}
                  viewBox={`0 0 ${widthPx} ${heightPx}`}
                  className="absolute inset-0 pointer-events-none overflow-visible"
                  style={{ zIndex: EXTERNAL_HOVER_GLOW_Z }}
                >
                  {calloutGlowGroup}
                </svg>
              );
            }

            const hitBoxMidX = x + w / 2;
            const hitBoxMidY = y + h / 2;
            const hitAnchorX = px < hitBoxMidX ? x : x + w;
            const hitAnchorY = hitBoxMidY;
            const hitKneeX = hitAnchorX + (px < hitBoxMidX ? -14 * scale : 14 * scale);
            const segs = [
              { x1: hitAnchorX, y1: hitAnchorY, x2: hitKneeX, y2: hitAnchorY },
              { x1: hitKneeX, y1: hitAnchorY, x2: px, y2: py },
            ];
            const hitHalf = Math.max(7, (calloutSwPt * scale) / 2 + 4);
            calloutLeaderHits = segs.map((seg, sIdx) => {
              const segLen = Math.max(6, Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1));
              const segDeg = (Math.atan2(seg.y2 - seg.y1, seg.x2 - seg.x1) * 180) / Math.PI;
              return (
                <div
                  key={`${annot.id}-callout-hit-${sIdx}`}
                  data-annot-hit-id={bypassHit ? undefined : annot.id}
                  className={`absolute ${
                    bypassHit ? 'pointer-events-none' : 'pointer-events-auto cursor-move'
                  }`}
                  style={{
                    left: `${seg.x1}px`,
                    top: `${seg.y1 - hitHalf}px`,
                    width: `${segLen}px`,
                    height: `${hitHalf * 2}px`,
                    transformOrigin: `0 ${hitHalf}px`,
                    transform: `rotate(${segDeg}deg)`,
                    zIndex: isSelected
                      ? LIFTED_SELECTED_HIT_Z
                      : BASE_TIER_Z.CANVAS.VECTOR_ANNOTATIONS,
                  }}
                  onPointerEnter={() => {
                    if (!bypassHit) setHoveredAnnotId(annot.id);
                  }}
                  onPointerLeave={() =>
                    setHoveredAnnotId((prev) => (prev === annot.id ? null : prev))
                  }
                  onPointerDown={(e) => startMoveAnnotation(e, annot)}
                  onContextMenu={(e) => triggerAnnotationContextMenu(e, annot, bypassHit)}
                />
              );
            });
          }

          const renderLiftedTextboxHit =
            isSelected && !isEditing && !bypassHit && !isNonFormLockedOrDimmedInFormMode;

          return (
            <React.Fragment key={annot.id}>
              {calloutLeaderSvg}
              {calloutLeaderExternalGlowSvg}
              {calloutLeaderHits}
              <div
                data-annot-hit-id={bypassHit ? undefined : annot.id}
                data-rich-text-editing-annot={isEditing ? annot.id : undefined}
                className={`absolute ${bypassHit ? 'pointer-events-none' : 'pointer-events-auto'}`}
                style={{
                  boxSizing: 'border-box',
                  display: 'flex',
                  flexDirection: 'column',
                  overflow: 'visible',
                  left: `${localLeft}px`,
                  top: `${localTop}px`,
                  width: `${localW}px`,
                  height: `${localH}px`,
                  zIndex: isEditing
                    ? LIFTED_SELECTED_HIT_Z
                    : BASE_TIER_Z.CANVAS.VECTOR_ANNOTATIONS,
                  opacity: htmlWrapperDimOpacity,
                  boxShadow: renderLiftedTextboxHit
                    ? !isExternallyHovered
                      ? htmlHoverGlow
                      : undefined
                    : !isExternallyHovered
                    ? boxShadowStyle
                    : boxSelShadow,
                  outline: renderLiftedTextboxHit ? undefined : boxOutlineStyle,
                  outlineOffset: renderLiftedTextboxHit ? undefined : boxOutlineOffset,
                  transition: selectionChromeTransition,
                  transform: rotDeg ? `rotate(${rotDeg}deg)` : undefined,
                  transformOrigin: 'center center',
                  border:
                    boxM.borderPt > 0
                      ? `${boxM.borderPt * scale}px ${
                          annot.style.lineStyle === 'dashed'
                            ? 'dashed'
                            : annot.style.lineStyle === 'dotted'
                            ? 'dotted'
                            : 'solid'
                        } ${toRgba(annot.style.strokeColor, borderOp) || annot.style.strokeColor}`
                      : undefined,
                  backgroundColor: hasFill ? toRgba(annot.style.fillColor, fillOp) : undefined,
                  padding: boxM.innerPaddingPt > 0 ? `${boxM.innerPaddingPt * scale}px` : '0px',
                  cursor: bypassHit
                    ? undefined
                    : isDocumentReadOnly
                    ? 'default'
                    : isEditing
                    ? 'text'
                    : 'move',
                }}
                onPointerEnter={() => {
                  if (!bypassHit) setHoveredAnnotId(annot.id);
                }}
                onPointerLeave={() =>
                  setHoveredAnnotId((prev) => (prev === annot.id ? null : prev))
                }
                onPointerDown={(e) => startMoveAnnotation(e, annot)}
                onDoubleClick={(e) => {
                  if (bypassHit || isDocumentReadOnly) return;
                  e.stopPropagation();
                  onSelectAnnotations([annot.id]);
                  setEditingAnnotId(annot.id);
                }}
                onContextMenu={(e) => triggerAnnotationContextMenu(e, annot, bypassHit)}
              >
                <RichTextInlineEditor
                  annot={annot}
                  scale={scale}
                  fitScale={1}
                  pageWidthPt={baseSize.width}
                  pageHeightPt={baseSize.height}
                  forceWrap={
                    annot.type === 'textbox' && Boolean(toolSnapSettings.textbox?.circleSnapEnabled)
                  }
                  isEditing={isEditing}
                  selectableText={
                    textSelectIncludeTextAnnots &&
                    activeTool === 'text-select' &&
                    !isColumnSelectArmed &&
                    !isEditing &&
                    annot.type === 'textbox'
                  }
                  onTextSelectPointerDown={() => {
                    if (selectedAnnotationIds.length > 0) {
                      onSelectAnnotations([]);
                    }
                  }}
                  focusNonce={
                    focusTextareaRequest?.annotId === annot.id ? focusTextareaRequest.nonce : null
                  }
                  restoreFocusNonce={isEditing ? restoreRichTextFocusNonce : null}
                  onCommit={(nextText, nextRuns) => {
                    const textboxSquareMode = Boolean(toolSnapSettings.textbox?.circleSnapEnabled);
                    const nextSquareWrap =
                      annot.type === 'textbox'
                        ? textboxSquareMode
                          ? true
                          : annot.style.autoGrowRight
                          ? false
                          : annot.squareWrap
                        : annot.squareWrap;
                    const candidate: PdfAnnotation = {
                      ...annot,
                      text: nextText,
                      runs: nextRuns,
                      ...(annot.type === 'textbox' ? { squareWrap: nextSquareWrap } : {}),
                    };
                    const growPatch = computeTextboxAutoGrowPatch(
                      candidate,
                      baseSize.width,
                      baseSize.height,
                      annot.type === 'textbox' && textboxSquareMode,
                      {
                        enabled: Boolean(printMarginSettings.respectPrintMargins),
                        marginsPt: resolvedPrintMarginsPt,
                      }
                    );
                    if (annot.type === 'textbox' && printMarginSettings.respectPrintMargins) {
                      const nextCandidate: PdfAnnotation = {
                        ...candidate,
                        ...(growPatch || {}),
                      };
                      const bumps = detectTextboxPrintMarginBumps(
                        nextCandidate,
                        baseSize.width,
                        baseSize.height,
                        resolvedPrintMarginsPt,
                        1.5
                      );
                      setAutoGrowMarginBumps(bumps);
                    } else {
                      setAutoGrowMarginBumps((prev) => (prev.length > 0 ? [] : prev));
                    }
                    if (annot.type === 'textbox' && annot.style.autoGrowRight && growPatch) {
                      textboxAutoGrowExpandedInSessionRef.current = annot.id;
                    }
                    if (textEditHistoryRecordedRef.current !== annot.id) {
                      onBeginAnnotationEdit?.();
                      textEditHistoryRecordedRef.current = annot.id;
                    }
                    onUpdateAnnotation(
                      annot.id,
                      {
                        text: nextText,
                        runs: nextRuns,
                        ...(annot.type === 'textbox' ? { squareWrap: nextSquareWrap } : {}),
                        ...(growPatch || {}),
                      },
                      { skipHistory: true }
                    );
                  }}
                  onExit={() => {
                    if (textEditHistoryRecordedRef.current === annot.id) {
                      textEditHistoryRecordedRef.current = null;
                    }
                    if (textboxAutoGrowExpandedInSessionRef.current === annot.id) {
                      textboxAutoGrowExpandedInSessionRef.current = null;
                      const latestAnnot =
                        pageAnnotationsRef.current.find((a) => a.id === annot.id) || annot;
                      const trimPatch = computeTextboxAutoGrowBlurTrimPatch(
                        latestAnnot,
                        baseSize.width,
                        baseSize.height
                      );
                      if (trimPatch) {
                        onUpdateAnnotation(annot.id, trimPatch, { skipHistory: true });
                      }
                    }
                    setAutoGrowMarginBumps((prev) => (prev.length > 0 ? [] : prev));
                    setEditingAnnotId((cur) => (cur === annot.id ? null : cur));
                  }}
                  onManualEdit={() => onManualTextEdit(annot.id)}
                  onSelectionChange={onRichTextSelectionChange}
                  onShortcut={(kind, sel) => onRichTextShortcut(annot.id, kind, sel)}
                  onSanitizationNotice={onSanitizationNotice}
                />
              </div>
              {isExternallyHovered && !isEditing && htmlHoverGlow && (
                <div
                  className="absolute pointer-events-none"
                  style={{
                    boxSizing: 'border-box',
                    left: `${localLeft}px`,
                    top: `${localTop}px`,
                    width: `${localW}px`,
                    height: `${localH}px`,
                    zIndex: EXTERNAL_HOVER_GLOW_Z,
                    boxShadow: htmlHoverGlow,
                    transform: rotDeg ? `rotate(${rotDeg}deg)` : undefined,
                    transformOrigin: 'center center',
                  }}
                />
              )}
              {renderLiftedTextboxHit && (
                <div
                  className="absolute pointer-events-auto"
                  style={{
                    boxSizing: 'border-box',
                    left: `${localLeft}px`,
                    top: `${localTop}px`,
                    width: `${localW}px`,
                    height: `${localH}px`,
                    zIndex: LIFTED_SELECTED_HIT_Z,
                    boxShadow: boxSelShadow,
                    outline: boxOutlineStyle,
                    outlineOffset: boxOutlineOffset,
                    transition: selectionChromeTransition,
                    transform: rotDeg ? `rotate(${rotDeg}deg)` : undefined,
                    transformOrigin: 'center center',
                    cursor: isDocumentReadOnly ? 'default' : 'move',
                  }}
                  onPointerEnter={() => setHoveredAnnotId(annot.id)}
                  onPointerLeave={() =>
                    setHoveredAnnotId((prev) => (prev === annot.id ? null : prev))
                  }
                  onPointerDown={(e) => startMoveAnnotation(e, annot)}
                  onDoubleClick={(e) => {
                    if (isDocumentReadOnly) return;
                    e.stopPropagation();
                    onSelectAnnotations([annot.id]);
                    setEditingAnnotId(annot.id);
                  }}
                  onContextMenu={(e) => triggerAnnotationContextMenu(e, annot, bypassHit)}
                />
              )}
            </React.Fragment>
          );
        }

        // --- Typewriter, Form Fields (Text, Checkbox, Radio, Dropdown, ListBox, Button), Signature & Stamp ---
        const isTypewriter = annot.type === 'typewriter';
        const isFormField = isFormFieldType(annot.type);
        const isCheckboxOrRadio = annot.type === 'form-checkbox' || annot.type === 'form-radio';
        const isRadioField = annot.type === 'form-radio';
        const isDropdownField = annot.type === 'form-dropdown';
        const isListboxField = annot.type === 'form-listbox';
        const isButtonField = annot.type === 'form-button';
        const isSignatureField = annot.type === 'form-signature';
        const symbolDef = annot.stampSymbolId ? getStampSymbolById(annot.stampSymbolId) : undefined;
        const fillOp = (annot.style.fillOpacity ?? 0) * opacity;
        const isTextFieldCurrentlyFocused =
          focusedFormFieldId === annot.id || (!isFormMode && focusedFillFormFieldId === annot.id);
        const isEditingOrFocusedTextField = isFormMode
          ? isTextFieldCurrentlyFocused && isEditing
          : isTextFieldCurrentlyFocused;
        const hasActiveFormatRule =
          annot.type === 'form-textfield' &&
          !annot.formField?.password &&
          Boolean(annot.formField?.formatRule && annot.formField.formatRule.kind !== 'none');
        const formMeasureText =
          annot.type === 'form-textfield'
            ? (() => {
                const realOrDefaultText = annot.text || annot.formField?.defaultValue || '';
                const rawMeasure = realOrDefaultText || (isFormMode ? 'Sample' : '');
                if (hasActiveFormatRule && !isEditingOrFocusedTextField && realOrDefaultText) {
                  return formatFormFieldValue(realOrDefaultText, annot.formField?.formatRule);
                }
                return rawMeasure;
              })()
            : isButtonField
            ? annot.formField?.buttonCaption ?? ''
            : isDropdownField
            ? (() => {
                const rawVal = annot.text || annot.formField?.defaultValue || '';
                const matched = (annot.formField?.options || []).find(
                  (o) => (o.exportValue ?? o.label) === rawVal || o.label === rawVal
                );
                if (matched) return matched.label;
                if (rawVal) return rawVal;
                return isFormMode
                  ? annot.formField?.options?.[0]?.label || 'Sample'
                  : '';
              })()
            : '';
        const isFormAutoShrink =
          Boolean(annot.formField?.shrinkToFit) || annot.style.fontSize === 0;
        const isFormMultilineText =
          annot.type === 'form-textfield' && Boolean(annot.formField?.multiline);
        const formFontSizePt =
          annot.type === 'form-textfield' || isDropdownField || isButtonField
            ? computeFormFieldFontSizePt({
                text: formMeasureText,
                boxWidthPt: Math.max(
                  12,
                  annot.width * baseSize.width - (isDropdownField ? 14 : isButtonField ? 8 : 0)
                ),
                boxHeightPt: annot.height * baseSize.height,
                maxFontSizePt:
                  annot.style.fontSize && annot.style.fontSize > 0
                    ? annot.style.fontSize
                    : isFormAutoShrink
                    ? 0
                    : 11,
                shrinkToFit: isFormAutoShrink,
                multiline: isFormMultilineText,
                borderWidthPt: getEffectiveFieldBorderWidthPt(annot.style),
                lineHeight: isFormAutoShrink && isFormMultilineText ? 1.12 : 1.15,
                fontFamily: annot.style.fontFamily,
                fontWeight: annot.style.fontWeight === 'bold' ? 'bold' : 'normal',
                fontStyle: annot.style.fontStyle === 'italic' ? 'italic' : 'normal',
              })
            : isListboxField
            ? Boolean(annot.formField?.shrinkToFit) || !annot.style.fontSize
              ? Math.max(
                  6,
                  Math.min(
                    11,
                    (annot.height * baseSize.height - 4) /
                      Math.max(1, (annot.formField?.options?.length || 3) * 1.25)
                  )
                )
              : annot.style.fontSize
            : annot.style.fontSize || 12;

        const twLocal = isTypewriter
          ? resolveTypewriterLocalSizePt(annot, baseSize.width, baseSize.height)
          : null;
        const twAutoShrink = isTypewriter ? isTypewriterAutoShrinkEnabled(annot) : false;
        const typewriterFitScale =
          isTypewriter && twLocal
            ? computeTypewriterFitScale(annot, twLocal.localWidthPt, twLocal.localHeightPt)
            : 1;
        const useAutoLegacyTypewriterHeight =
          isTypewriter && twAutoShrink && !annot.typewriterShrinkToFit && !isEditing;

        const isAppearanceStamp =
          (annot.type === 'image-stamp' || annot.type === 'signature') &&
          Boolean(annot.appearancePdfBase64);
        const appRotDeg = isAppearanceStamp ? normalizeTypewriterRotationDeg(annot.rotation) : 0;
        const appSwapLocal = isAppearanceStamp && (appRotDeg === 90 || appRotDeg === 270);
        const twRotDeg = twLocal ? twLocal.rotDeg : 0;
        const twRawLocalW =
          twLocal && (twRotDeg === 90 || twRotDeg === 270) ? hRaw : wRaw;
        const twRawLocalH =
          twLocal && (twRotDeg === 90 || twRotDeg === 270) ? wRaw : hRaw;
        const twCx = (annot.x + annot.width / 2) * widthPx;
        const twCy = (annot.y + annot.height / 2) * heightPx;
        const divLeft =
          isTypewriter && twRotDeg !== 0
            ? twCx - twRawLocalW / 2
            : appSwapLocal
            ? twCx - hRaw / 2
            : x;
        const divTop =
          isTypewriter && twRotDeg !== 0
            ? twCy - twRawLocalH / 2
            : appSwapLocal
            ? twCy - wRaw / 2
            : y;
        const divWidth =
          isTypewriter && twRotDeg !== 0
            ? Math.max(4, twRawLocalW)
            : appSwapLocal
            ? Math.max(12, hRaw)
            : w;
        const divMinOrFixedH =
          isTypewriter && twRotDeg !== 0
            ? Math.max(4, twRawLocalH)
            : appSwapLocal
            ? Math.max(12, wRaw)
            : h;
        const twEditingMinHPx =
          isTypewriter && isEditing && twAutoShrink && !annot.typewriterShrinkToFit && twRotDeg === 0
            ? (measureTypewriterContentAtScale1Pt(annot).contentH +
                getTypewriterPaddingPt(annot.style) * 2 +
                getTypewriterBorderPt(annot.style) * 2) *
              scale
            : divMinOrFixedH;
        const divTransform = isTypewriter
          ? twRotDeg
            ? `rotate(${twRotDeg}deg)`
            : undefined
          : annot.rotation
          ? `rotate(${annot.rotation}deg)`
          : undefined;
        const divTransformOrigin =
          isTypewriter && twRotDeg !== 0
            ? `${twRawLocalW / 2}px ${twRawLocalH / 2}px`
            : appSwapLocal
            ? `${hRaw / 2}px ${wRaw / 2}px`
            : undefined;
        const annotMixBlendMode = pdfBlendModeToCss(annot.style.blendMode);
        const formAlignItems = isFormField
          ? (annot.type === 'form-textfield' && annot.formField?.multiline) || isListboxField
            ? 'flex-start'
            : 'center'
          : undefined;
        const formJustifyContent =
          isCheckboxOrRadio || isButtonField || isSignatureField ? 'center' : undefined;

        const trimmedFieldName = isFormField ? (annot.fieldName || '').trim() : '';
        const fieldLinkCount =
          isFormField && trimmedFieldName ? fieldNameCountMap.get(trimmedFieldName) || 1 : 1;
        const isLinkedFormField = isFormField && fieldLinkCount >= 2;
        const isFormFieldHovered =
          isFormField && (hoveredFormFieldId === annot.id || isHoveredBody);
        const isFormFieldFocused =
          isFormField &&
          (focusedFormFieldId === annot.id || (!isFormMode && focusedFillFormFieldId === annot.id));
        const isEditableDropdownPopoverOpen =
          isDropdownField && Boolean(annot.formField?.allowCustomText) && openEditableDropdownId === annot.id;
        const isLinkedTwinHighlighted =
          isFormMode &&
          isLinkedFormField &&
          !isSelected &&
          !isFormFieldHovered &&
          activeLinkedFieldNames.has(trimmedFieldName);

        const effectiveFormBorderWidthPt =
          annot.formField?.borderWidth ?? annot.style.strokeWidth ?? 0;
        const hasAuthorFormBorder =
          isFormField &&
          Boolean(annot.style.strokeColor) &&
          annot.style.strokeColor !== 'transparent' &&
          effectiveFormBorderWidthPt > 0 &&
          (annot.style.borderOpacity ?? 1) > 0;
        const hasAuthorFormFill =
          isFormField &&
          Boolean(annot.style.fillColor) &&
          annot.style.fillColor !== 'transparent' &&
          (annot.style.fillOpacity ?? 0) > 0;
        const authorFormBorderPx = hasAuthorFormBorder
          ? Math.max(1, effectiveFormBorderWidthPt * scale)
          : 0;
        const resolvedFormBorderStyle: FormBorderStyle =
          annot.formField?.borderStyle ??
          (annot.style.lineStyle === 'dashed' ? 'dashed' : 'solid');
        const cssAuthorBorderStyle =
          resolvedFormBorderStyle === 'dashed'
            ? 'dashed'
            : resolvedFormBorderStyle === 'beveled'
              ? 'outset'
              : resolvedFormBorderStyle === 'inset'
                ? 'inset'
                : 'solid';
        const authorFormBorderColor = hasAuthorFormBorder
          ? toRgba(annot.style.strokeColor, borderOp) || annot.style.strokeColor
          : undefined;
        const authorFormFillColor = hasAuthorFormFill
          ? toRgba(annot.style.fillColor, fillOp) || annot.style.fillColor
          : undefined;
        const buildAuthorBorderCssProps = (): React.CSSProperties => {
          if (!hasAuthorFormBorder || !authorFormBorderColor) return {};
          if (resolvedFormBorderStyle === 'underline') {
            return {
              borderTop: 'none',
              borderLeft: 'none',
              borderRight: 'none',
              borderBottom: `${authorFormBorderPx}px solid ${authorFormBorderColor}`,
            };
          }
          return {
            borderWidth: `${authorFormBorderPx}px`,
            borderStyle: cssAuthorBorderStyle,
            borderColor: authorFormBorderColor,
          };
        };
        const isHiddenOrNoViewInFormMode =
          isFormField &&
          isFormMode &&
          Boolean(annot.formField?.hidden || annot.formField?.noView);

        let formFieldStyleOverrides: React.CSSProperties = {};
        if (isFormField) {
          const isReadOnly = Boolean(
            isDocumentReadOnly ||
              annot.formField?.readOnly ||
              (isSignatureField && annot.formField?.isSigned)
          );
          const hasTextVal = isCheckboxOrRadio
            ? Boolean(annot.formField?.checked)
            : isSignatureField
            ? Boolean(annot.formField?.isSigned || signatureCoveredTextFieldIds.has(annot.id))
            : isListboxField
            ? Boolean(
                (annot.formField?.multiSelect &&
                  Array.isArray(annot.formField?.selectedValues) &&
                  annot.formField.selectedValues.length > 0) ||
                  (annot.text && annot.text.length > 0)
              )
            : Boolean(annot.text && annot.text.length > 0);
          const isRadioGroupSatisfied =
            isRadioField && trimmedFieldName ? checkedRadioGroupNames.has(trimmedFieldName) : hasTextVal;
          const isRequiredEmpty =
            !isButtonField &&
            Boolean(annot.formField?.required) &&
            (isRadioField ? !isRadioGroupSatisfied : !hasTextVal);
          const formCornerRadiusPx = isRadioField
            ? '9999px'
            : hasAuthorFormBorder &&
                (resolvedFormBorderStyle === 'underline' ||
                  resolvedFormBorderStyle === 'beveled' ||
                  resolvedFormBorderStyle === 'inset')
              ? '0px'
              : `${Math.max(1.5, Math.min(3.5, 3 * scale))}px`;

          if (isFormMode) {
            // 2. Form Creation Mode Visuals ("WYSIWYG Layout Blueprint")
            // Keep border width constant at 1px when !hasAuthorFormBorder so selecting/editing
            // never shifts the inner content box horizontally or vertically.
            const ringWidthPx = isSelected ? 2 : 1;
            const normalRingColor = toRgba(tempFormFieldColor, 0.9 * opacity) || tempFormFieldColor;
            const ringColor =
              isSelected && !isPendingDeselect
                ? tempFormFieldColor
                : isPendingDeselect
                ? 'rgba(100, 116, 139, 0.32)'
                : normalRingColor;
            const formModeOutlineStyle = isHiddenOrNoViewInFormMode ? 'dashed' : 'solid';
            const selectedGlow = isPendingDeselect
              ? 'rgba(100, 116, 139, 0.08)'
              : toRgba(tempFormFieldColor, 0.25) || 'rgba(59, 130, 246, 0.25)';
            formFieldStyleOverrides = {
              display: 'flex',
              alignItems: formAlignItems,
              justifyContent: formJustifyContent,
              overflow: 'visible',
              lineHeight: 0,
              borderRadius: isRadioField ? '9999px' : undefined,
              backgroundColor: hasAuthorFormFill ? authorFormFillColor : 'transparent',
              ...(hasAuthorFormBorder
                ? buildAuthorBorderCssProps()
                : {
                    border: `1px ${formModeOutlineStyle} ${
                      isPendingDeselect ? normalRingColor : ringColor
                    }`,
                  }),
              outline: isLinkedTwinHighlighted
                ? `2px dashed ${tempFormFieldColor}`
                : hasAuthorFormBorder
                ? `${ringWidthPx}px ${formModeOutlineStyle} ${ringColor}`
                : boxOutlineStyle,
              outlineOffset: isLinkedTwinHighlighted
                ? '1px'
                : hasAuthorFormBorder
                ? '0px'
                : boxOutlineOffset,
              boxShadow: isLinkedTwinHighlighted
                ? `0 0 0 3px ${toRgba(tempFormFieldColor, 0.22) || 'rgba(59, 130, 246, 0.22)'}`
                : isSelected
                ? isPendingDeselect
                  ? `0 0 0 2px ${selectedGlow}`
                  : hasAuthorFormBorder
                  ? `0 0 0 2px ${selectedGlow}`
                  : `inset 0 0 0 1px ${ringColor}, 0 0 0 2px ${selectedGlow}`
                : boxShadowStyle,
              transition: selectionChromeTransition,
            };
          } else if (isButtonField) {
            // 1D. Clickable Pushbuttons in Fill Mode: transparent hotspot when unstyled & uncaptioned, crisp tactile button otherwise
            const buttonCaptionTrimmed = (annot.formField?.buttonCaption ?? '').trim();
            const isTransparentHotspotButton =
              !hasAuthorFormFill && !hasAuthorFormBorder && !buttonCaptionTrimmed;
            const useNeutralFallback =
              !hasAuthorFormFill && !hasAuthorFormBorder && !isTransparentHotspotButton;
            formFieldStyleOverrides = {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              overflow: 'clip',
              lineHeight: 0,
              borderRadius: formCornerRadiusPx,
              backgroundColor: hasAuthorFormFill
                ? authorFormFillColor
                : useNeutralFallback
                ? isFormFieldHovered && !isReadOnly
                  ? '#E2E8F0'
                  : '#F1F5F9'
                : 'transparent',
              ...(hasAuthorFormBorder
                ? buildAuthorBorderCssProps()
                : useNeutralFallback
                ? {
                    border: `1px solid ${
                      isFormFieldFocused
                        ? tempFormFieldColor
                        : isFormFieldHovered && !isReadOnly
                        ? '#94A3B8'
                        : '#CBD5E1'
                    }`,
                  }
                : { border: 'none' }),
              boxShadow: isReadOnly
                ? 'none'
                : isFormFieldFocused
                ? `0 0 0 2px ${
                    toRgba(tempFormFieldColor, 0.32 * opacity) || 'rgba(59, 130, 246, 0.32)'
                  }${isTransparentHotspotButton ? '' : ', 0 1px 2px rgba(15, 23, 42, 0.08)'}`
                : useNeutralFallback
                ? '0 1px 2px rgba(15, 23, 42, 0.08)'
                : isFormFieldHovered
                ? isTransparentHotspotButton
                  ? `0 0 0 1px ${
                      toRgba(tempFormFieldColor, 0.45 * opacity) || 'rgba(59, 130, 246, 0.45)'
                    }`
                  : '0 0 0 1px rgba(15, 23, 42, 0.22)'
                : 'none',
              outline: 'none',
            };
          } else if (isReadOnly) {
            // 1A. Read-Only fields in Fill Mode: completely flat, no temporary tint/border/hover
            formFieldStyleOverrides = {
              display: 'flex',
              alignItems: formAlignItems,
              justifyContent: formJustifyContent,
              overflow: 'clip',
              lineHeight: 0,
              borderRadius: isRadioField ? '9999px' : undefined,
              backgroundColor: hasAuthorFormFill ? authorFormFillColor : 'transparent',
              ...(hasAuthorFormBorder ? buildAuthorBorderCssProps() : { border: 'none' }),
              boxShadow: 'none',
              outline: 'none',
            };
          } else if (
            !isFormMode &&
            signatureCoveredTextFieldIds.has(annot.id) &&
            !isFormFieldFocused &&
            !isFormFieldHovered
          ) {
            // 1E. Empty text field covered by a signature in Fill Mode: dynamically suppress Fill-Mode tint & border without mutating PDF hidden flag
            formFieldStyleOverrides = {
              display: 'flex',
              alignItems: formAlignItems,
              overflow: 'clip',
              lineHeight: 0,
              borderRadius: formCornerRadiusPx,
              backgroundColor: 'transparent',
              backgroundImage: 'none',
              border: 'none',
              boxShadow: 'none',
              outline: 'none',
            };
          } else if (hasAuthorFormBorder || hasAuthorFormFill) {
            // 1C. Editable fields WITH explicit author border or background: preserve author design underneath + subtle rounded corner + hover/focus ring
            const emptyTopTint =
              toRgba(tempFormFieldColor, 0.16 * opacity) || 'rgba(59, 130, 246, 0.16)';
            const emptyBottomTint =
              toRgba(tempFormFieldColor, 0.10 * opacity) || 'rgba(59, 130, 246, 0.10)';
            const filledTopTint =
              toRgba(tempFormFieldColor, 0.08 * opacity) || 'rgba(59, 130, 246, 0.08)';
            const filledBottomTint =
              toRgba(tempFormFieldColor, 0.05 * opacity) || 'rgba(59, 130, 246, 0.05)';
            const fallbackBgGradient = isFormFieldFocused
              ? 'none'
              : isFormFieldHovered
              ? 'linear-gradient(180deg, rgba(15, 23, 42, 0.075) 0%, rgba(15, 23, 42, 0.025) 100%)'
              : hasTextVal
              ? `linear-gradient(180deg, ${filledTopTint} 0%, ${filledBottomTint} 100%)`
              : `linear-gradient(180deg, ${emptyTopTint} 0%, ${emptyBottomTint} 100%)`;

            const focusOrHoverRing = isFormFieldFocused
              ? `0 0 0 2px ${toRgba(tempFormFieldColor, 0.26 * opacity) || 'rgba(59, 130, 246, 0.26)'}`
              : isFormFieldHovered
              ? '0 0 0 1px rgba(15, 23, 42, 0.28)'
              : isRequiredEmpty
              ? '0 0 0 1px rgba(239, 68, 68, 0.55)'
              : '';
            const innerRecessedShadow = isFormFieldFocused
              ? 'inset 0 2px 3px rgba(15, 23, 42, 0.14)'
              : isFormFieldHovered
              ? 'inset 0 2px 4px rgba(15, 23, 42, 0.18), inset 0 1px 1px rgba(15, 23, 42, 0.12)'
              : hasTextVal
              ? 'inset 0 1px 2px rgba(15, 23, 42, 0.06)'
              : 'inset 0 2px 3px rgba(15, 23, 42, 0.12), inset 0 1px 0 rgba(15, 23, 42, 0.08)';
            const shadowParts = [focusOrHoverRing, innerRecessedShadow].filter(Boolean);

            const borderProps: React.CSSProperties = hasAuthorFormBorder
              ? buildAuthorBorderCssProps()
              : isFormFieldFocused
              ? { border: `1px solid ${tempFormFieldColor}` }
              : isFormFieldHovered
              ? {
                  borderWidth: '1px',
                  borderStyle: 'solid',
                  borderTopColor: 'rgba(15, 23, 42, 0.44)',
                  borderLeftColor: 'rgba(15, 23, 42, 0.28)',
                  borderRightColor: 'rgba(15, 23, 42, 0.28)',
                  borderBottomColor: 'rgba(15, 23, 42, 0.20)',
                }
              : isRequiredEmpty
              ? { border: '1px solid rgba(239, 68, 68, 0.55)' }
              : hasTextVal
              ? {
                  borderWidth: '1px',
                  borderStyle: 'solid',
                  borderTopColor:
                    toRgba(tempFormFieldColor, 0.36 * opacity) || 'rgba(59, 130, 246, 0.36)',
                  borderLeftColor:
                    toRgba(tempFormFieldColor, 0.26 * opacity) || 'rgba(59, 130, 246, 0.26)',
                  borderRightColor:
                    toRgba(tempFormFieldColor, 0.26 * opacity) || 'rgba(59, 130, 246, 0.26)',
                  borderBottomColor:
                    toRgba(tempFormFieldColor, 0.22 * opacity) || 'rgba(59, 130, 246, 0.22)',
                }
              : {
                  borderWidth: '1px',
                  borderStyle: 'solid',
                  borderTopColor:
                    toRgba(tempFormFieldColor, 0.72 * opacity) || 'rgba(59, 130, 246, 0.72)',
                  borderLeftColor:
                    toRgba(tempFormFieldColor, 0.52 * opacity) || 'rgba(59, 130, 246, 0.52)',
                  borderRightColor:
                    toRgba(tempFormFieldColor, 0.52 * opacity) || 'rgba(59, 130, 246, 0.52)',
                  borderBottomColor:
                    toRgba(tempFormFieldColor, 0.44 * opacity) || 'rgba(59, 130, 246, 0.44)',
                };

            formFieldStyleOverrides = {
              display: 'flex',
              alignItems: formAlignItems,
              overflow: 'clip',
              lineHeight: 0,
              borderRadius: formCornerRadiusPx,
              backgroundColor: hasAuthorFormFill
                ? authorFormFillColor
                : isFormFieldFocused
                ? 'rgba(15, 23, 42, 0.02)'
                : 'transparent',
              backgroundImage: fallbackBgGradient,
              ...borderProps,
              boxShadow: shadowParts.join(', '),
              outline: 'none',
            };
          } else {
            // 1B. Editable fields WITHOUT explicit author border/background
            if (isFormFieldFocused) {
              formFieldStyleOverrides = {
                display: 'flex',
                alignItems: formAlignItems,
                overflow: 'clip',
                lineHeight: 0,
                borderRadius: formCornerRadiusPx,
                backgroundColor: 'rgba(15, 23, 42, 0.02)',
                backgroundImage: 'none',
                border: `1px solid ${tempFormFieldColor}`,
                boxShadow: `0 0 0 2px ${
                  toRgba(tempFormFieldColor, 0.26 * opacity) || 'rgba(59, 130, 246, 0.26)'
                }, inset 0 2px 3px rgba(15, 23, 42, 0.14)`,
                outline: 'none',
              };
            } else if (isFormFieldHovered) {
              formFieldStyleOverrides = {
                display: 'flex',
                alignItems: formAlignItems,
                overflow: 'clip',
                lineHeight: 0,
                borderRadius: formCornerRadiusPx,
                backgroundColor: 'transparent',
                backgroundImage:
                  'linear-gradient(180deg, rgba(15, 23, 42, 0.075) 0%, rgba(15, 23, 42, 0.025) 100%)',
                borderWidth: '1px',
                borderStyle: 'solid',
                borderTopColor: 'rgba(15, 23, 42, 0.44)',
                borderLeftColor: 'rgba(15, 23, 42, 0.28)',
                borderRightColor: 'rgba(15, 23, 42, 0.28)',
                borderBottomColor: 'rgba(15, 23, 42, 0.20)',
                boxShadow:
                  'inset 0 2px 4px rgba(15, 23, 42, 0.18), inset 0 1px 1px rgba(15, 23, 42, 0.12)',
                outline: 'none',
              };
            } else if (hasTextVal) {
              const filledTopTint =
                toRgba(tempFormFieldColor, 0.08 * opacity) || 'rgba(59, 130, 246, 0.08)';
              const filledBottomTint =
                toRgba(tempFormFieldColor, 0.05 * opacity) || 'rgba(59, 130, 246, 0.05)';
              formFieldStyleOverrides = {
                display: 'flex',
                alignItems: formAlignItems,
                overflow: 'clip',
                lineHeight: 0,
                borderRadius: formCornerRadiusPx,
                backgroundColor: 'transparent',
                backgroundImage: `linear-gradient(180deg, ${filledTopTint} 0%, ${filledBottomTint} 100%)`,
                borderWidth: '1px',
                borderStyle: 'solid',
                borderTopColor:
                  toRgba(tempFormFieldColor, 0.36 * opacity) || 'rgba(59, 130, 246, 0.36)',
                borderLeftColor:
                  toRgba(tempFormFieldColor, 0.26 * opacity) || 'rgba(59, 130, 246, 0.26)',
                borderRightColor:
                  toRgba(tempFormFieldColor, 0.26 * opacity) || 'rgba(59, 130, 246, 0.26)',
                borderBottomColor:
                  toRgba(tempFormFieldColor, 0.22 * opacity) || 'rgba(59, 130, 246, 0.22)',
                boxShadow: 'inset 0 1px 2px rgba(15, 23, 42, 0.06)',
                outline: 'none',
              };
            } else {
              const emptyTopTint =
                toRgba(tempFormFieldColor, 0.16 * opacity) || 'rgba(59, 130, 246, 0.16)';
              const emptyBottomTint =
                toRgba(tempFormFieldColor, 0.10 * opacity) || 'rgba(59, 130, 246, 0.10)';
              formFieldStyleOverrides = {
                display: 'flex',
                alignItems: formAlignItems,
                overflow: 'clip',
                lineHeight: 0,
                borderRadius: formCornerRadiusPx,
                backgroundColor: 'transparent',
                backgroundImage: `linear-gradient(180deg, ${emptyTopTint} 0%, ${emptyBottomTint} 100%)`,
                ...(isRequiredEmpty
                  ? {
                      border: '1px solid rgba(239, 68, 68, 0.55)',
                    }
                  : {
                      borderWidth: '1px',
                      borderStyle: 'solid',
                      borderTopColor:
                        toRgba(tempFormFieldColor, 0.72 * opacity) || 'rgba(59, 130, 246, 0.72)',
                      borderLeftColor:
                        toRgba(tempFormFieldColor, 0.52 * opacity) || 'rgba(59, 130, 246, 0.52)',
                      borderRightColor:
                        toRgba(tempFormFieldColor, 0.52 * opacity) || 'rgba(59, 130, 246, 0.52)',
                      borderBottomColor:
                        toRgba(tempFormFieldColor, 0.44 * opacity) || 'rgba(59, 130, 246, 0.44)',
                    }),
                boxShadow:
                  'inset 0 2px 3px rgba(15, 23, 42, 0.12), inset 0 1px 0 rgba(15, 23, 42, 0.08)',
                outline: 'none',
              };
            }
          }
          const validationWarn =
            !isFormMode && annot.type === 'form-textfield'
              ? formFieldValidationErrors[annot.id]
              : undefined;
          if (validationWarn) {
            formFieldStyleOverrides = {
              ...formFieldStyleOverrides,
              outline: '1.5px solid rgba(239, 68, 68, 0.85)',
              outlineOffset: '-1px',
            };
          }
        }

        const showFormModeNamePill =
          isFormField && isFormMode && (isSelected || isFormFieldHovered || isLinkedTwinHighlighted);
        const flipNamePillBelow = divTop < 22;
        const renderLiftedHtmlHit =
          isSelected &&
          !isEditing &&
          !bypassHit &&
          !isLockedFormField &&
          !isNonFormLockedOrDimmedInFormMode &&
          !isEditableDropdownPopoverOpen;
        const liftedHtmlHeightPx = useAutoLegacyTypewriterHeight && twRotDeg === 0
          ? Math.max(
              divMinOrFixedH,
              (measureTypewriterContentAtScale1Pt(annot).contentH +
                getTypewriterPaddingPt(annot.style) * 2 +
                getTypewriterBorderPt(annot.style) * 2) *
                scale
            )
          : Math.max(divMinOrFixedH, twEditingMinHPx);

        return (
          <React.Fragment key={annot.id}>
          <div
            data-annot-hit-id={bypassHit || isLockedFormField ? undefined : annot.id}
            data-rich-text-editing-annot={isEditing ? annot.id : undefined}
            className={`absolute ${bypassHit ? 'pointer-events-none' : 'pointer-events-auto'}`}
            style={{
              boxSizing: 'border-box',
              display: isTypewriter ? 'flex' : undefined,
              flexDirection: isTypewriter ? 'column' : undefined,
              left: `${divLeft}px`,
              top: `${divTop}px`,
              width: `${divWidth}px`,
              height: useAutoLegacyTypewriterHeight
                ? 'auto'
                : `${Math.max(divMinOrFixedH, twEditingMinHPx)}px`,
              minHeight: useAutoLegacyTypewriterHeight ? `${divMinOrFixedH}px` : undefined,
              zIndex:
                isFormField && isEditableDropdownPopoverOpen
                  ? BASE_TIER_Z.CANVAS.VECTOR_ANNOTATIONS + 20
                  : isEditing
                  ? LIFTED_SELECTED_HIT_Z
                  : !isFormMode && annot.type === 'signature'
                  ? BASE_TIER_Z.CANVAS.VECTOR_ANNOTATIONS + (isSelected ? 5 : 4)
                  : isFormField && (isSelected || isFormFieldHovered || isFormFieldFocused)
                  ? BASE_TIER_Z.CANVAS.VECTOR_ANNOTATIONS + 2
                  : BASE_TIER_Z.CANVAS.VECTOR_ANNOTATIONS,
              opacity: isHiddenOrNoViewInFormMode ? 0.45 : htmlWrapperDimOpacity,
              mixBlendMode: annotMixBlendMode,
              boxShadow: renderLiftedHtmlHit
                ? !isExternallyHovered
                  ? htmlHoverGlow
                  : undefined
                : !isExternallyHovered
                ? boxShadowStyle
                : boxSelShadow,
              outline: renderLiftedHtmlHit ? undefined : boxOutlineStyle,
              outlineOffset: renderLiftedHtmlHit ? undefined : boxOutlineOffset,
              transition: selectionChromeTransition,
              transform: divTransform,
              transformOrigin: divTransformOrigin,
              border:
                isTypewriter && hasBorder
                  ? `${getTypewriterBorderPt(annot.style) * scale}px ${
                      annot.style.lineStyle === 'dashed'
                        ? 'dashed'
                        : annot.style.lineStyle === 'dotted'
                        ? 'dotted'
                        : 'solid'
                    } ${toRgba(annot.style.strokeColor, borderOp) || annot.style.strokeColor}`
                  : undefined,
              backgroundColor:
                isTypewriter && hasFill ? toRgba(annot.style.fillColor, fillOp) : undefined,
              padding: isTypewriter
                ? getTypewriterPaddingPt(annot.style) > 0
                  ? `${getTypewriterPaddingPt(annot.style) * scale}px`
                  : '0px'
                : undefined,
              cursor: bypassHit
                ? undefined
                : isLockedFormField
                ? isDocumentReadOnly || annot.formField?.readOnly
                  ? 'default'
                  : isCheckboxOrRadio || (isDropdownField && !annot.formField?.allowCustomText) || isListboxField
                  ? 'pointer'
                  : 'text'
                : isDocumentReadOnly
                ? 'default'
                : isEditing
                ? 'text'
                : 'move',
              ...formFieldStyleOverrides,
              ...(isEditableDropdownPopoverOpen || isTypewriter
                ? { overflow: 'visible' }
                : {}),
              justifyContent: formJustifyContent ?? formFieldStyleOverrides.justifyContent,
            }}
            onPointerEnter={() => {
              if (!bypassHit && !isLockedFormField) setHoveredAnnotId(annot.id);
              if (
                isFormField &&
                (!isLockedFormField || (!isDocumentReadOnly && !annot.formField?.readOnly))
              ) {
                setHoveredFormFieldId(annot.id);
              }
            }}
            onPointerLeave={() => {
              setHoveredAnnotId((prev) => (prev === annot.id ? null : prev));
              if (isFormField) {
                setHoveredFormFieldId((prev) => (prev === annot.id ? null : prev));
              }
            }}
            onPointerDown={(e) => {
              if (isLockedFormField) {
                // Keep form field fillable without triggering canvas pan/marquee or structural selection
                e.stopPropagation();
                return;
              }
              if (
                isFormMode &&
                isFormField &&
                !isEditing &&
                e.button === 0 &&
                e.altKey
              ) {
                e.stopPropagation();
                e.preventDefault();
                if (formModeEditTrigger === 'alt-click') {
                  triggerFormModeQuickFill(annot);
                } else {
                  onSelectAnnotations([annot.id]);
                  onOpenFormFieldPropertiesModal?.(annot.id);
                }
                return;
              }
              startMoveAnnotation(e, annot);
            }}
            onDoubleClick={(e) => {
              if (bypassHit || isLockedFormField || isDocumentReadOnly) return;
              if (e.ctrlKey || e.metaKey || e.shiftKey) return;
              if (isFormMode && isFormField) {
                e.stopPropagation();
                if (formModeEditTrigger === 'double-click') {
                  triggerFormModeQuickFill(annot);
                } else {
                  onSelectAnnotations([annot.id]);
                  onOpenFormFieldPropertiesModal?.(annot.id);
                }
                return;
              }
              if (isTypewriter) {
                e.stopPropagation();
                onSelectAnnotations([annot.id]);
                setEditingAnnotId(annot.id);
              }
            }}
            onContextMenu={(e) => {
              if (bypassHit) return;
              if (isLockedFormField) {
                // Suppress structural context menu and page menu so native browser text menu works in input
                e.stopPropagation();
                return;
              }
              triggerAnnotationContextMenu(e, annot, bypassHit);
            }}
          >
            {isTypewriter && (
              <RichTextInlineEditor
                annot={annot}
                scale={scale}
                fitScale={typewriterFitScale}
                isEditing={isEditing}
                selectableText={
                  textSelectIncludeTextAnnots &&
                  activeTool === 'text-select' &&
                  !isColumnSelectArmed &&
                  !isEditing
                }
                onTextSelectPointerDown={() => {
                  if (selectedAnnotationIds.length > 0) {
                    onSelectAnnotations([]);
                  }
                }}
                focusNonce={
                  focusTextareaRequest?.annotId === annot.id ? focusTextareaRequest.nonce : null
                }
                restoreFocusNonce={isEditing ? restoreRichTextFocusNonce : null}
                onCommit={(nextText, nextRuns) => {
                  const candidate: PdfAnnotation = {
                    ...annot,
                    text: nextText,
                    runs: nextRuns,
                  };
                  const growPatch = computeTypewriterTypingPatch(
                    annot,
                    candidate,
                    baseSize.width,
                    baseSize.height
                  );
                  typewriterEditedInSessionRef.current = annot.id;
                  if (textEditHistoryRecordedRef.current !== annot.id) {
                    onBeginAnnotationEdit?.();
                    textEditHistoryRecordedRef.current = annot.id;
                  }
                  onUpdateAnnotation(
                    annot.id,
                    {
                      text: nextText,
                      runs: nextRuns,
                      ...(growPatch || {}),
                    },
                    { skipHistory: true }
                  );
                }}
                onExit={() => {
                  if (textEditHistoryRecordedRef.current === annot.id) {
                    textEditHistoryRecordedRef.current = null;
                  }
                  if (typewriterEditedInSessionRef.current === annot.id) {
                    typewriterEditedInSessionRef.current = null;
                    const latestAnnot =
                      pageAnnotationsRef.current.find((a) => a.id === annot.id) || annot;
                    const trimPatch = computeTypewriterBlurTrimPatch(
                      latestAnnot,
                      baseSize.width,
                      baseSize.height
                    );
                    if (trimPatch) {
                      onUpdateAnnotation(annot.id, trimPatch, { skipHistory: true });
                    }
                  }
                  setEditingAnnotId((cur) => (cur === annot.id ? null : cur));
                }}
                onManualEdit={() => onManualTextEdit(annot.id)}
                onSelectionChange={onRichTextSelectionChange}
                onShortcut={(kind, sel) => onRichTextShortcut(annot.id, kind, sel)}
                onSanitizationNotice={onSanitizationNotice}
                onNudge={
                  onNudgeAnnotation
                    ? (dirX, dirY, repeat) => {
                        if (!repeat && textEditHistoryRecordedRef.current === annot.id) {
                          textEditHistoryRecordedRef.current = null;
                        }
                        onNudgeAnnotation(annot.id, dirX, dirY, repeat);
                      }
                    : undefined
                }
              />
            )}

            {isFormField && (
              <>
                {isHiddenOrNoViewInFormMode && (
                  <div
                    aria-hidden="true"
                    className={`pointer-events-none absolute z-10 flex items-center justify-center rounded-[3px] bg-slate-700/85 text-white shadow-2xs ${
                      isCheckboxOrRadio ? '-top-2 -left-2 px-0.5 py-0.5' : 'top-0.5 left-0.5 px-1 py-0.5'
                    }`}
                    title={annot.formField?.hidden ? 'Hidden' : 'Print Only (No View)'}
                  >
                    <EyeOff className="w-2.5 h-2.5 shrink-0" />
                  </div>
                )}

                {isFormMode && isLinkedFormField && (
                  <div
                    aria-hidden="true"
                    className={`pointer-events-none absolute z-10 flex items-center justify-center rounded-[3px] text-white shadow-2xs ${
                      isCheckboxOrRadio ? '-top-2 -right-2 px-0.5 py-0.5' : 'top-0.5 right-0.5 px-1 py-0.5'
                    }`}
                    style={{
                      backgroundColor:
                        toRgba(tempFormFieldColor, 0.88) || tempFormFieldColor,
                    }}
                  >
                    <Link2 className="w-2.5 h-2.5 shrink-0" />
                  </div>
                )}

                {showFormModeNamePill && (() => {
                  const hasVisibleTabBadge = Boolean(
                    isFormMode && (showTabNumbers || tabOrderToolActive)
                  );
                  const isCompactForTabBadge =
                    isCheckboxOrRadio || divWidth < 24 || divMinOrFixedH < 24;
                  const estimatedBadgeWidthPx = (() => {
                    if (!hasVisibleTabBadge) return 0;
                    if (
                      pageTabOrderMode === 'manual' &&
                      annot.formField?.tabOrderIndex === undefined
                    ) {
                      return 28;
                    }
                    const knownNum =
                      pageTabOrderMode === 'manual'
                        ? annot.formField?.tabOrderIndex
                        : undefined;
                    if (typeof knownNum === 'number') {
                      if (knownNum >= 100) return 28;
                      if (knownNum >= 10) return 22;
                      return 18;
                    }
                    const pageFieldTotal = pageAnnotations.reduce(
                      (acc, a) => (isFormFieldType(a.type) ? acc + 1 : acc),
                      0
                    );
                    if (pageFieldTotal >= 100) return 28;
                    if (pageFieldTotal >= 10) return 22;
                    return 18;
                  })();
                  const namePillLeftPx = hasVisibleTabBadge ? estimatedBadgeWidthPx + 4 : 0;
                  const narrowFieldMaxWidthPx =
                    hasVisibleTabBadge && !isCompactForTabBadge
                      ? Math.max(48, divWidth - namePillLeftPx)
                      : undefined;

                  return (
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute z-20 flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white shadow-sm whitespace-nowrap select-none overflow-hidden"
                      style={{
                        left: `${namePillLeftPx}px`,
                        maxWidth: narrowFieldMaxWidthPx ? `${narrowFieldMaxWidthPx}px` : undefined,
                        backgroundColor: tempFormFieldColor,
                        ...(flipNamePillBelow
                          ? { top: 'calc(100% + 3px)' }
                          : { bottom: 'calc(100% + 3px)' }),
                      }}
                    >
                      {annot.formField?.readOnly && (
                        <Lock className="w-2.5 h-2.5 shrink-0 opacity-90" />
                      )}
                      {(annot.formField?.hidden || annot.formField?.noView) && (
                        <EyeOff className="w-2.5 h-2.5 shrink-0 opacity-90" />
                      )}
                      <span className="min-w-0 max-w-[180px] truncate">
                        {trimmedFieldName || 'Unnamed'}
                      </span>
                      {annot.formField?.noPrint && (
                        <span className="shrink-0 rounded bg-black/25 px-1 py-[1px] text-[9px] font-medium">
                          No Print
                        </span>
                      )}
                      {isRadioField && (
                        <span className="shrink-0 rounded bg-black/20 px-1 py-[1px] font-mono text-[9px] font-medium">
                          {annot.formField?.exportValue || 'Option_1'}
                        </span>
                      )}
                      {isLinkedFormField && (
                        <span className="shrink-0 inline-flex items-center gap-0.5 rounded bg-white/25 px-1 py-[1px] text-[9px] font-bold">
                          <Link2 className="w-2.5 h-2.5 shrink-0" />
                          <span>×{fieldLinkCount}</span>
                        </span>
                      )}
                    </div>
                  );
                })()}
              </>
            )}

            {isCheckboxOrRadio && (() => {
              const markStyle: FormCheckMarkStyle =
                annot.formField?.markStyle || (isRadioField ? 'circle' : 'check');
              const isCheckedNow = Boolean(annot.formField?.checked);
              const showMark =
                isCheckedNow || (isFormMode && Boolean(annot.formField?.defaultChecked)) || isFormMode;
              const markOpacity =
                isCheckedNow || (isFormMode && Boolean(annot.formField?.defaultChecked)) ? 1 : 0.35;
              const markColor =
                toRgba(annot.style.textColor || '#0F172A', opacity) ||
                annot.style.textColor ||
                '#0F172A';
              const isReadOnly = Boolean(isDocumentReadOnly || annot.formField?.readOnly);

              const handleToggleCheckOrRadio = () => {
                if (isFormMode || isReadOnly) return;
                if (isRadioField) {
                  if (!isCheckedNow) {
                    onUpdateAnnotation(annot.id, {
                      formField: {
                        ...(annot.formField || {}),
                        checked: true,
                      },
                    });
                  } else if (!annot.formField?.noToggleToOff) {
                    onUpdateAnnotation(annot.id, {
                      formField: {
                        ...(annot.formField || {}),
                        checked: false,
                      },
                    });
                  }
                } else {
                  onUpdateAnnotation(annot.id, {
                    formField: {
                      ...(annot.formField || {}),
                      checked: !isCheckedNow,
                    },
                  });
                }
              };

              const fillModeHoverTitle = !isFormMode
                ? getFormFieldDisplayLabel({
                    tooltip: annot.formField?.tooltip,
                    fieldName: annot.fieldName,
                    mappingName: annot.formField?.mappingName,
                  }) || undefined
                : annot.formField?.tooltip || undefined;

              return (
                <div
                  role={isRadioField ? 'radio' : 'checkbox'}
                  data-form-field-id={annot.id}
                  aria-checked={isCheckedNow}
                  aria-readonly={isReadOnly || undefined}
                  title={fillModeHoverTitle}
                  tabIndex={!isFormMode ? (isReadOnly ? -1 : 0) : -1}
                  onFocus={() => {
                    setFocusedFormFieldId(annot.id);
                    if (!isFormMode && !isReadOnly) {
                      onChangeFocusedFillFormFieldId?.(annot.id);
                    }
                  }}
                  onBlur={() =>
                    setFocusedFormFieldId((prev) => (prev === annot.id ? null : prev))
                  }
                  onPointerDown={(e) => {
                    if (!isFormMode) {
                      e.stopPropagation();
                    }
                  }}
                  onClick={(e) => {
                    if (!isFormMode) {
                      e.stopPropagation();
                      if (!isReadOnly) {
                        onChangeFocusedFillFormFieldId?.(annot.id);
                      }
                      handleToggleCheckOrRadio();
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Tab' && onFillFormTabNavigate?.(annot.id, e.shiftKey)) {
                      e.preventDefault();
                      e.stopPropagation();
                      return;
                    }
                    if (!isFormMode && !isReadOnly && (e.key === ' ' || e.key === 'Enter')) {
                      e.preventDefault();
                      e.stopPropagation();
                      handleToggleCheckOrRadio();
                    }
                  }}
                  className={`w-full h-full flex items-center justify-center outline-none select-none ${
                    isFormMode ? 'pointer-events-none' : isReadOnly ? 'cursor-default' : 'cursor-pointer'
                  }`}
                >
                  {showMark && (() => {
                    const effBorderPx =
                      hasAuthorFormBorder && resolvedFormBorderStyle !== 'underline'
                        ? authorFormBorderPx
                        : 0;
                    const innerSizePx = computeInnerBoxSize(
                      divWidth,
                      divMinOrFixedH,
                      effBorderPx,
                      Math.max(2, 4 * scale)
                    );
                    const markSizePx =
                      innerSizePx * getCheckboxRadioMarkRatio(isRadioField, markStyle);
                    return (
                      <svg
                        viewBox="0 0 100 100"
                        className="pointer-events-none select-none shrink-0"
                        style={{
                          width: `${markSizePx}px`,
                          height: `${markSizePx}px`,
                          opacity: markOpacity,
                        }}
                        aria-hidden="true"
                      >
                        {markStyle === 'check' && (
                          <path
                            d="M9 55L38 86L91 14"
                            fill="none"
                            stroke={markColor}
                            strokeWidth="16"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        )}
                        {markStyle === 'cross' && (
                          <path
                            d="M10 10L90 90M90 10L10 90"
                            fill="none"
                            stroke={markColor}
                            strokeWidth="16"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        )}
                        {markStyle === 'circle' && (
                          <circle cx="50" cy="50" r="50" fill={markColor} />
                        )}
                        {markStyle === 'square' && (
                          <rect x="0" y="0" width="100" height="100" rx="6" fill={markColor} />
                        )}
                        {markStyle === 'diamond' && (
                          <polygon points="50,0 100,50 50,100 0,50" fill={markColor} />
                        )}
                        {markStyle === 'star' && (
                          <polygon
                            points="50,2 62.34,35.01 97.55,36.55 69.97,58.49 79.39,92.45 50,73 20.61,92.45 30.03,58.49 2.45,36.55 37.66,35.01"
                            fill={markColor}
                          />
                        )}
                      </svg>
                    );
                  })()}
                </div>
              );
            })()}

            {annot.type === 'form-textfield' && (() => {
              const validationWarn = !isFormMode
                ? formFieldValidationErrors[annot.id]
                : undefined;
              const baseTooltip = !isFormMode
                ? getFormFieldDisplayLabel({
                    tooltip: annot.formField?.tooltip,
                    fieldName: annot.fieldName,
                    mappingName: annot.formField?.mappingName,
                  }) || undefined
                : annot.formField?.tooltip;
              const combinedTooltip = validationWarn
                ? baseTooltip
                  ? `${validationWarn} — ${baseTooltip}`
                  : validationWarn
                : baseTooltip;
              const isEditingOrFocusedForFormat = isFormMode
                ? isFormFieldFocused && isEditing
                : isFormFieldFocused;
              const displayValue =
                hasActiveFormatRule && !isEditingOrFocusedForFormat
                  ? formatFormFieldValue(annot.text || '', annot.formField?.formatRule)
                  : annot.text || '';
              const resolvedSamplePreview = !annot.text
                ? annot.formField?.defaultValue
                  ? hasActiveFormatRule && !isEditingOrFocusedForFormat
                    ? formatFormFieldValue(
                        annot.formField.defaultValue,
                        annot.formField?.formatRule
                      )
                    : annot.formField.defaultValue
                  : isFormMode
                  ? 'Sample'
                  : undefined
                : undefined;

              const isRichTextEligible =
                Boolean(annot.formField?.richText) &&
                !annot.formField?.password &&
                !annot.formField?.comb;

              if (isFormMode && !isEditing && isRichTextEligible && annot.runs && annot.runs.length > 0) {
                return (
                  <div
                    title={combinedTooltip}
                    className="w-full h-full overflow-clip pointer-events-none select-none"
                  >
                    <RichTextInlineDisplay
                      annot={annot}
                      scale={scale}
                      isFormRichText
                      formFontSizePt={formFontSizePt}
                      multiline={Boolean(annot.formField?.multiline)}
                    />
                  </div>
                );
              }

              if ((!isFormMode || isEditing) && isRichTextEligible) {
                const isReadOnlyField = Boolean(isDocumentReadOnly || annot.formField?.readOnly);
                const isRichEditingNow = isFormMode
                  ? isEditing && !isReadOnlyField
                  : isFormFieldFocused && !isReadOnlyField;

                const handleFocusRichField = () => {
                  if (isReadOnlyField) return;
                  setFocusedFormFieldId(annot.id);
                  setRichFormFocusNonce((n) => n + 1);
                  setFormPopupManualFilterQuery('');
                  setFormPopupDismissedForFocus(false);
                  onChangeFocusedFillFormFieldId?.(annot.id);
                };

                if (isRichEditingNow) {
                  return (
                    <RichTextInlineEditor
                      annot={annot}
                      scale={scale}
                      isEditing={true}
                      isFormRichText={true}
                      formFontSizePt={formFontSizePt}
                      multiline={Boolean(annot.formField?.multiline)}
                      maxLength={annot.formField?.maxLength}
                      selectAllOnInitialFocus={true}
                      tooltip={combinedTooltip}
                      focusNonce={richFormFocusNonce}
                      restoreFocusNonce={restoreRichTextFocusNonce}
                      onManualEdit={() => {
                        if (textEditHistoryRecordedRef.current !== annot.id) {
                          onBeginAnnotationEdit?.();
                          textEditHistoryRecordedRef.current = annot.id;
                        }
                      }}
                      onCommit={(nextText, nextRuns) => {
                        const hasStyledRuns = Boolean(
                          nextRuns &&
                            nextRuns.some((r) => Boolean(r.style && Object.keys(r.style).length > 0))
                        );
                        const markRichTextDirty =
                          Boolean(annot.formField?.richTextValue) && !annot.formField?.richTextDirty;
                        onUpdateAnnotation(
                          annot.id,
                          {
                            text: nextText,
                            runs: hasStyledRuns ? nextRuns : undefined,
                            ...(markRichTextDirty
                              ? {
                                  formField: {
                                    ...(annot.formField || {}),
                                    richTextDirty: true,
                                  },
                                }
                              : {}),
                          },
                          { skipHistory: true }
                        );
                      }}
                      onAfterCommitText={(cleanText) => {
                        setFormPopupManualFilterQuery(cleanText);
                        if (!formPopupDismissedForFocusRef.current) {
                          setFormPopupDismissedForFocus(false);
                        }
                        if (
                          formFieldValidationErrors[annot.id] &&
                          validateFormFieldValue(cleanText, annot.formField?.validationRule).valid
                        ) {
                          setFormFieldValidationErrors((prev) => {
                            if (!prev[annot.id]) return prev;
                            const next = { ...prev };
                            delete next[annot.id];
                            return next;
                          });
                        }
                      }}
                      onFormBlur={() => {
                        if (!wasRecentRibbonInteraction()) {
                          setFocusedFormFieldId((prev) => (prev === annot.id ? null : prev));
                        }
                        if (annot.formField?.validationRule) {
                          const check = validateFormFieldValue(
                            annot.text || '',
                            annot.formField.validationRule
                          );
                          setFormFieldValidationErrors((prev) => {
                            if (check.valid) {
                              if (!prev[annot.id]) return prev;
                              const next = { ...prev };
                              delete next[annot.id];
                              return next;
                            }
                            const msg = check.message || 'Invalid value.';
                            if (prev[annot.id] === msg) return prev;
                            return { ...prev, [annot.id]: msg };
                          });
                        }
                        if ((annot.text || '').trim()) {
                          onRecordRecentFormValue?.((annot.text || '').trim());
                          if (!isFormMode && !annot.formField?.readOnly) {
                            const fmtRule = annot.formField?.formatRule;
                            recordFormAutofillValue(
                              {
                                tooltip: annot.formField?.tooltip,
                                fieldName: annot.fieldName,
                                mappingName: annot.formField?.mappingName,
                              },
                              annot.text || '',
                              {
                                isPassword: annot.formField?.password,
                                isMultiline: annot.formField?.multiline,
                                isCalculated:
                                  Boolean(annot.formField?.calculationRule) ||
                                  Boolean(annot.formField?.rawAaScripts?.C),
                                formatCategory:
                                  fmtRule?.kind === 'special' && fmtRule.subtype === 'ssn'
                                    ? 'ssn'
                                    : fmtRule?.kind,
                              }
                            );
                          }
                        }
                        if (textEditHistoryRecordedRef.current === annot.id) {
                          textEditHistoryRecordedRef.current = null;
                        }
                      }}
                      onExit={() => {
                        if (!wasRecentRibbonInteraction()) {
                          setFocusedFormFieldId((prev) => (prev === annot.id ? null : prev));
                        }
                        if (isFormMode) {
                          setEditingAnnotId((prev) => (prev === annot.id ? null : prev));
                        }
                      }}
                      onFormKeyDown={(e) => {
                        if (
                          e.key === 'Tab' &&
                          !e.shiftKey &&
                          !formPopupDismissedForFocus &&
                          formSavedTextPopupRef.current?.handleKeyDown(e)
                        ) {
                          return true;
                        }
                        if (e.key === 'Tab') {
                          if (!isFormMode && !annot.formField?.readOnly && (annot.text || '').trim()) {
                            const fmtRule = annot.formField?.formatRule;
                            recordFormAutofillValue(
                              {
                                tooltip: annot.formField?.tooltip,
                                fieldName: annot.fieldName,
                                mappingName: annot.formField?.mappingName,
                              },
                              annot.text || '',
                              {
                                isPassword: annot.formField?.password,
                                isMultiline: annot.formField?.multiline,
                                isCalculated:
                                  Boolean(annot.formField?.calculationRule) ||
                                  Boolean(annot.formField?.rawAaScripts?.C),
                                formatCategory:
                                  fmtRule?.kind === 'special' && fmtRule.subtype === 'ssn'
                                    ? 'ssn'
                                    : fmtRule?.kind,
                              }
                            );
                          }
                          if (onFillFormTabNavigate?.(annot.id, e.shiftKey)) {
                            e.preventDefault();
                            e.stopPropagation();
                            return true;
                          }
                        }
                        if (!formPopupDismissedForFocus && formSavedTextPopupRef.current) {
                          const handled = formSavedTextPopupRef.current.handleKeyDown(e);
                          if (handled) return true;
                        }
                        if (
                          e.key === 'ArrowDown' &&
                          formPopupDismissedForFocus &&
                          !annot.formField?.multiline
                        ) {
                          e.preventDefault();
                          e.stopPropagation();
                          setFormPopupDismissedForFocus(false);
                          return true;
                        }
                        if (e.key === 'Enter' && !annot.formField?.multiline) {
                          e.preventDefault();
                          if ((annot.text || '').trim()) {
                            onRecordRecentFormValue?.((annot.text || '').trim());
                            if (!isFormMode && !annot.formField?.readOnly) {
                              const fmtRule = annot.formField?.formatRule;
                              recordFormAutofillValue(
                                {
                                  tooltip: annot.formField?.tooltip,
                                  fieldName: annot.fieldName,
                                  mappingName: annot.formField?.mappingName,
                                },
                                annot.text || '',
                                {
                                  isPassword: annot.formField?.password,
                                  isMultiline: annot.formField?.multiline,
                                  isCalculated:
                                    Boolean(annot.formField?.calculationRule) ||
                                    Boolean(annot.formField?.rawAaScripts?.C),
                                  formatCategory:
                                    fmtRule?.kind === 'special' && fmtRule.subtype === 'ssn'
                                      ? 'ssn'
                                      : fmtRule?.kind,
                                }
                              );
                            }
                          }
                          setFormPopupDismissedForFocus(true);
                          if (isFormMode) {
                            setFocusedFormFieldId((prev) => (prev === annot.id ? null : prev));
                            setEditingAnnotId((prev) => (prev === annot.id ? null : prev));
                          }
                          return true;
                        }
                        return false;
                      }}
                      onSelectionChange={onRichTextSelectionChange}
                      onShortcut={(kind, sel) => onRichTextShortcut(annot.id, kind, sel)}
                      onSanitizationNotice={onSanitizationNotice}
                    />
                  );
                }

                const displayAnnotForRest: PdfAnnotation =
                  !annot.text && resolvedSamplePreview
                    ? { ...annot, text: resolvedSamplePreview, runs: undefined }
                    : annot.runs && annot.runs.length > 0
                    ? annot
                    : displayValue !== (annot.text || '')
                    ? { ...annot, text: displayValue, runs: undefined }
                    : annot;

                return (
                  <div
                    tabIndex={isReadOnlyField ? -1 : 0}
                    role="textbox"
                    aria-readonly={isReadOnlyField ? 'true' : undefined}
                    data-form-field-id={annot.id}
                    title={combinedTooltip}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      if (!isReadOnlyField) {
                        e.preventDefault();
                        handleFocusRichField();
                      }
                    }}
                    onFocus={handleFocusRichField}
                    className={`w-full h-full overflow-clip outline-none ${
                      isReadOnlyField ? 'cursor-default' : 'cursor-text'
                    }`}
                  >
                    <RichTextInlineDisplay
                      annot={displayAnnotForRest}
                      scale={scale}
                      isFormRichText
                      formFontSizePt={formFontSizePt}
                      multiline={Boolean(annot.formField?.multiline)}
                    />
                  </div>
                );
              }

              return (
              <div className={isFormMode && !isEditing ? 'w-full h-full pointer-events-none' : 'w-full h-full'}>
                <FormTextFieldInput
                  fieldId={annot.id}
                  value={displayValue}
                  placeholder=""
                  samplePreviewText={resolvedSamplePreview}
                  samplePreviewOpacity={annot.formField?.defaultValue ? 1 : 0.35}
                  tooltip={combinedTooltip}
                  readOnly={Boolean(isDocumentReadOnly || annot.formField?.readOnly)}
                  tabIndex={
                    isFormMode
                      ? isEditing
                        ? 0
                        : -1
                      : isDocumentReadOnly || annot.formField?.readOnly
                      ? -1
                      : undefined
                  }
                  maxLength={annot.formField?.maxLength}
                  isPassword={Boolean(annot.formField?.password)}
                  multiline={Boolean(annot.formField?.multiline)}
                  comb={Boolean(annot.formField?.comb)}
                  scrollLongText={annot.formField?.scrollLongText !== false}
                  scale={scale}
                  fontFamily={resolveCanvasFontFamily(annot.style.fontFamily)}
                  fontSizePx={formFontSizePt * scale}
                  fontWeight={annot.style.fontWeight === 'bold' ? 'bold' : 'normal'}
                  fontStyle={annot.style.fontStyle === 'italic' ? 'italic' : 'normal'}
                  textColor={
                    toRgba(annot.style.textColor || '#0F172A', opacity) ||
                    annot.style.textColor ||
                    '#0F172A'
                  }
                  textAlign={
                    annot.style.textAlign === 'center' || annot.style.textAlign === 'right'
                      ? annot.style.textAlign
                      : 'left'
                  }
                  stopPointerDown={!isFormMode || isEditing}
                  selectAllOnInitialFocus={
                    !isFormMode && !isDocumentReadOnly && !annot.formField?.readOnly
                  }
                  onFocus={() => {
                    if (isDocumentReadOnly) return;
                    setFocusedFormFieldId(annot.id);
                    if (isFormMode && !annot.formField?.readOnly) {
                      setEditingAnnotId(annot.id);
                    }
                    setFormPopupManualFilterQuery('');
                    setFormPopupDismissedForFocus(false);
                    if (!isFormMode && !annot.formField?.readOnly) {
                      onChangeFocusedFillFormFieldId?.(annot.id);
                    }
                  }}
                  onBlur={() => {
                    if (!wasRecentRibbonInteraction()) {
                      setFocusedFormFieldId((prev) => (prev === annot.id ? null : prev));
                      if (isFormMode) {
                        setEditingAnnotId((prev) => (prev === annot.id ? null : prev));
                      }
                    }
                    if (!isFormMode && annot.formField?.validationRule) {
                      const check = validateFormFieldValue(
                        annot.text || '',
                        annot.formField.validationRule
                      );
                      setFormFieldValidationErrors((prev) => {
                        if (check.valid) {
                          if (!prev[annot.id]) return prev;
                          const next = { ...prev };
                          delete next[annot.id];
                          return next;
                        }
                        const msg = check.message || 'Invalid value.';
                        if (prev[annot.id] === msg) return prev;
                        return { ...prev, [annot.id]: msg };
                      });
                    }
                    if (
                      !isFormMode &&
                      !annot.formField?.readOnly &&
                      !annot.formField?.password &&
                      (annot.text || '').trim()
                    ) {
                      onRecordRecentFormValue?.((annot.text || '').trim());
                      const fmtRule = annot.formField?.formatRule;
                      recordFormAutofillValue(
                        {
                          tooltip: annot.formField?.tooltip,
                          fieldName: annot.fieldName,
                          mappingName: annot.formField?.mappingName,
                        },
                        annot.text || '',
                        {
                          isPassword: annot.formField?.password,
                          isMultiline: annot.formField?.multiline,
                          isCalculated:
                            Boolean(annot.formField?.calculationRule) ||
                            Boolean(annot.formField?.rawAaScripts?.C),
                          formatCategory:
                            fmtRule?.kind === 'special' && fmtRule.subtype === 'ssn'
                              ? 'ssn'
                              : fmtRule?.kind,
                        }
                      );
                    }
                    if (textEditHistoryRecordedRef.current === annot.id) {
                      textEditHistoryRecordedRef.current = null;
                    }
                  }}
                  onKeyDown={(e) => {
                    if (
                      !isFormMode &&
                      !annot.formField?.readOnly &&
                      !annot.formField?.password &&
                      e.key === 'Tab' &&
                      !e.shiftKey &&
                      !formPopupDismissedForFocus &&
                      formSavedTextPopupRef.current?.handleKeyDown(e)
                    ) {
                      return;
                    }
                    if (e.key === 'Tab') {
                      if (!isFormMode && !annot.formField?.readOnly && !annot.formField?.password && (annot.text || '').trim()) {
                        const fmtRule = annot.formField?.formatRule;
                        recordFormAutofillValue(
                          {
                            tooltip: annot.formField?.tooltip,
                            fieldName: annot.fieldName,
                            mappingName: annot.formField?.mappingName,
                          },
                          annot.text || '',
                          {
                            isPassword: annot.formField?.password,
                            isMultiline: annot.formField?.multiline,
                            isCalculated:
                              Boolean(annot.formField?.calculationRule) ||
                              Boolean(annot.formField?.rawAaScripts?.C),
                            formatCategory:
                              fmtRule?.kind === 'special' && fmtRule.subtype === 'ssn'
                                ? 'ssn'
                                : fmtRule?.kind,
                          }
                        );
                      }
                      if (onFillFormTabNavigate?.(annot.id, e.shiftKey)) {
                        e.preventDefault();
                        e.stopPropagation();
                        return;
                      }
                    }
                    if (isFormMode && e.key === 'Escape') {
                      e.preventDefault();
                      e.stopPropagation();
                      (e.currentTarget as HTMLElement).blur();
                      setFocusedFormFieldId((prev) => (prev === annot.id ? null : prev));
                      setEditingAnnotId((prev) => (prev === annot.id ? null : prev));
                      return;
                    }
                    if (isFormMode && e.key === 'Enter' && !annot.formField?.multiline) {
                      e.preventDefault();
                      e.stopPropagation();
                      (e.currentTarget as HTMLElement).blur();
                      setFocusedFormFieldId((prev) => (prev === annot.id ? null : prev));
                      setEditingAnnotId((prev) => (prev === annot.id ? null : prev));
                      return;
                    }
                    if (isFormMode || annot.formField?.readOnly || annot.formField?.password) {
                      return;
                    }
                    if (!formPopupDismissedForFocus && formSavedTextPopupRef.current) {
                      const handled = formSavedTextPopupRef.current.handleKeyDown(e);
                      if (handled) return;
                    }
                    if (e.key === 'ArrowDown' && formPopupDismissedForFocus && !annot.formField?.multiline) {
                      e.preventDefault();
                      e.stopPropagation();
                      setFormPopupDismissedForFocus(false);
                      return;
                    }
                    if (e.key === 'Enter' && !annot.formField?.multiline) {
                      if ((annot.text || '').trim()) {
                        onRecordRecentFormValue?.((annot.text || '').trim());
                        const fmtRule = annot.formField?.formatRule;
                        recordFormAutofillValue(
                          {
                            tooltip: annot.formField?.tooltip,
                            fieldName: annot.fieldName,
                            mappingName: annot.formField?.mappingName,
                          },
                          annot.text || '',
                          {
                            isPassword: annot.formField?.password,
                            isMultiline: annot.formField?.multiline,
                            isCalculated:
                              Boolean(annot.formField?.calculationRule) ||
                              Boolean(annot.formField?.rawAaScripts?.C),
                            formatCategory:
                              fmtRule?.kind === 'special' && fmtRule.subtype === 'ssn'
                                ? 'ssn'
                                : fmtRule?.kind,
                          }
                        );
                      }
                      setFormPopupDismissedForFocus(true);
                    }
                  }}
                  onChange={(rawValue) => {
                    const san = sanitizeTextForWinAnsiDetailed(rawValue, {
                      preserveTabs: false,
                    });
                    const currentText = annot.text || '';
                    if (
                      annot.formField?.scrollLongText === false &&
                      !annot.formField?.shrinkToFit &&
                      san.text.length > currentText.length
                    ) {
                      const isCombField =
                        Boolean(annot.formField?.comb) &&
                        (annot.formField?.maxLength ?? 0) > 0 &&
                        !annot.formField?.multiline;
                      if (!isCombField) {
                        const candidateFits = doesFormFieldTextFitPt({
                          text: san.text,
                          boxWidthPt: annot.width * baseSize.width,
                          boxHeightPt: annot.height * baseSize.height,
                          fontSizePt: formFontSizePt,
                          multiline: Boolean(annot.formField?.multiline),
                          lineHeight: 1.15,
                          fontFamily: annot.style.fontFamily,
                          fontWeight: annot.style.fontWeight === 'bold' ? 'bold' : 'normal',
                          fontStyle: annot.style.fontStyle === 'italic' ? 'italic' : 'normal',
                        });
                        if (!candidateFits) {
                          return;
                        }
                      }
                    }
                    if (san.changed) {
                      const toast = formatSanitizationToast(san);
                      if (toast) onSanitizationNotice(toast);
                    }
                    if (textEditHistoryRecordedRef.current !== annot.id) {
                      onBeginAnnotationEdit?.();
                      textEditHistoryRecordedRef.current = annot.id;
                    }
                    setFormPopupManualFilterQuery(san.text);
                    if (!formPopupDismissedForFocusRef.current) {
                      setFormPopupDismissedForFocus(false);
                    }
                    if (
                      formFieldValidationErrors[annot.id] &&
                      validateFormFieldValue(san.text, annot.formField?.validationRule).valid
                    ) {
                      setFormFieldValidationErrors((prev) => {
                        if (!prev[annot.id]) return prev;
                        const next = { ...prev };
                        delete next[annot.id];
                        return next;
                      });
                    }
                    const markRichTextDirty =
                      Boolean(annot.formField?.richTextValue) && !annot.formField?.richTextDirty;
                    onUpdateAnnotation(
                      annot.id,
                      markRichTextDirty
                        ? {
                            text: san.text,
                            formField: {
                              ...(annot.formField || {}),
                              richTextDirty: true,
                            },
                          }
                        : { text: san.text },
                      { skipHistory: true }
                    );
                  }}
                />
              </div>
              );
            })()}

            {isDropdownField && (() => {
              const rawOptions = annot.formField?.options || [];
              const options = annot.formField?.sortOptions
                ? [...rawOptions].sort((a, b) =>
                    (a.label || '').localeCompare(b.label || '', undefined, {
                      sensitivity: 'base',
                    })
                  )
                : rawOptions;
              const isReadOnly = Boolean(isDocumentReadOnly || annot.formField?.readOnly);
              const allowCustomText = Boolean(annot.formField?.allowCustomText);
              const rawVal = annot.text || '';
              const defaultVal = annot.formField?.defaultValue || '';
              const matchedOpt = options.find(
                (o) => (o.exportValue ?? o.label) === rawVal || o.label === rawVal
              );
              const defaultOpt = options.find(
                (o) => (o.exportValue ?? o.label) === defaultVal || o.label === defaultVal
              );
              const displayLabel = matchedOpt ? matchedOpt.label : rawVal;
              const previewLabel =
                displayLabel ||
                (defaultOpt ? defaultOpt.label : defaultVal) ||
                (isFormMode ? options[0]?.label || 'Sample' : '');
              const isShowingSamplePreview = !displayLabel && Boolean(previewLabel);
              const padX = Math.max(0.5, 2 * scale);
              const chevronSizePx = Math.max(10, Math.min(16, 13 * scale));
              const resolvedFontFamily = resolveCanvasFontFamily(annot.style.fontFamily);
              const resolvedFontSizePx = formFontSizePt * scale;
              const resolvedFontWeight = annot.style.fontWeight === 'bold' ? 'bold' : 'normal';
              const resolvedFontStyle = annot.style.fontStyle === 'italic' ? 'italic' : 'normal';
              const resolvedTextColor =
                toRgba(annot.style.textColor || '#0F172A', opacity) ||
                annot.style.textColor ||
                '#0F172A';
              const resolvedTextAlign =
                annot.style.textAlign === 'center' || annot.style.textAlign === 'right'
                  ? annot.style.textAlign
                  : 'left';
              const fillHoverTitle = !isFormMode
                ? getFormFieldDisplayLabel({
                    tooltip: annot.formField?.tooltip,
                    fieldName: annot.fieldName,
                    mappingName: annot.formField?.mappingName,
                  }) || undefined
                : annot.formField?.tooltip || undefined;

              if ((isFormMode && !isEditing) || isReadOnly) {
                return (
                  <div
                    title={fillHoverTitle}
                    className={`relative w-full h-full flex items-center justify-between overflow-clip select-none ${
                      isFormMode ? 'pointer-events-none' : 'cursor-default'
                    }`}
                    style={{
                      padding: `0 ${padX}px`,
                      fontFamily: resolvedFontFamily,
                      fontSize: `${resolvedFontSizePx}px`,
                      fontWeight: resolvedFontWeight,
                      fontStyle: resolvedFontStyle,
                      fontKerning: 'none',
                      fontVariantLigatures: 'none',
                      color: resolvedTextColor,
                      lineHeight: 1,
                    }}
                  >
                    <span
                      className="flex-1 truncate"
                      style={{
                        textAlign: resolvedTextAlign,
                        opacity:
                          isShowingSamplePreview && !defaultVal ? 0.35 : 1,
                      }}
                    >
                      {isFormMode ? previewLabel : displayLabel}
                    </span>
                    {isFormMode && (
                      <ChevronDown
                        className="shrink-0 ml-1 opacity-60"
                        style={{ width: `${chevronSizePx}px`, height: `${chevronSizePx}px` }}
                      />
                    )}
                  </div>
                );
              }

              if (allowCustomText) {
                return (
                  <div
                    className="relative w-full h-full flex items-center"
                    style={{ lineHeight: 0, boxSizing: 'border-box' }}
                  >
                    <input
                      type="text"
                      data-form-free-text="true"
                      data-form-field-id={annot.id}
                      value={displayLabel}
                      title={fillHoverTitle}
                      spellCheck={annot.formField?.doNotSpellCheck ? false : undefined}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        editableDropdownAlreadyFocusedOnPointerDownRef.current =
                          document.activeElement === e.currentTarget ? annot.id : null;
                      }}
                      onClick={() => {
                        setOpenEditableDropdownId(annot.id);
                        setFormPopupDismissedForFocus(false);
                      }}
                      onFocus={(e) => {
                        setFocusedFormFieldId(annot.id);
                        setFormPopupManualFilterQuery('');
                        setFormPopupDismissedForFocus(false);
                        onChangeFocusedFillFormFieldId?.(annot.id);
                        setOpenEditableDropdownId(annot.id);
                        const el = e.currentTarget;
                        if (
                          editableDropdownAlreadyFocusedOnPointerDownRef.current !== annot.id &&
                          el.value &&
                          el.value.length > 0
                        ) {
                          requestAnimationFrame(() => {
                            if (document.activeElement === el && el.value.length > 0) {
                              el.select();
                            }
                          });
                        }
                      }}
                      onBlur={() => {
                        editableDropdownAlreadyFocusedOnPointerDownRef.current = null;
                        if (!wasRecentRibbonInteraction()) {
                          setFocusedFormFieldId((prev) => (prev === annot.id ? null : prev));
                        }
                        setOpenEditableDropdownId((prev) => (prev === annot.id ? null : prev));
                        if ((annot.text || '').trim()) {
                          onRecordRecentFormValue?.((annot.text || '').trim());
                          if (!isFormMode && !isReadOnly) {
                            const fmtRule = annot.formField?.formatRule;
                            recordFormAutofillValue(
                              {
                                tooltip: annot.formField?.tooltip,
                                fieldName: annot.fieldName,
                                mappingName: annot.formField?.mappingName,
                              },
                              annot.text || '',
                              {
                                isPassword: annot.formField?.password,
                                isMultiline: annot.formField?.multiline,
                                isCalculated:
                                  Boolean(annot.formField?.calculationRule) ||
                                  Boolean(annot.formField?.rawAaScripts?.C),
                                formatCategory:
                                  fmtRule?.kind === 'special' && fmtRule.subtype === 'ssn'
                                    ? 'ssn'
                                    : fmtRule?.kind,
                              }
                            );
                          }
                        }
                        if (textEditHistoryRecordedRef.current === annot.id) {
                          textEditHistoryRecordedRef.current = null;
                        }
                      }}
                      onKeyDown={(e) => {
                        if (
                          e.key === 'Tab' &&
                          !e.shiftKey &&
                          !formPopupDismissedForFocus &&
                          formSavedTextPopupRef.current?.handleKeyDown(e)
                        ) {
                          return;
                        }
                        if (e.key === 'Tab') {
                          if (!isFormMode && !isReadOnly && (annot.text || '').trim()) {
                            const fmtRule = annot.formField?.formatRule;
                            recordFormAutofillValue(
                              {
                                tooltip: annot.formField?.tooltip,
                                fieldName: annot.fieldName,
                                mappingName: annot.formField?.mappingName,
                              },
                              annot.text || '',
                              {
                                isPassword: annot.formField?.password,
                                isMultiline: annot.formField?.multiline,
                                isCalculated:
                                  Boolean(annot.formField?.calculationRule) ||
                                  Boolean(annot.formField?.rawAaScripts?.C),
                                formatCategory:
                                  fmtRule?.kind === 'special' && fmtRule.subtype === 'ssn'
                                    ? 'ssn'
                                    : fmtRule?.kind,
                              }
                            );
                          }
                          if (onFillFormTabNavigate?.(annot.id, e.shiftKey)) {
                            e.preventDefault();
                            e.stopPropagation();
                            setOpenEditableDropdownId(null);
                            return;
                          }
                        }
                        if (!formPopupDismissedForFocus && formSavedTextPopupRef.current) {
                          const handled = formSavedTextPopupRef.current.handleKeyDown(e);
                          if (handled) return;
                        }
                        if (e.key === 'Escape') {
                          e.stopPropagation();
                          setOpenEditableDropdownId(null);
                          setFormPopupDismissedForFocus(true);
                          if (isFormMode) {
                            (e.currentTarget as HTMLElement).blur();
                            setEditingAnnotId((prev) => (prev === annot.id ? null : prev));
                          }
                        } else if (e.key === 'ArrowDown') {
                          setOpenEditableDropdownId(annot.id);
                          setFormPopupDismissedForFocus(false);
                        } else if (e.key === 'Enter') {
                          if ((annot.text || '').trim()) {
                            onRecordRecentFormValue?.((annot.text || '').trim());
                            if (!isFormMode && !isReadOnly) {
                              const fmtRule = annot.formField?.formatRule;
                              recordFormAutofillValue(
                                {
                                  tooltip: annot.formField?.tooltip,
                                  fieldName: annot.fieldName,
                                  mappingName: annot.formField?.mappingName,
                                },
                                annot.text || '',
                                {
                                  isPassword: annot.formField?.password,
                                  isMultiline: annot.formField?.multiline,
                                  isCalculated:
                                    Boolean(annot.formField?.calculationRule) ||
                                    Boolean(annot.formField?.rawAaScripts?.C),
                                  formatCategory:
                                    fmtRule?.kind === 'special' && fmtRule.subtype === 'ssn'
                                      ? 'ssn'
                                      : fmtRule?.kind,
                                }
                              );
                            }
                          }
                          setFormPopupDismissedForFocus(true);
                          if (isFormMode) {
                            setOpenEditableDropdownId(null);
                            (e.currentTarget as HTMLElement).blur();
                            setEditingAnnotId((prev) => (prev === annot.id ? null : prev));
                          }
                        }
                      }}
                      onChange={(e) => {
                        const san = sanitizeTextForWinAnsiDetailed(e.target.value, {
                          preserveTabs: false,
                        });
                        if (san.changed) {
                          const toast = formatSanitizationToast(san);
                          if (toast) onSanitizationNotice(toast);
                        }
                        if (textEditHistoryRecordedRef.current !== annot.id) {
                          onBeginAnnotationEdit?.();
                          textEditHistoryRecordedRef.current = annot.id;
                        }
                        setFormPopupManualFilterQuery(san.text);
                        setFormPopupDismissedForFocus(false);
                        onUpdateAnnotation(annot.id, { text: san.text }, { skipHistory: true });
                      }}
                      className="flex-1 min-w-0 h-full bg-transparent outline-none"
                      style={{
                        display: 'block',
                        boxSizing: 'border-box',
                        paddingLeft: `${padX}px`,
                        paddingRight: '2px',
                        fontFamily: resolvedFontFamily,
                        fontSize: `${resolvedFontSizePx}px`,
                        fontWeight: resolvedFontWeight,
                        fontStyle: resolvedFontStyle,
                        fontKerning: 'none',
                        fontVariantLigatures: 'none',
                        lineHeight: 1,
                        color: resolvedTextColor,
                        textAlign: resolvedTextAlign,
                      }}
                    />
                    <button
                      type="button"
                      tabIndex={-1}
                      onPointerDown={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                      }}
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        const inputEl = containerRef.current?.querySelector<HTMLInputElement>(
                          `[data-form-field-id="${annot.id}"]`
                        );
                        if (inputEl && document.activeElement !== inputEl) {
                          inputEl.focus({ preventScroll: true });
                          resetHiddenAncestorScroll(inputEl);
                        }
                        setFocusedFormFieldId(annot.id);
                        onChangeFocusedFillFormFieldId?.(annot.id);
                        setFormPopupDismissedForFocus((prev) =>
                          focusedFormFieldId === annot.id ? !prev : false
                        );
                        setOpenEditableDropdownId((prev) =>
                          prev === annot.id ? null : annot.id
                        );
                      }}
                      className="shrink-0 h-full px-1 flex items-center justify-center text-slate-600 hover:text-slate-900"
                      title="Show choices"
                    >
                      <ChevronDown
                        style={{ width: `${chevronSizePx}px`, height: `${chevronSizePx}px` }}
                      />
                    </button>
                    {isFormMode && isEditing && openEditableDropdownId === annot.id && options.length > 0 && (
                      <div
                        onPointerDown={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                        }}
                        className="absolute left-0 right-0 top-full mt-0.5 bg-white border border-slate-300 rounded shadow-lg max-h-44 overflow-y-auto py-0.5 z-50"
                      >
                        {options.map((opt, idx) => {
                          const optVal = opt.exportValue ?? opt.label;
                          const isCurrent = rawVal === optVal || rawVal === opt.label;
                          return (
                            <button
                              key={idx}
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onUpdateAnnotation(annot.id, { text: optVal });
                                setOpenEditableDropdownId(null);
                                setEditingAnnotId((prev) => (prev === annot.id ? null : prev));
                              }}
                              className={`w-full text-left px-2 py-1 text-[11px] truncate transition-colors ${
                                isCurrent
                                  ? 'bg-blue-50 text-blue-700 font-semibold'
                                  : 'text-slate-700 hover:bg-slate-100'
                              }`}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              }

              const selectOptionsHasValue =
                !rawVal ||
                options.some((o) => (o.exportValue ?? o.label) === rawVal || o.label === rawVal);

              return (
                <div className="relative w-full h-full flex items-center overflow-clip">
                  <select
                    data-form-field-id={annot.id}
                    value={matchedOpt ? matchedOpt.exportValue ?? matchedOpt.label : rawVal}
                    title={fillHoverTitle}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      onChangeFocusedFillFormFieldId?.(annot.id);
                    }}
                    onFocus={() => {
                      setFocusedFormFieldId(annot.id);
                      if (isFormMode && !isReadOnly) {
                        setEditingAnnotId(annot.id);
                      }
                      onChangeFocusedFillFormFieldId?.(annot.id);
                    }}
                    onBlur={() => {
                      if (!wasRecentRibbonInteraction()) {
                        setFocusedFormFieldId((prev) => (prev === annot.id ? null : prev));
                      }
                    }}
                    onKeyDown={(e) => {
                      if (isFormMode && e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        (e.currentTarget as HTMLElement).blur();
                        setEditingAnnotId((prev) => (prev === annot.id ? null : prev));
                        return;
                      }
                      if (e.key === 'Tab' && onFillFormTabNavigate?.(annot.id, e.shiftKey)) {
                        e.preventDefault();
                        e.stopPropagation();
                      }
                    }}
                    onChange={(e) => {
                      onUpdateAnnotation(annot.id, { text: e.target.value });
                      if (isFormMode) {
                        setEditingAnnotId((prev) => (prev === annot.id ? null : prev));
                      }
                    }}
                    className="w-full h-full bg-transparent outline-none cursor-pointer appearance-none"
                    style={{
                      paddingLeft: `${padX}px`,
                      paddingRight: `${chevronSizePx + Math.max(2, 2 * scale)}px`,
                      fontFamily: resolvedFontFamily,
                      fontSize: `${resolvedFontSizePx}px`,
                      fontWeight: resolvedFontWeight,
                      fontStyle: resolvedFontStyle,
                      fontKerning: 'none',
                      fontVariantLigatures: 'none',
                      color: resolvedTextColor,
                      textAlign: resolvedTextAlign,
                      lineHeight: 1,
                    }}
                  >
                    <option value="">—</option>
                    {!selectOptionsHasValue && (
                      <option value={rawVal}>{rawVal}</option>
                    )}
                    {options.map((opt, idx) => (
                      <option key={idx} value={opt.exportValue ?? opt.label}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  <ChevronDown
                    className="pointer-events-none absolute right-1 shrink-0 opacity-70"
                    style={{
                      width: `${chevronSizePx}px`,
                      height: `${chevronSizePx}px`,
                      color: resolvedTextColor,
                    }}
                  />
                </div>
              );
            })()}

            {isListboxField && (() => {
              const rawOptions = annot.formField?.options || [];
              const options = annot.formField?.sortOptions
                ? [...rawOptions].sort((a, b) =>
                    (a.label || '').localeCompare(b.label || '', undefined, {
                      sensitivity: 'base',
                    })
                  )
                : rawOptions;
              const isReadOnly = Boolean(isDocumentReadOnly || annot.formField?.readOnly);
              const isMulti = Boolean(annot.formField?.multiSelect);
              const selectedList =
                isMulti && Array.isArray(annot.formField?.selectedValues)
                  ? annot.formField.selectedValues
                  : annot.text
                  ? [annot.text]
                  : isFormMode
                  ? isMulti && Array.isArray(annot.formField?.defaultSelectedValues)
                    ? annot.formField.defaultSelectedValues
                    : annot.formField?.defaultValue
                    ? [annot.formField.defaultValue]
                    : []
                  : [];
              const selectedSet = new Set(selectedList);
              const padX = Math.max(0.5, 2 * scale);
              const padY = Math.max(0.5, 1.5 * scale);
              const resolvedFontFamily = resolveCanvasFontFamily(annot.style.fontFamily);
              const resolvedFontSizePx = formFontSizePt * scale;
              const resolvedFontWeight = annot.style.fontWeight === 'bold' ? 'bold' : 'normal';
              const resolvedFontStyle = annot.style.fontStyle === 'italic' ? 'italic' : 'normal';
              const resolvedTextColor =
                toRgba(annot.style.textColor || '#0F172A', opacity) ||
                annot.style.textColor ||
                '#0F172A';
              const resolvedTextAlign =
                annot.style.textAlign === 'center' || annot.style.textAlign === 'right'
                  ? annot.style.textAlign
                  : 'left';
              const fillListboxTitle = !isFormMode
                ? getFormFieldDisplayLabel({
                    tooltip: annot.formField?.tooltip,
                    fieldName: annot.fieldName,
                    mappingName: annot.formField?.mappingName,
                  }) || undefined
                : annot.formField?.tooltip || undefined;

              return (
                <div
                  ref={(el) => {
                    const topIdx = annot.formField?.listTopIndex;
                    if (
                      el &&
                      !isFormMode &&
                      typeof topIdx === 'number' &&
                      topIdx > 0 &&
                      !restoredListboxTopRef.current.has(annot.id)
                    ) {
                      restoredListboxTopRef.current.add(annot.id);
                      requestAnimationFrame(() => {
                        const targetChild = el.children[topIdx] as HTMLElement | undefined;
                        if (targetChild) {
                          el.scrollTop = targetChild.offsetTop;
                        }
                      });
                    }
                  }}
                  role="listbox"
                  data-form-field-id={annot.id}
                  aria-multiselectable={isMulti || undefined}
                  aria-readonly={isReadOnly || undefined}
                  title={fillListboxTitle}
                  tabIndex={(!isFormMode || isEditing) && !isReadOnly ? 0 : -1}
                  onPointerDown={(e) => {
                    if (!isFormMode || isEditing) e.stopPropagation();
                  }}
                  onFocus={() => {
                    setFocusedFormFieldId(annot.id);
                    if (isFormMode && !isReadOnly) {
                      setEditingAnnotId(annot.id);
                    }
                    if (!isFormMode && !isReadOnly) {
                      onChangeFocusedFillFormFieldId?.(annot.id);
                    }
                  }}
                  onBlur={() => {
                    if (!wasRecentRibbonInteraction()) {
                      setFocusedFormFieldId((prev) => (prev === annot.id ? null : prev));
                    }
                  }}
                  onKeyDown={(e) => {
                    if (isFormMode && isEditing && e.key === 'Escape') {
                      e.preventDefault();
                      e.stopPropagation();
                      (e.currentTarget as HTMLElement).blur();
                      setEditingAnnotId((prev) => (prev === annot.id ? null : prev));
                      return;
                    }
                    if (e.key === 'Tab' && onFillFormTabNavigate?.(annot.id, e.shiftKey)) {
                      e.preventDefault();
                      e.stopPropagation();
                    }
                  }}
                  className={`w-full h-full overflow-y-auto outline-none select-none ${
                    isFormMode && !isEditing
                      ? 'pointer-events-none'
                      : isReadOnly
                      ? 'cursor-default'
                      : 'cursor-pointer'
                  }`}
                >
                  {options.map((opt, idx) => {
                    const optVal = opt.exportValue ?? opt.label;
                    const isRowSelected =
                      selectedSet.has(optVal) || selectedSet.has(opt.label);
                    return (
                      <div
                        key={idx}
                        role="option"
                        aria-selected={isRowSelected}
                        onClick={(e) => {
                          if ((isFormMode && !isEditing) || isReadOnly) return;
                          e.stopPropagation();
                          setFocusedFormFieldId(annot.id);
                          onChangeFocusedFillFormFieldId?.(annot.id);
                          if (isMulti && (e.ctrlKey || e.metaKey)) {
                            const currentArr = Array.isArray(annot.formField?.selectedValues)
                              ? annot.formField.selectedValues
                              : annot.text
                              ? [annot.text]
                              : [];
                            const nextArr = currentArr.includes(optVal)
                              ? currentArr.filter((v) => v !== optVal)
                              : [...currentArr, optVal];
                            onUpdateAnnotation(annot.id, {
                              text: nextArr[0] || '',
                              formField: {
                                ...(annot.formField || {}),
                                selectedValues: nextArr,
                              },
                            });
                          } else {
                            onUpdateAnnotation(annot.id, {
                              text: optVal,
                              ...(isMulti
                                ? {
                                    formField: {
                                      ...(annot.formField || {}),
                                      selectedValues: [optVal],
                                    },
                                  }
                                : {}),
                            });
                          }
                        }}
                        className="truncate transition-colors"
                        style={{
                          padding: `${padY}px ${padX}px`,
                          fontFamily: resolvedFontFamily,
                          fontSize: `${resolvedFontSizePx}px`,
                          fontWeight: isRowSelected ? 'bold' : resolvedFontWeight,
                          fontStyle: resolvedFontStyle,
                          fontKerning: 'none',
                          fontVariantLigatures: 'none',
                          color: resolvedTextColor,
                          textAlign: resolvedTextAlign,
                          lineHeight: 1.2,
                          backgroundColor: isRowSelected
                            ? toRgba(tempFormFieldColor, 0.22) || 'rgba(59, 130, 246, 0.22)'
                            : 'transparent',
                        }}
                      >
                        {opt.label}
                      </div>
                    );
                  })}
                </div>
              );
            })()}

            {isButtonField && (() => {
              const isReadOnly = Boolean(isDocumentReadOnly || annot.formField?.readOnly);
              const caption = annot.formField?.buttonCaption ?? '';
              const actionType = annot.formField?.buttonActionType || 'none';
              const resolvedFontFamily = resolveCanvasFontFamily(annot.style.fontFamily);
              const resolvedFontSizePx = formFontSizePt * scale;
              const resolvedFontWeight = annot.style.fontWeight === 'bold' ? 'bold' : 'normal';
              const resolvedFontStyle = annot.style.fontStyle === 'italic' ? 'italic' : 'normal';
              const resolvedTextColor =
                toRgba(annot.style.textColor || '#0F172A', opacity) ||
                annot.style.textColor ||
                '#0F172A';
              const resolvedTextAlign: 'left' | 'center' | 'right' =
                annot.style.textAlign === 'left' || annot.style.textAlign === 'right'
                  ? annot.style.textAlign
                  : 'center';
              const justifyClass =
                resolvedTextAlign === 'left'
                  ? 'justify-start'
                  : resolvedTextAlign === 'right'
                  ? 'justify-end'
                  : 'justify-center';
              const padX = Math.max(0.5, 2 * scale);

              const actionBadgeLabel =
                actionType === 'reset'
                  ? 'Reset'
                  : actionType === 'print'
                  ? 'Print'
                  : actionType === 'uri'
                  ? 'URL'
                  : actionType === 'goto'
                  ? `Page ${annot.formField?.buttonActionPage || 1}`
                  : null;

              const hoverTitle =
                annot.formField?.tooltip ||
                (actionType === 'uri' && annot.formField?.buttonActionUrl
                  ? annot.formField.buttonActionUrl
                  : actionType === 'goto' && annot.formField?.buttonActionPage
                  ? `Go to Page ${annot.formField.buttonActionPage}`
                  : actionType === 'reset'
                  ? 'Reset Form'
                  : actionType === 'print'
                  ? 'Print Document'
                  : caption || annot.fieldName || undefined);

              if (isFormMode) {
                if (isEditing) {
                  return (
                    <div
                      className={`relative w-full h-full flex items-center ${justifyClass} overflow-clip`}
                      style={{
                        paddingLeft: `${padX}px`,
                        paddingRight: `${padX}px`,
                      }}
                    >
                      <input
                        type="text"
                        data-form-button-caption-id={annot.id}
                        value={caption}
                        placeholder="Button"
                        onPointerDown={(e) => e.stopPropagation()}
                        onChange={(e) => {
                          const san = sanitizeTextForWinAnsiDetailed(e.target.value, {
                            preserveTabs: false,
                          });
                          if (san.changed) {
                            const toast = formatSanitizationToast(san);
                            if (toast) onSanitizationNotice(toast);
                          }
                          if (textEditHistoryRecordedRef.current !== annot.id) {
                            onBeginAnnotationEdit?.();
                            textEditHistoryRecordedRef.current = annot.id;
                          }
                          onUpdateAnnotation(
                            annot.id,
                            {
                              formField: {
                                ...(annot.formField || {}),
                                buttonCaption: san.text,
                              },
                            },
                            { skipHistory: true }
                          );
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === 'Escape') {
                            e.preventDefault();
                            e.stopPropagation();
                            (e.currentTarget as HTMLElement).blur();
                            setEditingAnnotId((prev) => (prev === annot.id ? null : prev));
                          }
                        }}
                        onBlur={() => {
                          if (textEditHistoryRecordedRef.current === annot.id) {
                            textEditHistoryRecordedRef.current = null;
                          }
                        }}
                        className="w-full h-full bg-transparent outline-none"
                        style={{
                          fontFamily: resolvedFontFamily,
                          fontSize: `${resolvedFontSizePx}px`,
                          fontWeight: resolvedFontWeight,
                          fontStyle: resolvedFontStyle,
                          fontKerning: 'none',
                          fontVariantLigatures: 'none',
                          color: resolvedTextColor,
                          textAlign: resolvedTextAlign,
                          lineHeight: 1.15,
                        }}
                      />
                    </div>
                  );
                }
                return (
                  <div
                    className={`relative w-full h-full flex items-center ${justifyClass} overflow-clip pointer-events-none select-none`}
                    style={{
                      paddingLeft: `${padX}px`,
                      paddingRight: `${padX}px`,
                      fontFamily: resolvedFontFamily,
                      fontSize: `${resolvedFontSizePx}px`,
                      fontWeight: resolvedFontWeight,
                      fontStyle: resolvedFontStyle,
                      fontKerning: 'none',
                      fontVariantLigatures: 'none',
                      color: resolvedTextColor,
                      lineHeight: 1.15,
                    }}
                  >
                    <span className="truncate">{caption}</span>
                    {actionBadgeLabel && (
                      <span
                        className="absolute right-0.5 bottom-0.5 px-1 py-px rounded text-[8px] font-semibold leading-none tracking-tight bg-slate-800/80 text-white shadow-sm"
                        style={{ pointerEvents: 'none' }}
                      >
                        {actionBadgeLabel}
                      </span>
                    )}
                  </div>
                );
              }

              return (
                <button
                  type="button"
                  data-form-field-id={annot.id}
                  disabled={isReadOnly}
                  tabIndex={isReadOnly ? -1 : 0}
                  title={hoverTitle}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                  }}
                  onFocus={() => {
                    setFocusedFormFieldId(annot.id);
                    if (!isReadOnly) {
                      onChangeFocusedFillFormFieldId?.(annot.id);
                    }
                  }}
                  onBlur={() => {
                    setFocusedFormFieldId((prev) => (prev === annot.id ? null : prev));
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!isReadOnly) {
                      onChangeFocusedFillFormFieldId?.(annot.id);
                      onExecuteFormButtonAction?.(annot);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Tab' && onFillFormTabNavigate?.(annot.id, e.shiftKey)) {
                      e.preventDefault();
                      e.stopPropagation();
                      return;
                    }
                  }}
                  className={`w-full h-full flex items-center ${justifyClass} overflow-clip outline-none select-none transition-transform ${
                    isReadOnly
                      ? 'cursor-default opacity-75'
                      : 'cursor-pointer active:translate-y-[0.5px]'
                  }`}
                  style={{
                    paddingLeft: `${padX}px`,
                    paddingRight: `${padX}px`,
                    backgroundColor: 'transparent',
                    fontFamily: resolvedFontFamily,
                    fontSize: `${resolvedFontSizePx}px`,
                    fontWeight: resolvedFontWeight,
                    fontStyle: resolvedFontStyle,
                    fontKerning: 'none',
                    fontVariantLigatures: 'none',
                    color: resolvedTextColor,
                    lineHeight: 1.15,
                  }}
                >
                  <span className="truncate">{caption}</span>
                </button>
              );
            })()}

            {isSignatureField && (() => {
              const isSigned = Boolean(annot.formField?.isSigned);
              const isReadOnly = Boolean(isDocumentReadOnly || annot.formField?.readOnly || isSigned);
              const isCoveredBySig = !isFormMode && signatureCoveredTextFieldIds.has(annot.id);
              const hideSignHereCue = isCoveredBySig && !isFormFieldFocused && !isFormFieldHovered;
              const boxWidthPx = annot.width * widthPx;
              const boxHeightPx = annot.height * heightPx;
              const iconPx = Math.max(9, Math.min(14, Math.min(boxHeightPx * 0.48, 12 * scale)));
              const labelPx = Math.max(8, Math.min(12, Math.min(boxHeightPx * 0.42, 10.5 * scale)));
              const showLabelText = boxWidthPx >= 44 && boxHeightPx >= 12;

              if (isFormMode) {
                return (
                  <div
                    className="w-full h-full flex items-center justify-center gap-1 px-1.5 overflow-clip pointer-events-none select-none"
                    style={{
                      color:
                        toRgba(tempFormFieldColor, 0.88 * opacity) || 'rgba(37, 99, 235, 0.88)',
                    }}
                  >
                    <PenTool
                      className="shrink-0"
                      style={{ width: `${iconPx}px`, height: `${iconPx}px` }}
                    />
                    {showLabelText && (
                      <span
                        className="truncate font-medium"
                        style={{ fontSize: `${labelPx}px`, lineHeight: 1 }}
                      >
                        Signature
                      </span>
                    )}
                  </div>
                );
              }

              if (isSigned) {
                return (
                  <div
                    className="w-full h-full pointer-events-none select-none"
                    title="Signed"
                  />
                );
              }

              return (
                <div
                  role="button"
                  data-form-field-id={annot.id}
                  tabIndex={isReadOnly ? -1 : 0}
                  aria-label={annot.formField?.tooltip || annot.fieldName || 'Sign here'}
                  title={annot.formField?.tooltip || annot.fieldName || 'Click to sign'}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (isReadOnly) return;
                    (e.currentTarget as HTMLElement).focus({ preventScroll: true });
                    setFocusedFormFieldId(annot.id);
                    onChangeFocusedFillFormFieldId?.(annot.id);
                    setFormPopupManualFilterQuery('');
                    setFormPopupDismissedForFocus(false);
                  }}
                  onFocus={() => {
                    if (isReadOnly) return;
                    setFocusedFormFieldId(annot.id);
                    onChangeFocusedFillFormFieldId?.(annot.id);
                    setFormPopupManualFilterQuery('');
                    setFormPopupDismissedForFocus(false);
                  }}
                  onBlur={(e) => {
                    const nextTarget = e.relatedTarget as HTMLElement | null;
                    if (nextTarget && nextTarget.closest('[data-form-saved-text-popup="true"]')) {
                      return;
                    }
                    setFocusedFormFieldId((prev) => (prev === annot.id ? null : prev));
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Tab') {
                      if (onFillFormTabNavigate?.(annot.id, e.shiftKey)) {
                        e.preventDefault();
                        e.stopPropagation();
                      }
                      return;
                    }
                    if (formSavedTextPopupRef.current?.handleKeyDown(e)) {
                      return;
                    }
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      e.stopPropagation();
                      setFormPopupDismissedForFocus(true);
                    }
                  }}
                  className={`w-full h-full flex items-center justify-center gap-1 px-1.5 overflow-clip outline-none select-none ${
                    isReadOnly ? 'cursor-default' : 'cursor-pointer'
                  }`}
                >
                  {!isReadOnly && !hideSignHereCue && (
                    <span
                      className="inline-flex items-center gap-1 min-w-0 max-w-full pointer-events-none"
                      style={{
                        color: isFormFieldFocused
                          ? toRgba(tempFormFieldColor, 0.92 * opacity) || 'rgba(37, 99, 235, 0.92)'
                          : toRgba(tempFormFieldColor, 0.72 * opacity) || 'rgba(37, 99, 235, 0.72)',
                      }}
                    >
                      <PenTool
                        className="shrink-0"
                        style={{ width: `${iconPx}px`, height: `${iconPx}px` }}
                      />
                      {showLabelText && (
                        <span
                          className="truncate font-medium italic"
                          style={{ fontSize: `${labelPx}px`, lineHeight: 1 }}
                        >
                          Sign here
                        </span>
                      )}
                    </span>
                  )}
                </div>
              );
            })()}

            {(annot.type === 'signature' || annot.type === 'image-stamp') && (
              <div
                className="w-full h-full flex items-center justify-center overflow-clip"
                style={
                  isAppearanceStamp && (hasBorder || hasFill)
                    ? {
                        boxSizing: 'border-box',
                        border: hasBorder
                          ? `${Math.max(1, (annot.style.strokeWidth ?? 0) * scale)}px solid ${
                              stampColorToRgba(
                                annot.style.strokeColor,
                                (annot.style.borderOpacity ?? 1) * (annot.style.opacity ?? 1),
                                'transparent'
                              )
                            }`
                          : undefined,
                        backgroundColor: hasFill
                          ? stampColorToRgba(
                              annot.style.fillColor,
                              (annot.style.fillOpacity ?? 1) * (annot.style.opacity ?? 1),
                              'transparent'
                            )
                          : undefined,
                      }
                    : undefined
                }
              >
                {symbolDef ? (
                  <StampSymbolSvg
                    symbol={symbolDef}
                    color={annot.style.textColor || annot.style.strokeColor}
                    opacity={annot.style.textOpacity ?? annot.style.opacity ?? 1}
                  />
                ) : annot.imageDataUrl ? (
                  <img
                    src={annot.imageDataUrl}
                    alt={annot.stampMeta?.subject || annot.stampMeta?.name || annot.text || 'Stamp'}
                    draggable={false}
                    className={`w-full h-full ${
                      isAppearanceStamp ? 'object-fill' : 'object-contain'
                    } pointer-events-none`}
                    style={{ opacity: annot.style.opacity ?? 1 }}
                  />
                ) : isAppearanceStamp ? null : (
                  (() => {
                    const masterOp = annot.style.opacity ?? 1;
                    const borderRgba = stampColorToRgba(
                      annot.style.strokeColor,
                      (annot.style.borderOpacity ?? 1) * masterOp,
                      '#DC2626'
                    );
                    const fillRgba = stampColorToRgba(
                      annot.style.fillColor,
                      (annot.style.fillOpacity ?? 1) * masterOp,
                      'transparent'
                    );
                    const textRgba = stampColorToRgba(
                      annot.style.textColor || annot.style.strokeColor || '#DC2626',
                      (annot.style.textOpacity ?? 1) * masterOp,
                      '#DC2626'
                    );
                    return (
                      <div
                        className="w-full h-full flex items-center justify-center font-bold uppercase tracking-wider px-1 text-center"
                        style={{
                          boxSizing: 'border-box',
                          border: hasBorder
                            ? `${Math.max(1, (annot.style.strokeWidth ?? 2) * scale)}px solid ${borderRgba}`
                            : undefined,
                          backgroundColor: hasFill ? fillRgba : undefined,
                          color: textRgba,
                          fontSize: `${(annot.style.fontSize || 12) * scale}px`,
                        }}
                      >
                        {annot.text || 'STAMP'}
                      </div>
                    );
                  })()
                )}
              </div>
            )}
          </div>
          {isExternallyHovered && !isEditing && htmlHoverGlow && (
            <div
              className="absolute pointer-events-none"
              style={{
                boxSizing: 'border-box',
                left: `${divLeft}px`,
                top: `${divTop}px`,
                width: `${divWidth}px`,
                height: `${liftedHtmlHeightPx}px`,
                zIndex: EXTERNAL_HOVER_GLOW_Z,
                boxShadow: htmlHoverGlow,
                transform: divTransform,
                transformOrigin: divTransformOrigin,
              }}
            />
          )}
          {renderLiftedHtmlHit && (
            <div
              className="absolute pointer-events-auto"
              style={{
                boxSizing: 'border-box',
                left: `${divLeft}px`,
                top: `${divTop}px`,
                width: `${divWidth}px`,
                height: `${liftedHtmlHeightPx}px`,
                zIndex: LIFTED_SELECTED_HIT_Z,
                boxShadow: boxSelShadow,
                outline: boxOutlineStyle,
                outlineOffset: boxOutlineOffset,
                transition: selectionChromeTransition,
                transform: divTransform,
                transformOrigin: divTransformOrigin,
                cursor: isDocumentReadOnly ? 'default' : 'move',
              }}
              onPointerEnter={() => {
                setHoveredAnnotId(annot.id);
                if (isFormField) {
                  setHoveredFormFieldId(annot.id);
                }
              }}
              onPointerLeave={() => {
                setHoveredAnnotId((prev) => (prev === annot.id ? null : prev));
                if (isFormField) {
                  setHoveredFormFieldId((prev) => (prev === annot.id ? null : prev));
                }
              }}
              onPointerDown={(e) => {
                if (isFormMode && isFormField && e.button === 0 && e.altKey) {
                  e.stopPropagation();
                  e.preventDefault();
                  if (formModeEditTrigger === 'alt-click') {
                    triggerFormModeQuickFill(annot);
                  } else {
                    onSelectAnnotations([annot.id]);
                    onOpenFormFieldPropertiesModal?.(annot.id);
                  }
                  return;
                }
                startMoveAnnotation(e, annot);
              }}
              onDoubleClick={(e) => {
                if (isDocumentReadOnly) return;
                if (e.ctrlKey || e.metaKey || e.shiftKey) return;
                if (isFormMode && isFormField) {
                  e.stopPropagation();
                  if (formModeEditTrigger === 'double-click') {
                    triggerFormModeQuickFill(annot);
                  } else {
                    onSelectAnnotations([annot.id]);
                    onOpenFormFieldPropertiesModal?.(annot.id);
                  }
                  return;
                }
                if (isTypewriter) {
                  e.stopPropagation();
                  onSelectAnnotations([annot.id]);
                  setEditingAnnotId(annot.id);
                }
              }}
              onContextMenu={(e) => triggerAnnotationContextMenu(e, annot, bypassHit)}
            />
          )}
          </React.Fragment>
        );
        };
        return (
          <>
            {pageAnnotations.map((annot) => renderPlacedAnnotation(annot, false))}
            {cursorPastePreview?.kind === 'annotations' && (
              <div
                className="absolute inset-0 pointer-events-none"
                style={{
                  opacity: 0.68,
                  zIndex: BASE_TIER_Z.CANVAS.GHOST_PREVIEW,
                }}
              >
                {cursorPastePreview.items.map((ghostAnnot) =>
                  renderPlacedAnnotation(ghostAnnot, true)
                )}
              </div>
            )}

            {/* Fill-Mode Saved Text & Recent Popup (mounted inside PDF page container) */}
            {!isFormMode &&
              !formPopupDismissedForFocus &&
              focusedFormFieldId &&
              (() => {
                const activeAnnot = pageAnnotations.find((a) => a.id === focusedFormFieldId);
                if (!activeAnnot) return null;
                const isEligibleTextField =
                  activeAnnot.type === 'form-textfield' &&
                  !activeAnnot.formField?.readOnly &&
                  !activeAnnot.formField?.password;
                const isEligibleEditableDropdown =
                  activeAnnot.type === 'form-dropdown' &&
                  !activeAnnot.formField?.readOnly &&
                  Boolean(activeAnnot.formField?.allowCustomText);
                const isEligibleSignatureField =
                  activeAnnot.type === 'form-signature' &&
                  !activeAnnot.formField?.readOnly &&
                  !activeAnnot.formField?.isSigned;
                if (
                  !isEligibleTextField &&
                  !isEligibleEditableDropdown &&
                  !isEligibleSignatureField
                )
                  return null;

                const fieldRectPx = {
                  left: activeAnnot.x * widthPx,
                  top: activeAnnot.y * heightPx,
                  width: Math.max(12, activeAnnot.width * widthPx),
                  height: Math.max(12, activeAnnot.height * heightPx),
                };

                const handlePopupInsertText = (rawInsert: string, isTokenChunk?: boolean) => {
                  const isMultiLine =
                    activeAnnot.type === 'form-textfield' &&
                    Boolean(activeAnnot.formField?.multiline);
                  const normalizedChunk = isMultiLine
                    ? rawInsert
                    : rawInsert.replace(/[\r\n]+/g, ' ');
                  const isRichTextTarget =
                    activeAnnot.type === 'form-textfield' &&
                    Boolean(activeAnnot.formField?.richText) &&
                    !activeAnnot.formField?.password &&
                    !activeAnnot.formField?.comb;

                  if (isRichTextTarget) {
                    const editableEl = containerRef.current?.querySelector<HTMLElement>(
                      `[data-form-field-id="${activeAnnot.id}"][data-rich-text-editor="true"]`
                    );
                    const currentVal = activeAnnot.text || '';
                    const domSel = editableEl ? getEditableSelectionOffsets(editableEl) : null;
                    const selStart = domSel
                      ? Math.max(0, Math.min(currentVal.length, Math.min(domSel.start, domSel.end)))
                      : currentVal.length;
                    const selEnd = domSel
                      ? Math.max(0, Math.min(currentVal.length, Math.max(domSel.start, domSel.end)))
                      : currentVal.length;
                    const before = currentVal.slice(0, selStart);

                    let sepBefore = '';
                    if (
                      isTokenChunk &&
                      before.length > 0 &&
                      !/[\s(\[{/\\-]$/.test(before) &&
                      !/^[\s.,;:!?)\]}\/\\-]/.test(normalizedChunk)
                    ) {
                      sepBefore = ' ';
                    }

                    const sanChunk = sanitizeTextForWinAnsiDetailed(`${sepBefore}${normalizedChunk}`, {
                      preserveTabs: false,
                    });
                    let insertPiece = sanChunk.text;
                    if (sanChunk.changed) {
                      const toast = formatSanitizationToast(sanChunk);
                      if (toast) onSanitizationNotice(toast);
                    }
                    const maxLen = activeAnnot.formField?.maxLength;
                    if (typeof maxLen === 'number' && maxLen > 0) {
                      const avail = Math.max(0, maxLen - (currentVal.length - (selEnd - selStart)));
                      if (insertPiece.length > avail) {
                        insertPiece = insertPiece.slice(0, avail);
                      }
                    }

                    const spliced = spliceTextIntoRuns(activeAnnot, selStart, selEnd, insertPiece);
                    const nextCursorPos = selStart + insertPiece.length;
                    const hasStyledRuns = (spliced.runs || []).some((r) =>
                      Boolean(r.style && Object.keys(r.style).length > 0)
                    );
                    const markDirty =
                      Boolean(activeAnnot.formField?.richTextValue) &&
                      !activeAnnot.formField?.richTextDirty;

                    textEditHistoryRecordedRef.current = null;
                    onUpdateAnnotation(activeAnnot.id, {
                      text: spliced.text,
                      runs: hasStyledRuns ? spliced.runs : undefined,
                      ...(markDirty
                        ? {
                            formField: {
                              ...(activeAnnot.formField || {}),
                              richTextDirty: true,
                            },
                          }
                        : {}),
                    });

                    requestAnimationFrame(() => {
                      const targetEl = containerRef.current?.querySelector<HTMLElement>(
                        `[data-form-field-id="${activeAnnot.id}"][data-rich-text-editor="true"]`
                      );
                      if (targetEl) {
                        if (document.activeElement !== targetEl) {
                          targetEl.focus({ preventScroll: true });
                          resetHiddenAncestorScroll(targetEl);
                        }
                        setEditableSelectionOffsets(targetEl, nextCursorPos, nextCursorPos);
                        onRichTextSelectionChange({
                          annotId: activeAnnot.id,
                          start: nextCursorPos,
                          end: nextCursorPos,
                        });
                      }
                    });
                    return;
                  }

                  const inputEl = containerRef.current?.querySelector<
                    HTMLInputElement | HTMLTextAreaElement
                  >(`[data-form-field-id="${activeAnnot.id}"]`);

                  const currentVal = inputEl ? inputEl.value : activeAnnot.text || '';
                  const selStart =
                    inputEl && typeof inputEl.selectionStart === 'number'
                      ? inputEl.selectionStart
                      : currentVal.length;
                  const selEnd =
                    inputEl && typeof inputEl.selectionEnd === 'number'
                      ? inputEl.selectionEnd
                      : currentVal.length;

                  const before = currentVal.slice(0, selStart);
                  const after = currentVal.slice(selEnd);

                  let sepBefore = '';
                  if (
                    isTokenChunk &&
                    before.length > 0 &&
                    !/[\s(\[{/\\-]$/.test(before) &&
                    !/^[\s.,;:!?)\]}\/\\-]/.test(normalizedChunk)
                  ) {
                    sepBefore = ' ';
                  }

                  let candidateText = `${before}${sepBefore}${normalizedChunk}${after}`;
                  let nextCursorPos = before.length + sepBefore.length + normalizedChunk.length;

                  const san = sanitizeTextForWinAnsiDetailed(candidateText, {
                    preserveTabs: false,
                  });
                  candidateText = san.text;
                  if (san.changed) {
                    const toast = formatSanitizationToast(san);
                    if (toast) onSanitizationNotice(toast);
                  }

                  const maxLen = activeAnnot.formField?.maxLength;
                  if (typeof maxLen === 'number' && maxLen > 0 && candidateText.length > maxLen) {
                    candidateText = candidateText.slice(0, maxLen);
                    nextCursorPos = Math.min(nextCursorPos, candidateText.length);
                  }

                  // Enforce DoNotScroll if enabled and not shrinkToFit
                  if (
                    activeAnnot.type === 'form-textfield' &&
                    activeAnnot.formField?.scrollLongText === false &&
                    !activeAnnot.formField?.shrinkToFit &&
                    !(
                      Boolean(activeAnnot.formField?.comb) &&
                      (activeAnnot.formField?.maxLength ?? 0) > 0 &&
                      !isMultiLine
                    )
                  ) {
                    const activeFormFontSizePt = activeAnnot.style.fontSize || 12;

                    while (
                      candidateText.length > (activeAnnot.text || '').length &&
                      !doesFormFieldTextFitPt({
                        text: candidateText,
                        boxWidthPt: activeAnnot.width * baseSize.width,
                        boxHeightPt: activeAnnot.height * baseSize.height,
                        fontSizePt: activeFormFontSizePt,
                        multiline: isMultiLine,
                        lineHeight: 1.15,
                        fontFamily: activeAnnot.style.fontFamily,
                        fontWeight:
                          activeAnnot.style.fontWeight === 'bold' ? 'bold' : 'normal',
                        fontStyle:
                          activeAnnot.style.fontStyle === 'italic' ? 'italic' : 'normal',
                      })
                    ) {
                      candidateText = candidateText.slice(0, -1);
                    }
                    nextCursorPos = Math.min(nextCursorPos, candidateText.length);
                  }

                  // Record one undo step via onUpdateAnnotation (skipHistory: false) and trigger live linked-field mirroring
                  textEditHistoryRecordedRef.current = null;
                  onUpdateAnnotation(activeAnnot.id, { text: candidateText });

                  requestAnimationFrame(() => {
                    const targetEl = containerRef.current?.querySelector<
                      HTMLInputElement | HTMLTextAreaElement
                    >(`[data-form-field-id="${activeAnnot.id}"]`);
                    if (targetEl) {
                      if (document.activeElement !== targetEl) {
                        targetEl.focus({ preventScroll: true });
                        resetHiddenAncestorScroll(targetEl);
                      }
                      const clampedPos = Math.min(nextCursorPos, targetEl.value.length);
                      targetEl.setSelectionRange(clampedPos, clampedPos);
                    }
                  });
                };

                const handlePopupStampSignature = (sig: PredefinedStamp) => {
                  const pageW = Math.max(1, baseSize.width);
                  const pageH = Math.max(1, baseSize.height);
                  const fieldLeftPt = activeAnnot.x * pageW;
                  const fieldTopPt = activeAnnot.y * pageH;
                  const fieldWidthPt = Math.max(8, activeAnnot.width * pageW);
                  const fieldHeightPt = Math.max(8, activeAnnot.height * pageH);
                  const fieldRightPt = fieldLeftPt + fieldWidthPt;
                  const fieldBottomPt = fieldTopPt + fieldHeightPt;
                  const fieldCenterXPt = fieldLeftPt + fieldWidthPt / 2;

                  const effectiveFieldAlign =
                    activeAnnot.style.textAlign ?? activeAnnot.textAlign ?? 'left';
                  const targetAlign: 'center' | 'left' =
                    effectiveFieldAlign === 'center' || fieldWidthPt <= 90 ? 'center' : 'left';

                  const baseW = Math.max(8, sig.defaultWidthPt || 130);
                  const baseH = Math.max(6, sig.defaultHeightPt || 44);
                  const effAutoShrink = Boolean(sig.autoShrink);
                  const effAutoExpand = Boolean(sig.autoExpand);
                  const resolvedWritingLineOffsetY = sig.writingLineOffsetY ?? 0.85;
                  const resolvedCenterOffsetX = Math.max(
                    0.05,
                    Math.min(0.95, sig.centerOffsetX ?? 0.5)
                  );

                  const sigSnapCfg = resolveEffectiveSnapConfig({
                    tool: 'signature',
                    settingsMap: toolSnapSettings,
                    globalSnapEnabled: true,
                    ctrlPressed: false,
                    shiftPressed: false,
                  });

                  const probeXPt =
                    targetAlign === 'center'
                      ? fieldCenterXPt
                      : Math.min(fieldRightPt - 1, fieldLeftPt + 2);
                  const res = solveSmartStampSnap({
                    rawXPt: probeXPt,
                    rawYPt: fieldBottomPt,
                    pageWidthPt: pageW,
                    pageHeightPt: pageH,
                    scale,
                    baseWidthPt: baseW,
                    baseHeightPt: baseH,
                    writingLineOffsetY: resolvedWritingLineOffsetY,
                    centerOffsetX: resolvedCenterOffsetX,
                    cellCenterOffsetX: 0.5,
                    cellCenterOffsetY: 0.5,
                    autoShrink: effAutoShrink,
                    autoExpand: effAutoExpand,
                    targets: effectiveTargets,
                    useBaseline: true,
                    useBelowText: sigSnapCfg.snapBelowText,
                    useTopOfText: sigSnapCfg.snapTopOfText,
                    useLineSnap: true,
                    useHorizontalLines: false,
                    useCellCenter: false,
                    smartAlign: true,
                    proximity: snapProximity,
                    snapOffsetSettings,
                    visibleBoundsPt: getVisibleBoundsPt(),
                  });

                  const snapNearFieldWritingLine =
                    res.snapped &&
                    Math.abs(res.writingLineYPt - fieldBottomPt) <= Math.max(12, fieldHeightPt);
                  const writingLineYPt = snapNearFieldWritingLine
                    ? res.writingLineYPt
                    : fieldBottomPt;

                  // Compute horizontal scale budget inside the text field's horizontal span
                  const fieldAvailW = Math.max(8, fieldWidthPt - 2);
                  const fieldWidthScale =
                    targetAlign === 'center'
                      ? Math.min(
                          (fieldCenterXPt - fieldLeftPt) / Math.max(1, resolvedCenterOffsetX * baseW),
                          (fieldRightPt - fieldCenterXPt) /
                            Math.max(1, (1 - resolvedCenterOffsetX) * baseW)
                        )
                      : fieldAvailW / baseW;

                  const snapScale = res.boxWidthPt / baseW;
                  let finalScale = snapNearFieldWritingLine ? snapScale : 1.0;

                  if (effAutoShrink && effAutoExpand) {
                    if (snapNearFieldWritingLine) {
                      finalScale = Math.min(snapScale, fieldWidthScale);
                    } else {
                      const ceilingScale =
                        Math.max(fieldHeightPt * 2.2, baseH * 1.5) / Math.max(1, baseH);
                      const topBoundScale =
                        Math.max(4, writingLineYPt - 2) /
                        Math.max(1, resolvedWritingLineOffsetY * baseH);
                      finalScale = Math.min(fieldWidthScale, ceilingScale, topBoundScale);
                    }
                  } else if (effAutoShrink) {
                    finalScale = Math.min(1.0, finalScale, fieldWidthScale);
                  } else if (effAutoExpand) {
                    if (snapNearFieldWritingLine) {
                      finalScale = Math.max(1.0, Math.min(snapScale, fieldWidthScale));
                    } else {
                      const ceilingScale =
                        Math.max(fieldHeightPt * 2.2, baseH * 1.5) / Math.max(1, baseH);
                      const topBoundScale =
                        Math.max(4, writingLineYPt - 2) /
                        Math.max(1, resolvedWritingLineOffsetY * baseH);
                      finalScale = Math.max(
                        1.0,
                        Math.min(fieldWidthScale, ceilingScale, topBoundScale)
                      );
                    }
                  } else {
                    finalScale = 1.0;
                  }

                  const minFitScale = Math.min(1, Math.max(10 / baseW, 6 / baseH));
                  const maxFitScale = Math.min((pageW - 4) / baseW, (pageH - 4) / baseH);
                  const clampedScale = Math.max(minFitScale, Math.min(maxFitScale, finalScale));
                  const finalW = baseW * clampedScale;
                  const finalH = baseH * clampedScale;

                  const rawBoxLeftPt =
                    targetAlign === 'center'
                      ? fieldCenterXPt - resolvedCenterOffsetX * finalW
                      : fieldLeftPt;
                  const boxLeftPt = Math.max(0, Math.min(pageW - finalW, rawBoxLeftPt));
                  const boxTopPt = Math.max(
                    0,
                    Math.min(pageH - finalH, writingLineYPt - resolvedWritingLineOffsetY * finalH)
                  );

                  const sigId = `stamp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
                  onAddAnnotation({
                    id: sigId,
                    type: 'signature',
                    pageNumber,
                    x: boxLeftPt / pageW,
                    y: boxTopPt / pageH,
                    width: finalW / pageW,
                    height: finalH / pageH,
                    imageDataUrl: sig.imageDataUrl,
                    stampId: sig.id,
                    stampSymbolId: sig.symbolId,
                    text: sig.text || sig.label,
                    writingLineOffsetY: resolvedWritingLineOffsetY,
                    centerOffsetX: sig.centerOffsetX,
                    snapAnchorAlign: targetAlign,
                    resizeAnchorX: targetAlign === 'center' ? resolvedCenterOffsetX : 0,
                    resizeAnchorY: resolvedWritingLineOffsetY,
                    style: {
                      ...activeStyle,
                      strokeColor: sig.borderColor || sig.color || activeStyle.strokeColor,
                      fillColor: sig.fillColor || 'transparent',
                      textColor: sig.textColor || sig.color || activeStyle.textColor,
                      borderOpacity: sig.borderOpacity ?? activeStyle.borderOpacity,
                      fillOpacity: sig.fillOpacity ?? activeStyle.fillOpacity,
                      textOpacity: sig.textOpacity ?? activeStyle.textOpacity,
                      strokeWidth: sig.borderWidth ?? activeStyle.strokeWidth,
                    },
                    createdAt: Date.now(),
                  });

                  setFormPopupDismissedForFocus(true);
                  setFocusedFormFieldId((prev) => (prev === activeAnnot.id ? null : prev));
                  onChangeFocusedFillFormFieldId?.(null);
                  const activeInputEl = containerRef.current?.querySelector<HTMLElement>(
                    `[data-form-field-id="${activeAnnot.id}"]`
                  );
                  if (activeInputEl && document.activeElement === activeInputEl) {
                    activeInputEl.blur();
                  } else if (document.activeElement instanceof HTMLElement) {
                    document.activeElement.blur();
                  }
                  onSelectAnnotations([sigId]);
                };

                return (
                  <FormSavedTextPopup
                    ref={formSavedTextPopupRef}
                    fieldId={activeAnnot.id}
                    fieldRectPx={fieldRectPx}
                    pageWidthPx={widthPx}
                    pageHeightPx={heightPx}
                    fieldMeta={{
                      tooltip: activeAnnot.formField?.tooltip,
                      fieldName: activeAnnot.fieldName,
                      mappingName: activeAnnot.formField?.mappingName,
                    }}
                    manualFilterQuery={formPopupManualFilterQuery}
                    savedTextEntries={savedTextEntries}
                    recentFormValues={recentFormValues}
                    savedSignatures={savedSignatures}
                    forceSignatureMode={isEligibleSignatureField}
                    dropdownOptions={
                      isEligibleEditableDropdown
                        ? activeAnnot.formField?.sortOptions
                          ? [...(activeAnnot.formField?.options || [])].sort((a, b) =>
                              (a.label || '').localeCompare(b.label || '', undefined, {
                                sensitivity: 'base',
                              })
                            )
                          : activeAnnot.formField?.options || []
                        : undefined
                    }
                    currentDropdownValue={activeAnnot.text || ''}
                    onSelectDropdownOption={(optVal) => {
                      textEditHistoryRecordedRef.current = null;
                      onUpdateAnnotation(activeAnnot.id, { text: optVal });
                      setOpenEditableDropdownId(null);
                      setFormPopupDismissedForFocus(true);
                      requestAnimationFrame(() => {
                        const targetEl = containerRef.current?.querySelector<HTMLInputElement>(
                          `[data-form-field-id="${activeAnnot.id}"]`
                        );
                        if (targetEl) {
                          if (document.activeElement !== targetEl) {
                            targetEl.focus({ preventScroll: true });
                            resetHiddenAncestorScroll(targetEl);
                          }
                          const endPos = targetEl.value.length;
                          targetEl.setSelectionRange(endPos, endPos);
                        }
                      });
                    }}
                    onStampSignature={handlePopupStampSignature}
                    onOpenSignaturesModal={onOpenSignaturesModal}
                    onInsertText={handlePopupInsertText}
                    onAddTextToSavedText={(txt) => onAddTextToSavedText?.(txt)}
                    onOpenSavedTextModal={() => onOpenSavedTextModal?.()}
                    onDismiss={() => setFormPopupDismissedForFocus(true)}
                  />
                );
              })()}
          </>
        );
      })()}

      {/* 4b. Active Area-Highlight Draft Multiply Background Layer (direct child of isolated containerRef) */}
      {drawDraft?.kind === 'box' &&
        drawDraft.tool === 'area-highlight' &&
        (() => {
          const opacity = activeStyle.opacity ?? 1;
          const fill =
            activeStyle.fillColor && activeStyle.fillColor !== 'transparent'
              ? activeStyle.fillColor
              : 'none';
          const hlFill = fill === 'none' ? '#FFF300' : fill;
          const bgOpacity = Math.max(0, Math.min(1, (activeStyle.fillOpacity ?? 1) * opacity));
          if (bgOpacity <= 0.001) return null;
          return (
            <svg
              width={widthPx}
              height={heightPx}
              viewBox={`0 0 ${widthPx} ${heightPx}`}
              className="absolute inset-0 pointer-events-none overflow-visible"
              style={{
                zIndex: BASE_TIER_Z.CANVAS.SNAP_AND_DRAFT,
                mixBlendMode: 'multiply',
              }}
            >
              <rect
                x={drawDraft.xPt * scale}
                y={drawDraft.yPt * scale}
                width={Math.max(2, drawDraft.wPt * scale)}
                height={Math.max(2, drawDraft.hPt * scale)}
                fill={hlFill}
                opacity={bgOpacity}
              />
            </svg>
          );
        })()}

      {/* 5. Active Drawing Draft, Live Snap Guides & Debug Highlight SVG Layer (mounted only when non-empty) */}
      {shouldRenderDraftAndGuideSvg && (
        <svg
          width={widthPx}
          height={heightPx}
          viewBox={`0 0 ${widthPx} ${heightPx}`}
          className="absolute inset-0 pointer-events-none overflow-visible"
          style={{ zIndex: BASE_TIER_Z.CANVAS.SNAP_AND_DRAFT }}
        >
        {/* Active Drawing Draft */}
        {drawDraft?.kind === 'box' &&
          (() => {
            const dx = drawDraft.xPt * scale;
            const dy = drawDraft.yPt * scale;
            const dw = Math.max(2, drawDraft.wPt * scale);
            const dh = Math.max(2, drawDraft.hPt * scale);
            const opacity = activeStyle.opacity ?? 1;
            const borderOp = (activeStyle.borderOpacity ?? 1) * opacity;
            const stroke =
              activeStyle.strokeColor && activeStyle.strokeColor !== 'transparent'
                ? activeStyle.strokeColor
                : 'none';
            const fill =
              activeStyle.fillColor && activeStyle.fillColor !== 'transparent'
                ? activeStyle.fillColor
                : 'none';
            const sw = (activeStyle.strokeWidth ?? 2) * scale;
            const dashArr = getStrokeDashArray(activeStyle.lineStyle, sw);

            if (drawDraft.tool === 'area-highlight') {
              const hlFill = fill === 'none' ? '#FFF300' : fill;
              const bgOpacity = Math.max(0, Math.min(1, (activeStyle.fillOpacity ?? 1) * opacity));
              const textOverlayOpacity = Math.max(
                0,
                Math.min(1, (activeStyle.highlightTextOpacity ?? 0) * opacity)
              );
              if (textOverlayOpacity > 0.001) {
                return (
                  <rect
                    x={dx}
                    y={dy}
                    width={dw}
                    height={dh}
                    fill={hlFill}
                    opacity={textOverlayOpacity}
                    style={{ mixBlendMode: 'normal' }}
                  />
                );
              }
              if (bgOpacity <= 0.001) {
                return (
                  <rect
                    x={dx}
                    y={dy}
                    width={dw}
                    height={dh}
                    fill="none"
                    stroke="rgba(37, 99, 235, 0.45)"
                    strokeWidth={1}
                    strokeDasharray="4 3"
                  />
                );
              }
              return null;
            }

            if (drawDraft.tool === 'rect') {
              const fillOp = (activeStyle.fillOpacity ?? 1) * opacity;
              const hasVisibleStroke = borderOp > 0 && sw > 0 && stroke !== 'none';
              const hasVisibleFill = fill !== 'none' && fillOp > 0;
              return (
                <rect
                  x={dx}
                  y={dy}
                  width={dw}
                  height={dh}
                  stroke={
                    hasVisibleStroke
                      ? stroke
                      : !hasVisibleFill
                      ? 'rgba(37, 99, 235, 0.45)'
                      : 'none'
                  }
                  strokeWidth={hasVisibleStroke ? sw : !hasVisibleFill ? 1 : 0}
                  strokeDasharray={hasVisibleStroke ? dashArr : !hasVisibleFill ? '4 3' : undefined}
                  strokeOpacity={hasVisibleStroke ? borderOp : 1}
                  fill={fill}
                  fillOpacity={fill !== 'none' ? fillOp : 0}
                />
              );
            }

            if (drawDraft.tool === 'oval') {
              const fillOp = (activeStyle.fillOpacity ?? 0.35) * opacity;
              const hasVisibleStroke = borderOp > 0 && sw > 0 && stroke !== 'none';
              const hasVisibleFill = fill !== 'none' && fillOp > 0;
              return (
                <ellipse
                  cx={dx + dw / 2}
                  cy={dy + dh / 2}
                  rx={Math.max(1, dw / 2)}
                  ry={Math.max(1, dh / 2)}
                  stroke={
                    hasVisibleStroke
                      ? stroke
                      : !hasVisibleFill
                      ? 'rgba(37, 99, 235, 0.45)'
                      : 'none'
                  }
                  strokeWidth={hasVisibleStroke ? sw : !hasVisibleFill ? 1 : 0}
                  strokeDasharray={hasVisibleStroke ? dashArr : !hasVisibleFill ? '4 3' : undefined}
                  strokeOpacity={hasVisibleStroke ? borderOp : 1}
                  fill={fill}
                  fillOpacity={fill !== 'none' ? fillOp : 0}
                />
              );
            }

            if (drawDraft.tool === 'textbox' || drawDraft.tool === 'callout') {
              const boxSw = Math.max(0.25, activeStyle.strokeWidth ?? 1.5) * scale;
              const hasBoxBorder =
                stroke !== 'none' && borderOp > 0 && (activeStyle.strokeWidth ?? 0) > 0;
              const boxFillOp =
                (activeStyle.fillOpacity ?? (drawDraft.tool === 'callout' ? 0.95 : 1)) * opacity;
              const hasBoxFill = fill !== 'none' && boxFillOp > 0;
              const boxDashArr = getStrokeDashArray(activeStyle.lineStyle, boxSw);
              const inset = hasBoxBorder ? Math.min(boxSw / 2, Math.min(dw, dh) / 4) : 0;

              const boxRect = (
                <rect
                  x={dx + inset}
                  y={dy + inset}
                  width={Math.max(1, dw - inset * 2)}
                  height={Math.max(1, dh - inset * 2)}
                  stroke={
                    hasBoxBorder
                      ? stroke
                      : !hasBoxFill
                      ? 'rgba(37, 99, 235, 0.45)'
                      : 'none'
                  }
                  strokeWidth={hasBoxBorder ? boxSw : !hasBoxFill ? 1 : 0}
                  strokeDasharray={hasBoxBorder ? boxDashArr : !hasBoxFill ? '4 3' : undefined}
                  strokeOpacity={hasBoxBorder ? borderOp : 1}
                  fill={hasBoxFill ? fill : 'none'}
                  fillOpacity={hasBoxFill ? boxFillOp : 0}
                />
              );

              if (drawDraft.tool === 'callout') {
                const px =
                  Math.max(0, drawDraft.xPt / Math.max(1, baseSize.width) - 0.06) * widthPx;
                const py =
                  Math.min(
                    1,
                    (drawDraft.yPt + drawDraft.hPt * 0.5) / Math.max(1, baseSize.height)
                  ) * heightPx;
                const boxMidX = dx + dw / 2;
                const boxMidY = dy + dh / 2;
                const anchorX = px < boxMidX ? dx : dx + dw;
                const anchorY = boxMidY;
                const kneeX = anchorX + (px < boxMidX ? -14 * scale : 14 * scale);
                const leaderColor = stroke === 'none' ? '#DC2626' : stroke;
                const angle = Math.atan2(py - anchorY, px - kneeX);
                return (
                  <g>
                    <polyline
                      points={`${anchorX},${anchorY} ${kneeX},${anchorY} ${px},${py}`}
                      fill="none"
                      stroke={leaderColor}
                      strokeWidth={sw}
                      opacity={borderOp}
                    />
                    {renderSvgLineCap(
                      'draw-draft-callout-tip',
                      px,
                      py,
                      angle,
                      'closed-arrow',
                      'edge',
                      leaderColor,
                      activeStyle.strokeWidth ?? 1.5,
                      scale,
                      borderOp
                    )}
                    {boxRect}
                  </g>
                );
              }

              return boxRect;
            }

            if (drawDraft.tool === 'form-radio') {
              return (
                <ellipse
                  cx={dx + dw / 2}
                  cy={dy + dh / 2}
                  rx={Math.max(1, dw / 2)}
                  ry={Math.max(1, dh / 2)}
                  fill="rgba(37, 99, 235, 0.08)"
                  stroke={tempFormFieldColor || '#2563EB'}
                  strokeWidth={1.5}
                />
              );
            }

            return (
              <rect
                x={dx}
                y={dy}
                width={Math.max(1, drawDraft.wPt * scale)}
                height={Math.max(1, drawDraft.hPt * scale)}
                fill={
                  drawDraft.tool === 'snapshot'
                    ? 'rgba(37, 99, 235, 0.12)'
                    : 'rgba(37, 99, 235, 0.08)'
                }
                stroke={isFormFieldType(drawDraft.tool) ? tempFormFieldColor || '#2563EB' : '#2563EB'}
                strokeWidth={1.5}
                strokeDasharray={drawDraft.tool === 'snapshot' ? '4 3' : undefined}
              />
            );
          })()}

        {drawDraft?.kind === 'line' &&
          (() => {
            const x1 = drawDraft.x1Pt * scale;
            const y1 = drawDraft.y1Pt * scale;
            const x2 = drawDraft.x2Pt * scale;
            const y2 = drawDraft.y2Pt * scale;
            const startCap: LineCapStyle =
              activeStyle.lineStartCap ?? (drawDraft.tool === 'distance' ? 'half-stroke' : 'none');
            const endCap: LineCapStyle =
              activeStyle.lineEndCap ??
              (drawDraft.tool === 'arrow'
                ? 'closed-arrow'
                : drawDraft.tool === 'distance'
                ? 'half-stroke'
                : 'none');
            const startAlign = activeStyle.lineStartCapAlign;
            const endAlign = activeStyle.lineEndCapAlign;
            const strokeColor =
              activeStyle.strokeColor && activeStyle.strokeColor !== 'transparent'
                ? activeStyle.strokeColor
                : '#2563EB';
            const strokeWidthPt = activeStyle.strokeWidth ?? 2;
            const sw = strokeWidthPt * scale;
            const dashArr = getStrokeDashArray(activeStyle.lineStyle, sw);
            const borderOp = (activeStyle.borderOpacity ?? 1) * (activeStyle.opacity ?? 1);
            const clipped = computeClippedLineEndpoints(
              x1,
              y1,
              x2,
              y2,
              startCap,
              startAlign,
              endCap,
              endAlign,
              strokeWidthPt,
              scale
            );
            const draftLenPx = Math.hypot(x2 - x1, y2 - y1);
            const angle = Math.atan2(y2 - y1, x2 - x1);

            let draftDistanceBadge: React.ReactNode = null;
            if (drawDraft.tool === 'distance') {
              const label = computeScaledDistanceLabel(
                drawDraft.x1Pt,
                drawDraft.y1Pt,
                drawDraft.x2Pt,
                drawDraft.y2Pt,
                distanceScale,
                undefined,
                measureSettings
              );
              const midX = (x1 + x2) / 2;
              const midY = (y1 + y2) / 2;
              const rotDeg = computeMeasureTextAngleDeg(
                x1,
                y1,
                x2,
                y2,
                measureSettings.textRotationMode
              );
              const labelFs = Math.max(
                8,
                (measureSettings.fontSize || 12) * (measureSettings.scaleWithZoom ? scale : 1)
              );
              const boxW = Math.max(labelFs * 3, label.length * labelFs * 0.64 + 10);
              const boxH = labelFs * 1.45;
              draftDistanceBadge = (
                <g transform={`translate(${midX}, ${midY}) rotate(${rotDeg})`}>
                  <rect
                    x={-boxW / 2}
                    y={-boxH / 2}
                    width={boxW}
                    height={boxH}
                    rx={2}
                    fill="#FFFFFF"
                    stroke={strokeColor}
                    strokeWidth={1}
                  />
                  <text
                    x={0}
                    y={labelFs * 0.34}
                    textAnchor="middle"
                    fontSize={labelFs}
                    fontFamily="JetBrains Mono, monospace"
                    fontWeight="bold"
                    fill={strokeColor}
                  >
                    {label}
                  </text>
                </g>
              );
            }

            return (
              <g>
                <line
                  x1={clipped.sx1}
                  y1={clipped.sy1}
                  x2={clipped.sx2}
                  y2={clipped.sy2}
                  stroke={strokeColor}
                  strokeWidth={sw}
                  strokeDasharray={dashArr}
                  opacity={borderOp}
                />
                {draftLenPx >= 2 &&
                  renderSvgLineCap(
                    'draw-draft-line-start',
                    x1,
                    y1,
                    angle + Math.PI,
                    startCap,
                    startAlign,
                    strokeColor,
                    strokeWidthPt,
                    scale,
                    borderOp
                  )}
                {draftLenPx >= 2 &&
                  renderSvgLineCap(
                    'draw-draft-line-end',
                    x2,
                    y2,
                    angle,
                    endCap,
                    endAlign,
                    strokeColor,
                    strokeWidthPt,
                    scale,
                    borderOp
                  )}
                {draftDistanceBadge}
              </g>
            );
          })()}

        {/* Live Marquee Hover-Highlight Preview */}
        {marqueePreview && (
          <g pointerEvents="none">
            {pageAnnotations.map((annot) => {
              const willBeSelected = marqueePreview.resultSet.has(annot.id);
              const willBeDeselected =
                marqueePreview.mode === 'toggle' &&
                marqueePreview.baseSet.has(annot.id) &&
                marqueePreview.hitSet.has(annot.id);
              if (!willBeSelected && !willBeDeselected) return null;

              const isLineLike =
                annot.type === 'line' || annot.type === 'arrow' || annot.type === 'distance';
              if (isLineLike) {
                const lx1 = annot.x * widthPx;
                const ly1 = annot.y * heightPx;
                const lx2 = (annot.x2 ?? annot.x + annot.width) * widthPx;
                const ly2 = (annot.y2 ?? annot.y + annot.height) * heightPx;
                const strokeColor = willBeDeselected ? '#EF4444' : '#2563EB';
                const glowColor = willBeDeselected
                  ? 'rgba(239, 68, 68, 0.28)'
                  : 'rgba(37, 99, 235, 0.32)';
                return (
                  <g key={`marquee-hl-${annot.id}`}>
                    <line
                      x1={lx1}
                      y1={ly1}
                      x2={lx2}
                      y2={ly2}
                      stroke={glowColor}
                      strokeWidth={7}
                      strokeLinecap="round"
                    />
                    <line
                      x1={lx1}
                      y1={ly1}
                      x2={lx2}
                      y2={ly2}
                      stroke={strokeColor}
                      strokeWidth={2}
                      strokeLinecap="round"
                      strokeDasharray={willBeDeselected ? '4 2' : undefined}
                    />
                  </g>
                );
              }

              const b = getAnnotFullBoundsNorm(annot);
              const pad = 2;
              const rx = b.minX * widthPx - pad;
              const ry = b.minY * heightPx - pad;
              const rw = Math.max(8, (b.maxX - b.minX) * widthPx) + pad * 2;
              const rh = Math.max(8, (b.maxY - b.minY) * heightPx) + pad * 2;
              return (
                <g key={`marquee-hl-${annot.id}`}>
                  <rect
                    x={rx}
                    y={ry}
                    width={rw}
                    height={rh}
                    rx={2.5}
                    fill={
                      willBeDeselected ? 'rgba(239, 68, 68, 0.08)' : 'rgba(37, 99, 235, 0.14)'
                    }
                    stroke="rgba(255, 255, 255, 0.85)"
                    strokeWidth={3.25}
                  />
                  <rect
                    x={rx}
                    y={ry}
                    width={rw}
                    height={rh}
                    rx={2.5}
                    fill="none"
                    stroke={willBeDeselected ? '#EF4444' : '#2563EB'}
                    strokeWidth={1.75}
                    strokeDasharray={willBeDeselected ? '4 2' : undefined}
                  />
                </g>
              );
            })}
          </g>
        )}

        {drawDraft?.kind === 'marquee' && (
          <rect
            x={Math.min(drawDraft.startXPt, drawDraft.curXPt) * scale}
            y={Math.min(drawDraft.startYPt, drawDraft.curYPt) * scale}
            width={Math.abs(drawDraft.curXPt - drawDraft.startXPt) * scale}
            height={Math.abs(drawDraft.curYPt - drawDraft.startYPt) * scale}
            fill="rgba(37, 99, 235, 0.1)"
            stroke="#2563EB"
            strokeWidth={1}
            strokeDasharray="4 3"
          />
        )}

        {drawDraft?.kind === 'column-select' && (
          <rect
            x={Math.min(drawDraft.startXPt, drawDraft.curXPt) * scale}
            y={Math.min(drawDraft.startYPt, drawDraft.curYPt) * scale}
            width={Math.abs(drawDraft.curXPt - drawDraft.startXPt) * scale}
            height={Math.abs(drawDraft.curYPt - drawDraft.startYPt) * scale}
            fill="rgba(37, 99, 235, 0.13)"
            stroke="#2563EB"
            strokeWidth={1.5}
            strokeDasharray="5 3"
          />
        )}

        {/* Always-on Unsnapped Alignment Crosshairs (faint dashed gray for any unsnapped axis) */}
        {showUnsnappedCrosshairs &&
          (() => {
            if (formPreview?.isPointMode && !drawDraft) {
              const cx = formPreview.boxLeftPt * scale;
              const cy = formPreview.boxTopPt * scale;
              return (
                <g pointerEvents="none">
                  {!formPreview.snappedX && (
                    <line
                      x1={cx}
                      y1={0}
                      x2={cx}
                      y2={heightPx}
                      stroke="#94A3B8"
                      strokeWidth={1}
                      strokeDasharray="4 4"
                      opacity={0.45}
                    />
                  )}
                  {!formPreview.snappedY && (
                    <line
                      x1={0}
                      y1={cy}
                      x2={widthPx}
                      y2={cy}
                      stroke="#94A3B8"
                      strokeWidth={1}
                      strokeDasharray="4 4"
                      opacity={0.45}
                    />
                  )}
                </g>
              );
            }
            if (firstPointHoverSnap && !drawDraft) {
              const cx = firstPointHoverSnap.xPt * scale;
              const cy = firstPointHoverSnap.yPt * scale;
              return (
                <g pointerEvents="none">
                  {!firstPointHoverSnap.snappedX && (
                    <line
                      x1={cx}
                      y1={0}
                      x2={cx}
                      y2={heightPx}
                      stroke="#94A3B8"
                      strokeWidth={1}
                      strokeDasharray="4 4"
                      opacity={0.45}
                    />
                  )}
                  {!firstPointHoverSnap.snappedY && (
                    <line
                      x1={0}
                      y1={cy}
                      x2={widthPx}
                      y2={cy}
                      stroke="#94A3B8"
                      strokeWidth={1}
                      strokeDasharray="4 4"
                      opacity={0.45}
                    />
                  )}
                </g>
              );
            }
            if (
              drawDraft &&
              (drawDraft.kind === 'line' ||
                (drawDraft.kind === 'box' && drawDraft.tool !== 'snapshot') ||
                drawDraft.kind === 'column-select')
            ) {
              const cxPt = drawDraft.kind === 'line' ? drawDraft.x2Pt : drawDraft.curXPt;
              const cyPt = drawDraft.kind === 'line' ? drawDraft.y2Pt : drawDraft.curYPt;
              const hasSnappedV = snapGuides.some((g) => g.kind === 'v');
              const hasSnappedH = snapGuides.some((g) => g.kind === 'h');
              const cx = cxPt * scale;
              const cy = cyPt * scale;
              return (
                <g pointerEvents="none">
                  {!hasSnappedV && (
                    <line
                      x1={cx}
                      y1={0}
                      x2={cx}
                      y2={heightPx}
                      stroke="#94A3B8"
                      strokeWidth={1}
                      strokeDasharray="4 4"
                      opacity={0.45}
                    />
                  )}
                  {!hasSnappedH && (
                    <line
                      x1={0}
                      y1={cy}
                      x2={widthPx}
                      y2={cy}
                      stroke="#94A3B8"
                      strokeWidth={1}
                      strokeDasharray="4 4"
                      opacity={0.45}
                    />
                  )}
                </g>
              );
            }
            return null;
          })()}

        {/* Snap Guide Lines (Solid bright blue for snapped h/v locks, cyan target-line, dashed purple angle) */}
        {[
          ...snapGuides,
          ...(firstPointHoverSnap?.guides || []),
          ...(typewriterPreview?.guides || []),
          ...(stampPreview?.guides || []),
          ...(formPreview?.guides || []),
          ...(cursorPastePreview?.guides || []),
        ].map((g, idx) => {
          const x1 = g.x1Pt * scale;
          const y1 = g.y1Pt * scale;
          const x2 = g.x2Pt * scale;
          const y2 = g.y2Pt * scale;
          if (g.kind === 'point') {
            const isBelow = g.labelPlacement === 'below';
            const anchorY = (g.labelYPt ?? g.y1Pt) * scale;
            const textAnchor = g.labelAlign ?? 'start';
            const labelX = isBelow ? x1 : x1 + 6;
            const labelY = isBelow ? Math.max(y1 + 5, anchorY + 4) : y1 - 6;
            return (
              <g key={`guide-${idx}`}>
                <circle cx={x1} cy={y1} r={3.5} fill="#2563EB" stroke="#FFFFFF" strokeWidth={1} />
                {g.label && (
                  <text
                    x={labelX}
                    y={labelY}
                    textAnchor={textAnchor}
                    dominantBaseline={isBelow ? 'hanging' : 'auto'}
                    fontSize={10}
                    fontFamily="sans-serif"
                    fontWeight="bold"
                    fill="#1D4ED8"
                    stroke="rgba(255, 255, 255, 0.94)"
                    strokeWidth={3}
                    strokeLinejoin="round"
                    style={{ paintOrder: 'stroke' }}
                  >
                    {g.label}
                  </text>
                )}
              </g>
            );
          }
          if (g.isPrintMargin) {
            return null;
          }
          const isTargetLine = g.kind === 'target-line';
          const isAngleGuide = g.kind === 'angle';
          const color = isTargetLine ? '#0EA5E9' : isAngleGuide ? '#7C3AED' : '#2563EB';
          return (
            <g key={`guide-${idx}`}>
              <line
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                stroke={color}
                strokeWidth={isTargetLine ? 2 : isAngleGuide ? 1 : 1.5}
                strokeDasharray={isAngleGuide ? '4 3' : undefined}
                opacity={isAngleGuide ? 0.85 : 0.9}
              />
              {g.label && (
                <text
                  x={(x1 + x2) / 2 + 6}
                  y={(y1 + y2) / 2 - 6}
                  fontSize={10}
                  fontFamily="JetBrains Mono, monospace"
                  fontWeight="bold"
                  fill={color}
                >
                  {g.label}
                </text>
              )}
            </g>
          );
        })}

        {/* Target lock dot on snapped line draft endpoint when axis lock is active */}
        {drawDraft?.kind === 'line' &&
          snapGuides.some((g) => g.kind === 'h' || g.kind === 'v') &&
          !snapGuides.some((g) => g.kind === 'point') && (
            <circle
              cx={drawDraft.x2Pt * scale}
              cy={drawDraft.y2Pt * scale}
              r={3.5}
              fill="#2563EB"
              stroke="#FFFFFF"
              strokeWidth={1}
            />
          )}

        {/* Visual Debug Overlay: Detected Raster Lines */}
        {showRasterLineDebugOverlay &&
          detectedRasterLines?.map((rl, rIdx) => {
            const x1 = (rl.orientation === 'h' ? rl.startPt : rl.posPt) * scale;
            const y1 = (rl.orientation === 'h' ? rl.posPt : rl.startPt) * scale;
            const x2 = (rl.orientation === 'h' ? rl.endPt : rl.posPt) * scale;
            const y2 = (rl.orientation === 'h' ? rl.posPt : rl.endPt) * scale;
            return (
              <line
                key={`raster-dbg-${rIdx}`}
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                stroke="#10B981"
                strokeWidth={Math.max(1.5, (rl.thicknessPt || 1) * scale)}
                opacity={0.75}
              />
            );
          })}

        {/* Visual Debug Overlay: Native Vector Lines */}
        {showVectorLineDebugOverlay &&
          vectorDebugLines.map((vl, vIdx) => {
            const x1 = (vl.orientation === 'h' ? vl.startPt : vl.posPt) * scale;
            const y1 = (vl.orientation === 'h' ? vl.posPt : vl.startPt) * scale;
            const x2 = (vl.orientation === 'h' ? vl.endPt : vl.posPt) * scale;
            const y2 = (vl.orientation === 'h' ? vl.posPt : vl.endPt) * scale;
            return (
              <line
                key={`vector-dbg-${vIdx}`}
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                stroke="#d946ef"
                strokeWidth={Math.max(0.5, vl.thicknessPt && vl.thicknessPt > 0 ? vl.thicknessPt : 0.75) * scale}
                opacity={0.9}
              />
            );
          })}

        {/* Visual Debug Overlay: Line-Equivalent Text Targets */}
        {showLineEquivDebugOverlay &&
          lineEquivDebugLines.map((vl, leIdx) => {
            const yPt = vl.baselineYPt ?? vl.posPt;
            const x1 = vl.startPt * scale;
            const x2 = vl.endPt * scale;
            const y = yPt * scale;
            return (
              <g key={`line-equiv-dbg-${leIdx}`} opacity={0.85}>
                <line
                  x1={x1}
                  y1={y}
                  x2={x2}
                  y2={y}
                  stroke="#d97706"
                  strokeWidth={Math.max(1.75, (vl.thicknessPt || 1) * scale)}
                />
                <line x1={x1} y1={y - 3} x2={x1} y2={y + 3} stroke="#d97706" strokeWidth={1.25} />
                <line x1={x2} y1={y - 3} x2={x2} y2={y + 3} stroke="#d97706" strokeWidth={1.25} />
              </g>
            );
          })}

        {/* Active Debug Highlight Box */}
        {activeDebugHighlight && activeDebugHighlight.pageNumber === pageNumber && (
          <rect
            x={activeDebugHighlight.xMinPt * scale}
            y={activeDebugHighlight.yMinPt * scale}
            width={Math.max(2, (activeDebugHighlight.xMaxPt - activeDebugHighlight.xMinPt) * scale)}
            height={Math.max(2, (activeDebugHighlight.yMaxPt - activeDebugHighlight.yMinPt) * scale)}
            fill="rgba(234, 88, 12, 0.16)"
            stroke="#EA580C"
            strokeWidth={2}
          />
        )}
        </svg>
      )}

      {/* 6. Live Ghost Previews (Typewriter & Signature / Stamp) */}
      {typewriterPreview && (() => {
        const twToRgba = (hex: string | undefined, a: number): string | undefined => {
          if (!hex || hex === 'transparent') return undefined;
          const clean = hex.replace('#', '');
          const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
          const num = parseInt(full, 16);
          if (Number.isNaN(num)) return hex;
          return `rgba(${(num >> 16) & 255}, ${(num >> 8) & 255}, ${num & 255}, ${Math.max(0, Math.min(1, a))})`;
        };
        const baseOpacity = activeStyle.opacity ?? 1;
        const borderOp = (activeStyle.borderOpacity ?? 1) * baseOpacity;
        const fillOp = (activeStyle.fillOpacity ?? 0) * baseOpacity;
        const hasBorder =
          Boolean(activeStyle.strokeColor && activeStyle.strokeColor !== 'transparent') &&
          borderOp > 0 &&
          (activeStyle.strokeWidth ?? 0) > 0;
        const hasFill =
          Boolean(activeStyle.fillColor && activeStyle.fillColor !== 'transparent') &&
          fillOp > 0;

        const baseFontPx = (activeStyle.fontSize || 12) * scale;
        const isSup = activeStyle.textScript === 'superscript';
        const isSub = activeStyle.textScript === 'subscript';
        const effFontPx = isSup || isSub ? Math.max(2, baseFontPx * 0.72) : baseFontPx;
        const decors: string[] = [];
        if (activeStyle.underline) decors.push('underline');
        if (activeStyle.strikethrough) decors.push('line-through');
        const lh = activeStyle.lineHeight ?? 1;
        const indentPx = (activeStyle.textIndentLevel ?? 0) * 14 * scale;
        const spaceBeforePx = (activeStyle.spaceBefore ?? 0) * scale;
        const spaceAfterPx = (activeStyle.spaceAfter ?? 0) * scale;
        const padPx = getTypewriterPaddingPt(activeStyle) * scale;
        const hasNegPreviewPad = padPx < 0;
        const previewMetricPt =
          isSup || isSub
            ? Math.max(2, (activeStyle.fontSize || 12) * 0.72)
            : Math.max(4, activeStyle.fontSize || 12);
        const previewTopTrimPx =
          getTypewriterTopTrimPt(
            previewMetricPt,
            lh,
            activeStyle.fontFamily,
            activeStyle.fontWeight,
            activeStyle.fontStyle
          ) * scale;
        const previewDescenderPadPx =
          getTypewriterDescenderBufferPt(
            previewMetricPt,
            lh,
            activeStyle.fontFamily,
            activeStyle.fontWeight,
            activeStyle.fontStyle
          ) * scale;
        const hasCharScale = Boolean(activeStyle.charScaleX && activeStyle.charScaleX !== 100);
        const textLines = (typewriterPreview.placeholderText || '').split('\n');

        const previewLineNodes = textLines.map((lineText, lIdx) => (
          <div
            key={lIdx}
            style={{
              boxSizing: 'content-box',
              minHeight: `${effFontPx * lh}px`,
              paddingTop: spaceBeforePx > 0 ? `${spaceBeforePx}px` : undefined,
              paddingBottom: spaceAfterPx > 0 ? `${spaceAfterPx}px` : undefined,
            }}
          >
            <span
              style={{
                fontFamily: resolveCanvasFontFamily(activeStyle.fontFamily),
                fontSize: `${effFontPx}px`,
                fontWeight: activeStyle.fontWeight || 'normal',
                fontStyle: activeStyle.fontStyle || 'normal',
                fontKerning: 'none',
                fontVariantLigatures: 'none',
                textDecoration: decors.length > 0 ? decors.join(' ') : undefined,
                color: activeStyle.textColor || '#0F172A',
                opacity: (activeStyle.textOpacity ?? 1) * baseOpacity,
                backgroundColor:
                  activeStyle.textHighlightColor &&
                  activeStyle.textHighlightColor !== 'transparent'
                    ? activeStyle.textHighlightColor
                    : undefined,
                letterSpacing: activeStyle.letterSpacing
                  ? `${activeStyle.letterSpacing * scale}px`
                  : undefined,
                wordSpacing: activeStyle.wordSpacing
                  ? `${activeStyle.wordSpacing * scale}px`
                  : undefined,
                verticalAlign: isSup ? 'super' : isSub ? 'sub' : undefined,
                display: hasCharScale ? 'inline-block' : undefined,
                transform: hasCharScale
                  ? `scaleX(${(activeStyle.charScaleX ?? 100) / 100})`
                  : undefined,
                transformOrigin: 'left center',
              }}
            >
              {lineText.length === 0 ? '\u200B' : lineText}
            </span>
          </div>
        ));

        return (
          <div
            className="absolute pointer-events-none whitespace-pre box-border"
            style={{
              zIndex: BASE_TIER_Z.CANVAS.GHOST_PREVIEW,
              display: 'flex',
              flexDirection: 'column',
              overflow: 'visible',
              left: `${typewriterPreview.boxLeftPt * scale}px`,
              top: `${typewriterPreview.boxTopPt * scale}px`,
              width: `${typewriterPreview.boxWidthPt * scale}px`,
              border: hasBorder
                ? `${getTypewriterBorderPt(activeStyle) * scale}px ${
                    activeStyle.lineStyle === 'dashed'
                      ? 'dashed'
                      : activeStyle.lineStyle === 'dotted'
                      ? 'dotted'
                      : 'solid'
                  } ${twToRgba(activeStyle.strokeColor, borderOp) || activeStyle.strokeColor}`
                : undefined,
              outline: hasBorder ? undefined : '1px dashed rgba(37, 99, 235, 0.75)',
              outlineOffset: hasBorder ? undefined : '-1px',
              backgroundColor: hasFill
                ? twToRgba(activeStyle.fillColor, fillOp)
                : 'rgba(239, 246, 255, 0.35)',
              paddingLeft: hasNegPreviewPad ? 0 : `${padPx + indentPx}px`,
              paddingRight: hasNegPreviewPad ? 0 : `${padPx}px`,
              paddingTop: hasNegPreviewPad ? 0 : `${padPx}px`,
              paddingBottom: hasNegPreviewPad ? 0 : `${padPx}px`,
              fontFamily: resolveCanvasFontFamily(activeStyle.fontFamily),
              fontSize: `${effFontPx}px`,
              fontWeight: activeStyle.fontWeight || 'normal',
              fontStyle: activeStyle.fontStyle || 'normal',
              fontKerning: 'none',
              fontVariantLigatures: 'none',
              lineHeight: lh,
              textAlign: typewriterPreview.textAlign,
              tabSize: 4,
            }}
          >
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                overflow: 'visible',
                margin: hasNegPreviewPad ? `${padPx}px` : undefined,
                paddingLeft: hasNegPreviewPad && indentPx > 0 ? `${indentPx}px` : undefined,
              }}
            >
              <div
                style={{
                  marginTop: `-${previewTopTrimPx}px`,
                  paddingBottom: previewDescenderPadPx > 0 ? `${previewDescenderPadPx}px` : undefined,
                  overflow: 'visible',
                }}
              >
                {previewLineNodes}
              </div>
            </div>
          </div>
        );
      })()}

      {stampPreview &&
        activeStamp &&
        (() => {
          const previewSymbol = activeStamp.symbolId
            ? getStampSymbolById(activeStamp.symbolId)
            : undefined;
          const isTextStampGhost = !activeStamp.imageDataUrl && !previewSymbol;
          if (isTextStampGhost) {
            const bCol = activeStamp.borderColor || activeStamp.color || activeStyle.strokeColor;
            const bOp = activeStamp.borderOpacity ?? activeStyle.borderOpacity ?? 1;
            const bw = activeStamp.borderWidth ?? activeStyle.strokeWidth ?? 2;
            const hasVisBorder = Boolean(bCol && bCol !== 'transparent' && bOp > 0 && bw > 0);
            const fCol = activeStamp.fillColor || 'transparent';
            const fOp = activeStamp.fillOpacity ?? activeStyle.fillOpacity ?? 1;
            const hasVisFill = Boolean(fCol && fCol !== 'transparent' && fOp > 0);
            const tCol = activeStamp.textColor || activeStamp.color || activeStyle.textColor || '#DC2626';
            const tOp = activeStamp.textOpacity ?? activeStyle.textOpacity ?? 1;
            const masterOp = activeStyle.opacity ?? 1;
            return (
              <div
                className="absolute pointer-events-none flex items-center justify-center overflow-hidden"
                style={{
                  zIndex: BASE_TIER_Z.CANVAS.GHOST_PREVIEW,
                  left: `${stampPreview.boxLeftPt * scale}px`,
                  top: `${stampPreview.boxTopPt * scale}px`,
                  width: `${stampPreview.boxWidthPt * scale}px`,
                  height: `${stampPreview.boxHeightPt * scale}px`,
                  opacity: 0.78,
                }}
              >
                <div
                  className="w-full h-full flex items-center justify-center font-bold uppercase tracking-wider px-1 text-center"
                  style={{
                    boxSizing: 'border-box',
                    border: hasVisBorder
                      ? `${Math.max(1, bw * scale)}px solid ${stampColorToRgba(
                          bCol,
                          bOp * masterOp,
                          '#DC2626'
                        )}`
                      : '1px dashed rgba(37, 99, 235, 0.55)',
                    backgroundColor: hasVisFill
                      ? stampColorToRgba(fCol, fOp * masterOp, 'transparent')
                      : undefined,
                    color: stampColorToRgba(tCol, tOp * masterOp, '#DC2626'),
                    fontSize: `${(activeStyle.fontSize || 12) * scale}px`,
                  }}
                >
                  {activeStamp.text || activeStamp.label}
                </div>
              </div>
            );
          }

          return (
            <div
              className="absolute pointer-events-none border border-dashed border-blue-500 bg-blue-50/25 flex items-center justify-center"
              style={{
                zIndex: BASE_TIER_Z.CANVAS.GHOST_PREVIEW,
                left: `${stampPreview.boxLeftPt * scale}px`,
                top: `${stampPreview.boxTopPt * scale}px`,
                width: `${stampPreview.boxWidthPt * scale}px`,
                height: `${stampPreview.boxHeightPt * scale}px`,
              }}
            >
              {activeStamp.imageDataUrl ? (
                <img
                  src={activeStamp.imageDataUrl}
                  alt={activeStamp.label}
                  className="w-full h-full object-contain opacity-65"
                />
              ) : previewSymbol ? (
                <StampSymbolSvg
                  symbol={previewSymbol}
                  color={activeStamp.color || activeStyle.textColor}
                  opacity={0.65}
                />
              ) : null}
            </div>
          );
        })()}

      {formPreview && (() => {
        const opacity = activeStyle.opacity ?? 1;
        const borderOp = (activeStyle.borderOpacity ?? 1) * opacity;
        const fillOp = (activeStyle.fillOpacity ?? 0) * opacity;
        const rawBorderStyle: FormBorderStyle =
          activeStyle.formBorderStyle ??
          (activeStyle.lineStyle === 'dashed' ? 'dashed' : 'solid');
        const effW =
          activeStyle.strokeColor &&
          activeStyle.strokeColor !== 'transparent' &&
          borderOp > 0 &&
          (activeStyle.strokeWidth ?? 0) > 0
            ? activeStyle.strokeWidth
            : 0;
        const hasAuthorBorder = effW > 0;
        const hasAuthorFill =
          Boolean(activeStyle.fillColor && activeStyle.fillColor !== 'transparent') && fillOp > 0;
        const borderPx = hasAuthorBorder ? Math.max(1, effW * scale) : 0;
        const authorBorderColor = hasAuthorBorder
          ? stampColorToRgba(activeStyle.strokeColor, borderOp, activeStyle.strokeColor)
          : undefined;
        const authorFillColor = hasAuthorFill
          ? stampColorToRgba(activeStyle.fillColor, fillOp, activeStyle.fillColor)
          : undefined;
        const isRadio = formPreview.tool === 'form-radio';
        const isCheckbox = formPreview.tool === 'form-checkbox';
        const isDropdown = formPreview.tool === 'form-dropdown';
        const isListbox = formPreview.tool === 'form-listbox';
        const isButton = formPreview.tool === 'form-button';
        const isSignatureField = formPreview.tool === 'form-signature';
        const fsPx = (activeStyle.fontSize && activeStyle.fontSize > 0 ? activeStyle.fontSize : 12) * scale;
        const padX = Math.max(0.5, 2 * scale);
        const padY = Math.max(0.5, 1.5 * scale);
        const ringColor = stampColorToRgba(tempFormFieldColor, 0.85, tempFormFieldColor);
        const textCol = stampColorToRgba(activeStyle.textColor || '#0F172A', 0.55, '#0F172A');
        const borderProps: React.CSSProperties = hasAuthorBorder
          ? rawBorderStyle === 'underline'
            ? {
                borderTop: 'none',
                borderLeft: 'none',
                borderRight: 'none',
                borderBottom: `${borderPx}px solid ${authorBorderColor}`,
              }
            : {
                borderWidth: `${borderPx}px`,
                borderStyle:
                  rawBorderStyle === 'dashed'
                    ? 'dashed'
                    : rawBorderStyle === 'beveled'
                    ? 'outset'
                    : rawBorderStyle === 'inset'
                    ? 'inset'
                    : 'solid',
                borderColor: authorBorderColor,
              }
          : isButton
          ? { border: '1px solid #94A3B8' }
          : { border: `1px dashed ${ringColor}` };

        return (
          <div
            className="absolute pointer-events-none box-border flex overflow-hidden"
            style={{
              zIndex: BASE_TIER_Z.CANVAS.GHOST_PREVIEW,
              left: `${formPreview.boxLeftPt * scale}px`,
              top: `${formPreview.boxTopPt * scale}px`,
              width: `${formPreview.boxWidthPt * scale}px`,
              height: `${formPreview.boxHeightPt * scale}px`,
              borderRadius: isRadio ? '9999px' : undefined,
              backgroundColor: hasAuthorFill
                ? authorFillColor
                : isButton
                ? 'rgba(241, 245, 249, 0.78)'
                : 'rgba(239, 246, 255, 0.28)',
              ...borderProps,
              outline: hasAuthorBorder ? `1px dashed ${ringColor}` : undefined,
              outlineOffset: hasAuthorBorder ? '0px' : undefined,
              alignItems: isListbox ? 'flex-start' : 'center',
              justifyContent:
                isCheckbox || isRadio || isButton || isSignatureField ? 'center' : undefined,
              opacity: 0.82,
            }}
          >
            {(isCheckbox || isRadio) && (() => {
              const effPreviewBorderPx =
                hasAuthorBorder && rawBorderStyle !== 'underline' ? borderPx : 0;
              const previewInnerSizePx = computeInnerBoxSize(
                formPreview.boxWidthPt * scale,
                formPreview.boxHeightPt * scale,
                effPreviewBorderPx,
                Math.max(2, 4 * scale)
              );
              const previewMarkSizePx =
                previewInnerSizePx *
                getCheckboxRadioMarkRatio(isRadio, isRadio ? 'circle' : 'check');
              return (
                <svg
                  viewBox="0 0 100 100"
                  className="pointer-events-none shrink-0"
                  style={{
                    width: `${previewMarkSizePx}px`,
                    height: `${previewMarkSizePx}px`,
                    opacity: 0.55,
                  }}
                  aria-hidden="true"
                >
                  {isRadio ? (
                    <circle cx="50" cy="50" r="50" fill={activeStyle.textColor || '#0F172A'} />
                  ) : (
                    <path
                      d="M9 55L38 86L91 14"
                      fill="none"
                      stroke={activeStyle.textColor || '#0F172A'}
                      strokeWidth="16"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  )}
                </svg>
              );
            })()}
            {formPreview.tool === 'form-textfield' && (
              <div
                className="w-full truncate"
                style={{
                  padding: `0 ${padX}px`,
                  fontFamily: resolveCanvasFontFamily(activeStyle.fontFamily),
                  fontSize: `${fsPx}px`,
                  fontWeight: activeStyle.fontWeight === 'bold' ? 'bold' : 'normal',
                  fontStyle: activeStyle.fontStyle === 'italic' ? 'italic' : 'normal',
                  fontKerning: 'none',
                  fontVariantLigatures: 'none',
                  lineHeight: 1,
                  color: textCol,
                  textAlign: formPreview.textAlign,
                }}
              >
                Sample
              </div>
            )}
            {isDropdown && (
              <div
                className="w-full flex items-center justify-between"
                style={{
                  padding: `0 ${padX}px`,
                  fontFamily: resolveCanvasFontFamily(activeStyle.fontFamily),
                  fontSize: `${fsPx}px`,
                  fontWeight: activeStyle.fontWeight === 'bold' ? 'bold' : 'normal',
                  fontStyle: activeStyle.fontStyle === 'italic' ? 'italic' : 'normal',
                  fontKerning: 'none',
                  fontVariantLigatures: 'none',
                  lineHeight: 1,
                  color: textCol,
                }}
              >
                <span className="flex-1 truncate" style={{ textAlign: formPreview.textAlign }}>
                  Sample
                </span>
                <ChevronDown
                  className="shrink-0 ml-1 opacity-60"
                  style={{
                    width: `${Math.max(10, Math.min(16, 13 * scale))}px`,
                    height: `${Math.max(10, Math.min(16, 13 * scale))}px`,
                  }}
                />
              </div>
            )}
            {isListbox && (
              <div className="w-full">
                {['Option 1', 'Option 2', 'Option 3'].map((lbl) => (
                  <div
                    key={lbl}
                    className="truncate"
                    style={{
                      padding: `${padY}px ${padX}px`,
                      fontFamily: resolveCanvasFontFamily(activeStyle.fontFamily),
                      fontSize: `${fsPx}px`,
                      fontKerning: 'none',
                      fontVariantLigatures: 'none',
                      lineHeight: 1.2,
                      color: textCol,
                      textAlign: formPreview.textAlign,
                    }}
                  >
                    {lbl}
                  </div>
                ))}
              </div>
            )}
            {isSignatureField && (
              <div
                className="inline-flex items-center gap-1 truncate"
                style={{
                  padding: `0 ${padX}px`,
                  color: ringColor,
                  fontSize: `${Math.max(8, Math.min(12, 10.5 * scale))}px`,
                  lineHeight: 1,
                }}
              >
                <PenTool
                  className="shrink-0"
                  style={{
                    width: `${Math.max(9, Math.min(13, 11 * scale))}px`,
                    height: `${Math.max(9, Math.min(13, 11 * scale))}px`,
                  }}
                />
                <span className="truncate font-medium italic">Sign here</span>
              </div>
            )}
            {isButton && (
              <span
                className="truncate"
                style={{
                  padding: `0 ${padX}px`,
                  fontFamily: resolveCanvasFontFamily(activeStyle.fontFamily),
                  fontSize: `${fsPx}px`,
                  fontWeight: activeStyle.fontWeight === 'bold' ? 'bold' : 'normal',
                  fontStyle: activeStyle.fontStyle === 'italic' ? 'italic' : 'normal',
                  fontKerning: 'none',
                  fontVariantLigatures: 'none',
                  lineHeight: 1,
                  color: activeStyle.textColor || '#0F172A',
                  textAlign: formPreview.textAlign,
                }}
              >
                Button
              </span>
            )}
          </div>
        );
      })()}

      {cursorPastePreview?.kind === 'external-image' && (
        <div
          className="absolute pointer-events-none border border-dashed border-blue-500/80 bg-blue-50/15 overflow-hidden"
          style={{
            zIndex: BASE_TIER_Z.CANVAS.GHOST_PREVIEW,
            left: `${cursorPastePreview.xNorm * widthPx}px`,
            top: `${cursorPastePreview.yNorm * heightPx}px`,
            width: `${cursorPastePreview.wNorm * widthPx}px`,
            height: `${cursorPastePreview.hNorm * heightPx}px`,
            opacity: 0.68,
          }}
        >
          <img
            src={cursorPastePreview.imageDataUrl}
            alt="Paste preview"
            draggable={false}
            className="w-full h-full object-contain select-none"
          />
        </div>
      )}

      {/* 7. Top Selection Indicators, Resize Handles & Tag Lock Overlay (line SVG mounted only when a line/arrow/distance is selected) */}
      {hasSelectedLineAnnotation && (
        <svg
          width={widthPx}
          height={heightPx}
          viewBox={`0 0 ${widthPx} ${heightPx}`}
          className="absolute inset-0 pointer-events-none overflow-visible"
          style={{ zIndex: BASE_TIER_Z.CANVAS.ANNOTATION_SELECTION_LINE }}
        >
          {pageAnnotations.map((annot) => {
            if (
              !selectedSet.has(annot.id) ||
              (annot.type !== 'line' && annot.type !== 'arrow' && annot.type !== 'distance')
            ) {
              return null;
            }
            const x1 = annot.x * widthPx;
            const y1 = annot.y * heightPx;
            const x2 = (annot.x2 ?? annot.x + annot.width) * widthPx;
            const y2 = (annot.y2 ?? annot.y + annot.height) * heightPx;
            const pendingDeselect = isAnnotPendingDeselect(annot.id);
            return (
              <g
                key={`${annot.id}-sel-line`}
                style={{
                  opacity: pendingDeselect ? 0.25 : 1,
                  transition: 'opacity 120ms ease',
                }}
              >
                <line
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  stroke="rgba(255, 255, 255, 0.6)"
                  strokeWidth={2.75}
                  strokeLinecap="round"
                />
                <line
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  stroke={pendingDeselect ? '#64748B' : '#2563EB'}
                  strokeWidth={1.5}
                  strokeLinecap="round"
                />
              </g>
            );
          })}
        </svg>
      )}

      <div
        className="absolute inset-0 pointer-events-none"
        style={{ zIndex: BASE_TIER_Z.CANVAS.ANNOTATION_HANDLE }}
      >
        {!isDocumentReadOnly &&
          pageAnnotations.map((annot) => {
            const isLockedFormField = !isFormMode && isFormFieldType(annot.type);
            const isSelected = !isLockedFormField && selectedSet.has(annot.id);
            const isEditing = editingAnnotId === annot.id;
            const bypassHit = shouldBypassAnnotationHit(annot) && !isEditing;
            if (!isSelected || bypassHit) return null;

            const isPendingDeselect = isAnnotPendingDeselect(annot.id);
            const handleBorderClass = isPendingDeselect ? 'border-slate-400' : 'border-blue-600';

          const isLineLike =
            annot.type === 'line' || annot.type === 'arrow' || annot.type === 'distance';
          if (isLineLike) {
            const x1 = annot.x * widthPx;
            const y1 = annot.y * heightPx;
            const x2 = (annot.x2 ?? annot.x + annot.width) * widthPx;
            const y2 = (annot.y2 ?? annot.y + annot.height) * heightPx;
            return (
              <React.Fragment key={`${annot.id}-handles`}>
                <div
                  onPointerDown={(e) => startResizeHandle(e, annot, 'p1')}
                  className={`absolute w-3 h-3 -ml-1.5 -mt-1.5 rounded-full bg-white border-2 ${handleBorderClass} shadow pointer-events-auto cursor-grab`}
                  style={{
                    left: `${x1}px`,
                    top: `${y1}px`,
                    zIndex: BASE_TIER_Z.CANVAS.ANNOTATION_HANDLE,
                    opacity: isPendingDeselect ? 0.25 : 1,
                    transition: 'opacity 120ms ease, border-color 120ms ease',
                  }}
                />
                <div
                  onPointerDown={(e) => startResizeHandle(e, annot, 'p2')}
                  className={`absolute w-3 h-3 -ml-1.5 -mt-1.5 rounded-full bg-white border-2 ${handleBorderClass} shadow pointer-events-auto cursor-grab`}
                  style={{
                    left: `${x2}px`,
                    top: `${y2}px`,
                    zIndex: BASE_TIER_Z.CANVAS.ANNOTATION_HANDLE,
                    opacity: isPendingDeselect ? 0.25 : 1,
                    transition: 'opacity 120ms ease, border-color 120ms ease',
                  }}
                />
              </React.Fragment>
            );
          }

          if (isEditing) return null;

          if (annot.type === 'textbox' || annot.type === 'callout') {
            const geom = resolveRotatedBoxGeometry(annot, baseSize.width, baseSize.height);
            const aabbW = Math.max(TEXTBOX_MIN_SIZE_PT * scale, geom.aabbWidthPt * scale);
            const aabbH = Math.max(TEXTBOX_MIN_SIZE_PT * scale, geom.aabbHeightPt * scale);
            const aabbLeft = geom.centerXPt * scale - aabbW / 2;
            const aabbTop = geom.centerYPt * scale - aabbH / 2;
            return (
              <div
                key={`${annot.id}-handles`}
                className="absolute pointer-events-none"
                style={{
                  left: `${aabbLeft}px`,
                  top: `${aabbTop}px`,
                  width: `${aabbW}px`,
                  height: `${aabbH}px`,
                  opacity: isPendingDeselect ? 0.25 : 1,
                  transition: 'opacity 120ms ease',
                }}
              >
                {(['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as HandleDir[])
                  .filter((dir) => {
                    if ((dir === 'n' || dir === 's') && aabbW < 24) return false;
                    if ((dir === 'e' || dir === 'w') && aabbH < 24) return false;
                    return true;
                  })
                  .map((dir) => {
                  const posStyle: React.CSSProperties = {};
                  if (dir.includes('n')) posStyle.top = '-5px';
                  else if (dir.includes('s')) posStyle.bottom = '-5px';
                  else posStyle.top = 'calc(50% - 5px)';

                  if (dir.includes('w')) posStyle.left = '-5px';
                  else if (dir.includes('e')) posStyle.right = '-5px';
                  else posStyle.left = 'calc(50% - 5px)';

                  const cur =
                    dir === 'nw' || dir === 'se'
                      ? 'nwse-resize'
                      : dir === 'ne' || dir === 'sw'
                      ? 'nesw-resize'
                      : dir === 'n' || dir === 's'
                      ? 'ns-resize'
                      : 'ew-resize';

                  return (
                    <div
                      key={dir}
                      onPointerDown={(e) => startResizeHandle(e, annot, dir)}
                      className={`absolute w-2.5 h-2.5 bg-white border ${handleBorderClass} rounded-[2px] shadow-sm pointer-events-auto`}
                      style={{
                        ...posStyle,
                        cursor: cur,
                        zIndex: BASE_TIER_Z.CANVAS.ANNOTATION_HANDLE,
                      }}
                    />
                  );
                })}
                {annot.type === 'callout' &&
                  annot.pointerX !== undefined &&
                  annot.pointerY !== undefined && (
                    <div
                      onPointerDown={(e) => startResizeHandle(e, annot, 'ptr')}
                      className="absolute w-3 h-3 -ml-1.5 -mt-1.5 rounded-full bg-red-500 border-2 border-white shadow pointer-events-auto cursor-grab"
                      style={{
                        left: `${annot.pointerX * widthPx - aabbLeft}px`,
                        top: `${annot.pointerY * heightPx - aabbTop}px`,
                        zIndex: BASE_TIER_Z.CANVAS.ANNOTATION_POINTER_HANDLE,
                      }}
                    />
                  )}
              </div>
            );
          }

          const x = annot.x * widthPx;
          const y = annot.y * heightPx;
          const w = Math.max(12, annot.width * widthPx);
          const h = Math.max(12, annot.height * heightPx);
          const isViewportAabbSvgShape =
            annot.type === 'highlight' ||
            annot.type === 'area-highlight' ||
            annot.type === 'rect' ||
            annot.type === 'oval' ||
            annot.type === 'cloud' ||
            annot.type === 'ink';
          const handleBoxTransform =
            annot.type !== 'typewriter' &&
            !isViewportAabbSvgShape &&
            !annot.appearancePdfBase64 &&
            annot.rotation
              ? `rotate(${annot.rotation}deg)`
              : undefined;

          return (
            <div
              key={`${annot.id}-handles`}
              className="absolute pointer-events-none"
              style={{
                left: `${x}px`,
                top: `${y}px`,
                width: `${w}px`,
                height: `${h}px`,
                transform: handleBoxTransform,
                opacity: isPendingDeselect ? 0.25 : 1,
                transition: 'opacity 120ms ease',
              }}
            >
              {(['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as HandleDir[]).map((dir) => {
                const posStyle: React.CSSProperties = {};
                if (dir.includes('n')) posStyle.top = '-5px';
                else if (dir.includes('s')) posStyle.bottom = '-5px';
                else posStyle.top = 'calc(50% - 5px)';

                if (dir.includes('w')) posStyle.left = '-5px';
                else if (dir.includes('e')) posStyle.right = '-5px';
                else posStyle.left = 'calc(50% - 5px)';

                const cur =
                  dir === 'nw' || dir === 'se'
                    ? 'nwse-resize'
                    : dir === 'ne' || dir === 'sw'
                    ? 'nesw-resize'
                    : dir === 'n' || dir === 's'
                    ? 'ns-resize'
                    : 'ew-resize';

                return (
                  <div
                    key={dir}
                    onPointerDown={(e) => startResizeHandle(e, annot, dir)}
                    className={`absolute w-2.5 h-2.5 bg-white border ${handleBorderClass} rounded-[2px] shadow-sm pointer-events-auto`}
                    style={{
                      ...posStyle,
                      cursor: cur,
                      zIndex: BASE_TIER_Z.CANVAS.ANNOTATION_HANDLE,
                    }}
                  />
                );
              })}
              {annot.horizontalCenterLocked !== undefined && (
                <button
                  type="button"
                  data-tag-lock-toggle="true"
                  onPointerDown={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onBeginAnnotationEdit?.();
                    if (annot.horizontalCenterLocked) {
                      onUpdateAnnotation(
                        annot.id,
                        { horizontalCenterLocked: false },
                        { skipHistory: true }
                      );
                    } else {
                      const centeredX = Math.max(
                        0,
                        Math.min(1 - annot.width, (1 - annot.width) / 2)
                      );
                      onUpdateAnnotation(
                        annot.id,
                        { horizontalCenterLocked: true, x: centeredX },
                        { skipHistory: true }
                      );
                    }
                  }}
                  title={
                    annot.horizontalCenterLocked
                      ? 'Horizontally locked to page center — click to unlock free dragging'
                      : 'Horizontal movement unlocked — click to snap & lock to page center'
                  }
                  aria-label={
                    annot.horizontalCenterLocked
                      ? 'Unlock horizontal tag movement'
                      : 'Lock tag to horizontal page center'
                  }
                  className={`absolute flex items-center justify-center w-6 h-6 rounded-full border shadow-md pointer-events-auto transition-colors ${
                    annot.horizontalCenterLocked
                      ? 'bg-amber-500 text-white border-amber-600 hover:bg-amber-600'
                      : 'bg-white text-slate-700 border-slate-300 hover:text-blue-600 hover:border-blue-500'
                  }`}
                  style={{
                    ...(x + w + 34 <= widthPx
                      ? { left: 'calc(100% + 8px)' }
                      : { right: 'calc(100% + 8px)' }),
                    top: '50%',
                    transform: 'translateY(-50%)',
                    zIndex: BASE_TIER_Z.CANVAS.ANNOTATION_HANDLE + 2,
                  }}
                >
                  {annot.horizontalCenterLocked ? (
                    <Lock className="w-3 h-3" />
                  ) : (
                    <Unlock className="w-3 h-3" />
                  )}
                </button>
              )}
            </div>
          );
        })}
      </div>

      {/* 7. Area / Multi-Column Selection Overlay, Y-Anchored Preview Sidecar & Master Bar */}
      {columnSelection &&
        columnSelection.pageNumber === pageNumber &&
        columnSelection.columns.length > 0 &&
        onChangeColumnSelection && (
          <ColumnSelectionOverlay
            selection={columnSelection}
            scale={scale}
            widthPx={widthPx}
            heightPx={heightPx}
            pageWidthPt={baseSize.width}
            pageHeightPt={baseSize.height}
            copyFormat={textSelectCopyFormat}
            onChangeCopyFormat={onChangeTextSelectCopyFormat}
            autoCopyNonce={autoCopyNonce}
            onChangeSelection={onChangeColumnSelection}
            onSelectColumnMode={onSelectColumnMode}
            onMergeLastSplit={handleMergeLastSplit}
            onCopyRich={handleCopyRichColumnSelection}
            onRunColumnOcr={handleRunColumnOcr}
            getPageColumnAtoms={getPageColumnAtoms}
            verticalLines={pageColumnVerticalLines}
            isRunningOcr={isRunningColumnOcr}
            onToast={onColumnSelectionToast}
          />
        )}

      {/* 8. Amber Print-Margin Canvas Overlay (5s hold-then-fade with clickable pill) */}
      {(() => {
        const hasAnyMargin =
          resolvedPrintMarginsPt.top > 0 ||
          resolvedPrintMarginsPt.right > 0 ||
          resolvedPrintMarginsPt.bottom > 0 ||
          resolvedPrintMarginsPt.left > 0;
        if (!hasAnyMargin) return null;

        const showSeamsAndPill = isActivelyRevealingMargin || marginHoldVisible;
        const combinedSeams: TextboxPrintMarginBump[] =
          liveMarginSeams.length > 0 ? liveMarginSeams : heldMarginSeams;
        const overlayVisible =
          printMarginSettings.alwaysShowMargins || isActivelyRevealingMargin || marginHoldVisible;

        const leftPx = Math.max(0, Math.min(widthPx, resolvedPrintMarginsPt.left * scale));
        const rightPx = Math.max(0, Math.min(widthPx, resolvedPrintMarginsPt.right * scale));
        const topPx = Math.max(0, Math.min(heightPx, resolvedPrintMarginsPt.top * scale));
        const bottomPx = Math.max(0, Math.min(heightPx, resolvedPrintMarginsPt.bottom * scale));
        const innerW = Math.max(0, widthPx - leftPx - rightPx);
        const innerH = Math.max(0, heightPx - topPx - bottomPx);
        if (innerW <= 1 || innerH <= 1) return null;

        const primarySeam = combinedSeams[0] ?? null;
        const primaryEdgeIn = primarySeam
          ? resolvedPrintMarginsIn[primarySeam.edge]
          : resolvedPrintMarginsIn.top;
        const pillText = `${
          printMarginSettings.source === 'printer' ? 'Printer Margin' : 'Print Margin'
        } · ${formatPrintMarginIn(primaryEdgeIn)}`;

        let pillStyle: React.CSSProperties | null = null;
        if (primarySeam) {
          const segMidPx = ((primarySeam.startPt + primarySeam.endPt) / 2) * scale;
          const pillHalfThicknessPx = 7;
          const minEdgeCenterPx = 2 + pillHalfThicknessPx;
          const pillHalfLengthPx = 64;
          const minSpanCenterPx = 2 + pillHalfLengthPx;

          if (primarySeam.edge === 'left') {
            const x = Math.min(
              Math.max(minEdgeCenterPx, leftPx / 2),
              Math.max(minEdgeCenterPx, widthPx - minEdgeCenterPx)
            );
            const y = Math.min(
              Math.max(minSpanCenterPx, segMidPx),
              Math.max(minSpanCenterPx, heightPx - minSpanCenterPx)
            );
            pillStyle = {
              left: `${x}px`,
              top: `${y}px`,
              transform: 'translate(-50%, -50%) rotate(-90deg)',
            };
          } else if (primarySeam.edge === 'right') {
            const x = Math.max(
              minEdgeCenterPx,
              Math.min(widthPx - rightPx / 2, widthPx - minEdgeCenterPx)
            );
            const y = Math.min(
              Math.max(minSpanCenterPx, segMidPx),
              Math.max(minSpanCenterPx, heightPx - minSpanCenterPx)
            );
            pillStyle = {
              left: `${x}px`,
              top: `${y}px`,
              transform: 'translate(-50%, -50%) rotate(-90deg)',
            };
          } else if (primarySeam.edge === 'top') {
            const x = Math.min(
              Math.max(minSpanCenterPx, segMidPx),
              Math.max(minSpanCenterPx, widthPx - minSpanCenterPx)
            );
            const y = Math.min(
              Math.max(minEdgeCenterPx, topPx / 2),
              Math.max(minEdgeCenterPx, heightPx - minEdgeCenterPx)
            );
            pillStyle = {
              left: `${x}px`,
              top: `${y}px`,
              transform: 'translate(-50%, -50%)',
            };
          } else {
            const x = Math.min(
              Math.max(minSpanCenterPx, segMidPx),
              Math.max(minSpanCenterPx, widthPx - minSpanCenterPx)
            );
            const y = Math.max(
              minEdgeCenterPx,
              Math.min(heightPx - bottomPx / 2, heightPx - minEdgeCenterPx)
            );
            pillStyle = {
              left: `${x}px`,
              top: `${y}px`,
              transform: 'translate(-50%, -50%)',
            };
          }
        }

        const washPath = `M 0 0 H ${widthPx} V ${heightPx} H 0 Z M ${leftPx} ${topPx} H ${
          leftPx + innerW
        } V ${topPx + innerH} H ${leftPx} Z`;
        const pillInteractive = overlayVisible && showSeamsAndPill;

        return (
          <div
            className={`absolute inset-0 pointer-events-none transition-opacity duration-200 ${
              overlayVisible ? 'opacity-100' : 'opacity-0'
            }`}
            style={{ zIndex: BASE_TIER_Z.CANVAS.ANNOTATION_HANDLE + 3 }}
          >
            <svg
              aria-hidden="true"
              width={widthPx}
              height={heightPx}
              viewBox={`0 0 ${widthPx} ${heightPx}`}
              className="absolute inset-0 overflow-visible pointer-events-none"
            >
              {/* 1. Translucent Amber Perimeter Wash */}
              <path d={washPath} fill="rgba(245, 158, 11, 0.08)" fillRule="evenodd" />

              {/* 2. Crisp 1px Dashed Amber Printable Rect */}
              <rect
                x={leftPx}
                y={topPx}
                width={innerW}
                height={innerH}
                fill="none"
                stroke="#F59E0B"
                strokeWidth={1}
                strokeDasharray="5 4"
                opacity={0.78}
              />

              {/* 3. Brighter 2px Amber Glow Seam along actively snapped / Auto-Grow bumped edges */}
              {combinedSeams.map((seam, idx) => {
                const startPx = seam.startPt * scale;
                const endPx = seam.endPt * scale;
                let x1 = 0;
                let y1 = 0;
                let x2 = 0;
                let y2 = 0;
                if (seam.edge === 'left') {
                  x1 = leftPx;
                  x2 = leftPx;
                  y1 = Math.max(0, startPx);
                  y2 = Math.min(heightPx, endPx);
                } else if (seam.edge === 'right') {
                  x1 = widthPx - rightPx;
                  x2 = widthPx - rightPx;
                  y1 = Math.max(0, startPx);
                  y2 = Math.min(heightPx, endPx);
                } else if (seam.edge === 'top') {
                  y1 = topPx;
                  y2 = topPx;
                  x1 = Math.max(0, startPx);
                  x2 = Math.min(widthPx, endPx);
                } else {
                  y1 = heightPx - bottomPx;
                  y2 = heightPx - bottomPx;
                  x1 = Math.max(0, startPx);
                  x2 = Math.min(widthPx, endPx);
                }
                return (
                  <g
                    key={`pm-seam-${seam.edge}-${idx}`}
                    style={{
                      opacity: showSeamsAndPill ? 1 : 0,
                      transition: 'opacity 200ms ease',
                    }}
                  >
                    <line
                      x1={x1}
                      y1={y1}
                      x2={x2}
                      y2={y2}
                      stroke="#F59E0B"
                      strokeWidth={5}
                      strokeLinecap="round"
                      opacity={0.28}
                    />
                    <line
                      x1={x1}
                      y1={y1}
                      x2={x2}
                      y2={y2}
                      stroke="#D97706"
                      strokeWidth={2}
                      strokeLinecap="round"
                      opacity={0.98}
                    />
                  </g>
                );
              })}
            </svg>

            {/* 4. Clickable Micro Label Pill near active snapped/bumped edge */}
            {primarySeam && pillStyle && (
              <button
                type="button"
                data-print-margin-pill="true"
                style={pillStyle}
                title="Click to open Print Margin settings"
                onPointerEnter={() => {
                  marginPillHoveredRef.current = true;
                  cancelMarginHoldTimers();
                }}
                onPointerLeave={() => {
                  marginPillHoveredRef.current = false;
                  if (!isActivelyRevealingMargin && marginHoldVisible) {
                    startMarginHoldTimer();
                  }
                }}
                onMouseDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                }}
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  marginPillHoveredRef.current = true;
                  cancelMarginHoldTimers();
                }}
                onPointerUp={(e) => {
                  e.stopPropagation();
                }}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  marginPillHoveredRef.current = false;
                  startMarginHoldTimer();
                  onOpenPrintMarginSettings?.();
                }}
                className={`absolute px-1.5 py-0.5 rounded bg-amber-600/95 text-white text-[10px] font-medium leading-none shadow-sm whitespace-nowrap tracking-tight transition-opacity duration-200 ${
                  pillInteractive
                    ? 'opacity-100 pointer-events-auto cursor-pointer hover:brightness-95'
                    : 'opacity-0 pointer-events-none'
                }`}
              >
                {pillText}
              </button>
            )}
          </div>
        );
      })()}
      {isFormMode && (showTabNumbers || tabOrderToolActive) && onEnsureManualModeAndApplyTabOrder && (
        <FormTabOrderOverlay
          pageNumber={pageNumber}
          pageFields={annotations.filter((a) => isFormFieldType(a.type))}
          pageTabOrderMode={pageTabOrderMode}
          tabOrderToolActive={tabOrderToolActive}
          showTabNumbers={showTabNumbers}
          lastAssignedTabNumber={lastAssignedTabNumber}
          onChangeLastAssignedTabNumber={(val) => onChangeLastAssignedTabNumber?.(val)}
          onEnsureManualModeAndApply={onEnsureManualModeAndApplyTabOrder}
          onBeginTabOrderEdit={onBeginAnnotationEdit}
          widthPx={widthPx}
          heightPx={heightPx}
        />
      )}
      {activeTool === 'flat-edit' &&
        !isDocumentReadOnly &&
        !isFormMode &&
        docKey &&
        onSelectFlatEditItems &&
        onCommitFlatEditMutation &&
        onShowFlatEditModal &&
        onExitFlatEditToHand && (
          <FlatPdfEditOverlay
            docKey={docKey}
            docRevision={docRevision}
            pageNumber={pageNumber}
            widthPx={widthPx}
            heightPx={heightPx}
            scale={scale}
            activeTool={activeTool}
            isReadOnly={isDocumentReadOnly}
            isFormMode={isFormMode}
            scope={flatEditScope}
            filters={flatEditFilters}
            selectedItemIds={flatEditSelectedItemIds}
            hasBlockingModal={flatEditHasBlockingModal}
            onSelectItems={onSelectFlatEditItems}
            onCommitMutation={onCommitFlatEditMutation}
            onInspectionLoaded={onFlatEditInspectionLoaded}
            onShowModal={onShowFlatEditModal}
            onMissingGlyphsError={onFlatEditMissingGlyphsError}
            onExitToHand={onExitFlatEditToHand}
            onInlineEditingChange={onFlatEditInlineEditingChange}
            onInlineEditAlignChange={onFlatEditInlineAlignChange}
            inlineParagraphSession={flatEditParagraphSession}
            onUpdateInlineParagraphText={onUpdateFlatEditParagraphText}
            onCommitInlineParagraph={onCommitFlatEditParagraph}
            autoGrowRight={flatEditAutoGrowRight}
            autoGrowDown={flatEditAutoGrowDown}
            onSpotlightAutoGrowHeight={onSpotlightFlatEditAutoGrowHeight}
            pageCanvasRef={canvasRef}
            persistedJoinedParagraphs={flatEditJoinedParagraphs}
            onOpenPersistedParagraph={onOpenPersistedFlatParagraph}
            onPersistJoinedParagraph={onPersistFlatJoinedParagraph}
            customFontVersion={flatEditCustomFontVersion}
            onContextMenu={onFlatEditContextMenu}
          />
        )}
      {showNearTextAltHint &&
        nearTextHintVisible &&
        nearTextHintPos &&
        activeTool === 'text-select' &&
        columnSelectMode === 'none' &&
        !altPressed &&
        !drawDraft &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            data-pdf-paper="true"
            style={{
              left: `${Math.min(window.innerWidth - 165, Math.max(8, nearTextHintPos.x + 14))}px`,
              top: `${Math.min(window.innerHeight - 28, Math.max(8, nearTextHintPos.y + 14))}px`,
              zIndex: 99990,
            }}
            className="fixed pointer-events-none select-none whitespace-nowrap bg-sky-50/95 text-sky-900 border border-sky-200/90 backdrop-blur-[2px] text-[10px] leading-tight px-1.5 py-0.5 rounded shadow-sm"
          >
            Hold{' '}
            <kbd className="px-1 py-0 text-[9.5px] font-semibold bg-white/90 text-sky-900 border border-sky-200 rounded-[3px]">
              Alt
            </kbd>{' '}
            for Area Select
          </div>,
          document.body
        )}
      {overlapBehindHint &&
        hoveredAnnotId !== null &&
        (activeTool === 'annot-select' || activeTool === 'hand') &&
        !editingAnnotId &&
        !drawDraft &&
        !pendingCursorPaste &&
        !inspectorPickActive &&
        !isViewportHandPanning &&
        typeof document !== 'undefined' &&
        createPortal(
          (() => {
            const estPillW = Math.min(
              280,
              Math.max(148, Math.ceil(overlapBehindHint.label.length * 5.6 + 18))
            );
            return (
              <div
                data-pdf-paper="true"
                style={{
                  left: `${Math.min(
                    window.innerWidth - estPillW,
                    Math.max(8, overlapBehindHint.x + 14)
                  )}px`,
                  top: `${Math.min(
                    window.innerHeight - 28,
                    Math.max(8, overlapBehindHint.y + 14)
                  )}px`,
                  zIndex: 99990,
                }}
                className="fixed pointer-events-none select-none whitespace-nowrap bg-sky-50/95 text-sky-900 border border-sky-200/90 backdrop-blur-[2px] text-[10px] leading-tight px-1.5 py-0.5 rounded shadow-sm"
              >
                {overlapBehindHint.label}
              </div>
            );
          })(),
          document.body
        )}
    </div>
  );
};

export const PdfPageCanvas = React.memo(PdfPageCanvasInner);