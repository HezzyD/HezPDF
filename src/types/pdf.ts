export type RibbonTab = 'home' | 'format' | 'align' | 'forms';

export type DocumentViewMode = 'default' | 'blueprint' | 'form';

export type LineStyle = 'solid' | 'dashed' | 'dotted';

export type LineCapStyle =
  | 'none'
  | 'open-arrow'
  | 'closed-arrow'
  | 'stealth-arrow'
  | 'reverse-closed-arrow'
  | 'reverse-open-arrow'
  | 'reverse-stealth-arrow'
  | 'dot'
  | 'open-dot'
  | 'square'
  | 'diamond'
  | 'tick'
  | 'arch-slash'
  | 'half-stroke';

export type LineCapAlign = 'center' | 'edge';

export type MeasureDisplayMode = 'decimal' | 'fraction';
export type FractionPrecision = 'none' | '64' | '32' | '16' | '8' | '4' | '2' | '1';
export type MeasureTextRotationMode = 'line' | 'upright';

export interface MeasureSettings {
  displayMode: MeasureDisplayMode;
  fractionPrecision: FractionPrecision;
  fontSize: number; // default 12pt at 100% zoom
  pdfFontSize?: number; // remembered size for "Fixed to PDF" mode
  screenFontSize?: number; // remembered size for "Fixed size on screen" mode
  scaleWithZoom: boolean; // default true
  textRotationMode: MeasureTextRotationMode; // default 'line'
  recalculateOnRotate: boolean; // default true
}

export interface LineCapLinkSettings {
  linked: boolean;
  linkCapType: boolean;
  linkCapAlign: boolean;
  ribbonButtonAction: 'both' | 'type-only' | 'align-only';
}

export type ToolCapLinkSettingsMap = Partial<Record<ToolId, LineCapLinkSettings>>;

export interface LineCapListConfig {
  order: LineCapStyle[];
  visible: Record<LineCapStyle, boolean>;
}

export type ToolLineCapListMap = Partial<Record<ToolId, LineCapListConfig>>;

export type TextAlignment = 'left' | 'center' | 'right' | 'justify';
export type TextVerticalAlign = 'top' | 'middle' | 'bottom';
export type TextScriptMode = 'normal' | 'superscript' | 'subscript';
export type TextListType = 'none' | 'bullet' | 'number';
export type TextCaseMode = 'sentence' | 'lower' | 'upper' | 'title' | 'toggle';

export type SavedTextDateFormat =
  | 'MM/DD/YYYY'
  | 'M/D/YYYY'
  | 'YYYY-MM-DD'
  | 'MMM D, YYYY'
  | 'MMMM D, YYYY'
  | 'MMMM Do, YYYY'
  | 'DD/MM/YYYY'
  | 'MM-DD-YYYY'
  | 'ddd, MMM D, YYYY';

export type SavedTextDateMode =
  | 'today'
  | 'offset-days'
  | 'day-of-week'
  | 'end-of-week'
  | 'day-of-month'
  | 'end-of-month'
  | 'static';

export interface SavedTextDateConfig {
  mode: SavedTextDateMode;
  offsetDays?: number;
  weekday?: number; // 0 (Sun) .. 6 (Sat)
  weekScope?: 'this-week' | 'next' | 'previous';
  endOfWeekDay?: number; // 0 (Sun), 5 (Fri), 6 (Sat)
  dayOfMonth?: number; // 1..31
  monthScope?: 'this-month' | 'next-month' | 'prev-month';
  staticDate?: string; // YYYY-MM-DD
}

export interface SavedTextEntry {
  id: string;
  kind: 'text' | 'date' | 'address';
  text: string;
  dateFormat?: SavedTextDateFormat;
  dateConfig?: SavedTextDateConfig;
  addressParts?: string[]; // 6 user-ordered address fields joined by spaces
  visible: boolean;
  allowSplitting: boolean;
  isDefaultPreset?: boolean;
}

export type AlignOperation =
  | 'align-left'
  | 'align-right'
  | 'align-top'
  | 'align-bottom'
  | 'align-center-h'
  | 'align-center-v'
  | 'page-center-h'
  | 'page-center-v'
  | 'page-center-both'
  | 'distribute-h'
  | 'distribute-v';

export type ToolId =
  | 'hand'
  | 'text-select'
  | 'area-select'
  | 'annot-select'
  | 'snapshot'
  | 'distance'
  | 'typewriter'
  | 'highlight'
  | 'area-highlight'
  | 'rect'
  | 'arrow'
  | 'line'
  | 'oval'
  | 'cloud'
  | 'callout'
  | 'textbox'
  | 'form-textfield'
  | 'form-checkbox'
  | 'form-radio'
  | 'form-dropdown'
  | 'form-listbox'
  | 'form-button'
  | 'form-signature'
  | 'signature'
  | 'stamp'
  | 'flat-edit';

export type FlatEditScope = 'flat-only' | 'everything';

export interface FlatEditFilters {
  text: boolean;
  images: boolean;
  shapes: boolean;
  showWhiteOrHidden?: boolean;
}

export interface PersistedFlatJoinedParagraph {
  id: string;
  pageNumber: number;
  unionBoundsNorm: { x: number; y: number; width: number; height: number };
  lineHeightPt: number;
  align: 'left' | 'center' | 'right';
  maxWidthPt: number;
  customHeightPt?: number;
  expectedLineCount?: number;
}

export type ToolType = ToolId;

export type FitMode = 'custom' | 'fit-width' | 'fit-page';
export type ZoomMode = 'actual' | 'fit-page' | 'fit-width' | 'fit-visible' | 'custom';

export interface InspectZoomSettings {
  default12ptPx: number;
  blueprint12ptPx: number;
  linked: boolean;
}

export type PaperUnit = 'in' | 'mm' | 'cm' | 'pt';
export type DistanceUnit = 'in' | 'mm' | 'cm' | 'ft' | 'm' | 'pt';

export interface DistanceScale {
  paperValue: number;
  paperUnit: PaperUnit;
  realValue: number;
  realUnit: DistanceUnit;
}

export type AnnotationType =
  | 'highlight'
  | 'area-highlight'
  | 'rect'
  | 'oval'
  | 'cloud'
  | 'line'
  | 'arrow'
  | 'distance'
  | 'typewriter'
  | 'textbox'
  | 'callout'
  | 'form-textfield'
  | 'form-checkbox'
  | 'form-radio'
  | 'form-dropdown'
  | 'form-listbox'
  | 'form-button'
  | 'form-signature'
  | 'signature'
  | 'image-stamp'
  | 'ink';

export type PdfBlendMode =
  | 'Normal'
  | 'Multiply'
  | 'Screen'
  | 'Overlay'
  | 'Darken'
  | 'Lighten'
  | 'ColorDodge'
  | 'ColorBurn'
  | 'HardLight'
  | 'SoftLight'
  | 'Difference'
  | 'Exclusion';

export interface AnnotationStyle {
  strokeColor: string;
  fillColor: string;
  opacity: number;
  blendMode?: PdfBlendMode;
  borderOpacity?: number;
  fillOpacity?: number;
  highlightTextOpacity?: number;
  strokeWidth: number;
  lineStyle?: LineStyle;
  paddingPt?: number;
  formBorderStyle?: FormBorderStyle;
  lineStartCap?: LineCapStyle;
  lineEndCap?: LineCapStyle;
  lineStartCapAlign?: LineCapAlign;
  lineEndCapAlign?: LineCapAlign;
  fontSize: number;
  fontFamily?: string;
  fontWeight?: 'normal' | 'bold';
  fontStyle?: 'normal' | 'italic';
  underline?: boolean;
  strikethrough?: boolean;
  textScript?: TextScriptMode;
  charScaleX?: number; // % width (50..200)
  letterSpacing?: number; // pt (-2..12)
  wordSpacing?: number; // pt (-2..24)
  textColor: string;
  textOpacity?: number;
  textHighlightColor?: string;
  textAlign?: TextAlignment;
  verticalAlign?: TextVerticalAlign;
  lineHeight?: number;
  spaceBefore?: number; // pt
  spaceAfter?: number; // pt
  baselinePaddingPct?: number; // % of total text height (fontSize * lineHeight), supports negative values; default 1
  textIndentLevel?: number; // 0..6
  listType?: TextListType;
  autoGrowRight?: boolean;
  autoGrowDown?: boolean;
  autoShrink?: boolean;
}

export type FormCheckMarkStyle = 'check' | 'cross' | 'circle' | 'square' | 'diamond' | 'star';

export type FormBorderStyle = 'solid' | 'dashed' | 'beveled' | 'inset' | 'underline';

export type FormButtonActionType = 'none' | 'reset' | 'print' | 'uri' | 'goto';

export type PageTabOrderMode = 'R' | 'C' | 'manual';

export interface FormChoiceOption {
  label: string;
  exportValue?: string;
}

export type FormFormatRule =
  | { kind: 'none' }
  | {
      kind: 'number';
      decimals: number;
      sepStyle: number;
      negStyle: number;
      currency: string;
      currencyPrepend: boolean;
    }
  | { kind: 'percent'; decimals: number; sepStyle: number }
  | { kind: 'date'; format: string }
  | { kind: 'special'; subtype: 'zip' | 'zip4' | 'phone' | 'ssn' };

export interface FormValidationRule {
  min?: number;
  max?: number;
  includeMin?: boolean;
  includeMax?: boolean;
}

export type FormCalculationRule =
  | {
      op: 'SUM' | 'AVG' | 'PRD' | 'MIN' | 'MAX';
      sourceFieldNames: string[];
    }
  | {
      op: 'EXPR';
      expression: string;
      sourceFieldNames: string[];
    };

export interface FormRawAaScripts {
  F?: string;
  K?: string;
  V?: string;
  C?: string;
}

export interface FormFieldConfig {
  shrinkToFit?: boolean; // PDF /DA 0 Tf auto-size
  multiline?: boolean; // PDF /Ff bit 13 (4096)
  password?: boolean; // PDF /Ff bit 14 (8192)
  readOnly?: boolean; // PDF /Ff bit 1 (1)
  isSigned?: boolean; // true only when an imported /FT /Sig already contains a /V signature dictionary
  required?: boolean; // PDF /Ff bit 2 (2)
  noExport?: boolean; // PDF /Ff bit 3 (4)
  noToggleToOff?: boolean; // PDF /Ff bit 15 (16384), radio
  sortOptions?: boolean; // PDF /Ff bit 20 (524288), dropdown/listbox
  fileSelect?: boolean; // PDF /Ff bit 21 (1048576), textfield
  doNotSpellCheck?: boolean; // PDF /Ff bit 23 (4194304), textfield/editable dropdown
  comb?: boolean; // PDF /Ff bit 25 (16777216)
  scrollLongText?: boolean; // inverse of DoNotScroll bit 24 (8388608)
  richText?: boolean; // PDF /Ff bit 26 (33554432), textfield
  radiosInUnison?: boolean; // PDF /Ff bit 26 (33554432), radio
  commitOnSelChange?: boolean; // PDF /Ff bit 27 (67108864), dropdown/listbox
  hidden?: boolean; // PDF /F bit 2 (1 << 1 = 2)
  noPrint?: boolean; // inverse of PDF /F Print bit 3 (1 << 2 = 4)
  noView?: boolean; // PDF /F bit 6 (1 << 5 = 32)
  annotLocked?: boolean; // PDF /F bit 8 (1 << 7 = 128)
  originalAnnotFlags?: number; // Raw PDF /F bitfield preserved across round-trips
  borderStyle?: FormBorderStyle; // PDF /BS /S ('S'|'D'|'B'|'I'|'U')
  borderWidth?: number; // PDF /BS /W or /Border[2] in pt
  maxLength?: number; // PDF /MaxLen
  defaultValue?: string; // PDF /DV
  tooltip?: string; // PDF /TU
  mappingName?: string; // PDF /TM — Mapping / Export Name
  mappingNameAutoSync?: boolean; // true for HezPDF-created fields until manually edited; false for imported PDF fields
  checked?: boolean; // current checked state for checkbox/radio
  defaultChecked?: boolean; // PDF /DV state for checkbox/radio
  exportValue?: string; // PDF on-state value, e.g. 'Yes' or 'Option_1'
  markStyle?: FormCheckMarkStyle; // PDF /MK /CA ZapfDingbats mark style
  options?: FormChoiceOption[]; // PDF /Opt entries, preserving [exportValue, label] pairs verbatim
  allowCustomText?: boolean; // PDF /Ff bit 19 Edit (1 << 18) for editable dropdowns
  autoWidth?: boolean; // Auto-size dropdown width on option/font/border edits until manually resized
  multiSelect?: boolean; // PDF /Ff bit 22 MultiSelect (1 << 21) for list boxes
  selectedValues?: string[]; // for multi-select list boxes; single-select uses annot.text
  defaultSelectedValues?: string[]; // for multi-select list box /DV
  listTopIndex?: number; // PDF /TI list box top visible option index
  selectedIndices?: number[]; // PDF /I list box selected option indices
  buttonCaption?: string; // PDF /MK /CA pushbutton caption
  buttonActionType?: FormButtonActionType;
  buttonActionUrl?: string; // for 'uri'
  buttonActionPage?: number; // 1-based page number for 'goto'
  buttonResetFields?: string[]; // optional /ResetForm /Fields subset
  buttonResetExclude?: boolean; // /ResetForm /Flags bit 1
  tabOrderIndex?: number; // 1-based manual order on its page; undefined in 'manual' mode means unassigned ('End')
  formatRule?: FormFormatRule;
  validationRule?: FormValidationRule;
  calculationRule?: FormCalculationRule;
  rawAaScripts?: FormRawAaScripts; // Verbatim PDF /AA JavaScript strings
  richTextValue?: string; // PDF /RV rich text XML string
  defaultStyle?: string; // PDF /DS default style CSS string
  richTextDirty?: boolean; // true once user edits plain text in Fill Mode so stale /RV is omitted on export
  originalFlags?: number;
  originalDa?: string;
}

export type StyleOverrideKey = keyof AnnotationStyle;

export interface FormatPreset {
  id: string;
  name: string;
  isCustomName?: boolean;
  borderColor: string;
  fillColor: string;
  borderOpacity?: number;
  fillOpacity?: number;
  highlightTextOpacity?: number;
  textColor?: string;
  textOpacity?: number;
  isDefault?: boolean;
  isLocked?: boolean;
  saveMoreOptions: boolean;
  allowMainTabSync: boolean;
  overrideKeys: StyleOverrideKey[];
  overrideValues: Partial<AnnotationStyle>;
}

export type ToolPresetsMap = Partial<Record<ToolId, FormatPreset[]>>;
export type ToolActivePresetMap = Partial<Record<ToolId, string | null>>;

export interface RichTextRun {
  text: string;
  style?: Partial<AnnotationStyle>;
}

export interface RichTextSelectionRange {
  annotId: string;
  start: number;
  end: number;
}

export interface ExportDiagnosticReport {
  timestamp: number;
  operation: 'export-pdf' | 'extract-export';
  fileName: string;
  pageCount: number;
  pdfByteLength: number;
  annotationCount: number;
  annotationTypeCounts: Record<string, number>;
  errorName: string;
  errorMessage: string;
  stack?: string;
  failingAnnotationId?: string;
  failingAnnotationType?: string;
  failingAnnotationPage?: number;
  failingTextSample?: string;
  failingCharCodes?: Array<{ char: string; codeHex: string; index: number }>;
  stepLogs: string[];
}

export interface ExportSanitizedAnnotationEntry {
  annotationId: string;
  annotationType: AnnotationType;
  pageNumber: number;
  originalSample: string;
  cleanedSample: string;
  strippedOutliers: string[];
  diacriticFallbacks: Array<{ from: string; to: string }>;
  strippedControlCount: number;
  typographicNormalizedCount: number;
}

export interface ExportLayoutWarning {
  annotationId: string;
  annotationType: AnnotationType;
  pageNumber: number;
  reason: 'box-overflow' | 'page-overflow' | 'min-font-floor';
  message: string;
}

export interface ExportSanitizationSummary {
  operation: 'export-pdf' | 'extract-export' | 'flatten-pdf';
  fileName: string;
  totalAffectedAnnotations: number;
  allStrippedOutliers: string[];
  allDiacriticFallbacks: Array<{ from: string; to: string }>;
  totalStrippedControls: number;
  totalTypographicNormalized: number;
  entries: ExportSanitizedAnnotationEntry[];
  layoutWarnings?: ExportLayoutWarning[];
}

export interface PdfAnnotation {
  id: string;
  type: AnnotationType;
  pageNumber: number; // 1-indexed
  // Normalized coordinates relative to rendered page dimensions (0..1)
  x: number;
  y: number;
  width: number;
  height: number;
  // For line / arrow / distance start & end
  x2?: number;
  y2?: number;
  // For callout elbow target point
  pointerX?: number;
  pointerY?: number;
  // Multi-line rects for native text highlight selections (normalized 0..1)
  rects?: Array<{ x: number; y: number; width: number; height: number }>;
  // Freehand / Ink annotation paths (normalized 0..1)
  inkPaths?: Array<Array<{ x: number; y: number }>>;
  text?: string;
  runs?: RichTextRun[];
  textAlign?: TextAlignment;
  presetId?: string;
  fieldName?: string;
  formField?: FormFieldConfig;
  imageDataUrl?: string;
  appearancePdfBase64?: string;
  appearanceBBox?: [number, number, number, number];
  stampMeta?: {
    name?: string;
    subject?: string;
    author?: string;
    intent?: string;
    contents?: string;
    createdDate?: string;
    modifiedDate?: string;
    flags?: number;
  };
  stampId?: string;
  stampSymbolId?: string;
  writingLineOffsetY?: number;
  centerOffsetX?: number;
  snapAnchorAlign?: 'left' | 'center' | 'right';
  resizeAnchorX?: number;
  resizeAnchorY?: number;
  typewriterShrinkToFit?: boolean;
  /** Marks textboxes typed/created in Square mode so wrapped layout persists if Square is toggled off or exported. */
  squareWrap?: boolean;
  /** When defined on a quick-tag typewriter box: true = horizontally locked to page center, false = unlocked free drag. */
  horizontalCenterLocked?: boolean;
  distanceUnit?: DistanceUnit;
  distanceScale?: DistanceScale;
  measureSettings?: MeasureSettings;
  lockedTextAngleDeg?: number;
  rotation?: number; // clockwise degrees: 0 | 90 | 180 | 270
  style: AnnotationStyle;
  createdAt: number;
}

export interface ClipboardPayload {
  id?: string;
  kind: 'text' | 'image' | 'annotation';
  text?: string;
  imageDataUrl?: string;
  // Exact captured dimensions in PDF points (at 72 dpi / scale 1) for 1:1 pasting
  pdfWidth?: number;
  pdfHeight?: number;
  annotation?: PdfAnnotation;
  annotations?: PdfAnnotation[];
  label: string;
  timestamp: number;
}

export type PendingCursorPaste =
  | {
      kind: 'annotations';
      items: PdfAnnotation[];
      sourcePageNumber: number;
    }
  | {
      kind: 'external-image';
      imageDataUrl: string;
      widthPt: number;
      heightPt: number;
    };

export interface SearchMatch {
  id: string;
  pageNumber: number;
  text: string;
  source?: 'native' | 'ocr';
  // Normalized page rect (0..1)
  x: number;
  y: number;
  width: number;
  height: number;
}

export type OcrSpeedMode = 'fast' | 'accurate';

export interface OcrResultBlock {
  id: string;
  pageNumber: number;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  confidence: number;
  angleDeg?: number;
  source?: 'onnx-browser' | 'tauri-native';
  lineIndex?: number;
}

export interface PageTriageInfo {
  pageNumber: number;
  widthPt: number;
  heightPt: number;
  hasNativeText: boolean;
  nativeTextCharCount: number;
  hasImages: boolean;
  autoLineDetectEligible: boolean;
}

export interface OcrPageState {
  pageNumber: number;
  ocrCompleted: boolean;
  ocrSpeedMode?: OcrSpeedMode;
  ocrCompletedAt?: number;
  lineDetectCompleted?: boolean;
  lineDetectAutoSkipped?: boolean;
  lineDetectCompletedAt?: number;
}

export interface SkewLineCandidate {
  orientation: 'h' | 'v';
  angleDeg: number; // + = tilted clockwise / downward-right from horizontal (or clockwise from vertical)
  lengthPt: number;
  confidence: number; // 0..1
  thicknessPt?: number;
  source: 'raster-line' | 'vector-line';
}

export interface SkewEstimateResult {
  angleDeg: number; // detected skew in degrees (-20..20)
  absAngleDeg: number;
  rawDetectedAngleDeg?: number | null;
  medianLineAngleDeg?: number | null;
  confidence: number;
  source: 'lines' | 'text-geometry' | 'none';
  classification: 'none' | 'mild' | 'significant';
  isSparseLines: boolean;
  lineCountUsed: number;
  ocrBlockCountUsed: number;
}

export type ScanColorMode = 'none' | 'auto-clean' | 'whiten-background' | 'grayscale';

export interface DeskewRunDiagnostics {
  pageNumber: number;
  detectedAngleDeg: number;
  rawDetectedAngleDeg: number | null;
  medianLineAngleDeg: number | null;
  appliedAngleDeg: number;
  preLineAngleDeg: number | null;
  preTextAngleDeg: number | null;
  postLineAngleDeg: number | null;
  postTextAngleDeg: number | null;
  coarseRotationAppliedDeg: 0 | 90 | 180 | 270;
  source: 'lines' | 'text-geometry' | 'none';
  outcome: 'straightened' | 'skipped-deadband' | 'reverted' | 'auto-rotated-only';
  reverted: boolean;
  colorModeApplied?: ScanColorMode;
  classification: 'none' | 'mild' | 'significant';
  confidence: number;
  lineCountUsed: number;
  boxCountUsed: number;
  pageLoadMs: number;
  coarseOrientMs: number;
  renderMs: number;
  lineDetectMs: number;
  lineRenderMs: number;
  lineWorkerMs: number;
  fallbackDetectMs: number;
  textSkewMs: number;
  textSkewRenderMs: number;
  textSkewDetMs: number;
  straightenMs: number;
  straightenRenderMs: number;
  straightenCanvasMs: number;
  straightenPdfMs: number;
  verifyMs: number;
  verifyPreTextMs: number;
  verifyPostLineMs: number;
  verifyPostTextMs: number;
  unaccountedMs: number;
  totalMs: number;
  timestamp: number;
}

export interface DeskewBatchSummary {
  totalPagesTargeted: number;
  totalPagesEvaluated: number;
  straightenedCount: number;
  skippedDeadbandCount: number;
  autoRotatedOnlyCount: number;
  revertedCount: number;
  keptCount: number;
  wallTotalMs: number;
  sumPageMs: number;
  cancelled: boolean;
  keepAllWhenDoneApplied: boolean;
  startedAt: number;
  finishedAt: number | null;
}

export interface DeskewJobState {
  jobId: string;
  tabId: string;
  mode: 'auto-rotate' | 'straighten';
  pages: number[];
  completedCount: number;
  totalCount: number;
  activePageNumber: number | null;
  straightenedCount: number;
  status: 'running' | 'cancelling';
  keepAllWhenDone: boolean;
}

export interface PageOrientationEstimate {
  recommendedDeltaDeg: 0 | 90 | 180 | 270; // clockwise degrees to rotate page upright
  confidence: number;
  reason: string;
  checkedOrientations: Array<{
    deltaDeg: 0 | 90 | 180 | 270;
    score: number;
    avgConf: number;
    sampleCount: number;
  }>;
}

export interface OcrJobState {
  jobId: string;
  tabId: string;
  pages: number[];
  completedCount: number;
  totalCount: number;
  activePageNumber: number | null;
  status: 'running' | 'cancelling';
  fromAutoScan?: boolean;
}

export interface PredefinedStamp {
  id: string;
  label: string;
  kind: 'signature-image' | 'text-stamp' | 'symbol-stamp';
  imageDataUrl?: string;
  rawUploadDataUrl?: string;
  symbolId?: string;
  text?: string;
  color?: string;
  borderColor?: string;
  fillColor?: string;
  textColor?: string;
  borderOpacity?: number;
  fillOpacity?: number;
  textOpacity?: number;
  borderWidth?: number;
  visible?: boolean;
  defaultWidthPt?: number;
  defaultHeightPt?: number;
  writingLineOffsetY?: number; // 0..1 from top edge where top of writing line touches
  centerOffsetX?: number; // 0..1 from left edge where horizontal center anchor sits
  cellCenterOffsetX?: number; // Normalized X inside stamp box that aligns with a grid cell's center (default 0.5)
  cellCenterOffsetY?: number; // Normalized Y inside stamp box that aligns with a grid cell's center (default 0.5)
  snapWritingLine?: boolean;
  snapBorders?: boolean;
  borderSnapAlign?: 'center' | 'outer-edge';
  autoShrink?: boolean;
  autoExpand?: boolean;
  updateSizeOnPdfResize?: boolean;
  dimensionsLinked?: boolean;
}

export interface PageDimension {
  pageNumber: number;
  width: number; // in PDF points at scale 1
  height: number;
  rotation: number;
}

export type LayerDirection = 'front' | 'forward' | 'backward' | 'back';

export type ToolStyleMap = Partial<Record<ToolId, AnnotationStyle>>;

export type AngleSnapStep = 45 | 22.5;

export interface ToolSnapSettings {
  snapBaseline: boolean; // Baseline (Writing Line)
  snapBelowText: boolean; // Below Text (lowest text extent including descenders)
  snapTopOfText: boolean; // Top of Text (upper text ascender/cap extent)
  lineSnapEnabled: boolean; // Line Snap (vector lines & text-grid lines)
  snapHorizontalLines?: boolean; // Horizontal line visible top-edge snapping (Typewriter / Signature / Stamp)
  snapCellCenter?: boolean; // Grid-cell / box center snapping (Typewriter / Signature / Stamp)
  snapUnderscoreLines?: boolean; // Snap to estimated center of underscore text lines (non-typewriter/non-sig tools)
  angleSnapEnabled: boolean;
  angleStep: AngleSnapStep;
  circleSnapEnabled?: boolean; // Oval / Rectangle / Checkbox / Radio 1:1 Perfect Circle / Square aspect ratio lock
  smartAlignEnabled?: boolean; // Typewriter / Signature / Form-TextField / Form-Dropdown 3-zone dynamic alignment
  autoShrink?: boolean; // Form checkbox/radio auto-shrink to fit grid cell
  autoExpand?: boolean; // Form checkbox/radio auto-grow to fill small square cell
  borderlessOversizePct?: number; // Borderless checkbox/radio auto-fit oversize % (0..40, default 20)
}

export type ToolSnapSettingsMap = Partial<Record<ToolId, ToolSnapSettings>>;

export interface ToolSnapOffsetPreference {
  underscoreOffsetPct: number; // % of text height; positive = upward, negative = downward
  vectorOffsetPct: number; // % of text height; positive = upward, negative = downward
}

export interface SnapOffsetSettings {
  typewriter: ToolSnapOffsetPreference;
  signature: ToolSnapOffsetPreference;
  typewriterTabIndentIn: number; // Smart-alignment Tab distance from left edge of writing line (in inches)
}

export interface PrintMarginSidesIn {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export type PrintMarginSource = 'printer' | 'custom';
export type PrintMarginEdge = 'top' | 'right' | 'bottom' | 'left';

export interface PrintMarginLinkState {
  linkTopBottom: boolean;
  linkLeftRight: boolean;
  linkAll: boolean;
}

export interface DocumentPrintMarginSettings {
  source: PrintMarginSource;
  customMarginsIn: PrintMarginSidesIn;
  /** Retained for backward compatibility with legacy saved files/storage; mirrored from linkAll */
  customLinked: boolean;
  linkTopBottom: boolean;
  linkLeftRight: boolean;
  linkAll: boolean;
  respectPrintMargins: boolean;
  alwaysShowMargins: boolean;
}

export interface SnapProximitySettings {
  textLineRadiusPx: number; // Alignment trigger distance to Writing/Below/Top text lines (px)
  textEdgeRadiusPx: number; // Proximity threshold to text chunk left/right edges (px)
  lineSnapRadiusPx: number; // Distance threshold for PDF vector/form/table lines (px)
  textBandReachPt: number; // Horizontal reach beyond text run for alignment guides (pt)
  lineExtensionReachPt: number; // Reach beyond vector line endpoints for alignment guides (pt)
  snapToPrintMargins?: boolean; // Snap edges to active document print margins (default true)
}

export interface TextLineSnapTarget {
  xMinPt: number;
  xMaxPt: number;
  baselineYPt: number; // Writing Line Y (bottom of core lowercase letters) in PDF points from top
  descenderYPt: number; // Below Text Y (lowest text bounding extent) in PDF points from top
  ascenderYPt: number; // Top of Text Y (upper text bounding extent) in PDF points from top
  fontSizePt: number;
}

export interface TextChunkSnapTarget {
  xMinPt: number;
  xMaxPt: number;
  topYPt: number;
  bottomYPt: number;
}

export interface VectorLineSnapTarget {
  orientation: 'h' | 'v';
  posPt: number; // Y (for 'h') or X (for 'v') in PDF points
  startPt: number; // X1 (for 'h') or Y1 (for 'v') in PDF points
  endPt: number; // X2 (for 'h') or Y2 (for 'v') in PDF points
  source: 'vector' | 'text-grid';
  origin?: 'vector' | 'text-grid' | 'line-equiv-text' | 'annotation' | 'raster-line' | 'print-margin';
  printMarginEdge?: PrintMarginEdge;
  thicknessPt?: number;
  baselineYPt?: number; // True PDF text baseline Y for line-equiv-text targets
  fontSizePt?: number; // Source font size for line-equiv-text targets
}

export interface PageSnapTargets {
  textLines: TextLineSnapTarget[];
  textChunks: TextChunkSnapTarget[];
  vectorLines: VectorLineSnapTarget[];
}

export interface SnapGuideLine {
  kind: 'h' | 'v' | 'angle' | 'point' | 'target-line';
  x1Pt: number;
  y1Pt: number;
  x2Pt: number;
  y2Pt: number;
  label?: string;
  labelYPt?: number;
  labelPlacement?: 'above' | 'below';
  labelAlign?: 'start' | 'middle' | 'end';
  isPrintMargin?: boolean;
  printMarginEdge?: PrintMarginEdge;
}

export interface DebugTextItemInfo {
  index: number;
  str: string;
  xMinPt: number;
  yMinPt: number;
  xMaxPt: number;
  yMaxPt: number;
  baselineYPt: number;
  fontSizePt: number;
  fontName: string;
  classification: 'prose' | 'line-equivalent';
}

export interface DebugVectorLineInfo {
  index: number;
  orientation: 'h' | 'v';
  posPt: number;
  startPt: number;
  endPt: number;
  lengthPt: number;
  thicknessPt?: number;
  origin: 'vector' | 'text-grid' | 'line-equiv-text' | 'annotation' | 'raster-line' | 'print-margin';
}

export interface PageDebugSnapshot {
  pageNumber: number;
  pageWidthPt: number;
  pageHeightPt: number;
  textItems: DebugTextItemInfo[];
  vectorLines: DebugVectorLineInfo[];
}

export interface DebugHighlightSelection {
  pageNumber: number;
  kind: 'text' | 'line';
  index: number;
  xMinPt: number;
  yMinPt: number;
  xMaxPt: number;
  yMaxPt: number;
  label: string;
  classification?: string;
}

export type OcrAssetLoadSource = 'indexeddb-hit' | 'network-fetch' | 'unknown';

export interface OcrModelAssetStatus {
  asset: 'det' | 'rec' | 'dict';
  urls: string[];
  source: OcrAssetLoadSource;
  cachedInIndexedDb: boolean;
  byteLength: number | null;
  resolvedUrl?: string;
  updatedAt?: number | null;
}

export interface OcrRunDiagnostics {
  pageNumber: number;
  requestedMode: OcrSpeedMode;
  targetDpi: number;
  effectiveDpi: number;
  renderScale: number;
  maxDimPxCap: number;
  pageWidthPt: number;
  pageHeightPt: number;
  renderedWidthPx: number;
  renderedHeightPx: number;
  detMaxSide: number;
  detWidthPx: number;
  detHeightPx: number;
  detProbMapWidth: number;
  detProbMapHeight: number;
  rawBoxCount: number;
  recognizedBlockCount: number;
  skippedNoiseBoxesCount?: number;
  cappedBoxesCount?: number;
  recTargetH: number;
  recMaxW: number;
  recWidthScale?: number;
  recBatchSize?: number;
  recBatchCount?: number;
  recMinTensorW: number | null;
  recMaxTensorW: number | null;
  recAvgTensorW: number | null;
  recMinCropPx: string | null;
  recMaxCropPx: string | null;
  rasterMs: number;
  modelLoadMs: number;
  modelAssetReadMs?: number;
  modelSessionCreateMs?: number;
  sessionCacheHit?: boolean;
  detMs: number;
  recMs: number;
  workerTotalMs: number;
  totalMs: number;
  engineRuntimeId: 'browser-onnx' | 'tauri-native';
  backendProvider: string;
  wasmUrl: string;
  wasmNumThreads: number;
  wasmSimd: boolean;
  wasmProxy: boolean;
  assetVersion: string;
  dictLength: number;
  recVocabSize: number | null;
  hasTrailingSpaceToken: boolean | null;
  spaceTokenIndex: number | null;
  blocksWithSpacesCount: number;
  spaceGapMultiplier: number;
  spaceBaseRatioThreshold: number;
  spaceEffectiveRatioThreshold: number;
  spaceEstimatedCharWidthPx: number | null;
  spaceAvgGlyphHeightPx: number | null;
  spaceOverSplitMergedCount: number;
  modelAssets: OcrModelAssetStatus[];
  cacheHit: boolean;
  timestamp: number;
}

export interface ImportedPageGroup {
  id: string;
  fileName: string;
  pageCount: number;
  startPage: number;
  endPage: number;
  /** Ordered 1-indexed document page numbers belonging to this group. */
  pageNumbers: number[];
  /** Stable per-page IDs aligned 1:1 with pageNumbers for split/reorder tracking. */
  pageIds: string[];
  insertedAt: number;
  isPinned?: boolean;
  isBaseDocument?: boolean;
  /** Optional shared identifier linking contiguous groups/pages into a movable Stack. */
  stackId?: string;
}

export interface PageQueue {
  id: string;
  name: string;
  pages: number[]; // sorted unique 1-based page numbers
  createdAt: number;
  updatedAt: number;
}

export type StructuralCacheOp =
  | { kind: 'delete'; deletedPages: number[] }
  | { kind: 'insert'; insertAtPage: number; insertedCount: number }
  | { kind: 'reorder'; newOrderFromOld: number[] }
  | { kind: 'rotate'; pages: number[] }
  | { kind: 'deskew'; pages: number[] }
  | { kind: 'flat-edit'; pages: number[] };

export interface SavedWindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  isMaximized: boolean;
}

export interface InsertRestoreMeta {
  sourceWindowLabel: string;
  sourceBounds: SavedWindowBounds;
  originalTabIndex: number;
  wasLastTabInWindow: boolean;
  transferPath: string | null;
}

export interface DetachedSourceRestoreInfo {
  sourceWindowLabel: string;
  sourceBounds: SavedWindowBounds;
  originalTabIndex: number;
  wasLastTabInWindow: boolean;
  fileName: string;
  filePath: string | null;
  transferPath: string | null;
  tabStateJson: string | null;
}

export interface StructuralUndoPayload {
  kind: 'structural';
  label: string;
  blobKey: string;
  cacheOp: StructuralCacheOp;
  annotations: PdfAnnotation[];
  pageQueues: PageQueue[];
  activePageQueueId: string | null;
  focusPage: number;
  pageDimensions?: Record<number, PageDimension>;
  importedPageGroups?: ImportedPageGroup[];
  ocrBlocks?: OcrResultBlock[];
  ocrPageMeta?: Record<number, OcrPageState>;
  detectedLinesByPage?: Record<number, VectorLineSnapTarget[]>;
  detachedSourceRestore?: DetachedSourceRestoreInfo | null;
  flatJoinedParagraphs?: PersistedFlatJoinedParagraph[];
}

export interface FlatParagraphMetadataUndoPayload {
  kind: 'flat-paragraphs';
  label: string;
  flatJoinedParagraphs: PersistedFlatJoinedParagraph[];
}

export type UndoHistoryEntry =
  | PdfAnnotation[]
  | StructuralUndoPayload
  | FlatParagraphMetadataUndoPayload;

export function isStructuralUndoPayload(
  entry: UndoHistoryEntry | null | undefined
): entry is StructuralUndoPayload {
  return (
    Boolean(entry) &&
    !Array.isArray(entry) &&
    (entry as StructuralUndoPayload).kind === 'structural'
  );
}

export function isFlatParagraphMetadataUndoPayload(
  entry: UndoHistoryEntry | null | undefined
): entry is FlatParagraphMetadataUndoPayload {
  return (
    Boolean(entry) &&
    !Array.isArray(entry) &&
    (entry as FlatParagraphMetadataUndoPayload).kind === 'flat-paragraphs'
  );
}

export interface DetachedTabStatePayload {
  isDirty?: boolean;
  annotations?: PdfAnnotation[];
  undoStack?: UndoHistoryEntry[];
  redoStack?: UndoHistoryEntry[];
  ocrBlocks?: OcrResultBlock[];
  ocrPageMeta?: Record<number, OcrPageState>;
  detectedLinesByPage?: Record<number, VectorLineSnapTarget[]>;
  pageDimensions?: Record<number, PageDimension>;
  importedPageGroups?: ImportedPageGroup[];
  pageQueues?: PageQueue[];
  activePageQueueId?: string | null;
  printHistory?: PrintHistoryEntry[];
  printMarginSettings?: DocumentPrintMarginSettings;
  distanceScale?: DistanceScale;
  measureSettings?: MeasureSettings;
  hasEmbeddedHez?: boolean;
  hasHezDistanceScale?: boolean;
  currentPage?: number;
  scale?: number;
  fitMode?: FitMode;
  zoomMode?: ZoomMode;
  scrollLeft?: number;
  scrollTop?: number;
  viewMode?: DocumentViewMode;
  viewModeUserOverridden?: boolean;
  previousViewMode?: 'default' | 'blueprint';
  isReadOnly?: boolean;
  isDuplicateReadOnlyClone?: boolean;
  flatJoinedParagraphs?: PersistedFlatJoinedParagraph[];
  activeTool?: ToolId;
  lockedTool?: ToolId | null;
  activeTab?: RibbonTab;
  lastNonContextualTab?: RibbonTab;
  __insertRestoreMeta?: InsertRestoreMeta | null;
}

function containsBinarySnapshot(value: unknown, depth = 0): boolean {
  if (value === null || value === undefined || typeof value !== 'object') {
    return false;
  }
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    return true;
  }
  if (depth >= 12) {
    return false;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      if (containsBinarySnapshot(value[i], depth + 1)) return true;
    }
    return false;
  }
  const obj = value as Record<string, unknown>;
  for (const key in obj) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
      if (containsBinarySnapshot(obj[key], depth + 1)) return true;
    }
  }
  return false;
}

/**
 * Strips binary-backed / structural undo entries (e.g., StructuralUndoPayload referencing
 * local binary blobs or any entry containing raw Uint8Array / ArrayBuffer snapshots) so
 * tab detach never freezes serializing megabytes of PDF bytes into JSON, while preserving
 * all annotation/metadata undo entries.
 */
export function sanitizeUndoStackForHandoff(
  stack?: UndoHistoryEntry[] | null
): UndoHistoryEntry[] {
  if (!Array.isArray(stack) || stack.length === 0) return [];
  const sanitized: UndoHistoryEntry[] = [];
  for (let i = 0; i < stack.length; i++) {
    const entry = stack[i];
    if (!entry) continue;
    if (isStructuralUndoPayload(entry)) continue;
    if (containsBinarySnapshot(entry)) continue;
    // Preserves both PdfAnnotation[] snapshots and lightweight FlatParagraphMetadataUndoPayload entries
    sanitized.push(entry);
  }
  return sanitized;
}

export function serializeDetachedTabState(payload: DetachedTabStatePayload): string | null {
  try {
    return JSON.stringify(payload, (_key, val) => {
      if (val instanceof ArrayBuffer || ArrayBuffer.isView(val)) {
        return undefined;
      }
      return val;
    });
  } catch {
    return null;
  }
}

export function parseDetachedTabStateJson(
  raw?: string | null
): DetachedTabStatePayload | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    return parsed as DetachedTabStatePayload;
  } catch {
    return null;
  }
}

export function stripInsertRestoreMetaFromTabStateJson(raw?: string | null): {
  cleanedTabStateJson: string | null;
  insertRestoreMeta: InsertRestoreMeta | null;
} {
  if (!raw || typeof raw !== 'string' || !raw.trim()) {
    return { cleanedTabStateJson: null, insertRestoreMeta: null };
  }
  const parsed = parseDetachedTabStateJson(raw);
  if (!parsed) {
    return { cleanedTabStateJson: raw, insertRestoreMeta: null };
  }
  const meta = parsed.__insertRestoreMeta ?? null;
  if (!meta) {
    return { cleanedTabStateJson: raw, insertRestoreMeta: null };
  }
  const { __insertRestoreMeta: _omitted, ...rest } = parsed;
  const cleanedTabStateJson = serializeDetachedTabState(rest);
  return { cleanedTabStateJson, insertRestoreMeta: meta };
}

export interface RevDateModalBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RevDateRememberedView {
  zoom: number;
  normCenterX: number;
  normCenterY: number;
}

export interface RevDateModalState {
  open: boolean;
  targetPage: number | null;
  isPinned: boolean;
  isMinimized: boolean;
  isMaximized: boolean;
  bounds: RevDateModalBounds | null;
  rememberedView: RevDateRememberedView | null;
}

export type FormModeOtherMarkupsMode = 'locked' | 'dimmed' | 'editable';

export type FormModeEditTrigger = 'double-click' | 'alt-click';

export type FormFieldToolId =
  | 'form-textfield'
  | 'form-checkbox'
  | 'form-radio'
  | 'form-dropdown'
  | 'form-listbox'
  | 'form-button'
  | 'form-signature';

export type ToolFormFieldDefaultsMap = Partial<
  Record<FormFieldToolId, Partial<FormFieldConfig>>
>;

export interface FixFormFieldSnapshot {
  y: number;
  height: number;
  fontSize?: number;
  textAlign?: AnnotationStyle['textAlign'];
  shrinkToFit?: boolean;
  scrollLongText?: boolean;
}

export interface FixFormSummary {
  totalFixed: number;
  baselineSnapped: number;
  fontAdjusted: number;
  heightAdjusted: number;
  alignmentAdjusted: number;
  pagesProcessed: number;
}

export interface FixFormTabState {
  applied: boolean;
  snapshotsByAnnotId: Record<string, FixFormFieldSnapshot>;
  summary: FixFormSummary;
}

export interface PdfDocumentTab {
  id: string;
  fileName: string;
  filePath?: string | null;
  diskFileSizeBytes?: number;
  originalRawPdfBytes: Uint8Array | null;
  pdfBytes: Uint8Array | null;
  annotations: PdfAnnotation[];
  undoStack?: UndoHistoryEntry[];
  redoStack?: UndoHistoryEntry[];
  ocrBlocks: OcrResultBlock[];
  ocrPageMeta?: Record<number, OcrPageState>;
  detectedLinesByPage?: Record<number, VectorLineSnapTarget[]>;
  pageDimensions: Record<number, PageDimension>;
  importedPageGroups?: ImportedPageGroup[];
  pageQueues?: PageQueue[];
  activePageQueueId?: string | null;
  printHistory?: PrintHistoryEntry[];
  printMarginSettings?: DocumentPrintMarginSettings;
  numPages?: number;
  currentPage: number;
  scale: number;
  fitMode: FitMode;
  zoomMode: ZoomMode;
  scrollLeft: number;
  scrollTop: number;
  distanceScale: DistanceScale;
  measureSettings: MeasureSettings;
  hasEmbeddedHez?: boolean;
  hasHezDistanceScale?: boolean;
  hasXfaForm?: boolean;
  xfaBannerDismissed?: boolean;
  calculationOrder?: string[]; // ordered qualified fieldNames from /AcroForm /CO
  hasCustomFormJs?: boolean;
  customJsBannerDismissed?: boolean;
  viewMode?: DocumentViewMode;
  viewModeUserOverridden?: boolean;
  previousViewMode?: 'default' | 'blueprint';
  isReadOnly?: boolean;
  isDuplicateReadOnlyClone?: boolean;
  formModeOtherMarkupsMode?: FormModeOtherMarkupsMode;
  pageTabOrders?: Record<number, PageTabOrderMode>;
  tabOrderToolActive?: boolean;
  showTabNumbers?: boolean;
  revDateModalState?: RevDateModalState;
  fixFormState?: FixFormTabState;
  flatJoinedParagraphs?: PersistedFlatJoinedParagraph[];
  activeTool?: ToolId;
  lockedTool?: ToolId | null;
  activeTab?: RibbonTab;
  lastNonContextualTab?: RibbonTab;
  isLoading?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ClosedTabHistoryEntry {
  key: string;
  tabId: string;
  fileName: string;
  filePath: string | null;
  fallbackBytes?: Uint8Array | null;
  closedAt: number;
}

export interface QuickTagSettings {
  topMarginPt: number; // Distance from upright page top edge in PDF points (default 36 = 0.5 in)
  unit: 'in' | 'pt';
  fontSize: number; // Default 32 pt
  textColor: string; // Default '#DC2626'
  background: 'transparent' | 'white'; // Default 'transparent'
}

export interface GeneralAppSettings {
  showExportButton: boolean;
  showTagInput: boolean;
  saveAsFilenameTemplate: string;
  exportFilenameTemplate: string;
  pageCacheBudgetMb: number;
  ramBudgetMode?: 'auto' | 'manual';
  tabWidthByFilename: boolean;
  openPdfsInNewWindow: boolean;
  openDraggedImportedInNewWindow: boolean;
  permanentInsertionMode: boolean;
  restoreTabsOnStartup: boolean;
  confirmCloseUnsavedTabs: boolean;
  autoInstallUpdatesSilently: boolean;
  blueprintCacheSortEnabled?: boolean;
  blueprintCacheSortOrder?: string[];
  themeMode?: 'light' | 'dark' | 'system';
  revealTextLayerOnSelection?: boolean;
}

export interface BackgroundSanitizeProgress {
  status: 'running' | 'done' | 'error';
  tier: 1 | 2 | 3;
  stage: string;
  completed: number;
  total: number;
  fraction: number; // 0 to 1
  startedAt: number;
  finishedAt: number | null;
  errorMessage?: string;
}

export interface BackgroundSnapIndexProgress {
  completed: number;
  total: number;
  activePageNumber: number | null;
  isRunning: boolean;
}

export interface BackgroundPageCacheProgress {
  tabId: string;
  totalPages: number;
  l2ReadyPages: number;
  l1ReadyPages: number;
  l3SpilledPages: number;
  ramUsedBytes: number;
  ramBudgetBytes: number;
  stage: 'idle' | 'l2-previews' | 'l1-preload';
  isRunning: boolean;
}

export interface MemoryBreakdownSnapshot {
  targetTotalRamBytes: number;
  estimatedTotalRamBytes: number;
  overBudgetWarning: boolean;
  buckets: {
    documentsAndEngineBytes: number;
    l2PreviewsBytes: number;
    l2SpilledCount: number;
    warmZoomTilesBytes: number;
    warmZoomTilesCount: number;
    warmZoomTilesSpilledCount: number;
    textAndSnapBytes: number;
    snapCachedPages: number;
    snapSpilledPages: number;
  };
  gpu: {
    mode: 'browser-cap' | 'tauri-auto';
    capBytes: number;
    baseCapBytes: number;
    usedBytes: number;
    displayAndScratchBytes: number;
    activeZoomTilesBytes: number;
    l1BitmapsBytes: number;
    crashCutActive: boolean;
    crashCutCount: number;
    l2MaxDimensionPx: number;
  };
}

export interface RuntimeMemoryLimitsOverride {
  mode?: 'browser-cap' | 'tauri-auto';
  vramCapBytes?: number;
  l2MaxDimensionPx?: number;
}

export interface LastOpenedPdfTiming {
  tabId: string;
  fileName: string;
  fileSizeBytes: number;
  pageCount: number;
  totalMs: number;
  diskReadMs: number;
  hezInspectMs: number;
  hezRestored?: boolean;
  pdfJsLoadMs: number;
  firstPagePaintMs: number | null;
  openedAt: number;
}

export interface ZoomTileDiagnosticsSnapshot {
  gpuTileHits: number;
  warmTileRecoveries: number;
  tileRenders: number;
  tileEvictions: number;
  avgTileRenderMs: number;
}

export interface PerformanceDiagnosticsSnapshot {
  lastOpenedPdf: LastOpenedPdfTiming | null;
  tiles: ZoomTileDiagnosticsSnapshot;
  renderers: {
    pdfiumRenders: number;
    pdfJsFallbacks: number;
  };
}

export type PrintScopeMode = 'current' | 'all' | 'queue' | 'custom' | 'region';
export type PrintScaleMode = 'original' | 'custom' | 'reduce-to-fit' | 'expand-to-fill' | 'fit';
export type PrintPagePlacement =
  | 'top-left'
  | 'top-center'
  | 'top-right'
  | 'middle-left'
  | 'center'
  | 'middle-right'
  | 'bottom-left'
  | 'bottom-center'
  | 'bottom-right';
export type PrintWhatMode =
  | 'document-and-markups'
  | 'annotations-only'
  | 'document-only'
  | 'document-and-stamps'
  | 'form-fields-only';
export type PrintSubsetMode = 'all' | 'odd' | 'even';
export type PrintOrientationMode = 'auto' | 'portrait' | 'landscape';

export interface PrintRegionNorm {
  pageNumber: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PrintCustomPaperSize {
  id: string;
  label: string;
  widthIn: number;
  heightIn: number;
}

export interface PrintScanPageClass {
  pageNumber: number;
  widthPt: number;
  heightPt: number;
  isLargeFormat: boolean;
  kind: 'vector' | 'monochrome1bit' | 'cleanableScan';
  xobjectCleanupSupported: boolean;
  hasVisibleVectorOverlay: boolean;
  maxScanPixels: number;
  hasInvisibleOcrText?: boolean;
  hasInteractiveAnnots?: boolean;
  maxScanDpi?: number;
  visibleTextOps?: number;
  visibleTextChars?: number;
  vectorPaintOps?: number;
}

export interface PrintSettings {
  scope: PrintScopeMode;
  selectedQueueId: string;
  customRange: string;
  paperSizeId: string;
  choosePaperSourceByPdfSize?: boolean;
  pagePlacement?: PrintPagePlacement;
  scaleMode: PrintScaleMode;
  customScalePct: number;
  consistentScaleAcrossPages?: boolean;
  printWhat: PrintWhatMode;
  subset: PrintSubsetMode;
  reversePages: boolean;
  grayscale: boolean;
  blackAndWhite: boolean;
  trueBlackScannedText?: boolean;
  trueBlackIncludeBlueprints?: boolean;
  fitToContent: boolean;
  tileLargePages: boolean;
  tileOverlapIn: number;
  printerMarginIn: number;
  printRegion?: PrintRegionNorm | null;
  regionPageScope?: 'current' | 'queue' | 'custom';
  regionCustomRange?: string;
  regionQueueId?: string;
  autoRotate: boolean;
  autoCenter: boolean;
  orientation: PrintOrientationMode;
  bleedMarks: boolean;
  printAsImageDpi: 'auto' | 150 | 240 | 300 | 600;
  printerName?: string;
  copies?: number;
  collate?: boolean;
  duplex?: 'none' | 'long-edge' | 'short-edge';
  paperTray?: string;
  printAsImage?: boolean;
}

export type PrintStudioSettings = PrintSettings;

export interface NamedPrintPreset {
  id: string;
  name: string;
  settings: PrintSettings;
}

export interface PrintHistoryEntry {
  id: string;
  printedAt: number;
  pages: number[];
  pageRangeLabel: string;
  sheetNumbers?: string[];
  sourceLabel: string;
  paperLabel: string;
  paperWidthIn: number;
  paperHeightIn: number;
  effectiveScalePct: number;
  settings: PrintSettings;
}

export interface ViewHistoryEntry {
  id: string;
  pageNumber: number;
  scale: number;
  centerXNorm: number; // 0..1 relative to page width
  centerYNorm: number; // 0..1 relative to page height
  label?: string; // optional context e.g. "Search", "Discipline A", "Page 14"
  sheetNumber?: string | null;
  timestamp: number;
}

export type ColumnSelectMode = 'none' | 'single' | 'multi';

export type TextSelectCopyFormat = 'plain' | 'rich';

export interface ColumnSelectRectPt {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface ColumnExtractedRow {
  id: string;
  yPt: number;
  topPt: number;
  bottomPt: number;
  heightPt: number;
  rawText: string;
  source: 'native' | 'ocr' | 'mixed';
  minConfidence: number; // 0..1 (1 for native text)
  fontFamily?: string;
  fontSizePt?: number;
  isBold?: boolean;
  isItalic?: boolean;
  color?: string;
}

export interface ColumnSelectionBox {
  id: string;
  rectPt: ColumnSelectRectPt;
  rows: ColumnExtractedRow[];
  splitGroupId?: string;
}

export interface ColumnSelectionSplitGroup {
  id: string;
  sourceRectPt: ColumnSelectRectPt;
  boxIds: string[];
}

export interface ColumnSelectionState {
  pageNumber: number;
  mode: 'single' | 'multi';
  columns: ColumnSelectionBox[];
  compareOpen: boolean;
  cleanNumbers: boolean;
  keepBlankRows: boolean;
  manualEdits: Record<string, string>;
  dismissedBlankKeys: Record<string, true>;
  lastSplitGroup: ColumnSelectionSplitGroup | null;
}
