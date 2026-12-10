export interface DesktopOpenedFile {
  path: string;
  name: string;
  bytes?: Uint8Array;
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
  pages?: Array<{ pageNumber: number; widthPt: number; heightPt: number; rotation: number }>;
}

export interface DesktopHezExtractFastResult {
  status: 'restored' | 'none' | 'fallback_js';
  payloadJson: string | null;
  strippedOverlayCount: number;
  cleanPdfPath: string | null;
  cleanRevision: number | null;
  reusedOriginalPath?: boolean;
  hasExternalAnnots: boolean;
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
  saveFileAsDialog?: (options: {
    defaultName: string;
    defaultDir?: string;
    bytes: Uint8Array;
  }) => Promise<{ path: string; name: string } | null>;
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
  onCloseRequested?: (cb: (info?: { isLastWindow?: boolean }) => void) => () => void;
  listPrinters?: () => Promise<DesktopPrinterInfo[]>;
  openPrinterProperties?: (printerName: string) => Promise<void>;
  printPdfNative?: (payload: DesktopNativePrintPayload) => Promise<DesktopNativePrintResult>;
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
  // TODO(linux): fallback when clipboard sequence tracking is unavailable
  getClipboardSequenceNumber?: () => Promise<number | null>;
  showTabDetachGhost?: (fileName: string) => Promise<void>;
  showTabDetachGhostBitmap?: (width: number, height: number, rgba: Uint8Array) => Promise<void>;
  hideTabDetachGhost?: () => Promise<void>;
}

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

export const desktopBridge: {
  getClipboardSequenceNumber?: () => Promise<number | null>;
  showTabDetachGhost?: (fileName: string) => Promise<void>;
  showTabDetachGhostBitmap?: (width: number, height: number, rgba: Uint8Array) => Promise<void>;
  hideTabDetachGhost?: () => Promise<void>;
} = {
  getClipboardSequenceNumber,
  showTabDetachGhost,
  showTabDetachGhostBitmap,
  hideTabDetachGhost,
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
    return bridge;
  }
  return null;
}

/**
 * Extracts the parent directory from a file path, cleanly handling both
 * Windows ("\") and POSIX ("/") path separators.
 */
export function dirnameFromPath(filePath?: string | null): string | undefined {
  if (!filePath || typeof filePath !== 'string') return undefined;
  let trimmed = filePath.trim();
  if (!trimmed) return undefined;

  // Strip trailing separators unless this is a root path (e.g. "/" or "C:\")
  while (trimmed.length > 1 && (trimmed.endsWith('/') || trimmed.endsWith('\\'))) {
    if (/^[a-zA-Z]:[\\/]$/.test(trimmed)) break;
    trimmed = trimmed.slice(0, -1);
  }

  const lastFwd = trimmed.lastIndexOf('/');
  const lastBack = trimmed.lastIndexOf('\\');
  const lastSep = Math.max(lastFwd, lastBack);
  if (lastSep < 0) return undefined;

  // POSIX root: "/file.pdf" -> "/"
  if (lastSep === 0) {
    return trimmed[0];
  }

  // Windows drive root: "C:\file.pdf" -> "C:\"
  if (lastSep === 2 && /^[a-zA-Z]:/.test(trimmed)) {
    return trimmed.slice(0, 3);
  }

  const dir = trimmed.slice(0, lastSep);
  return dir || undefined;
}
