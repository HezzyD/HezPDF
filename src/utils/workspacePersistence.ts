import {
  DistanceScale,
  DocumentPrintMarginSettings,
  DocumentViewMode,
  FitMode,
  ImportedPageGroup,
  MeasureSettings,
  OcrPageState,
  OcrResultBlock,
  PageDimension,
  PageQueue,
  PageTabOrderMode,
  PdfAnnotation,
  PdfDocumentTab,
  PersistedFlatJoinedParagraph,
  PrintHistoryEntry,
  VectorLineSnapTarget,
  ZoomMode,
} from '../types/pdf';
import { sanitizeDocumentPrintMarginSettings } from './printMarginSettings';
import { sanitizePageQueues } from './pageQueues';
import {
  getLatestSerializedBlueprintSheetMeta,
  type BlueprintSheetMeta,
} from './blueprintSheetIndex';

const DB_NAME = 'hezpdf_local_workspace_v1';
const DB_VERSION = 1;
const STORE_PDF_BLOBS = 'pdfBlobs';
const STORE_TAB_STATES = 'tabStates';
const STORE_SESSION_META = 'sessionMeta';

interface StoredPdfBlob {
  id: string;
  originalRawPdfBytes?: Uint8Array;
  pdfBytes: Uint8Array;
  originalSameAsWorking?: boolean;
}

export interface StoredTabState {
  id: string;
  fileName: string;
  filePath?: string | null;
  numPages?: number;
  diskFileSizeBytes?: number;
  annotations: PdfAnnotation[];
  ocrBlocks: OcrResultBlock[];
  ocrPageMeta?: Record<number, OcrPageState>;
  detectedLinesByPage?: Record<number, VectorLineSnapTarget[]>;
  pageDimensions: Record<number, PageDimension>;
  importedPageGroups?: ImportedPageGroup[];
  pageQueues?: PageQueue[];
  activePageQueueId?: string | null;
  printHistory?: PrintHistoryEntry[];
  printMarginSettings?: DocumentPrintMarginSettings;
  blueprintSheetMeta?: BlueprintSheetMeta[];
  currentPage: number;
  scale: number;
  fitMode: FitMode;
  zoomMode: ZoomMode;
  scrollLeft: number;
  scrollTop: number;
  distanceScale: DistanceScale;
  measureSettings: MeasureSettings;
  hasEmbeddedHez?: boolean;
  pageTabOrders?: Record<number, PageTabOrderMode>;
  calculationOrder?: string[];
  hasCustomFormJs?: boolean;
  customJsBannerDismissed?: boolean;
  hasXfaForm?: boolean;
  xfaBannerDismissed?: boolean;
  viewMode?: DocumentViewMode;
  viewModeUserOverridden?: boolean;
  previousViewMode?: 'default' | 'blueprint';
  isReadOnly?: boolean;
  isDuplicateReadOnlyClone?: boolean;
  flatJoinedParagraphs?: PersistedFlatJoinedParagraph[];
  createdAt: number;
  updatedAt: number;
}

interface StoredSessionMeta {
  key: 'current';
  activeTabId: string | null;
  tabOrder: string[];
}

export interface PersistedWorkspaceSnapshot {
  tabs: PdfDocumentTab[];
  activeTabId: string | null;
  blueprintSheetMetaByTab?: Record<string, BlueprintSheetMeta[]>;
}

function openWorkspaceDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_PDF_BLOBS)) {
          db.createObjectStore(STORE_PDF_BLOBS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_TAB_STATES)) {
          db.createObjectStore(STORE_TAB_STATES, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_SESSION_META)) {
          db.createObjectStore(STORE_SESSION_META, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function cloneUint8(raw: unknown): Uint8Array | null {
  if (raw instanceof Uint8Array) {
    return new Uint8Array(raw);
  }
  if (raw instanceof ArrayBuffer) {
    return new Uint8Array(raw.slice(0));
  }
  return null;
}

function areUint8ArraysIdentical(a: Uint8Array, b: Uint8Array): boolean {
  if (a === b) return true;
  if (a.byteLength !== b.byteLength) return false;
  const len = a.byteLength;
  let i = 0;
  if ((a.byteOffset & 3) === 0 && (b.byteOffset & 3) === 0) {
    const len32 = len >>> 2;
    const a32 = new Uint32Array(a.buffer, a.byteOffset, len32);
    const b32 = new Uint32Array(b.buffer, b.byteOffset, len32);
    for (let j = 0; j < len32; j++) {
      if (a32[j] !== b32[j]) return false;
    }
    i = len32 << 2;
  }
  for (; i < len; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function extractTabStateForStorage(
  tab: PdfDocumentTab,
  blueprintSheetMetaOverride?: BlueprintSheetMeta[]
): StoredTabState {
  const sheetMeta =
    blueprintSheetMetaOverride !== undefined
      ? blueprintSheetMetaOverride
      : getLatestSerializedBlueprintSheetMeta(tab.id);
  return {
    id: tab.id,
    fileName: tab.fileName,
    ...(tab.filePath ? { filePath: tab.filePath } : {}),
    ...(typeof tab.numPages === 'number' && tab.numPages > 0 ? { numPages: tab.numPages } : {}),
    ...(typeof tab.diskFileSizeBytes === 'number' && tab.diskFileSizeBytes > 0
      ? { diskFileSizeBytes: tab.diskFileSizeBytes }
      : {}),
    annotations: tab.annotations,
    ocrBlocks: tab.ocrBlocks,
    ocrPageMeta: tab.ocrPageMeta,
    detectedLinesByPage: tab.detectedLinesByPage,
    pageDimensions: tab.pageDimensions,
    importedPageGroups: tab.importedPageGroups,
    pageQueues: tab.pageQueues,
    activePageQueueId: tab.activePageQueueId ?? null,
    printHistory:
      Array.isArray(tab.printHistory) && tab.printHistory.length > 0
        ? tab.printHistory.slice(0, 100)
        : undefined,
    printMarginSettings: tab.printMarginSettings,
    blueprintSheetMeta: sheetMeta.length > 0 ? sheetMeta : undefined,
    currentPage: tab.currentPage,
    scale: tab.scale,
    fitMode: tab.fitMode,
    zoomMode: tab.zoomMode,
    scrollLeft: tab.scrollLeft,
    scrollTop: tab.scrollTop,
    distanceScale: tab.distanceScale,
    measureSettings: tab.measureSettings,
    hasEmbeddedHez: tab.hasEmbeddedHez,
    ...(tab.pageTabOrders && Object.keys(tab.pageTabOrders).length > 0
      ? { pageTabOrders: tab.pageTabOrders }
      : {}),
    ...(tab.calculationOrder && tab.calculationOrder.length > 0
      ? { calculationOrder: tab.calculationOrder }
      : {}),
    ...(Array.isArray(tab.flatJoinedParagraphs) && tab.flatJoinedParagraphs.length > 0
      ? { flatJoinedParagraphs: tab.flatJoinedParagraphs }
      : {}),
    ...(tab.hasCustomFormJs ? { hasCustomFormJs: true } : {}),
    ...(tab.customJsBannerDismissed ? { customJsBannerDismissed: true } : {}),
    ...(tab.hasXfaForm ? { hasXfaForm: true } : {}),
    ...(tab.xfaBannerDismissed ? { xfaBannerDismissed: true } : {}),
    viewMode: tab.viewMode,
    viewModeUserOverridden: tab.viewModeUserOverridden,
    previousViewMode: tab.previousViewMode,
    ...(tab.isReadOnly ? { isReadOnly: true } : {}),
    ...(tab.isDuplicateReadOnlyClone ? { isDuplicateReadOnlyClone: true } : {}),
    createdAt: tab.createdAt,
    updatedAt: tab.updatedAt,
  };
}

export async function savePersistedTabBinary(
  id: string,
  originalRawPdfBytes: Uint8Array,
  pdfBytes: Uint8Array
): Promise<void> {
  const db = await openWorkspaceDb();
  if (!db) return;
  try {
    const originalSameAsWorking = areUint8ArraysIdentical(originalRawPdfBytes, pdfBytes);
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_PDF_BLOBS, 'readwrite');
      const store = tx.objectStore(STORE_PDF_BLOBS);
      const record: StoredPdfBlob = originalSameAsWorking
        ? {
            id,
            pdfBytes: new Uint8Array(pdfBytes),
            originalSameAsWorking: true,
          }
        : {
            id,
            originalRawPdfBytes: new Uint8Array(originalRawPdfBytes),
            pdfBytes: new Uint8Array(pdfBytes),
            originalSameAsWorking: false,
          };
      store.put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // ignore storage quota errors gracefully
  } finally {
    db.close();
  }
}

export async function savePersistedTabState(tabState: StoredTabState): Promise<void> {
  const db = await openWorkspaceDb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_TAB_STATES, 'readwrite');
      tx.objectStore(STORE_TAB_STATES).put(tabState);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // ignore storage quota errors gracefully
  } finally {
    db.close();
  }
}

export async function savePersistedSessionMeta(
  activeTabId: string | null,
  tabOrder: string[]
): Promise<void> {
  const db = await openWorkspaceDb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_SESSION_META, 'readwrite');
      const meta: StoredSessionMeta = {
        key: 'current',
        activeTabId,
        tabOrder,
      };
      tx.objectStore(STORE_SESSION_META).put(meta);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // ignore
  } finally {
    db.close();
  }
}

export async function deletePersistedTab(id: string): Promise<void> {
  const db = await openWorkspaceDb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction([STORE_PDF_BLOBS, STORE_TAB_STATES], 'readwrite');
      tx.objectStore(STORE_PDF_BLOBS).delete(id);
      tx.objectStore(STORE_TAB_STATES).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // ignore
  } finally {
    db.close();
  }
}

export async function loadPersistedWorkspace(
  knownFilePaths?: Record<string, string>
): Promise<PersistedWorkspaceSnapshot> {
  const db = await openWorkspaceDb();
  if (!db) return { tabs: [], activeTabId: null };

  try {
    const result = await new Promise<PersistedWorkspaceSnapshot>((resolve) => {
      const tx = db.transaction(
        [STORE_PDF_BLOBS, STORE_TAB_STATES, STORE_SESSION_META],
        'readonly'
      );
      const blobsReq = tx.objectStore(STORE_PDF_BLOBS).getAll();
      const statesReq = tx.objectStore(STORE_TAB_STATES).getAll();
      const metaReq = tx.objectStore(STORE_SESSION_META).get('current');

      tx.oncomplete = () => {
        const blobs = (blobsReq.result || []) as StoredPdfBlob[];
        const states = (statesReq.result || []) as StoredTabState[];
        const meta = metaReq.result as StoredSessionMeta | undefined;

        const blobMap = new Map<string, StoredPdfBlob>();
        for (const b of blobs) {
          blobMap.set(b.id, b);
        }

        const tabMap = new Map<string, PdfDocumentTab>();
        const blueprintSheetMetaByTab: Record<string, BlueprintSheetMeta[]> = {};
        for (const st of states) {
          const blob = blobMap.get(st.id);
          const resolvedFilePath =
            (typeof st.filePath === 'string' && st.filePath.trim()
              ? st.filePath.trim()
              : null) ??
            (knownFilePaths && typeof knownFilePaths[st.id] === 'string' && knownFilePaths[st.id].trim()
              ? knownFilePaths[st.id].trim()
              : null);
          let workBytes: Uint8Array | null = null;
          let origBytes: Uint8Array | null = null;
          if (blob) {
            workBytes = cloneUint8(blob.pdfBytes);
            if (workBytes) {
              origBytes =
                blob.originalSameAsWorking || !blob.originalRawPdfBytes
                  ? workBytes
                  : cloneUint8(blob.originalRawPdfBytes) ?? workBytes;
            }
          }
          // Skip entries that have neither an IndexedDB binary blob nor a valid disk filePath
          if (!workBytes && !resolvedFilePath) continue;

          if (Array.isArray(st.blueprintSheetMeta) && st.blueprintSheetMeta.length > 0) {
            const validMeta: BlueprintSheetMeta[] = [];
            for (const item of st.blueprintSheetMeta) {
              if (
                item &&
                typeof item.pageNumber === 'number' &&
                Number.isFinite(item.pageNumber) &&
                item.pageNumber >= 1
              ) {
                validMeta.push({
                  pageNumber: Math.floor(item.pageNumber),
                  sheetNumber:
                    typeof item.sheetNumber === 'string' && item.sheetNumber.trim()
                      ? item.sheetNumber
                      : null,
                  description:
                    typeof item.description === 'string' && item.description.trim()
                      ? item.description
                      : null,
                  source:
                    item.source === 'outline' || item.source === 'titleblock'
                      ? item.source
                      : 'none',
                });
              }
            }
            if (validMeta.length > 0) {
              blueprintSheetMetaByTab[st.id] = validMeta;
            }
          }

          tabMap.set(st.id, {
            id: st.id,
            fileName: st.fileName,
            ...(resolvedFilePath ? { filePath: resolvedFilePath } : {}),
            ...(typeof st.numPages === 'number' && st.numPages > 0 ? { numPages: st.numPages } : {}),
            ...(typeof st.diskFileSizeBytes === 'number' && st.diskFileSizeBytes > 0
              ? { diskFileSizeBytes: st.diskFileSizeBytes }
              : {}),
            originalRawPdfBytes: origBytes,
            pdfBytes: workBytes,
            annotations: Array.isArray(st.annotations) ? st.annotations : [],
            ocrBlocks: Array.isArray(st.ocrBlocks) ? st.ocrBlocks : [],
            ocrPageMeta:
              st.ocrPageMeta && typeof st.ocrPageMeta === 'object' ? st.ocrPageMeta : {},
            detectedLinesByPage:
              st.detectedLinesByPage && typeof st.detectedLinesByPage === 'object'
                ? st.detectedLinesByPage
                : {},
            pageDimensions: st.pageDimensions || {},
            importedPageGroups: Array.isArray(st.importedPageGroups)
              ? st.importedPageGroups
              : undefined,
            pageQueues: Array.isArray(st.pageQueues) ? sanitizePageQueues(st.pageQueues) : [],
            activePageQueueId:
              typeof st.activePageQueueId === 'string' ? st.activePageQueueId : null,
            printHistory: Array.isArray(st.printHistory) ? st.printHistory.slice(0, 100) : [],
            printMarginSettings: st.printMarginSettings
              ? sanitizeDocumentPrintMarginSettings(st.printMarginSettings)
              : undefined,
            currentPage: st.currentPage || 1,
            scale: typeof st.scale === 'number' && st.scale > 0 ? st.scale : 1.15,
            fitMode: st.fitMode || 'fit-width',
            zoomMode: st.zoomMode || 'fit-width',
            scrollLeft: typeof st.scrollLeft === 'number' ? st.scrollLeft : 0,
            scrollTop: typeof st.scrollTop === 'number' ? st.scrollTop : 0,
            distanceScale: st.distanceScale,
            measureSettings: st.measureSettings,
            hasEmbeddedHez: st.hasEmbeddedHez,
            ...(st.pageTabOrders && typeof st.pageTabOrders === 'object'
              ? { pageTabOrders: st.pageTabOrders }
              : {}),
            ...(Array.isArray(st.calculationOrder) && st.calculationOrder.length > 0
              ? { calculationOrder: st.calculationOrder }
              : {}),
            ...(Array.isArray(st.flatJoinedParagraphs) && st.flatJoinedParagraphs.length > 0
              ? {
                  flatJoinedParagraphs: st.flatJoinedParagraphs.filter(
                    (p): p is PersistedFlatJoinedParagraph =>
                      Boolean(p) &&
                      typeof p.id === 'string' &&
                      typeof p.pageNumber === 'number' &&
                      p.pageNumber >= 1 &&
                      Boolean(p.unionBoundsNorm) &&
                      typeof p.unionBoundsNorm.x === 'number' &&
                      typeof p.unionBoundsNorm.y === 'number' &&
                      typeof p.unionBoundsNorm.width === 'number' &&
                      typeof p.unionBoundsNorm.height === 'number' &&
                      typeof p.lineHeightPt === 'number' &&
                      typeof p.maxWidthPt === 'number' &&
                      (p.align === 'left' || p.align === 'center' || p.align === 'right')
                  ),
                }
              : {}),
            ...(st.hasCustomFormJs ? { hasCustomFormJs: true } : {}),
            ...(st.customJsBannerDismissed ? { customJsBannerDismissed: true } : {}),
            ...(st.hasXfaForm ? { hasXfaForm: true } : {}),
            ...(st.xfaBannerDismissed ? { xfaBannerDismissed: true } : {}),
            viewMode:
              st.viewMode === 'default' || st.viewMode === 'blueprint' || st.viewMode === 'form'
                ? st.viewMode
                : undefined,
            viewModeUserOverridden:
              typeof st.viewModeUserOverridden === 'boolean'
                ? st.viewModeUserOverridden
                : undefined,
            previousViewMode:
              st.previousViewMode === 'default' || st.previousViewMode === 'blueprint'
                ? st.previousViewMode
                : undefined,
            ...(st.isReadOnly ? { isReadOnly: true } : {}),
            ...(st.isDuplicateReadOnlyClone ? { isDuplicateReadOnlyClone: true } : {}),
            activeTool: 'hand',
            lockedTool: null,
            activeTab: 'home',
            lastNonContextualTab: 'home',
            createdAt: st.createdAt || Date.now(),
            updatedAt: st.updatedAt || Date.now(),
          });
        }

        const orderedTabs: PdfDocumentTab[] = [];
        const seen = new Set<string>();
        if (meta && Array.isArray(meta.tabOrder)) {
          for (const id of meta.tabOrder) {
            const tab = tabMap.get(id);
            if (tab) {
              orderedTabs.push(tab);
              seen.add(id);
            }
          }
        }
        for (const tab of tabMap.values()) {
          if (!seen.has(tab.id)) {
            orderedTabs.push(tab);
          }
        }
        if (!meta?.tabOrder?.length) {
          orderedTabs.sort((a, b) => a.createdAt - b.createdAt);
        }

        const activeTabId =
          meta?.activeTabId && tabMap.has(meta.activeTabId)
            ? meta.activeTabId
            : orderedTabs[0]?.id ?? null;

        resolve({ tabs: orderedTabs, activeTabId, blueprintSheetMetaByTab });
      };

      tx.onerror = () => resolve({ tabs: [], activeTabId: null });
      tx.onabort = () => resolve({ tabs: [], activeTabId: null });
    });

    return result;
  } catch {
    return { tabs: [], activeTabId: null };
  } finally {
    db.close();
  }
}
