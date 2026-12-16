import type { PDFPageProxy } from 'pdfjs-dist';
import type { BackgroundSnapIndexProgress, PageSnapTargets } from '../types/pdf';
import { buildPageSnapTargetsFromData, extractPageSnapTargets } from './snapEngine';
import { getDesktopBridge } from './desktopBridge';
import { pageRenderCache } from './pageRenderCache';
import {
  fetchPageUniversalDataViaDesktop,
  getPageUniversalData,
  getSharedOperatorList,
  setCachedPageHasImages,
  setPageVerticalBarrierLines,
} from './pageDataHub';

const DEFAULT_MAX_RAM_PAGES_PER_DOC = 12;
const SNAP_OPFS_DIR_NAME = 'hezpdf-snap-cache';

const EMPTY_SNAP_TARGETS: PageSnapTargets = {
  textLines: [],
  textChunks: [],
  vectorLines: [],
};

export type SnapRequestPriority = 'high' | 'low';

export interface SnapTargetRequestParams {
  docKey: string;
  revision: number;
  pageNumber: number;
  getPage: () => Promise<PDFPageProxy>;
  priority: SnapRequestPriority;
}

interface QueuedSnapTask {
  key: string;
  docKey: string;
  revision: number;
  pageNumber: number;
  getPage: () => Promise<PDFPageProxy>;
  priority: SnapRequestPriority;
  cancelled: boolean;
  promise: Promise<PageSnapTargets>;
  resolve: (targets: PageSnapTargets) => void;
}

interface DocProgressTracker {
  revision: number;
  completedPages: Set<number>;
  pendingPages: Set<number>;
  activePageNumber: number | null;
}

type SnapIndexProgressListener = (
  progressByDoc: Record<string, BackgroundSnapIndexProgress>
) => void;

interface SnapCacheEntry {
  key: string;
  docKey: string;
  revision: number;
  pageNumber: number;
  targets: PageSnapTargets;
  byteSize: number;
  lastUsedAt: number;
}

interface SpilledSnapMeta {
  docKey: string;
  revision: number;
  pageNumber: number;
  fileName: string;
}

const cache = new Map<string, SnapCacheEntry>();
const spilledKeys = new Map<string, SpilledSnapMeta>();
const inFlightByKey = new Map<string, QueuedSnapTask>();
const highQueue: QueuedSnapTask[] = [];
const lowQueue: QueuedSnapTask[] = [];
const docTrackers = new Map<string, DocProgressTracker>();
const progressListeners = new Set<SnapIndexProgressListener>();

let maxRamPagesPerDoc = DEFAULT_MAX_RAM_PAGES_PER_DOC;
let ramBytesTotal = 0;
let snapInvalidationEpoch = 0;
let snapOpfsDirPromise: Promise<FileSystemDirectoryHandle | null> | null = null;
let snapOpfsAvailable = true;

let activeTask: QueuedSnapTask | null = null;
let lowIdleHandle: number | null = null;
let lowIdleUsingRic = false;
let highDrainScheduled = false;

function buildCacheKey(docKey: string, revision: number, pageNumber: number): string {
  return `${docKey}:${revision}:${pageNumber}`;
}

function makeSnapOpfsFileName(docKey: string, revision: number, pageNumber: number): string {
  const safeDoc = docKey.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${safeDoc}__r${revision}__p${pageNumber}.json`;
}

function estimateSnapTargetsBytes(targets: PageSnapTargets): number {
  return (
    256 +
    targets.vectorLines.length * 120 +
    targets.textLines.length * 140 +
    targets.textChunks.length * 160
  );
}

async function getSnapOpfsDir(): Promise<FileSystemDirectoryHandle | null> {
  if (!snapOpfsAvailable) return null;
  if (snapOpfsDirPromise) return snapOpfsDirPromise;
  snapOpfsDirPromise = (async () => {
    try {
      if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) {
        snapOpfsAvailable = false;
        return null;
      }
      const root = await navigator.storage.getDirectory();
      return await root.getDirectoryHandle(SNAP_OPFS_DIR_NAME, { create: true });
    } catch {
      snapOpfsAvailable = false;
      return null;
    }
  })();
  return snapOpfsDirPromise;
}

async function spillSnapToOpfs(entry: SnapCacheEntry): Promise<void> {
  const epochAtStart = snapInvalidationEpoch;
  const dir = await getSnapOpfsDir();
  if (!dir || snapInvalidationEpoch !== epochAtStart) return;
  const fileName = makeSnapOpfsFileName(entry.docKey, entry.revision, entry.pageNumber);
  try {
    const json = JSON.stringify(entry.targets);
    const fileHandle = await dir.getFileHandle(fileName, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(json);
    await writable.close();
    if (snapInvalidationEpoch === epochAtStart) {
      spilledKeys.set(entry.key, {
        docKey: entry.docKey,
        revision: entry.revision,
        pageNumber: entry.pageNumber,
        fileName,
      });
    } else {
      try {
        await dir.removeEntry(fileName);
      } catch {
        // ignore
      }
    }
  } catch {
    // OPFS unavailable or quota exceeded — degrade silently to RAM-only eviction
  }
}

async function readSnapFromOpfs(key: string): Promise<PageSnapTargets | null> {
  const meta = spilledKeys.get(key);
  if (!meta) return null;
  const dir = await getSnapOpfsDir();
  if (!dir) {
    spilledKeys.delete(key);
    return null;
  }
  try {
    const fileHandle = await dir.getFileHandle(meta.fileName);
    const file = await fileHandle.getFile();
    const rawText = await file.text();
    if (!rawText) {
      spilledKeys.delete(key);
      return null;
    }
    const parsed = JSON.parse(rawText) as Partial<PageSnapTargets>;
    if (
      !parsed ||
      !Array.isArray(parsed.vectorLines) ||
      !Array.isArray(parsed.textLines) ||
      !Array.isArray(parsed.textChunks)
    ) {
      spilledKeys.delete(key);
      return null;
    }
    return {
      vectorLines: parsed.vectorLines,
      textLines: parsed.textLines,
      textChunks: parsed.textChunks,
    };
  } catch {
    spilledKeys.delete(key);
    return null;
  }
}

async function deleteSnapOpfsFiles(fileNames: string[]): Promise<void> {
  if (fileNames.length === 0) return;
  const dir = await getSnapOpfsDir();
  if (!dir) return;
  await Promise.all(
    fileNames.map(async (name) => {
      try {
        await dir.removeEntry(name);
      } catch {
        // ignore missing file
      }
    })
  );
}

function getOrResetDocTracker(docKey: string, revision: number): DocProgressTracker {
  const existing = docTrackers.get(docKey);
  if (existing && existing.revision === revision) {
    return existing;
  }
  const fresh: DocProgressTracker = {
    revision,
    completedPages: new Set<number>(),
    pendingPages: new Set<number>(),
    activePageNumber: null,
  };
  docTrackers.set(docKey, fresh);
  return fresh;
}

function buildProgressSnapshot(): Record<string, BackgroundSnapIndexProgress> {
  const out: Record<string, BackgroundSnapIndexProgress> = {};
  for (const [docKey, tracker] of docTrackers.entries()) {
    const completed = tracker.completedPages.size;
    const pending = tracker.pendingPages.size;
    const total = completed + pending;
    const isRunning = tracker.activePageNumber !== null || pending > 0;
    out[docKey] = {
      completed,
      total,
      activePageNumber: tracker.activePageNumber,
      isRunning,
    };
  }
  return out;
}

function notifyProgressListeners(): void {
  if (progressListeners.size === 0) return;
  const snapshot = buildProgressSnapshot();
  for (const listener of progressListeners) {
    try {
      listener(snapshot);
    } catch {
      // ignore listener errors
    }
  }
}

function enforceDocRamCap(docKey?: string): void {
  const countsByDoc = new Map<string, SnapCacheEntry[]>();
  for (const entry of cache.values()) {
    if (docKey && entry.docKey !== docKey) continue;
    let list = countsByDoc.get(entry.docKey);
    if (!list) {
      list = [];
      countsByDoc.set(entry.docKey, list);
    }
    list.push(entry);
  }

  for (const list of countsByDoc.values()) {
    if (list.length <= maxRamPagesPerDoc) continue;
    list.sort((a, b) => a.lastUsedAt - b.lastUsedAt);
    const evictCount = list.length - maxRamPagesPerDoc;
    for (let i = 0; i < evictCount; i++) {
      const victim = list[i];
      if (!cache.delete(victim.key)) continue;
      ramBytesTotal = Math.max(0, ramBytesTotal - victim.byteSize);
      void spillSnapToOpfs(victim);
    }
  }
}

function setCacheEntry(
  key: string,
  docKey: string,
  revision: number,
  pageNumber: number,
  targets: PageSnapTargets
): void {
  const prev = cache.get(key);
  if (prev) {
    ramBytesTotal = Math.max(0, ramBytesTotal - prev.byteSize);
    cache.delete(key);
  }
  const byteSize = estimateSnapTargetsBytes(targets);
  cache.set(key, {
    key,
    docKey,
    revision,
    pageNumber,
    targets,
    byteSize,
    lastUsedAt: performance.now(),
  });
  ramBytesTotal += byteSize;
  enforceDocRamCap(docKey);
}

export function setSnapTargetRamPageCap(maxPages: number): void {
  const clamped = Math.max(4, Math.min(48, Math.round(maxPages || DEFAULT_MAX_RAM_PAGES_PER_DOC)));
  if (clamped === maxRamPagesPerDoc) return;
  maxRamPagesPerDoc = clamped;
  enforceDocRamCap();
}

export function evictSnapTargetsForBudget(activeDocKey: string | null): number {
  let freedBytes = 0;
  // First spill all cached snap pages from inactive documents to OPFS
  for (const [key, entry] of Array.from(cache.entries())) {
    if (activeDocKey && entry.docKey === activeDocKey) continue;
    cache.delete(key);
    ramBytesTotal = Math.max(0, ramBytesTotal - entry.byteSize);
    freedBytes += entry.byteSize;
    void spillSnapToOpfs(entry);
  }
  // If still needed, trim active doc down to at most 4 most-recently-used pages
  if (activeDocKey) {
    const activeEntries: SnapCacheEntry[] = [];
    for (const entry of cache.values()) {
      if (entry.docKey === activeDocKey) activeEntries.push(entry);
    }
    if (activeEntries.length > 4) {
      activeEntries.sort((a, b) => a.lastUsedAt - b.lastUsedAt);
      const excess = activeEntries.length - 4;
      for (let i = 0; i < excess; i++) {
        const victim = activeEntries[i];
        if (!cache.delete(victim.key)) continue;
        ramBytesTotal = Math.max(0, ramBytesTotal - victim.byteSize);
        freedBytes += victim.byteSize;
        void spillSnapToOpfs(victim);
      }
    }
  }
  return freedBytes;
}

export function getSnapCacheMemoryStats(): {
  bytes: number;
  cachedPages: number;
  spilledPages: number;
} {
  return {
    bytes: ramBytesTotal,
    cachedPages: cache.size,
    spilledPages: spilledKeys.size,
  };
}

function cancelLowIdleSchedule(): void {
  if (lowIdleHandle === null) return;
  if (lowIdleUsingRic && typeof window !== 'undefined' && typeof window.cancelIdleCallback === 'function') {
    window.cancelIdleCallback(lowIdleHandle);
  } else {
    clearTimeout(lowIdleHandle);
  }
  lowIdleHandle = null;
  lowIdleUsingRic = false;
}

function scheduleDrain(): void {
  if (activeTask) return;

  if (highQueue.length > 0) {
    cancelLowIdleSchedule();
    if (!highDrainScheduled) {
      highDrainScheduled = true;
      queueMicrotask(() => {
        highDrainScheduled = false;
        void drainNextTask();
      });
    }
    return;
  }

  if (lowQueue.length > 0 && lowIdleHandle === null) {
    const runLow = () => {
      lowIdleHandle = null;
      lowIdleUsingRic = false;
      void drainNextTask();
    };
    if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
      lowIdleUsingRic = true;
      lowIdleHandle = window.requestIdleCallback(runLow, { timeout: 250 });
    } else {
      lowIdleUsingRic = false;
      lowIdleHandle = setTimeout(runLow, 35) as unknown as number;
    }
  }
}

function extractErrorMessage(err: unknown): string {
  return err instanceof Error
    ? err.message
    : typeof err === 'string'
    ? err
    : err && typeof err === 'object' && 'message' in err
    ? String((err as { message?: unknown }).message ?? '')
    : String(err ?? '');
}

function isDocClosedOrNotOpenError(err: unknown): boolean {
  const msg = extractErrorMessage(err);
  return /document\s*closed|doc_not_open|revision\s*mismatch/i.test(msg);
}

function parseRegisteredRevisionFromMismatchError(err: unknown): number | null {
  const msg = extractErrorMessage(err);
  if (!/revision\s*mismatch/i.test(msg)) return null;
  const match = msg.match(
    /(?:expected|registered|active|current|doc(?:ument)?\s*(?:has|is)?\s*rev(?:ision)?)\s*[:=#]?\s*(\d+)/i
  );
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

async function drainNextTask(): Promise<void> {
  if (activeTask) return;

  let next: QueuedSnapTask | undefined;
  while (highQueue.length > 0) {
    const candidate = highQueue.shift()!;
    if (!candidate.cancelled) {
      next = candidate;
      break;
    }
  }
  if (!next) {
    while (lowQueue.length > 0) {
      const candidate = lowQueue.shift()!;
      if (!candidate.cancelled) {
        next = candidate;
        break;
      }
    }
  }
  if (!next) {
    return;
  }

  activeTask = next;
  const tracker = docTrackers.get(next.docKey);
  if (tracker && tracker.revision === next.revision) {
    tracker.activePageNumber = next.pageNumber;
    notifyProgressListeners();
  }

  let extracted: PageSnapTargets = EMPTY_SNAP_TARGETS;
  try {
    // Before touching PDF.js / getSharedOperatorList(), check if this page was spilled to OPFS
    let hydratedFromOpfs = false;
    if (!next.cancelled && spilledKeys.has(next.key)) {
      const spilled = await readSnapFromOpfs(next.key);
      if (spilled && !next.cancelled) {
        extracted = spilled;
        hydratedFromOpfs = true;
      }
    }

    if (!hydratedFromOpfs && !next.cancelled) {
      let extractedViaDesktop = false;
      const desktop = getDesktopBridge();
      if (
        desktop?.extractPageVectorLines &&
        (pageRenderCache.isPdfiumAvailable() ||
          pageRenderCache.isPdfiumDocRegistered(next.docKey, next.revision) ||
          Boolean(desktop.openPdfDiskFast || desktop.renderPageRgba))
      ) {
        const extractVectorLines = desktop.extractPageVectorLines;
        const runDesktopExtract = async (rev: number) =>
          Promise.all([
            fetchPageUniversalDataViaDesktop(next.docKey, next.revision, next.pageNumber),
            extractVectorLines({
              docKey: next.docKey,
              revision: rev,
              pageIndex: Math.max(0, next.pageNumber - 1),
              priority: next.priority,
            }),
          ]);

        try {
          let activeRev = pageRenderCache.getPdfiumDocRevision(next.docKey, next.revision);
          await pageRenderCache.waitForPdfiumDocRegistered(next.docKey, activeRev);
          if (next.cancelled) {
            return;
          }
          activeRev = pageRenderCache.getPdfiumDocRevision(next.docKey, next.revision);

          let hubData: Awaited<ReturnType<typeof fetchPageUniversalDataViaDesktop>>;
          let vecRes: Awaited<ReturnType<typeof extractVectorLines>>;
          try {
            [hubData, vecRes] = await runDesktopExtract(activeRev);
          } catch (firstErr) {
            if (next.cancelled) {
              return;
            }
            if (!isDocClosedOrNotOpenError(firstErr)) {
              throw firstErr;
            }

            const cacheRev = pageRenderCache.getPdfiumDocRevision(next.docKey, next.revision);
            const parsedErrRev = parseRegisteredRevisionFromMismatchError(firstErr);
            const latestRev =
              cacheRev !== activeRev
                ? cacheRev
                : parsedErrRev !== null && parsedErrRev !== activeRev
                ? parsedErrRev
                : cacheRev;
            const revChanged = latestRev !== activeRev || latestRev !== next.revision;
            const regSettled = pageRenderCache.isPdfiumDocRegistered(next.docKey, latestRev);

            if (revChanged || !regSettled) {
              await pageRenderCache.waitForPdfiumDocRegistered(next.docKey, latestRev);
              if (next.cancelled) {
                return;
              }
              const settledCacheRev = pageRenderCache.getPdfiumDocRevision(
                next.docKey,
                next.revision
              );
              activeRev =
                settledCacheRev !== activeRev
                  ? settledCacheRev
                  : parsedErrRev !== null && parsedErrRev !== activeRev
                  ? parsedErrRev
                  : settledCacheRev;
              try {
                [hubData, vecRes] = await runDesktopExtract(activeRev);
              } catch (retryErr) {
                if (next.cancelled || isDocClosedOrNotOpenError(retryErr)) {
                  next.cancelled = true;
                  return;
                }
                throw retryErr;
              }
            } else {
              next.cancelled = true;
              return;
            }
          }

          if (vecRes && !next.cancelled) {
            setCachedPageHasImages(
              next.docKey,
              next.revision,
              next.pageNumber,
              Boolean(vecRes.hasImages)
            );
            if (activeRev !== next.revision) {
              setCachedPageHasImages(
                next.docKey,
                activeRev,
                next.pageNumber,
                Boolean(vecRes.hasImages)
              );
            }
            const pageW = Number(vecRes.width) || hubData?.width || 612;
            const pageH = Number(vecRes.height) || hubData?.height || 792;
            extracted = buildPageSnapTargetsFromData({
              pageW,
              pageH,
              textItems: hubData?.textItems ?? [],
              textStyles: hubData?.textStyles,
              vectorLines: Array.isArray(vecRes.vectorLines) ? vecRes.vectorLines : [],
            });
            extractedViaDesktop = true;
          }
        } catch (err) {
          if (next.cancelled || isDocClosedOrNotOpenError(err)) {
            next.cancelled = true;
            return;
          }
          console.warn('[Stage9B] desktop extractPageVectorLines fallback:', err);
        }
      }

      if (!extractedViaDesktop && !next.cancelled) {
        const page = await next.getPage();
        if (!next.cancelled) {
          const hubAwarePage = new Proxy(page, {
            get(target, prop, receiver) {
              if (prop === 'getTextContent') {
                return async () => {
                  const hubData = getPageUniversalData(next.docKey, next.revision, next.pageNumber);
                  if (hubData) {
                    return {
                      items: hubData.textItems.map((it) => ({
                        str: it.str,
                        dir: 'ltr',
                        transform: it.transform,
                        width: it.rawWidth,
                        height: it.height,
                        fontName: it.fontName,
                        hasEOL: it.hasEOL,
                      })),
                      styles: hubData.textStyles || {},
                    };
                  }
                  return target.getTextContent();
                };
              }
              if (prop === 'getOperatorList') {
                return async () => {
                  const opList = await getSharedOperatorList(
                    next.docKey,
                    next.revision,
                    next.pageNumber,
                    target
                  );
                  return opList ?? { fnArray: [], argsArray: [] };
                };
              }
              const value = Reflect.get(target, prop, receiver);
              return typeof value === 'function' ? value.bind(target) : value;
            },
          });
          extracted = await extractPageSnapTargets(hubAwarePage);
        }
      }
    }
  } catch {
    extracted = EMPTY_SNAP_TARGETS;
  } finally {
    activeTask = null;
    if (inFlightByKey.get(next.key) === next) {
      inFlightByKey.delete(next.key);
    }

    const currentTracker = docTrackers.get(next.docKey);
    if (currentTracker && currentTracker.revision === next.revision) {
      if (currentTracker.activePageNumber === next.pageNumber) {
        currentTracker.activePageNumber = null;
      }
      currentTracker.pendingPages.delete(next.pageNumber);
      if (!next.cancelled) {
        currentTracker.completedPages.add(next.pageNumber);
      }
      notifyProgressListeners();
    }

    if (!next.cancelled) {
      if (extracted.vectorLines.length > 0) {
        const verticalBarriers = [];
        for (let i = 0; i < extracted.vectorLines.length; i++) {
          const vl = extracted.vectorLines[i];
          if (vl.source === 'text-grid' || vl.origin === 'text-grid') continue;
          if (vl.orientation !== 'v') continue;
          const y1 = Math.min(vl.startPt, vl.endPt);
          const y2 = Math.max(vl.startPt, vl.endPt);
          if (y2 - y1 < 8) continue;
          verticalBarriers.push({ x: vl.posPt, y1, y2 });
        }
        if (verticalBarriers.length > 0) {
          setPageVerticalBarrierLines(next.docKey, next.revision, next.pageNumber, verticalBarriers);
        }
      }
      setCacheEntry(next.key, next.docKey, next.revision, next.pageNumber, extracted);
      next.resolve(extracted);
    } else {
      next.resolve(EMPTY_SNAP_TARGETS);
    }

    scheduleDrain();
  }
}

export function getCachedSnapTargets(
  docKey: string,
  revision: number,
  pageNumber: number
): PageSnapTargets | null {
  const key = buildCacheKey(docKey, revision, pageNumber);
  const hit = cache.get(key);
  if (!hit) return null;
  hit.lastUsedAt = performance.now();
  cache.delete(key);
  cache.set(key, hit);
  return hit.targets;
}

export function requestSnapTargets(params: SnapTargetRequestParams): Promise<PageSnapTargets> {
  const { docKey, revision, pageNumber, getPage, priority } = params;
  const cached = getCachedSnapTargets(docKey, revision, pageNumber);
  if (cached) {
    const tracker = getOrResetDocTracker(docKey, revision);
    if (!tracker.completedPages.has(pageNumber)) {
      tracker.completedPages.add(pageNumber);
      tracker.pendingPages.delete(pageNumber);
      notifyProgressListeners();
    }
    return Promise.resolve(cached);
  }

  const key = buildCacheKey(docKey, revision, pageNumber);
  const existing = inFlightByKey.get(key);
  if (existing && !existing.cancelled) {
    existing.getPage = getPage;
    if (priority === 'high' && existing.priority === 'low') {
      existing.priority = 'high';
      const lowIdx = lowQueue.indexOf(existing);
      if (lowIdx !== -1) {
        lowQueue.splice(lowIdx, 1);
        highQueue.push(existing);
        scheduleDrain();
      }
    }
    return existing.promise;
  }

  let resolveFn!: (targets: PageSnapTargets) => void;
  const promise = new Promise<PageSnapTargets>((resolve) => {
    resolveFn = resolve;
  });

  const task: QueuedSnapTask = {
    key,
    docKey,
    revision,
    pageNumber,
    getPage,
    priority,
    cancelled: false,
    promise,
    resolve: resolveFn,
  };

  inFlightByKey.set(key, task);
  const tracker = getOrResetDocTracker(docKey, revision);
  if (!tracker.completedPages.has(pageNumber)) {
    tracker.pendingPages.add(pageNumber);
  }
  notifyProgressListeners();

  if (priority === 'high') {
    highQueue.push(task);
  } else {
    lowQueue.push(task);
  }

  scheduleDrain();
  return promise;
}

export function cancelDocSnapTasks(docKey: string): void {
  let changed = false;

  for (let i = highQueue.length - 1; i >= 0; i--) {
    const task = highQueue[i];
    if (task.docKey === docKey) {
      task.cancelled = true;
      highQueue.splice(i, 1);
      if (inFlightByKey.get(task.key) === task) {
        inFlightByKey.delete(task.key);
      }
      task.resolve(EMPTY_SNAP_TARGETS);
      changed = true;
    }
  }

  for (let i = lowQueue.length - 1; i >= 0; i--) {
    const task = lowQueue[i];
    if (task.docKey === docKey) {
      task.cancelled = true;
      lowQueue.splice(i, 1);
      if (inFlightByKey.get(task.key) === task) {
        inFlightByKey.delete(task.key);
      }
      task.resolve(EMPTY_SNAP_TARGETS);
      changed = true;
    }
  }

  if (activeTask && activeTask.docKey === docKey) {
    activeTask.cancelled = true;
    changed = true;
  }

  if (docTrackers.delete(docKey)) {
    changed = true;
  }

  if (changed) {
    notifyProgressListeners();
  }
}

export function invalidateDocSnapTargets(docKey: string): void {
  snapInvalidationEpoch += 1;
  cancelDocSnapTasks(docKey);
  const prefix = `${docKey}:`;
  for (const [key, entry] of Array.from(cache.entries())) {
    if (key.startsWith(prefix)) {
      cache.delete(key);
      ramBytesTotal = Math.max(0, ramBytesTotal - entry.byteSize);
    }
  }
  const filesToDelete: string[] = [];
  for (const [key, meta] of Array.from(spilledKeys.entries())) {
    if (meta.docKey === docKey) {
      spilledKeys.delete(key);
      filesToDelete.push(meta.fileName);
    }
  }
  if (filesToDelete.length > 0) {
    void deleteSnapOpfsFiles(filesToDelete);
  }
}

export function invalidatePageSnapTargets(docKey: string, pageNumbers: number[]): void {
  if (pageNumbers.length === 0) return;
  snapInvalidationEpoch += 1;
  const targetPages = new Set(pageNumbers);
  const prefix = `${docKey}:`;

  for (const [key, entry] of Array.from(cache.entries())) {
    if (!key.startsWith(prefix)) continue;
    if (targetPages.has(entry.pageNumber)) {
      cache.delete(key);
      ramBytesTotal = Math.max(0, ramBytesTotal - entry.byteSize);
    }
  }

  const filesToDelete: string[] = [];
  for (const [key, meta] of Array.from(spilledKeys.entries())) {
    if (meta.docKey === docKey && targetPages.has(meta.pageNumber)) {
      spilledKeys.delete(key);
      filesToDelete.push(meta.fileName);
    }
  }
  if (filesToDelete.length > 0) {
    void deleteSnapOpfsFiles(filesToDelete);
  }

  let changed = false;
  for (let i = highQueue.length - 1; i >= 0; i--) {
    const task = highQueue[i];
    if (task.docKey === docKey && targetPages.has(task.pageNumber)) {
      task.cancelled = true;
      highQueue.splice(i, 1);
      if (inFlightByKey.get(task.key) === task) {
        inFlightByKey.delete(task.key);
      }
      task.resolve(EMPTY_SNAP_TARGETS);
      changed = true;
    }
  }

  for (let i = lowQueue.length - 1; i >= 0; i--) {
    const task = lowQueue[i];
    if (task.docKey === docKey && targetPages.has(task.pageNumber)) {
      task.cancelled = true;
      lowQueue.splice(i, 1);
      if (inFlightByKey.get(task.key) === task) {
        inFlightByKey.delete(task.key);
      }
      task.resolve(EMPTY_SNAP_TARGETS);
      changed = true;
    }
  }

  if (activeTask && activeTask.docKey === docKey && targetPages.has(activeTask.pageNumber)) {
    activeTask.cancelled = true;
    changed = true;
  }

  const tracker = docTrackers.get(docKey);
  if (tracker) {
    for (const p of targetPages) {
      if (tracker.completedPages.delete(p)) changed = true;
      if (tracker.pendingPages.delete(p)) changed = true;
      if (tracker.activePageNumber === p) {
        tracker.activePageNumber = null;
        changed = true;
      }
    }
  }

  if (changed) {
    notifyProgressListeners();
  }
}

export function getSnapIndexProgress(docKey: string): BackgroundSnapIndexProgress {
  const tracker = docTrackers.get(docKey);
  if (!tracker) {
    return {
      completed: 0,
      total: 0,
      activePageNumber: null,
      isRunning: false,
    };
  }
  const completed = tracker.completedPages.size;
  const pending = tracker.pendingPages.size;
  return {
    completed,
    total: completed + pending,
    activePageNumber: tracker.activePageNumber,
    isRunning: tracker.activePageNumber !== null || pending > 0,
  };
}

export function subscribeSnapIndexProgress(listener: SnapIndexProgressListener): () => void {
  progressListeners.add(listener);
  listener(buildProgressSnapshot());
  return () => {
    progressListeners.delete(listener);
  };
}
