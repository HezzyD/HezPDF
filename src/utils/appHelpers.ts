import { PDFDocument } from 'pdf-lib';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  ExportDiagnosticReport,
  ExportSanitizationSummary,
  GeneralAppSettings,
  ImportedPageGroup,
  PageDimension,
  PageQueue,
  PdfAnnotation,
  PredefinedStamp,
  RevDateModalState,
  ToolId,
  UndoHistoryEntry,
  isStructuralUndoPayload,
} from '../types/pdf';
import { type DesktopHardwareInfo, getDesktopBridge } from './desktopBridge';
import { isPdfDocDestroyed } from './pdfJsLazyLoader';
import { loadGeneralAppSettings } from './settingsPersistence';
import {
  deletePersistedTab as deletePersistedTabRaw,
  savePersistedSessionMeta as savePersistedSessionMetaRaw,
  savePersistedTabBinary as savePersistedTabBinaryRaw,
  savePersistedTabState as savePersistedTabStateRaw,
} from './workspacePersistence';

// PORTABILITY-AUDIT [Linux, macOS]: File System Access API types for direct Save/Save As in Chromium browsers; unsupported browsers fall back to browser download.
export interface BrowserFileSystemWritable {
  write: (data: Blob | Uint8Array | ArrayBuffer) => Promise<void>;
  close: () => Promise<void>;
}
export interface BrowserFileSystemFileHandle {
  name?: string;
  createWritable: () => Promise<BrowserFileSystemWritable>;
}
export interface WindowWithFileSavePicker extends Window {
  showSaveFilePicker?: (options?: {
    suggestedName?: string;
    types?: Array<{ description?: string; accept: Record<string, string[]> }>;
  }) => Promise<BrowserFileSystemFileHandle>;
}

export function isBlueprintPageDimension(
  dim: { width: number; height: number } | undefined | null
): boolean {
  if (!dim) return false;
  return Math.min(dim.width, dim.height) > 648 || Math.max(dim.width, dim.height) > 1044;
}

export function hasBlueprintPageDimensions(
  dims: Record<number, PageDimension> | undefined | null
): boolean {
  if (!dims) return false;
  for (const dim of Object.values(dims)) {
    if (isBlueprintPageDimension(dim)) return true;
  }
  return false;
}

export function shouldOverwritePageDimension(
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

export function mergePageDimensionsWithTolerance(
  existingDims: Record<number, PageDimension> | undefined | null,
  incomingDims: Record<number, PageDimension> | undefined | null
): Record<number, PageDimension> {
  if (!incomingDims) return existingDims || {};
  let next: Record<number, PageDimension> | null = null;
  for (const [kStr, dim] of Object.entries(incomingDims)) {
    const pNum = Number(kStr);
    if (!dim || dim.width <= 0 || dim.height <= 0) continue;
    const current = next ? next[pNum] : existingDims?.[pNum];
    if (shouldOverwritePageDimension(current, dim)) {
      if (!next) {
        next = { ...(existingDims || {}) };
      }
      next[pNum] = dim;
    }
  }
  return next ?? (existingDims || {});
}

/**
 * Inspects PDF bytes in-process via pdf-lib without spawning a PDF.js worker.
 * Used on desktop when PDFium is active (`pdfDoc === null`) to obtain authoritative
 * page count and page dimensions from in-memory bytes (e.g. tab restore, structural mutations).
 */
export async function inspectPdfPageCountAndDimensionsFromBytes(
  bytes: Uint8Array,
  options?: { pageNumbers?: number[]; populateAllDimensions?: boolean }
): Promise<{
  numPages: number;
  pageDimensions: Record<number, PageDimension>;
}> {
  if (bytes.byteLength > 10 * 1024 * 1024) {
    console.warn(
      '[HezPDF][Perf] inspectPdfPageCountAndDimensionsFromBytes loading large PDF in pdf-lib:',
      (bytes.byteLength / (1024 * 1024)).toFixed(1),
      'MB',
      { pageCount: options?.pageNumbers?.length ?? 'all' }
    );
  }
  const pdfLibDoc = await PDFDocument.load(bytes, {
    ignoreEncryption: true,
    throwOnInvalidObject: false,
    updateMetadata: false,
  });
  const totalPages = Math.max(0, pdfLibDoc.getPageCount());
  const dims: Record<number, PageDimension> = {};
  const targetPages =
    options?.pageNumbers && options.pageNumbers.length > 0
      ? Array.from(
          new Set(
            options.pageNumbers.filter((p) => Number.isInteger(p) && p >= 1 && p <= totalPages)
          )
        )
      : options?.populateAllDimensions
      ? Array.from({ length: totalPages }, (_, i) => i + 1)
      : [];

  for (const pNum of targetPages) {
    try {
      const page = pdfLibDoc.getPage(pNum - 1);
      const { width: rawW, height: rawH } = page.getSize();
      const rot = (((page.getRotation().angle % 360) + 360) % 360);
      const swaps = rot === 90 || rot === 270;
      const width = swaps ? rawH : rawW;
      const height = swaps ? rawW : rawH;
      if (width > 0 && height > 0) {
        dims[pNum] = {
          pageNumber: pNum,
          width,
          height,
          rotation: rot,
        };
      }
    } catch {
      // Non-fatal
    }
  }

  return {
    numPages: totalPages,
    pageDimensions: dims,
  };
}

/**
 * Reads authoritative scale-1 viewports directly from a freshly loaded PDF.js document
 * (or from `fallbackBytes` via pdf-lib when `doc` is null on desktop PDFium mode)
 * for the specified 1-based page numbers so React pageDimensions immediately match
 * deskewed, rotated, or reverted page bounds without waiting for lazy page metadata loads.
 */
export async function readFreshPageDimensionsFromDoc(
  doc: PDFDocumentProxy | null,
  pageNumbers: number[],
  fallbackBytes?: Uint8Array | null
): Promise<Record<number, PageDimension>> {
  if (!doc || isPdfDocDestroyed(doc)) {
    if (fallbackBytes && fallbackBytes.byteLength > 0 && pageNumbers.length > 0) {
      try {
        const inspected = await inspectPdfPageCountAndDimensionsFromBytes(fallbackBytes, {
          pageNumbers,
        });
        return inspected.pageDimensions;
      } catch {
        return {};
      }
    }
    return {};
  }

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

export const RAM_TARGET_STORAGE_KEY = 'hezpdf_ram_target_mb_v1';
export const DEFAULT_RAM_TARGET_MB = 1024;
export const MIN_RAM_TARGET_MB = 256;
export const MAX_RAM_TARGET_MB = 3072;

export function clampRamTargetMb(mb: number): number {
  if (!Number.isFinite(mb)) return DEFAULT_RAM_TARGET_MB;
  return Math.max(MIN_RAM_TARGET_MB, Math.min(MAX_RAM_TARGET_MB, Math.round(mb)));
}

export function computeAutoRamTargetMb(hw: DesktopHardwareInfo): number {
  const ratio = hw.isIntegratedGpu ? 0.25 : 0.35;
  const availMb = Math.max(0, hw.availRamBytes || 0) / (1024 * 1024);
  const rawMb = Math.round(availMb * ratio);
  return Math.max(512, Math.min(3072, rawMb));
}

export function loadInitialGeneralAppSettings(): GeneralAppSettings {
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

export const MAX_RAM_UNDO_ENTRIES = 50;
export const MAX_STRUCTURAL_UNDO_ENTRIES = 10;

export function collectStructuralBlobKeys(entries: UndoHistoryEntry[]): string[] {
  const keys: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (isStructuralUndoPayload(entry) && entry.blobKey) {
      keys.push(entry.blobKey);
    }
  }
  return keys;
}

export function collectDetachedRestoreTransferPaths(entries: UndoHistoryEntry[]): string[] {
  const paths: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (isStructuralUndoPayload(entry) && entry.detachedSourceRestore?.transferPath) {
      paths.push(entry.detachedSourceRestore.transferPath);
    }
  }
  return paths;
}

export function trimUndoRedoStack(
  stack: UndoHistoryEntry[],
  evictFrom: 'oldest' | 'newest'
): { nextStack: UndoHistoryEntry[]; evictedBlobKeys: string[]; evictedTransferPaths: string[] } {
  let structuralCount = 0;
  let ramCount = 0;
  const keepIndices = new Set<number>();
  const evictedBlobKeys: string[] = [];
  const evictedTransferPaths: string[] = [];

  if (evictFrom === 'oldest') {
    for (let i = stack.length - 1; i >= 0; i--) {
      const entry = stack[i];
      if (isStructuralUndoPayload(entry)) {
        if (structuralCount < MAX_STRUCTURAL_UNDO_ENTRIES) {
          structuralCount += 1;
          keepIndices.add(i);
        } else {
          if (entry.blobKey) evictedBlobKeys.push(entry.blobKey);
          if (entry.detachedSourceRestore?.transferPath) {
            evictedTransferPaths.push(entry.detachedSourceRestore.transferPath);
          }
        }
      } else if (ramCount < MAX_RAM_UNDO_ENTRIES) {
        // Lightweight RAM entries: PdfAnnotation[] snapshots and FlatParagraphMetadataUndoPayload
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
        } else {
          if (entry.blobKey) evictedBlobKeys.push(entry.blobKey);
          if (entry.detachedSourceRestore?.transferPath) {
            evictedTransferPaths.push(entry.detachedSourceRestore.transferPath);
          }
        }
      } else if (ramCount < MAX_RAM_UNDO_ENTRIES) {
        // Lightweight RAM entries: PdfAnnotation[] snapshots and FlatParagraphMetadataUndoPayload
        ramCount += 1;
        keepIndices.add(i);
      }
    }
  }

  const nextStack = stack.filter((_, idx) => keepIndices.has(idx));
  return { nextStack, evictedBlobKeys, evictedTransferPaths };
}

export function clonePageQueuesSnapshot(queues: PageQueue[]): PageQueue[] {
  return queues.map((q) => ({
    ...q,
    pages: [...q.pages],
  }));
}

export function cloneImportedPageGroupsSnapshot(groups: ImportedPageGroup[]): ImportedPageGroup[] {
  return groups.map((g) => ({
    ...g,
    pageNumbers: [...g.pageNumbers],
    pageIds: [...g.pageIds],
  }));
}

export interface AffectedAnnotationTarget {
  pageNumber: number;
  bounds: {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
  };
}

export function findAffectedAnnotationTarget(
  before: PdfAnnotation[],
  after: PdfAnnotation[],
  preferPage?: number
): AffectedAnnotationTarget | null {
  const beforeMap = new Map<string, PdfAnnotation>();
  for (let i = 0; i < before.length; i++) {
    beforeMap.set(before[i].id, before[i]);
  }
  const afterMap = new Map<string, PdfAnnotation>();
  for (let i = 0; i < after.length; i++) {
    afterMap.set(after[i].id, after[i]);
  }

  const affected: PdfAnnotation[] = [];
  for (let i = 0; i < after.length; i++) {
    const a = after[i];
    const b = beforeMap.get(a.id);
    if (!b || JSON.stringify(b) !== JSON.stringify(a)) {
      affected.push(a);
    }
  }
  for (let i = 0; i < before.length; i++) {
    const b = before[i];
    if (!afterMap.has(b.id)) {
      affected.push(b);
    }
  }

  if (affected.length === 0) return null;

  let targetPage = affected[0].pageNumber;
  if (
    preferPage !== undefined &&
    affected.some((a) => a.pageNumber === preferPage)
  ) {
    targetPage = preferPage;
  } else {
    for (let i = 1; i < affected.length; i++) {
      if (affected[i].pageNumber < targetPage) {
        targetPage = affected[i].pageNumber;
      }
    }
  }

  const pageAffected = affected.filter((a) => a.pageNumber === targetPage);
  const rawBounds = getGroupBoundsNorm(pageAffected);
  const minX = Math.max(0, Math.min(1, rawBounds.minX));
  const minY = Math.max(0, Math.min(1, rawBounds.minY));
  const maxX = Math.max(minX, Math.min(1, rawBounds.maxX));
  const maxY = Math.max(minY, Math.min(1, rawBounds.maxY));

  return {
    pageNumber: targetPage,
    bounds: { minX, minY, maxX, maxY },
  };
}

export function findAffectedAnnotationPage(
  before: PdfAnnotation[],
  after: PdfAnnotation[]
): number | null {
  return findAffectedAnnotationTarget(before, after)?.pageNumber ?? null;
}

export function toolKeyForAnnotation(annot: PdfAnnotation): ToolId {
  if (annot.type === 'signature') return 'signature';
  if (annot.type === 'image-stamp') return 'stamp';
  if (annot.type === 'ink') return 'rect';
  return annot.type;
}

export function getAnnotBoundsNorm(a: PdfAnnotation): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} {
  if (a.rects && a.rects.length > 0) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const r of a.rects) {
      minX = Math.min(minX, r.x);
      minY = Math.min(minY, r.y);
      maxX = Math.max(maxX, r.x + r.width);
      maxY = Math.max(maxY, r.y + r.height);
    }
    if (Number.isFinite(minX)) {
      return { minX, minY, maxX, maxY };
    }
  }
  if (a.inkPaths && a.inkPaths.length > 0) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const path of a.inkPaths) {
      for (const pt of path) {
        minX = Math.min(minX, pt.x);
        minY = Math.min(minY, pt.y);
        maxX = Math.max(maxX, pt.x);
        maxY = Math.max(maxY, pt.y);
      }
    }
    if (Number.isFinite(minX)) {
      return { minX, minY, maxX, maxY };
    }
  }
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

export function getGroupBoundsNorm(items: PdfAnnotation[]): {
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

export function cloneAnnotationDeep(a: PdfAnnotation): PdfAnnotation {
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
    formField: a.formField
      ? {
          ...a.formField,
          options: a.formField.options
            ? a.formField.options.map((o) => ({ ...o }))
            : undefined,
          selectedValues: a.formField.selectedValues
            ? [...a.formField.selectedValues]
            : undefined,
          defaultSelectedValues: a.formField.defaultSelectedValues
            ? [...a.formField.defaultSelectedValues]
            : undefined,
          buttonResetFields: a.formField.buttonResetFields
            ? [...a.formField.buttonResetFields]
            : undefined,
          formatRule: a.formField.formatRule ? { ...a.formField.formatRule } : undefined,
          calculationRule: a.formField.calculationRule
            ? a.formField.calculationRule.op === 'EXPR'
              ? { ...a.formField.calculationRule }
              : {
                  ...a.formField.calculationRule,
                  sourceFieldNames: [...a.formField.calculationRule.sourceFieldNames],
                }
            : undefined,
        }
      : undefined,
  };
}

export function shiftAndCloneAnnotation(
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

export const DEFAULT_STAMPS: PredefinedStamp[] = [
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

export const detectIsSecondaryWindow = (): boolean =>
  typeof window !== 'undefined' &&
  (Boolean(getDesktopBridge()?.isSecondaryWindow) ||
    new URLSearchParams(window.location.search).get('hez_window') === 'blank');

export const savePersistedSessionMeta: typeof savePersistedSessionMetaRaw = (...args) =>
  detectIsSecondaryWindow() ? Promise.resolve() : savePersistedSessionMetaRaw(...args);

export const savePersistedTabBinary: typeof savePersistedTabBinaryRaw = (...args) =>
  detectIsSecondaryWindow() ? Promise.resolve() : savePersistedTabBinaryRaw(...args);

export const savePersistedTabState: typeof savePersistedTabStateRaw = (...args) =>
  detectIsSecondaryWindow() ? Promise.resolve() : savePersistedTabStateRaw(...args);

export const deletePersistedTab: typeof deletePersistedTabRaw = (...args) =>
  detectIsSecondaryWindow() ? Promise.resolve() : deletePersistedTabRaw(...args);

export type PendingCloseAction =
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

export const DEFAULT_REV_DATE_MODAL_STATE: RevDateModalState = {
  open: false,
  targetPage: null,
  isPinned: false,
  isMinimized: false,
  isMaximized: false,
  bounds: null,
  rememberedView: null,
};

export interface TabScopedUiState {
  pagesPanelOpen: boolean;
  pageQueueOpen: boolean;
  revDateModalState: RevDateModalState;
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
  presetModalOpen: boolean;
  capListModalTool: ToolId | null;
  savedTextModalOpen: boolean;
  savedTextWidgetOpen: boolean;
  signatureStampsModalScope: 'signature' | 'stamp' | null;
  clipboardModalOpen: boolean;
  snapSettingsOpen: boolean;
  adjustSnapModalState: { open: boolean; initialTool: 'typewriter' | 'signature' };
  exportDiagnostic: ExportDiagnosticReport | null;
  exportSanitizationNotice: ExportSanitizationSummary | null;
}

export const DEFAULT_TAB_SCOPED_UI: TabScopedUiState = {
  pagesPanelOpen: false,
  pageQueueOpen: false,
  revDateModalState: DEFAULT_REV_DATE_MODAL_STATE,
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
  presetModalOpen: false,
  capListModalTool: null,
  savedTextModalOpen: false,
  savedTextWidgetOpen: false,
  signatureStampsModalScope: null,
  clipboardModalOpen: false,
  snapSettingsOpen: false,
  adjustSnapModalState: { open: false, initialTool: 'typewriter' },
  exportDiagnostic: null,
  exportSanitizationNotice: null,
};
