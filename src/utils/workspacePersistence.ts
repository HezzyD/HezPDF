import {
  DistanceScale,
  FitMode,
  ImportedPageGroup,
  MeasureSettings,
  OcrPageState,
  OcrResultBlock,
  PageDimension,
  PdfAnnotation,
  PdfDocumentTab,
  VectorLineSnapTarget,
  ZoomMode,
} from '../types/pdf';

const DB_NAME = 'hezpdf_local_workspace_v1';
const DB_VERSION = 1;
const STORE_PDF_BLOBS = 'pdfBlobs';
const STORE_TAB_STATES = 'tabStates';
const STORE_SESSION_META = 'sessionMeta';

interface StoredPdfBlob {
  id: string;
  originalRawPdfBytes: Uint8Array;
  pdfBytes: Uint8Array;
}

export interface StoredTabState {
  id: string;
  fileName: string;
  annotations: PdfAnnotation[];
  ocrBlocks: OcrResultBlock[];
  ocrPageMeta?: Record<number, OcrPageState>;
  detectedLinesByPage?: Record<number, VectorLineSnapTarget[]>;
  pageDimensions: Record<number, PageDimension>;
  importedPageGroups?: ImportedPageGroup[];
  currentPage: number;
  scale: number;
  fitMode: FitMode;
  zoomMode: ZoomMode;
  scrollLeft: number;
  scrollTop: number;
  distanceScale: DistanceScale;
  measureSettings: MeasureSettings;
  hasEmbeddedHez?: boolean;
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

export function extractTabStateForStorage(tab: PdfDocumentTab): StoredTabState {
  return {
    id: tab.id,
    fileName: tab.fileName,
    annotations: tab.annotations,
    ocrBlocks: tab.ocrBlocks,
    ocrPageMeta: tab.ocrPageMeta,
    detectedLinesByPage: tab.detectedLinesByPage,
    pageDimensions: tab.pageDimensions,
    importedPageGroups: tab.importedPageGroups,
    currentPage: tab.currentPage,
    scale: tab.scale,
    fitMode: tab.fitMode,
    zoomMode: tab.zoomMode,
    scrollLeft: tab.scrollLeft,
    scrollTop: tab.scrollTop,
    distanceScale: tab.distanceScale,
    measureSettings: tab.measureSettings,
    hasEmbeddedHez: tab.hasEmbeddedHez,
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
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_PDF_BLOBS, 'readwrite');
      const store = tx.objectStore(STORE_PDF_BLOBS);
      const record: StoredPdfBlob = {
        id,
        originalRawPdfBytes: new Uint8Array(originalRawPdfBytes),
        pdfBytes: new Uint8Array(pdfBytes),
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

export async function loadPersistedWorkspace(): Promise<PersistedWorkspaceSnapshot> {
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
        for (const st of states) {
          const blob = blobMap.get(st.id);
          if (!blob) continue;
          const origBytes = cloneUint8(blob.originalRawPdfBytes);
          const workBytes = cloneUint8(blob.pdfBytes);
          if (!origBytes || !workBytes) continue;

          tabMap.set(st.id, {
            id: st.id,
            fileName: st.fileName,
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
            currentPage: st.currentPage || 1,
            scale: typeof st.scale === 'number' && st.scale > 0 ? st.scale : 1.15,
            fitMode: st.fitMode || 'fit-width',
            zoomMode: st.zoomMode || 'fit-width',
            scrollLeft: typeof st.scrollLeft === 'number' ? st.scrollLeft : 0,
            scrollTop: typeof st.scrollTop === 'number' ? st.scrollTop : 0,
            distanceScale: st.distanceScale,
            measureSettings: st.measureSettings,
            hasEmbeddedHez: st.hasEmbeddedHez,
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

        resolve({ tabs: orderedTabs, activeTabId });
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
