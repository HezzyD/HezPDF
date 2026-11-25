import type { PDFPageProxy } from 'pdfjs-dist';
import type { BackgroundSnapIndexProgress, PageSnapTargets } from '../types/pdf';
import { extractPageSnapTargets } from './snapEngine';

const MAX_CACHED_PAGES = 160;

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

const cache = new Map<string, PageSnapTargets>();
const inFlightByKey = new Map<string, QueuedSnapTask>();
const highQueue: QueuedSnapTask[] = [];
const lowQueue: QueuedSnapTask[] = [];
const docTrackers = new Map<string, DocProgressTracker>();
const progressListeners = new Set<SnapIndexProgressListener>();

let activeTask: QueuedSnapTask | null = null;
let lowIdleHandle: number | null = null;
let lowIdleUsingRic = false;
let highDrainScheduled = false;

function buildCacheKey(docKey: string, revision: number, pageNumber: number): string {
  return `${docKey}:${revision}:${pageNumber}`;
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

function setCacheEntry(key: string, targets: PageSnapTargets): void {
  if (cache.has(key)) {
    cache.delete(key);
  }
  cache.set(key, targets);
  while (cache.size > MAX_CACHED_PAGES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    cache.delete(oldestKey);
  }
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
    const page = await next.getPage();
    if (!next.cancelled) {
      extracted = await extractPageSnapTargets(page);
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
      setCacheEntry(next.key, extracted);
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
  // Refresh LRU recency
  cache.delete(key);
  cache.set(key, hit);
  return hit;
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
  cancelDocSnapTasks(docKey);
  const prefix = `${docKey}:`;
  for (const key of Array.from(cache.keys())) {
    if (key.startsWith(prefix)) {
      cache.delete(key);
    }
  }
}

export function invalidatePageSnapTargets(docKey: string, pageNumbers: number[]): void {
  if (pageNumbers.length === 0) return;
  const targetPages = new Set(pageNumbers);
  const prefix = `${docKey}:`;

  for (const key of Array.from(cache.keys())) {
    if (!key.startsWith(prefix)) continue;
    const lastColon = key.lastIndexOf(':');
    const pageNum = Number(key.slice(lastColon + 1));
    if (targetPages.has(pageNum)) {
      cache.delete(key);
    }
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
