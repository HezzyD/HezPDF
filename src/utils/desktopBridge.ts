import type { PrintScanPageClass, SavedWindowBounds } from '../types/pdf';
import type { PdfSizeBreakdown } from './pdfCompressionCore';
import { isAllowedExternalUri } from './pdfLinkUtils';
export type { PrintScanPageClass, SavedWindowBounds };

export interface DesktopOpenedFile {
  path: string;
  name: string;
  bytes?: Uint8Array;
  tabStateJson?: string | null;
  transferPath?: string | null;
  retainTransferFile?: boolean;
  insertAtTabIndex?: number | null;
}

export interface DesktopTabDropPosition {
  x: number;
  y: number;
  physW: number;
  physH: number;
  scale: number;
}

export interface DesktopHoveredTabDropTarget {
  targetLabel: string;
  x: number;
  y: number;
  physW: number;
  physH: number;
  scale: number;
}

export interface DesktopDropTabFilePayload {
  name: string;
  path?: string | null;
  transferPath?: string | null;
  bytes?: Uint8Array | null;
  isDirty?: boolean;
  useBytes?: boolean;
  retainTransferFile?: boolean;
  insertAtTabIndex?: number | null;
  tabStateJson?: string | null;
}

export interface DesktopHardwareInfo {
  cpuPhysicalCores?: number;
  physicalCores?: number;
  performanceCores?: number;
  cpuPerformanceCores?: number;
  cpuLogicalCores: number;
  totalRamBytes: number;
  availRamBytes: number;
  ramLoadPct: number;
  gpuName: string;
  dedicatedVramBytes: number;
  sharedSystemMemoryBytes: number;
  vramUsageBytes: number;
  vramBudgetBytes: number;
  isIntegratedGpu: boolean;
  isSoftwareRenderer: boolean;
  onBattery: boolean;
  batteryPct: number | null;
  tempFreeBytes: number;
}

export type DesktopSystemHardwareInfo = DesktopHardwareInfo;
export type HardwareProfile = DesktopHardwareInfo;

export interface DesktopRenderEngineStatus {
  pdfiumAvailable: boolean;
  pdfiumPath?: string | null;
  pdfiumError?: string | null;
  foregroundWorkers: number;
  backgroundWorkers: number;
  rustCacheBytes: number;
  rustCacheMaxBytes?: number;
  rustCacheEntries: number;
}

export interface DesktopPrinterPaperSize {
  id: string;
  label: string;
  widthIn: number;
  heightIn: number;
}

export interface DesktopPrinterInfo {
  name: string;
  isDefault: boolean;
  hardwareMarginIn?: { top: number; right: number; bottom: number; left: number } | null;
  supportsDuplex?: boolean;
  trays?: string[];
  paperSizes?: DesktopPrinterPaperSize[];
}

export interface DesktopNativePrintPayload {
  pdfBytes: Uint8Array;
  jobName: string;
  printerName: string;
  copies: number;
  collate: boolean;
  duplex: 'none' | 'long-edge' | 'short-edge';
  paperTray?: string;
  paperWidthIn: number;
  paperHeightIn: number;
  landscape: boolean;
  printAsImage: boolean;
  printAsImageDpi: number;
  choosePaperSourceByPdfSize?: boolean;
  trueBlackScannedText?: boolean;
  trueBlackIncludeBlueprints?: boolean;
}

export interface DesktopNativePrintResult {
  dispatched: boolean;
  cancelled?: boolean;
  error?: string;
}

export interface DesktopFastOpenPdfInfo {
  fileSizeBytes: number;
  pageCount: number;
  page1WidthPt: number;
  page1HeightPt: number;
  page1Rotation: number;
  hasHezProject: boolean;
  hasExternalAnnots?: boolean;
  isEncrypted?: boolean;
  hasAcroForm?: boolean;
  pages?: Array<{ pageNumber: number; widthPt: number; heightPt: number; rotation: number }>;
}

export interface DesktopHezExtractFastResult {
  status: 'restored' | 'none' | 'fallback_js';
  payloadJson: string | null;
  strippedOverlayCount: number;
  cleanPdfPath: string | null;
  cleanRevision: number | null;
  reusedOriginalPath?: boolean;
  hasExternalAnnots?: boolean;
  isEncrypted?: boolean;
  hasAcroForm?: boolean;
  hezInspectMs: number;
}

export interface DesktopPageTextItem {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontSizePt: number;
  angleDeg: number;
  fontName: string;
  hasEOL: boolean;
  rawWidth: number;
  fontFamily?: string;
  isBold?: boolean;
  isItalic?: boolean;
  color?: string;
}

export interface DesktopPageTextResult {
  pageNumber: number;
  width: number;
  height: number;
  rotation: number;
  nativeCharCount: number;
  hasNativeText: boolean;
  colorsHydrated: boolean;
  textItems: DesktopPageTextItem[];
}

export interface DesktopDocOutlineAndLabels {
  outlines: Array<{ title: string; pageNumber: number }>;
  pageLabels: Array<string | null>;
}

export interface DesktopSearchMatch {
  pageNumber: number;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DesktopSearchDocumentResult {
  matches: DesktopSearchMatch[];
  lowTextPages: number[];
}

export interface DesktopSearchIndexProgress {
  docKey: string;
  revision: number;
  indexedPages: number;
  totalPages: number;
  done: boolean;
}

export interface DesktopVectorLine {
  orientation: 'h' | 'v';
  posPt: number;
  startPt: number;
  endPt: number;
  source: 'vector';
  origin: 'vector';
  thicknessPt: number;
}

export interface DesktopPageVectorLinesResult {
  pageNumber: number;
  width: number;
  height: number;
  hasImages: boolean;
  vectorLines: DesktopVectorLine[];
}

export interface DesktopPageLink {
  kind?: 'goto' | 'uri';
  x: number;
  y: number;
  width: number;
  height: number;
  targetPage?: number;
  targetYNorm?: number;
  uri?: string;
}

export interface DesktopPageLinksResult {
  pageIndex: number;
  links: DesktopPageLink[];
}

export interface DesktopNativeOcrWord {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DesktopNativeOcrLine {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  words: DesktopNativeOcrWord[];
}

export interface DesktopNativeOcrResult {
  available: boolean;
  engine: 'windows-winrt' | 'unavailable';
  languageTag?: string;
  elapsedMs: number;
  lines: DesktopNativeOcrLine[];
}

export interface CompressPdfNativeResult {
  compressedBytes: Uint8Array;
  originalSize: number;
  compressedSize: number;
  maxInputPpi: number;
  targetPpi: number | null;
  jpegQuality: number | null;
  grayscaleApplied: boolean;
  imagesEvaluated: number;
  imagesCompressed: number;
  hezProjectBytesRemoved: number;
  metadataRemoved: string[];
  attachmentsCountBefore: number;
  attachmentsBytesBefore: number;
  attachmentsRemovedCount: number;
  attachmentsRemovedBytes: number;
  sizeBreakdown: PdfSizeBreakdown;
}

export type NativeDialogOverlayState = {
  kind: 'open' | 'save-as' | 'folder';
  phase: 'picking' | 'writing';
} | null;

export type DesktopExitUpdatePhase = 'idle' | 'checking' | 'downloading' | 'installing';

export interface DesktopExitUpdateWakeResult {
  reopenRequested: boolean;
  paths: string[];
}

export interface DesktopPrepareExitUpdateInstallResult {
  shouldRestart: boolean;
}

export interface HezPdfDesktopBridge {
  isDesktop: true;
  platform?: 'windows' | 'macos' | 'linux';
  isSecondaryWindow?: boolean;
  openFileDialog?: (options?: {
    multiple?: boolean;
    defaultDir?: string;
  }) => Promise<DesktopOpenedFile[] | null>;
  readFileFromPath?: (path: string) => Promise<DesktopOpenedFile | null>;
  readPdfFile?: (path: string) => Promise<Uint8Array | ArrayBuffer | DesktopOpenedFile | null>;
  saveFileInPlace?: (path: string, bytes: Uint8Array) => Promise<void>;
  incrementalSavePdf?: (payload: {
    filePath: string;
    expectedPageCount: number;
    dirtyPageNumbers: number[];
    donorPageMap: Array<{ targetPageNumber: number; donorPageIndex: number }>;
    donorPdfBytes: Uint8Array;
    hezProjectJson: string;
    clearAcroForm: boolean;
  }) => Promise<{
    ok: boolean;
    bytesAppended?: number;
    elapsedMs?: number;
    fallbackReason?: string;
  }>;
  rotatePdfPagesNative?: (
    bytes: Uint8Array,
    pageNumbers: number[],
    deltaDegrees: number
  ) => Promise<Uint8Array>;
  deletePdfPagesNative?: (bytes: Uint8Array, pageNumbers: number[]) => Promise<Uint8Array>;
  reorderPdfPagesNative?: (bytes: Uint8Array, newOrderOldPages: number[]) => Promise<Uint8Array>;
  structuralRotateDoc?: (params: {
    docKey: string;
    nextRevision: number;
    undoSnapshotKey?: string | null;
    pageNumbers: number[];
    deltaDegrees: number;
  }) => Promise<number>;
  structuralDeleteDoc?: (params: {
    docKey: string;
    nextRevision: number;
    undoSnapshotKey?: string | null;
    pageNumbers: number[];
  }) => Promise<number>;
  structuralReorderDoc?: (params: {
    docKey: string;
    nextRevision: number;
    undoSnapshotKey?: string | null;
    newOrder: number[];
  }) => Promise<number>;
  structuralRestoreSnapshot?: (params: {
    docKey: string;
    nextRevision: number;
    restoreSnapshotKey: string;
    saveCurrentAsKey?: string | null;
  }) => Promise<boolean>;
  structuralGetDocBytes?: (docKey: string) => Promise<Uint8Array>;
  structuralDeleteSnapshots?: (snapshotKeys: string[]) => Promise<void>;
  structuralExtractDoc?: (params: {
    docKey: string;
    pageNumbers: number[];
  }) => Promise<Uint8Array>;
  structuralBatchExportToDir?: (params: {
    docKey: string;
    outputDir: string;
    entries: Array<{ fileName: string; pages: number[] }>;
  }) => Promise<{ exportedCount: number; totalBytesWritten: number }>;
  structuralInsertBlankDoc?: (params: {
    docKey: string;
    nextRevision: number;
    undoSnapshotKey?: string | null;
    insertAtPage: number;
    widthPt: number;
    heightPt: number;
  }) => Promise<{ byteLen: number; totalPages: number; insertedPageCount: number }>;
  structuralInsertDoc?: (params: {
    docKey: string;
    nextRevision: number;
    undoSnapshotKey?: string | null;
    insertAtPage: number;
    pdfBuffers: Uint8Array[];
  }) => Promise<{ byteLen: number; totalPages: number; insertedPageCount: number }>;
  compressPdfDocNative?: (params: {
    docKey: string;
    level: 'lossless' | 'basic' | 'strong';
    grayscale: boolean;
    removeAttachments: boolean;
    originalSize?: number;
  }) => Promise<CompressPdfNativeResult>;
  compressPdfBytesNative?: (
    bytes: Uint8Array,
    params: {
      level: 'lossless' | 'basic' | 'strong';
      grayscale: boolean;
      removeAttachments: boolean;
      originalSize?: number;
    }
  ) => Promise<CompressPdfNativeResult>;
  saveFileAsDialog?: (options: {
    defaultName: string;
    defaultDir?: string;
    bytes: Uint8Array;
  }) => Promise<{ path: string; name: string } | null>;
  pickSavePathDialog?: (opts: {
    defaultName: string;
    defaultDir?: string;
  }) => Promise<{ filePath: string; fileName: string } | null>;
  pickFolderDialog?: (options?: { defaultDir?: string; title?: string }) => Promise<string | null>;
  writeFilesToFolder?: (
    folderPath: string,
    files: Array<{ name: string; bytes: Uint8Array }>
  ) => Promise<void>;
  revealInExplorer?: (path: string) => Promise<void>;
  onOpenFileRequest?: (
    cb: (
      files: DesktopOpenedFile[],
      options?: {
        targetCurrentWindow?: boolean;
        sourceKind?: 'os' | 'drag-drop';
        dropPosition?: { x: number; y: number };
      }
    ) => void
  ) => () => void;
  onNativeFileDrag?: (
    cb: (evt: {
      type: 'enter' | 'over' | 'leave';
      x?: number;
      y?: number;
      hasPdf?: boolean;
    }) => void
  ) => () => void;
  setHasUnsavedChanges?: (hasUnsaved: boolean) => void;
  forceCloseWindow?: () => Promise<void>;
  hideWindow?: () => Promise<boolean>;
  setExitUpdatePhase?: (phase: DesktopExitUpdatePhase, version?: string) => Promise<void>;
  consumeExitUpdateWake?: () => Promise<DesktopExitUpdateWakeResult>;
  prepareExitUpdateInstall?: () => Promise<DesktopPrepareExitUpdateInstallResult>;
  onCloseRequested?: (cb: (info?: { isLastWindow?: boolean }) => void) => () => void;
  listPrinters?: () => Promise<DesktopPrinterInfo[]>;
  openPrinterProperties?: (printerName: string) => Promise<void>;
  printPdfNative?: (payload: DesktopNativePrintPayload) => Promise<DesktopNativePrintResult>;
  cancelPrintPdfNative?: () => Promise<void>;
  inspectPrintScanPages?: (params: {
    docKey: string;
    revision: number;
  }) => Promise<PrintScanPageClass[] | null>;
  openNewBlankWindow?: (options?: { dropAtCursor?: boolean }) => Promise<void>;
  openFilesInNewWindow?: (
    files: Array<{
      name: string;
      bytes: Uint8Array;
      path?: string | null;
      isDirty?: boolean;
      useBytes?: boolean;
      tabStateJson?: string | null;
    }>,
    options?: { dropAtCursor?: boolean }
  ) => Promise<boolean>;
  setWindowCloseDisabled?: (disabled: boolean) => void;
  writeTempEmailFile?: (fileName: string, bytes: Uint8Array) => Promise<string>;
  clearTempEmailDir?: () => Promise<void>;
  copyFilesToClipboard?: (paths: string[]) => Promise<void>;
  startFileDrag?: (paths: string[]) => Promise<void>;
  pickAnyFilesDialog?: (options?: {
    defaultDir?: string;
  }) => Promise<Array<{ path: string; name: string; sizeBytes: number }> | null>;
  reportOpenFiles?: (paths: string[]) => Promise<void>;
  onOpenFilesElsewhereChanged?: (cb: (otherWindowPaths: string[]) => void) => () => void;
  renameFile?: (oldPath: string, newPath: string) => Promise<void>;
  onDesktopRawDrop?: (
    cb: (items: Array<{ path: string; isDir: boolean; name: string }>) => boolean | void
  ) => () => void;
  getHardwareInfo?: () => Promise<DesktopHardwareInfo | null>;
  getWindowCount?: () => Promise<number>;
  moveWindowToCursor?: () => Promise<void>;
  showTabDragContextMenu?: (items: string[]) => Promise<number | null>;
  getHoveredTabDropTarget?: () => Promise<DesktopHoveredTabDropTarget | null>;
  dropTabIntoWindow?: (
    targetLabel: string,
    file: DesktopDropTabFilePayload,
    dropPosition?: DesktopTabDropPosition | null
  ) => Promise<boolean>;
  stageTransferFile?: (fileName: string, bytes: Uint8Array) => Promise<string | null>;
  getWindowSnapshotInfo?: () => Promise<{ label: string; bounds: SavedWindowBounds } | null>;
  recordClosedWindow?: (
    bounds: SavedWindowBounds,
    files: DesktopDropTabFilePayload[]
  ) => Promise<void>;
  getClosedWindowCount?: () => Promise<number>;
  restoreLastClosedWindow?: () => Promise<boolean>;
  restoreWindowAtBounds?: (
    bounds: SavedWindowBounds,
    files: DesktopDropTabFilePayload[]
  ) => Promise<boolean>;
  restoreTabToWindow?: (
    targetLabel: string,
    file: DesktopDropTabFilePayload,
    insertAtIndex?: number | null
  ) => Promise<boolean>;
  deleteTransferFile?: (path: string) => Promise<void>;
  getRenderEngineStatus?: () => Promise<DesktopRenderEngineStatus | null>;
  registerPdfDocPath?: (docKey: string, revision: number, path: string) => Promise<void>;
  registerPdfDocBytes?: (docKey: string, revision: number, bytes: Uint8Array) => Promise<void>;
  unregisterPdfDoc?: (docKey: string) => Promise<void>;
  openPdfDiskFast?: (docKey: string, revision: number, path: string) => Promise<DesktopFastOpenPdfInfo>;
  extractHezProjectFast?: (
    docKey: string,
    cleanRevision: number,
    path: string
  ) => Promise<DesktopHezExtractFastResult>;
  renderPageRgba?: (params: {
    docKey: string;
    revision: number;
    pageIndex: number;
    widthPx: number;
    heightPx: number;
    clipX?: number;
    clipY?: number;
    clipW?: number;
    clipH?: number;
    tier: 'fg' | 'l2' | 'prefetch' | 'prefetch-low';
    printing?: boolean;
  }) => Promise<ArrayBuffer>;
  prefetchPageRegion?: (params: {
    docKey: string;
    revision: number;
    pageIndex: number;
    widthPx: number;
    heightPx: number;
    clipX?: number;
    clipY?: number;
    clipW?: number;
    clipH?: number;
    priority?: number;
  }) => Promise<void>;
  cancelRenderPrefetch?: (docKey: string) => Promise<void>;
  renderPagePreviewJpeg?: (params: {
    docKey: string;
    revision: number;
    pageIndex: number;
    widthPx: number;
    heightPx: number;
  }) => Promise<ArrayBuffer>;
  renderPageWebp?: (params: {
    docKey: string;
    revision: number;
    pageIndex: number;
    widthPx: number;
    heightPx: number;
  }) => Promise<ArrayBuffer>;
  setRenderCacheBudgetMb?: (budgetMb: number) => Promise<void>;
  extractPageText?: (params: {
    docKey: string;
    revision: number;
    pageIndex: number;
  }) => Promise<DesktopPageTextResult>;
  extractPageVectorLines?: (params: {
    docKey: string;
    revision: number;
    pageIndex: number;
    priority?: 'high' | 'low';
  }) => Promise<DesktopPageVectorLinesResult>;
  extractPageLinks?: (args: {
    docKey: string;
    revision: number;
    pageIndex: number;
  }) => Promise<DesktopPageLinksResult | null>;
  extractTitleBlockTextBatch?: (params: {
    docKey: string;
    revision: number;
    pageIndices: number[];
  }) => Promise<DesktopPageTextResult[]>;
  getDocOutlineAndLabels?: (params: {
    docKey: string;
    revision: number;
  }) => Promise<DesktopDocOutlineAndLabels>;
  searchDocument?: (params: {
    docKey: string;
    revision: number;
    query: string;
    caseSensitive?: boolean;
  }) => Promise<DesktopSearchDocumentResult>;
  prewarmSearchIndex?: (params: { docKey: string; revision: number }) => Promise<void>;
  onSearchIndexProgress?: (
    cb: (payload: DesktopSearchIndexProgress) => void
  ) => Promise<() => void>;
  // TODO(cross-platform-audit): native OCR currently backed by Windows WinRT; Linux/macOS fall back to ONNX
  // TODO(linux): falls back to PaddleOCR ONNX when desktop.ocrRgbaNative reports available: false
  ocrRgbaNative?: (opts: {
    rgba: Uint8Array;
    width: number;
    height: number;
    languageTag?: string;
    padPx?: number;
    upscaleFactor?: number;
  }) => Promise<DesktopNativeOcrResult>;
  // TODO(linux): fallback when clipboard sequence tracking is unavailable
  getClipboardSequenceNumber?: () => Promise<number | null>;
  showTabDetachGhost?: (fileName: string) => Promise<void>;
  showTabDetachGhostBitmap?: (width: number, height: number, rgba: Uint8Array) => Promise<void>;
  hideTabDetachGhost?: () => Promise<void>;
  openExternalUrl?: (url: string) => Promise<void>;
  // Edit Flat PDF (PDFium FPDFPageObj_* Rust commands)
  flatEditInspectPage?: (docKey: string, pageIndex: number) => Promise<FlatPageInspectionResult>;
  flatEditTransformObjects?: (
    docKey: string,
    pageIndex: number,
    ops: FlatObjectTransformOp[],
    coalesceKey?: string | null
  ) => Promise<FlatEditMutationResult>;
  flatEditDeleteObjects?: (
    docKey: string,
    pageIndex: number,
    objectPaths: number[][]
  ) => Promise<FlatEditMutationResult>;
  flatEditListSystemFonts?: () => Promise<SystemFontEntry[]>;
  flatEditLoadFontFile?: (sourcePath: string) => Promise<SystemFontEntry>;
  flatEditCheckGlyphs?: (
    docKey: string,
    pageIndex: number,
    objectPath: number[],
    newText: string
  ) => Promise<FlatGlyphCheckResult>;
  flatEditUpdateTextLine?: (
    docKey: string,
    pageIndex: number,
    req: FlatUpdateTextLineRequest
  ) => Promise<FlatEditMutationResult>;
  flatEditJoinParagraph?: (
    docKey: string,
    pageIndex: number,
    req: FlatJoinParagraphRequest
  ) => Promise<FlatEditMutationResult>;
  flatEditGetSubsetFontBytes?: (fontId: string, text: string) => Promise<Uint8Array>;
  flatEditExtractEmbeddedFont?: (
    docKey: string,
    pageIndex: number,
    objectPath: number[]
  ) => Promise<Uint8Array | null>;
  pickFontFileDialog?: () => Promise<string | null>;
  flatEditUpdatePathStyle?: (
    docKey: string,
    pageIndex: number,
    req: FlatUpdatePathStyleRequest
  ) => Promise<FlatEditMutationResult>;
  flatEditReplaceImage?: (
    docKey: string,
    pageIndex: number,
    objectPath: number[],
    imageFilePath: string
  ) => Promise<FlatEditMutationResult>;
  flatEditReorderObjects?: (
    docKey: string,
    pageIndex: number,
    objectPaths: number[][],
    action: FlatReorderAction
  ) => Promise<FlatEditMutationResult>;
  pickImageFileDialog?: () => Promise<string | null>;
  saveDocSourceToPath?: (docKey: string, targetPath: string) => Promise<number>;
  resolveAnnotationFontSubset?: (
    req: AnnotationFontSubsetRequest
  ) => Promise<AnnotationFontSubsetResult>;
  flattenNativeAnnotsForPrint?: (pdfBytes: Uint8Array) => Promise<Uint8Array>;
}

export interface FlatBoundsNorm {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FlatTextLineObject {
  id: string;
  objectPaths: number[][];
  text: string;
  rawFontName: string;
  fontName: string;
  fontKey?: string;
  isEmbedded: boolean;
  fontSizePt: number;
  fillColorHex: string | null;
  boundsNorm: FlatBoundsNorm;
  rotationDeg: number;
  inFormXObject: boolean;
  isSharedForm: boolean;
  isBold: boolean;
  isItalic: boolean;
  detectedAlign: 'left' | 'center' | 'right';
  baselineYNorm?: number;
  letterSpacingPt?: number | null;
}

export interface FlatImageObject {
  id: string;
  objectPath: number[];
  boundsNorm: FlatBoundsNorm;
  matrix: [number, number, number, number, number, number];
  pixelWidth: number;
  pixelHeight: number;
  inFormXObject: boolean;
  isSharedForm: boolean;
}

export interface FlatPathObject {
  id: string;
  objectPath: number[];
  boundsNorm: FlatBoundsNorm;
  fillColorHex: string | null;
  strokeColorHex: string | null;
  strokeWidthPt: number;
  fillOpacity?: number;
  strokeOpacity?: number;
  lineStyle?: 'solid' | 'dashed' | 'dotted';
  isWhiteOrHidden?: boolean;
  inFormXObject: boolean;
  isSharedForm: boolean;
}

export interface FlatPageClassification {
  hasNativeText: boolean;
  isLikelyScan: boolean;
  fullPageImageObjectPath: number[] | null;
}

export interface FlatPageInspectionResult {
  pageIndex: number;
  widthPt: number;
  heightPt: number;
  textLines: FlatTextLineObject[];
  images: FlatImageObject[];
  paths: FlatPathObject[];
  pathsTruncated: boolean;
  totalPathCount: number;
  pageClassification: FlatPageClassification;
}

export interface FlatObjectTransformOp {
  objectPaths: number[][];
  dxNorm?: number;
  dyNorm?: number;
  scaleX?: number;
  scaleY?: number;
  pivotXNorm?: number | null;
  pivotYNorm?: number | null;
  displayMatrix?: [number, number, number, number, number, number] | null;
}

export interface FlatEditMutationResult {
  nextRevision: number;
  undoSnapshotKey: string;
  createdBoundsNorm?: FlatBoundsNorm | null;
  createdLineCount?: number | null;
}

export interface SystemFontEntry {
  id: string;
  family: string;
  postScriptName: string;
  weight: number;
  italic: boolean;
  isMonospace: boolean;
  isSerif: boolean;
  source: 'system' | 'custom';
  faceIndex: number;
  stretch?: string;
  displayName?: string;
}

export interface FlatFontMetrics {
  ascent: number;
  descent: number;
  capHeight: number | null;
  avgCharWidth: number | null;
  weight: number;
  italicAngle: number;
  isMonospace: boolean;
  isSerif: boolean;
}

export interface FlatGlyphCheckResult {
  rawFontName: string;
  fontName: string;
  familyName: string;
  isEmbedded: boolean;
  canEditInPlace: boolean;
  missingChars: string[];
  exactLocalMatch: SystemFontEntry | null;
  canSilentAutoMatch: boolean;
  closestMatches: SystemFontEntry[];
  fontMetrics: FlatFontMetrics;
}

export interface FlatUpdateTextLineRequest {
  objectPaths: number[][];
  newText: string;
  align?: 'left' | 'center' | 'right';
  fontId?: string | null;
  replacementScope?: 'whole-block' | 'missing-chars' | 'selection';
  selectionStart?: number | null;
  selectionEnd?: number | null;
  fontSizePt?: number | null;
  fillColorHex?: string | null;
  bold?: boolean | null;
  italic?: boolean | null;
  letterSpacingPt?: number | null;
  coalesceKey?: string | null;
}

export interface FlatJoinParagraphRequest {
  lineObjectPaths: number[][][];
  newText: string;
  maxWidthPt?: number | null;
  lineHeightPt?: number | null;
  align?: 'left' | 'center' | 'right';
  fontId?: string | null;
  fontSizePt?: number | null;
  fillColorHex?: string | null;
  bold?: boolean | null;
  italic?: boolean | null;
  letterSpacingPt?: number | null;
  noWrap?: boolean;
}

export interface FlatUpdatePathStyleRequest {
  objectPaths: number[][];
  strokeColorHex?: string | null;
  fillColorHex?: string | null;
  strokeWidthPt?: number | null;
  lineStyle?: 'solid' | 'dashed' | 'dotted' | null;
  opacity?: number | null;
}

export type FlatReorderAction = 'front' | 'back' | 'forward' | 'backward';

export interface AnnotationFontSubsetRequest {
  family: string;
  fontId?: string | null;
  bold: boolean;
  italic: boolean;
  text: string;
  allowPartial?: boolean;
}

export interface AnnotationFontSubsetResult {
  fontBytes: number[];
  resolvedFontId: string;
  resolvedFamily: string;
  postScriptName: string;
  missingChars: string[];
  isSubset: boolean;
}

export type DesktopBridge = HezPdfDesktopBridge;

interface TauriInternalsInvokeLike {
  invoke?: <T = unknown>(
    cmd: string,
    args?: Record<string, unknown> | Uint8Array | ArrayBuffer,
    options?: { headers?: Record<string, string> }
  ) => Promise<T>;
}

declare global {
  interface Window {
    __HEZPDF_DESKTOP__?: HezPdfDesktopBridge;
  }
}

function getTauriInvoke(): TauriInternalsInvokeLike['invoke'] | null {
  if (typeof window === 'undefined') return null;
  const invoke =
    (window as unknown as { __TAURI_INTERNALS__?: TauriInternalsInvokeLike }).__TAURI_INTERNALS__
      ?.invoke ??
    (window as unknown as { __TAURI__?: { core?: TauriInternalsInvokeLike } }).__TAURI__?.core
      ?.invoke;
  return typeof invoke === 'function' ? invoke : null;
}

export async function getClipboardSequenceNumber(): Promise<number | null> {
  if (typeof window === 'undefined') return null;
  const bridge = window.__HEZPDF_DESKTOP__;
  // TODO(linux): fallback when clipboard sequence tracking is unavailable
  if (bridge?.platform && bridge.platform !== 'windows') {
    return null;
  }
  const invoke = getTauriInvoke();
  if (!invoke) {
    return null;
  }
  try {
    const seq = await invoke<number | null>('get_clipboard_sequence_number');
    return typeof seq === 'number' && Number.isFinite(seq) ? seq : null;
  } catch {
    return null;
  }
}

export async function showTabDetachGhost(fileName: string): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke) return;
  try {
    await invoke<void>('show_tab_detach_ghost', { fileName });
  } catch {
    // ignore if native ghost window command is unavailable
  }
}

export async function showTabDetachGhostBitmap(
  width: number,
  height: number,
  rgba: Uint8Array
): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    throw new Error('Tauri invoke unavailable for show_tab_detach_ghost_bitmap');
  }
  await invoke<void>('show_tab_detach_ghost_bitmap', rgba, {
    headers: {
      'x-ghost-width': String(width),
      'x-ghost-height': String(height),
    },
  });
}

export async function hideTabDetachGhost(): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke) return;
  try {
    await invoke<void>('hide_tab_detach_ghost');
  } catch {
    // ignore if native ghost window command is unavailable
  }
}

export async function getWindowCount(): Promise<number> {
  const invoke = getTauriInvoke();
  if (!invoke) return 1;
  try {
    const count = await invoke<number>('desktop_get_window_count');
    return typeof count === 'number' && Number.isFinite(count) && count >= 1 ? count : 1;
  } catch {
    return 1;
  }
}

export async function moveWindowToCursor(): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke) return;
  await invoke<void>('desktop_move_window_to_cursor');
}

export async function showTabDragContextMenu(items: string[]): Promise<number | null> {
  const invoke = getTauriInvoke();
  if (!invoke) return null;
  try {
    const idx = await invoke<number | null>('show_tab_drag_context_menu', { items });
    return typeof idx === 'number' && Number.isFinite(idx) ? idx : null;
  } catch {
    return null;
  }
}

export async function getHoveredTabDropTarget(): Promise<DesktopHoveredTabDropTarget | null> {
  const invoke = getTauriInvoke();
  if (!invoke) return null;
  try {
    const target = await invoke<DesktopHoveredTabDropTarget | null>(
      'desktop_get_hovered_tab_target'
    );
    if (!target || typeof target.targetLabel !== 'string' || !target.targetLabel) {
      return null;
    }
    return target;
  } catch {
    return null;
  }
}

export async function stageTransferBytesForWindowHandoff(
  fileName: string,
  bytes?: Uint8Array | null,
  existingTransferPath?: string | null
): Promise<string | null> {
  if (existingTransferPath && existingTransferPath.trim()) {
    return existingTransferPath.trim();
  }
  if (!bytes || bytes.byteLength === 0) {
    return null;
  }
  const bridge = typeof window !== 'undefined' ? window.__HEZPDF_DESKTOP__ : undefined;
  if (typeof bridge?.stageTransferFile === 'function') {
    try {
      const staged = await bridge.stageTransferFile(fileName, bytes);
      if (staged && staged.trim()) return staged.trim();
    } catch {
      // fall through
    }
  }
  const invoke = getTauriInvoke();
  if (invoke) {
    try {
      const staged = await invoke<string | null>('desktop_stage_transfer_file', bytes, {
        headers: {
          'x-file-name': encodeURIComponent(fileName || 'Document.pdf'),
        },
      });
      if (typeof staged === 'string' && staged.trim()) return staged.trim();
    } catch {
      // fall through to temp file staging if available
    }
  }
  if (typeof bridge?.writeTempEmailFile === 'function') {
    try {
      const tempPath = await bridge.writeTempEmailFile(fileName || 'Document.pdf', bytes);
      if (typeof tempPath === 'string' && tempPath.trim()) return tempPath.trim();
    } catch {
      // ignore
    }
  }
  return null;
}

export async function dropTabIntoWindow(
  targetLabel: string,
  file: DesktopDropTabFilePayload,
  dropPosition?: DesktopTabDropPosition | null
): Promise<boolean> {
  const invoke = getTauriInvoke();
  if (!invoke) return false;
  const shouldStageBytes =
    !file.transferPath &&
    Boolean(file.bytes && file.bytes.byteLength > 0) &&
    file.useBytes !== false;
  const transferPath = shouldStageBytes
    ? await stageTransferBytesForWindowHandoff(file.name, file.bytes, file.transferPath)
    : file.transferPath ?? null;
  if (shouldStageBytes && !transferPath) {
    return false;
  }
  try {
    const result = await invoke<boolean>('desktop_drop_tab_into_window', {
      targetLabel,
      file: {
        name: file.name,
        path: file.path ?? null,
        transferPath,
        retainTransferFile: Boolean(file.retainTransferFile),
        insertAtTabIndex:
          typeof file.insertAtTabIndex === 'number' && Number.isFinite(file.insertAtTabIndex)
            ? file.insertAtTabIndex
            : null,
        tabStateJson: file.tabStateJson ?? null,
      },
      dropPosition: dropPosition ?? null,
    });
    return result !== false;
  } catch {
    return false;
  }
}

export async function getWindowSnapshotInfo(): Promise<{
  label: string;
  bounds: SavedWindowBounds;
} | null> {
  const invoke = getTauriInvoke();
  if (!invoke) return null;
  try {
    const info = await invoke<{ label: string; bounds: SavedWindowBounds } | null>(
      'desktop_get_window_snapshot_info'
    );
    if (!info || typeof info.label !== 'string' || !info.bounds) {
      return null;
    }
    return info;
  } catch {
    return null;
  }
}

async function prepareWireTabFiles(
  files: DesktopDropTabFilePayload[],
  forceRetainTransferFile: boolean
): Promise<
  Array<{
    name: string;
    path: string | null;
    transferPath: string | null;
    retainTransferFile: boolean;
    insertAtTabIndex: number | null;
    tabStateJson: string | null;
  }>
> {
  const prepared: Array<{
    name: string;
    path: string | null;
    transferPath: string | null;
    retainTransferFile: boolean;
    insertAtTabIndex: number | null;
    tabStateJson: string | null;
  }> = [];
  for (const file of files) {
    const hasPath = Boolean(file.path && file.path.trim());
    const needsStaging =
      !file.transferPath &&
      Boolean(file.bytes && file.bytes.byteLength > 0) &&
      (file.useBytes === true || file.isDirty === true || !hasPath);
    const transferPath = needsStaging
      ? await stageTransferBytesForWindowHandoff(file.name, file.bytes, file.transferPath)
      : file.transferPath ?? null;
    prepared.push({
      name: file.name,
      path: file.path ?? null,
      transferPath,
      retainTransferFile: forceRetainTransferFile ? true : Boolean(file.retainTransferFile),
      insertAtTabIndex:
        typeof file.insertAtTabIndex === 'number' && Number.isFinite(file.insertAtTabIndex)
          ? file.insertAtTabIndex
          : null,
      tabStateJson: file.tabStateJson ?? null,
    });
  }
  return prepared;
}

export async function recordClosedWindow(
  bounds: SavedWindowBounds,
  files: DesktopDropTabFilePayload[]
): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke || !files || files.length === 0) return;
  try {
    const wireFiles = await prepareWireTabFiles(files, true);
    await invoke<void>('desktop_record_closed_window', {
      bounds,
      files: wireFiles,
    });
  } catch {
    // ignore if closed-window recording command is unavailable
  }
}

export async function getClosedWindowCount(): Promise<number> {
  const invoke = getTauriInvoke();
  if (!invoke) return 0;
  try {
    const count = await invoke<number>('desktop_get_closed_window_count');
    return typeof count === 'number' && Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  } catch {
    return 0;
  }
}

export async function restoreLastClosedWindow(): Promise<boolean> {
  const invoke = getTauriInvoke();
  if (!invoke) return false;
  try {
    const ok = await invoke<boolean>('desktop_restore_last_closed_window');
    return ok !== false;
  } catch {
    return false;
  }
}

export async function restoreWindowAtBounds(
  bounds: SavedWindowBounds,
  files: DesktopDropTabFilePayload[]
): Promise<boolean> {
  const invoke = getTauriInvoke();
  if (!invoke || !files || files.length === 0) return false;
  try {
    const wireFiles = await prepareWireTabFiles(files, false);
    const ok = await invoke<boolean>('desktop_restore_window_at_bounds', {
      bounds,
      files: wireFiles,
    });
    return ok !== false;
  } catch {
    return false;
  }
}

export async function restoreTabToWindow(
  targetLabel: string,
  file: DesktopDropTabFilePayload,
  insertAtIndex?: number | null
): Promise<boolean> {
  const invoke = getTauriInvoke();
  if (!invoke || !targetLabel) return false;
  try {
    const [wireFile] = await prepareWireTabFiles([file], false);
    const resolvedIndex =
      typeof insertAtIndex === 'number' && Number.isFinite(insertAtIndex)
        ? Math.floor(insertAtIndex)
        : wireFile.insertAtTabIndex;
    const ok = await invoke<boolean>('desktop_restore_tab_to_window', {
      targetLabel,
      file: {
        ...wireFile,
        insertAtTabIndex: resolvedIndex,
      },
      insertAtIndex: resolvedIndex,
    });
    return ok !== false;
  } catch {
    return false;
  }
}

export async function deleteTransferFile(path: string): Promise<void> {
  const trimmed = typeof path === 'string' ? path.trim() : '';
  if (!trimmed) return;
  const invoke = getTauriInvoke();
  if (!invoke) return;
  try {
    await invoke<void>('desktop_delete_transfer_file', { path: trimmed });
  } catch {
    // ignore cleanup failures
  }
}

export async function startCurrentWindowDragging(): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  const tauriGlobal = (
    window as unknown as {
      __TAURI__?: {
        window?: { getCurrentWindow?: () => { startDragging?: () => Promise<void> } };
        webviewWindow?: {
          getCurrentWebviewWindow?: () => { startDragging?: () => Promise<void> };
        };
      };
    }
  ).__TAURI__;
  const winHandle =
    tauriGlobal?.window?.getCurrentWindow?.() ??
    tauriGlobal?.webviewWindow?.getCurrentWebviewWindow?.();
  if (winHandle && typeof winHandle.startDragging === 'function') {
    try {
      await winHandle.startDragging();
      return true;
    } catch {
      // fall through to Tauri v2 plugin invoke
    }
  }
  const invoke = getTauriInvoke();
  if (!invoke) return false;
  try {
    await invoke<void>('plugin:window|start_dragging');
    return true;
  } catch {
    return false;
  }
}

export async function inspectPrintScanPages(params: {
  docKey: string;
  revision: number;
}): Promise<PrintScanPageClass[] | null> {
  if (!params || typeof params.docKey !== 'string' || !params.docKey.trim()) {
    return null;
  }
  const invoke = getTauriInvoke();
  if (!invoke) return null;
  try {
    const result = await invoke<PrintScanPageClass[] | null>(
      'desktop_inspect_print_scan_pages',
      {
        docKey: params.docKey,
        revision: params.revision,
      }
    );
    return Array.isArray(result) ? result : null;
  } catch {
    return null;
  }
}

export async function hideWindow(): Promise<boolean> {
  const invoke = getTauriInvoke();
  if (!invoke) return false;
  try {
    const result = await invoke<boolean | void>('desktop_hide_window');
    return result !== false;
  } catch {
    return false;
  }
}

export async function setExitUpdatePhase(
  phase: DesktopExitUpdatePhase,
  version?: string
): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke) return;
  try {
    await invoke<void>('desktop_set_exit_update_phase', {
      phase,
      version: version ?? null,
    });
  } catch {
    // ignore on web or older desktop builds without exit-update IPC
  }
}

export async function consumeExitUpdateWake(): Promise<DesktopExitUpdateWakeResult> {
  const invoke = getTauriInvoke();
  if (!invoke) return { reopenRequested: false, paths: [] };
  try {
    const raw = await invoke<{
      reopenRequested?: boolean;
      reopen_requested?: boolean;
      paths?: unknown;
    } | null>('desktop_consume_exit_update_wake');
    const reopenRequested = Boolean(raw?.reopenRequested ?? raw?.reopen_requested);
    const paths = Array.isArray(raw?.paths)
      ? raw.paths.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
      : [];
    return { reopenRequested, paths };
  } catch {
    return { reopenRequested: false, paths: [] };
  }
}

export async function prepareExitUpdateInstall(): Promise<DesktopPrepareExitUpdateInstallResult> {
  const invoke = getTauriInvoke();
  if (!invoke) return { shouldRestart: false };
  try {
    const raw = await invoke<{
      shouldRestart?: boolean;
      should_restart?: boolean;
    } | null>('desktop_prepare_exit_update_install');
    return {
      shouldRestart: Boolean(raw?.shouldRestart ?? raw?.should_restart),
    };
  } catch {
    return { shouldRestart: false };
  }
}

export async function flatEditInspectPage(
  docKey: string,
  pageIndex: number
): Promise<FlatPageInspectionResult> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    throw new Error('Tauri invoke unavailable for desktop_flat_edit_inspect_page');
  }
  return invoke<FlatPageInspectionResult>('desktop_flat_edit_inspect_page', {
    docKey,
    pageIndex,
  });
}

export async function flatEditTransformObjects(
  docKey: string,
  pageIndex: number,
  ops: FlatObjectTransformOp[],
  coalesceKey?: string | null
): Promise<FlatEditMutationResult> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    throw new Error('Tauri invoke unavailable for desktop_flat_edit_transform_objects');
  }
  return invoke<FlatEditMutationResult>('desktop_flat_edit_transform_objects', {
    docKey,
    pageIndex,
    ops,
    coalesceKey: coalesceKey ?? null,
  });
}

export async function flatEditDeleteObjects(
  docKey: string,
  pageIndex: number,
  objectPaths: number[][]
): Promise<FlatEditMutationResult> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    throw new Error('Tauri invoke unavailable for desktop_flat_edit_delete_objects');
  }
  return invoke<FlatEditMutationResult>('desktop_flat_edit_delete_objects', {
    docKey,
    pageIndex,
    objectPaths,
  });
}

export async function flatEditListSystemFonts(): Promise<SystemFontEntry[]> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    throw new Error('Tauri invoke unavailable for desktop_list_system_fonts');
  }
  return invoke<SystemFontEntry[]>('desktop_list_system_fonts');
}

export async function flatEditLoadFontFile(sourcePath: string): Promise<SystemFontEntry> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    throw new Error('Tauri invoke unavailable for desktop_flat_edit_load_font_file');
  }
  return invoke<SystemFontEntry>('desktop_flat_edit_load_font_file', { sourcePath });
}

export async function flatEditCheckGlyphs(
  docKey: string,
  pageIndex: number,
  objectPath: number[],
  newText: string
): Promise<FlatGlyphCheckResult> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    throw new Error('Tauri invoke unavailable for desktop_flat_edit_check_glyphs');
  }
  return invoke<FlatGlyphCheckResult>('desktop_flat_edit_check_glyphs', {
    docKey,
    pageIndex,
    objectPath,
    newText,
  });
}

export async function flatEditUpdateTextLine(
  docKey: string,
  pageIndex: number,
  req: FlatUpdateTextLineRequest
): Promise<FlatEditMutationResult> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    throw new Error('Tauri invoke unavailable for desktop_flat_edit_update_text_line');
  }
  return invoke<FlatEditMutationResult>('desktop_flat_edit_update_text_line', {
    docKey,
    pageIndex,
    req,
  });
}

export async function flatEditJoinParagraph(
  docKey: string,
  pageIndex: number,
  req: FlatJoinParagraphRequest
): Promise<FlatEditMutationResult> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    throw new Error('Tauri invoke unavailable for desktop_flat_edit_join_paragraph');
  }
  return invoke<FlatEditMutationResult>('desktop_flat_edit_join_paragraph', {
    docKey,
    pageIndex,
    req,
  });
}

export async function flatEditGetSubsetFontBytes(
  fontId: string,
  text: string
): Promise<Uint8Array> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    throw new Error('Tauri invoke unavailable for desktop_flat_edit_get_subset_font_bytes');
  }
  const raw = await invoke<ArrayBuffer | Uint8Array | number[]>(
    'desktop_flat_edit_get_subset_font_bytes',
    { fontId, text }
  );
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (Array.isArray(raw)) return new Uint8Array(raw);
  return new Uint8Array();
}

export async function flatEditExtractEmbeddedFont(
  docKey: string,
  pageIndex: number,
  objectPath: number[]
): Promise<Uint8Array | null> {
  const invoke = getTauriInvoke();
  if (!invoke) return null;
  try {
    const raw = await invoke<ArrayBuffer | Uint8Array | number[] | null>(
      'desktop_flat_edit_extract_embedded_font',
      { docKey, pageIndex, objectPath }
    );
    if (!raw) return null;
    if (raw instanceof Uint8Array) return raw.byteLength > 0 ? raw : null;
    if (raw instanceof ArrayBuffer) {
      return raw.byteLength > 0 ? new Uint8Array(raw) : null;
    }
    if (Array.isArray(raw)) {
      return raw.length > 0 ? new Uint8Array(raw) : null;
    }
    return null;
  } catch {
    return null;
  }
}

export async function pickFontFileDialog(): Promise<string | null> {
  const invoke = getTauriInvoke();
  if (!invoke) return null;
  try {
    const selected = await invoke<string | string[] | null>('plugin:dialog|open', {
      options: {
        title: 'Load Font File',
        multiple: false,
        directory: false,
        filters: [{ name: 'Font Files', extensions: ['ttf', 'otf', 'ttc'] }],
      },
    });
    if (typeof selected === 'string' && selected.trim().length > 0) {
      return selected;
    }
    if (Array.isArray(selected) && typeof selected[0] === 'string' && selected[0].trim().length > 0) {
      return selected[0];
    }
    return null;
  } catch (err) {
    console.warn('[HezPDF] pickFontFileDialog failed:', err);
    return null;
  }
}

export async function flatEditUpdatePathStyle(
  docKey: string,
  pageIndex: number,
  req: FlatUpdatePathStyleRequest
): Promise<FlatEditMutationResult> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    throw new Error('Tauri invoke unavailable for desktop_flat_edit_update_path_style');
  }
  return invoke<FlatEditMutationResult>('desktop_flat_edit_update_path_style', {
    docKey,
    pageIndex,
    req,
  });
}

export async function flatEditReplaceImage(
  docKey: string,
  pageIndex: number,
  objectPath: number[],
  imageFilePath: string
): Promise<FlatEditMutationResult> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    throw new Error('Tauri invoke unavailable for desktop_flat_edit_replace_image');
  }
  return invoke<FlatEditMutationResult>('desktop_flat_edit_replace_image', {
    docKey,
    pageIndex,
    objectPath,
    imageFilePath,
  });
}

export async function flatEditReorderObjects(
  docKey: string,
  pageIndex: number,
  objectPaths: number[][],
  action: FlatReorderAction
): Promise<FlatEditMutationResult> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    throw new Error('Tauri invoke unavailable for desktop_flat_edit_reorder_objects');
  }
  return invoke<FlatEditMutationResult>('desktop_flat_edit_reorder_objects', {
    docKey,
    pageIndex,
    objectPaths,
    action,
  });
}

export async function pickImageFileDialog(): Promise<string | null> {
  const invoke = getTauriInvoke();
  if (!invoke) return null;
  try {
    const selected = await invoke<string | string[] | null>('plugin:dialog|open', {
      options: {
        title: 'Select Replacement Image',
        multiple: false,
        directory: false,
        filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }],
      },
    });
    if (typeof selected === 'string' && selected.trim().length > 0) {
      return selected;
    }
    if (Array.isArray(selected) && typeof selected[0] === 'string' && selected[0].trim().length > 0) {
      return selected[0];
    }
    return null;
  } catch (err) {
    console.warn('[HezPDF] pickImageFileDialog failed:', err);
    return null;
  }
}

export async function saveDocSourceToPath(
  docKey: string,
  targetPath: string
): Promise<number> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    throw new Error('Tauri invoke unavailable for desktop_save_doc_source_to_path');
  }
  return invoke<number>('desktop_save_doc_source_to_path', { docKey, targetPath });
}

export async function resolveAnnotationFontSubset(
  req: AnnotationFontSubsetRequest
): Promise<AnnotationFontSubsetResult> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    throw new Error('Tauri invoke unavailable for desktop_resolve_annotation_font_subset');
  }
  return invoke<AnnotationFontSubsetResult>('desktop_resolve_annotation_font_subset', { req });
}

export async function flattenNativeAnnotsForPrint(
  pdfBytes: Uint8Array
): Promise<Uint8Array> {
  if (!pdfBytes || pdfBytes.byteLength === 0) {
    return pdfBytes;
  }
  const invoke = getTauriInvoke();
  if (!invoke) {
    return pdfBytes;
  }
  try {
    const raw = await invoke<ArrayBuffer | Uint8Array | number[]>(
      'desktop_flatten_native_annots_for_print',
      pdfBytes
    );
    if (raw instanceof Uint8Array && raw.byteLength > 0) return raw;
    if (raw instanceof ArrayBuffer && raw.byteLength > 0) return new Uint8Array(raw);
    if (Array.isArray(raw) && raw.length > 0) return new Uint8Array(raw);
    return pdfBytes;
  } catch (err) {
    console.warn(
      '[HezPDF] flattenNativeAnnotsForPrint unavailable or failed; continuing with original bytes:',
      err
    );
    return pdfBytes;
  }
}

export const desktopBridge: {
  getClipboardSequenceNumber?: () => Promise<number | null>;
  showTabDetachGhost?: (fileName: string) => Promise<void>;
  showTabDetachGhostBitmap?: (width: number, height: number, rgba: Uint8Array) => Promise<void>;
  hideTabDetachGhost?: () => Promise<void>;
  getWindowCount?: () => Promise<number>;
  moveWindowToCursor?: () => Promise<void>;
  showTabDragContextMenu?: (items: string[]) => Promise<number | null>;
  getHoveredTabDropTarget?: () => Promise<DesktopHoveredTabDropTarget | null>;
  dropTabIntoWindow?: (
    targetLabel: string,
    file: DesktopDropTabFilePayload,
    dropPosition?: DesktopTabDropPosition | null
  ) => Promise<boolean>;
  getWindowSnapshotInfo?: () => Promise<{ label: string; bounds: SavedWindowBounds } | null>;
  recordClosedWindow?: (
    bounds: SavedWindowBounds,
    files: DesktopDropTabFilePayload[]
  ) => Promise<void>;
  getClosedWindowCount?: () => Promise<number>;
  restoreLastClosedWindow?: () => Promise<boolean>;
  restoreWindowAtBounds?: (
    bounds: SavedWindowBounds,
    files: DesktopDropTabFilePayload[]
  ) => Promise<boolean>;
  restoreTabToWindow?: (
    targetLabel: string,
    file: DesktopDropTabFilePayload,
    insertAtIndex?: number | null
  ) => Promise<boolean>;
  deleteTransferFile?: (path: string) => Promise<void>;
  inspectPrintScanPages?: (params: {
    docKey: string;
    revision: number;
  }) => Promise<PrintScanPageClass[] | null>;
  hideWindow?: () => Promise<boolean>;
  setExitUpdatePhase?: (phase: DesktopExitUpdatePhase, version?: string) => Promise<void>;
  consumeExitUpdateWake?: () => Promise<DesktopExitUpdateWakeResult>;
  prepareExitUpdateInstall?: () => Promise<DesktopPrepareExitUpdateInstallResult>;
  flatEditInspectPage?: (docKey: string, pageIndex: number) => Promise<FlatPageInspectionResult>;
  flatEditTransformObjects?: (
    docKey: string,
    pageIndex: number,
    ops: FlatObjectTransformOp[],
    coalesceKey?: string | null
  ) => Promise<FlatEditMutationResult>;
  flatEditDeleteObjects?: (
    docKey: string,
    pageIndex: number,
    objectPaths: number[][]
  ) => Promise<FlatEditMutationResult>;
  flatEditListSystemFonts?: () => Promise<SystemFontEntry[]>;
  flatEditLoadFontFile?: (sourcePath: string) => Promise<SystemFontEntry>;
  flatEditCheckGlyphs?: (
    docKey: string,
    pageIndex: number,
    objectPath: number[],
    newText: string
  ) => Promise<FlatGlyphCheckResult>;
  flatEditUpdateTextLine?: (
    docKey: string,
    pageIndex: number,
    req: FlatUpdateTextLineRequest
  ) => Promise<FlatEditMutationResult>;
  flatEditJoinParagraph?: (
    docKey: string,
    pageIndex: number,
    req: FlatJoinParagraphRequest
  ) => Promise<FlatEditMutationResult>;
  flatEditGetSubsetFontBytes?: (fontId: string, text: string) => Promise<Uint8Array>;
  flatEditExtractEmbeddedFont?: (
    docKey: string,
    pageIndex: number,
    objectPath: number[]
  ) => Promise<Uint8Array | null>;
  pickFontFileDialog?: () => Promise<string | null>;
  flatEditUpdatePathStyle?: (
    docKey: string,
    pageIndex: number,
    req: FlatUpdatePathStyleRequest
  ) => Promise<FlatEditMutationResult>;
  flatEditReplaceImage?: (
    docKey: string,
    pageIndex: number,
    objectPath: number[],
    imageFilePath: string
  ) => Promise<FlatEditMutationResult>;
  flatEditReorderObjects?: (
    docKey: string,
    pageIndex: number,
    objectPaths: number[][],
    action: FlatReorderAction
  ) => Promise<FlatEditMutationResult>;
  pickImageFileDialog?: () => Promise<string | null>;
  saveDocSourceToPath?: (docKey: string, targetPath: string) => Promise<number>;
  resolveAnnotationFontSubset?: (
    req: AnnotationFontSubsetRequest
  ) => Promise<AnnotationFontSubsetResult>;
  flattenNativeAnnotsForPrint?: (pdfBytes: Uint8Array) => Promise<Uint8Array>;
} = {
  getClipboardSequenceNumber,
  showTabDetachGhost,
  showTabDetachGhostBitmap,
  hideTabDetachGhost,
  getWindowCount,
  moveWindowToCursor,
  showTabDragContextMenu,
  getHoveredTabDropTarget,
  dropTabIntoWindow,
  getWindowSnapshotInfo,
  recordClosedWindow,
  getClosedWindowCount,
  restoreLastClosedWindow,
  restoreWindowAtBounds,
  restoreTabToWindow,
  deleteTransferFile,
  inspectPrintScanPages,
  hideWindow,
  setExitUpdatePhase,
  consumeExitUpdateWake,
  prepareExitUpdateInstall,
  flatEditInspectPage,
  flatEditTransformObjects,
  flatEditDeleteObjects,
  flatEditListSystemFonts,
  flatEditLoadFontFile,
  flatEditCheckGlyphs,
  flatEditUpdateTextLine,
  flatEditJoinParagraph,
  flatEditGetSubsetFontBytes,
  flatEditExtractEmbeddedFont,
  pickFontFileDialog,
  flatEditUpdatePathStyle,
  flatEditReplaceImage,
  flatEditReorderObjects,
  pickImageFileDialog,
  saveDocSourceToPath,
  resolveAnnotationFontSubset,
  flattenNativeAnnotsForPrint,
};

export function getDesktopBridge(): HezPdfDesktopBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = window.__HEZPDF_DESKTOP__;
  if (bridge && bridge.isDesktop === true) {
    if (typeof bridge.getClipboardSequenceNumber !== 'function') {
      bridge.getClipboardSequenceNumber = getClipboardSequenceNumber;
    }
    if (typeof bridge.showTabDetachGhost !== 'function') {
      bridge.showTabDetachGhost = showTabDetachGhost;
    }
    if (typeof bridge.showTabDetachGhostBitmap !== 'function') {
      bridge.showTabDetachGhostBitmap = showTabDetachGhostBitmap;
    }
    if (typeof bridge.hideTabDetachGhost !== 'function') {
      bridge.hideTabDetachGhost = hideTabDetachGhost;
    }
    if (typeof bridge.getWindowCount !== 'function') {
      bridge.getWindowCount = getWindowCount;
    }
    if (typeof bridge.moveWindowToCursor !== 'function') {
      bridge.moveWindowToCursor = moveWindowToCursor;
    }
    if (typeof bridge.showTabDragContextMenu !== 'function') {
      bridge.showTabDragContextMenu = showTabDragContextMenu;
    }
    if (typeof bridge.getHoveredTabDropTarget !== 'function') {
      bridge.getHoveredTabDropTarget = getHoveredTabDropTarget;
    }
    if (typeof bridge.dropTabIntoWindow !== 'function') {
      bridge.dropTabIntoWindow = dropTabIntoWindow;
    }
    if (typeof bridge.getWindowSnapshotInfo !== 'function') {
      bridge.getWindowSnapshotInfo = getWindowSnapshotInfo;
    }
    if (typeof bridge.recordClosedWindow !== 'function') {
      bridge.recordClosedWindow = recordClosedWindow;
    }
    if (typeof bridge.getClosedWindowCount !== 'function') {
      bridge.getClosedWindowCount = getClosedWindowCount;
    }
    if (typeof bridge.restoreLastClosedWindow !== 'function') {
      bridge.restoreLastClosedWindow = restoreLastClosedWindow;
    }
    if (typeof bridge.restoreWindowAtBounds !== 'function') {
      bridge.restoreWindowAtBounds = restoreWindowAtBounds;
    }
    if (typeof bridge.restoreTabToWindow !== 'function') {
      bridge.restoreTabToWindow = restoreTabToWindow;
    }
    if (typeof bridge.deleteTransferFile !== 'function') {
      bridge.deleteTransferFile = deleteTransferFile;
    }
    if (typeof bridge.inspectPrintScanPages !== 'function') {
      bridge.inspectPrintScanPages = inspectPrintScanPages;
    }
    if (typeof bridge.hideWindow !== 'function') {
      bridge.hideWindow = hideWindow;
    }
    if (typeof bridge.setExitUpdatePhase !== 'function') {
      bridge.setExitUpdatePhase = setExitUpdatePhase;
    }
    if (typeof bridge.consumeExitUpdateWake !== 'function') {
      bridge.consumeExitUpdateWake = consumeExitUpdateWake;
    }
    if (typeof bridge.prepareExitUpdateInstall !== 'function') {
      bridge.prepareExitUpdateInstall = prepareExitUpdateInstall;
    }
    if (typeof bridge.flatEditInspectPage !== 'function') {
      bridge.flatEditInspectPage = flatEditInspectPage;
    }
    if (typeof bridge.flatEditTransformObjects !== 'function') {
      bridge.flatEditTransformObjects = flatEditTransformObjects;
    }
    if (typeof bridge.flatEditDeleteObjects !== 'function') {
      bridge.flatEditDeleteObjects = flatEditDeleteObjects;
    }
    if (typeof bridge.flatEditListSystemFonts !== 'function') {
      bridge.flatEditListSystemFonts = flatEditListSystemFonts;
    }
    if (typeof bridge.flatEditLoadFontFile !== 'function') {
      bridge.flatEditLoadFontFile = flatEditLoadFontFile;
    }
    if (typeof bridge.flatEditCheckGlyphs !== 'function') {
      bridge.flatEditCheckGlyphs = flatEditCheckGlyphs;
    }
    if (typeof bridge.flatEditUpdateTextLine !== 'function') {
      bridge.flatEditUpdateTextLine = flatEditUpdateTextLine;
    }
    if (typeof bridge.flatEditJoinParagraph !== 'function') {
      bridge.flatEditJoinParagraph = flatEditJoinParagraph;
    }
    if (typeof bridge.flatEditGetSubsetFontBytes !== 'function') {
      bridge.flatEditGetSubsetFontBytes = flatEditGetSubsetFontBytes;
    }
    if (typeof bridge.flatEditExtractEmbeddedFont !== 'function') {
      bridge.flatEditExtractEmbeddedFont = flatEditExtractEmbeddedFont;
    }
    if (typeof bridge.pickFontFileDialog !== 'function') {
      bridge.pickFontFileDialog = pickFontFileDialog;
    }
    if (typeof bridge.flatEditUpdatePathStyle !== 'function') {
      bridge.flatEditUpdatePathStyle = flatEditUpdatePathStyle;
    }
    if (typeof bridge.flatEditReplaceImage !== 'function') {
      bridge.flatEditReplaceImage = flatEditReplaceImage;
    }
    if (typeof bridge.flatEditReorderObjects !== 'function') {
      bridge.flatEditReorderObjects = flatEditReorderObjects;
    }
    if (typeof bridge.pickImageFileDialog !== 'function') {
      bridge.pickImageFileDialog = pickImageFileDialog;
    }
    if (typeof bridge.saveDocSourceToPath !== 'function') {
      bridge.saveDocSourceToPath = saveDocSourceToPath;
    }
    if (typeof bridge.resolveAnnotationFontSubset !== 'function') {
      bridge.resolveAnnotationFontSubset = resolveAnnotationFontSubset;
    }
    if (typeof bridge.flattenNativeAnnotsForPrint !== 'function') {
      bridge.flattenNativeAnnotsForPrint = flattenNativeAnnotsForPrint;
    }
    return bridge;
  }
  return null;
}

export async function extractPageLinks(args: {
  docKey: string;
  revision: number;
  pageIndex: number;
}): Promise<DesktopPageLinksResult | null> {
  const desktop = getDesktopBridge();
  if (!desktop || typeof desktop.extractPageLinks !== 'function') {
    return null;
  }
  try {
    const res = await desktop.extractPageLinks(args);
    if (!res || !Array.isArray(res.links)) {
      return null;
    }
    return res;
  } catch {
    return null;
  }
}

export async function openExternalUrl(url: string): Promise<boolean> {
  if (!isAllowedExternalUri(url)) {
    return false;
  }
  const trimmed = url.trim();
  const desktop = getDesktopBridge();
  if (desktop) {
    if (typeof desktop.openExternalUrl === 'function') {
      try {
        await desktop.openExternalUrl(trimmed);
        return true;
      } catch (err) {
        console.warn('Desktop openExternalUrl failed:', err);
        return false;
      }
    }
    return false;
  }
  if (typeof window !== 'undefined' && typeof window.open === 'function') {
    window.open(trimmed, '_blank', 'noopener,noreferrer');
    return true;
  }
  return false;
}

let cachedDesktopPrinters: DesktopPrinterInfo[] | null = null;
let inflightPrintersPromise: Promise<DesktopPrinterInfo[]> | null = null;

export function getCachedDesktopPrinters(): DesktopPrinterInfo[] | null {
  return cachedDesktopPrinters;
}

export async function fetchDesktopPrinters(options?: {
  forceRefresh?: boolean;
}): Promise<DesktopPrinterInfo[]> {
  const forceRefresh = Boolean(options?.forceRefresh);
  if (!forceRefresh && cachedDesktopPrinters) {
    return cachedDesktopPrinters;
  }
  if (inflightPrintersPromise) {
    return inflightPrintersPromise;
  }
  const listPrinters = getDesktopBridge()?.listPrinters;
  if (typeof listPrinters !== 'function') {
    return cachedDesktopPrinters ?? [];
  }
  const pending = (async () => {
    try {
      const list = await listPrinters();
      const valid = Array.isArray(list)
        ? list.filter((p) => p && typeof p.name === 'string' && p.name.trim().length > 0)
        : [];
      cachedDesktopPrinters = valid;
      return valid;
    } catch (err) {
      console.warn('Desktop listPrinters failed:', err);
      return cachedDesktopPrinters ?? [];
    }
  })();
  inflightPrintersPromise = pending;
  void pending.finally(() => {
    if (inflightPrintersPromise === pending) {
      inflightPrintersPromise = null;
    }
  });
  return pending;
}

export function prefetchDesktopPrinters(): void {
  if (cachedDesktopPrinters) return;
  if (typeof getDesktopBridge()?.listPrinters !== 'function') return;
  void fetchDesktopPrinters();
}

export { dirnameFromPath } from './pathDisplay';
