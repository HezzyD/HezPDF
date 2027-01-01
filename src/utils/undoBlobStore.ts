/**
 * OPFS-Primary + IndexedDB-Fallback Scratch Disk Store for structural PDF undo/redo snapshots.
 * Keeps heavy PDF binary snapshots off the JS heap so Ctrl+Z / Ctrl+Y can revert or replay
 * structural PDF operations (Delete, Insert, Reorder, Rotate, Deskew) without holding multiple
 * full PDF Uint8Array copies in RAM.
 */

import { getDesktopBridge } from './desktopBridge';

const OPFS_SUBDIR_NAME = 'hezpdf_undo_blobs';
const IDB_NAME = 'hezpdf_undo_blobs_db';
const IDB_VERSION = 1;
const IDB_STORE_NAME = 'blobs';

const SESSION_BOOT_MS = Date.now();
const liveSessionKeys = new Set<string>();

const MEMORY_CACHE_MAX_ENTRIES = 3;
const MEMORY_CACHE_MAX_BYTES = 350 * 1024 * 1024;
const BACKGROUND_PERSIST_THRESHOLD_BYTES = 8 * 1024 * 1024;

const memoryUndoCache = new Map<string, Uint8Array>();
const rustResidentKeys = new Set<string>();
let memoryUndoCacheBytes = 0;
const pendingWrites = new Map<string, Promise<void>>();

let opfsAvailable = true;
let opfsDirPromise: Promise<FileSystemDirectoryHandle | null> | null = null;
let idbUsedInSession = false;

function evictMemoryCacheKey(blobKey: string): void {
  const existing = memoryUndoCache.get(blobKey);
  if (existing) {
    memoryUndoCache.delete(blobKey);
    memoryUndoCacheBytes = Math.max(0, memoryUndoCacheBytes - existing.byteLength);
  }
}

function setMemoryCacheEntry(blobKey: string, bytes: Uint8Array): void {
  evictMemoryCacheKey(blobKey);
  if (bytes.byteLength > MEMORY_CACHE_MAX_BYTES) {
    return;
  }
  while (
    memoryUndoCache.size >= MEMORY_CACHE_MAX_ENTRIES ||
    (memoryUndoCache.size > 0 && memoryUndoCacheBytes + bytes.byteLength > MEMORY_CACHE_MAX_BYTES)
  ) {
    const oldestKey = memoryUndoCache.keys().next().value;
    if (oldestKey === undefined) break;
    evictMemoryCacheKey(oldestKey);
  }
  memoryUndoCache.set(blobKey, bytes);
  memoryUndoCacheBytes += bytes.byteLength;
}

interface UndoBlobIdbRecord {
  blobKey: string;
  bytes: ArrayBuffer;
  createdAt: number;
}

/**
 * Generates a unique scratch-store key following the exact format:
 * "undo_" + tabId + "_" + Date.now() + "_" + randomSuffix
 */
export function makeUndoBlobKey(tabId: string): string {
  const randomSuffix = Math.random().toString(36).slice(2, 10);
  return `undo_${tabId}_${Date.now()}_${randomSuffix}`;
}

export function markRustUndoSnapshot(blobKey: string): void {
  if (!blobKey) return;
  liveSessionKeys.add(blobKey);
  rustResidentKeys.add(blobKey);
}

export function isRustUndoSnapshot(blobKey: string): boolean {
  if (!blobKey) return false;
  return rustResidentKeys.has(blobKey);
}

function isQuotaError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = (err as { name?: string }).name || '';
  const message = (err as { message?: string }).message || '';
  return (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    /quota/i.test(message)
  );
}

function extractBlobTimestamp(blobKey: string): number | null {
  // Format: undo_<tabId>_<timestamp>_<randomSuffix>
  if (!blobKey.startsWith('undo_')) return null;
  const parts = blobKey.split('_');
  if (parts.length < 4) return null;
  const tsPart = parts[parts.length - 2];
  const parsed = Number(tsPart);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

async function getOpfsDir(): Promise<FileSystemDirectoryHandle | null> {
  if (!opfsAvailable) return null;
  if (opfsDirPromise) return opfsDirPromise;

  opfsDirPromise = (async () => {
    try {
      if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) {
        opfsAvailable = false;
        return null;
      }
      const root = await navigator.storage.getDirectory();
      const subDir = await root.getDirectoryHandle(OPFS_SUBDIR_NAME, { create: true });
      return subDir;
    } catch {
      opfsAvailable = false;
      return null;
    }
  })();

  return opfsDirPromise;
}

function openIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE_NAME)) {
          db.createObjectStore(IDB_STORE_NAME, { keyPath: 'blobKey' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function putInIdb(blobKey: string, bytes: Uint8Array): Promise<boolean> {
  const db = await openIdb();
  if (!db) return false;
  try {
    // Copy exact slice into an owned ArrayBuffer so subarrays don't retain larger parent buffers
    const ownedBuffer = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(ownedBuffer).set(bytes);
    const ok = await new Promise<boolean>((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE_NAME, 'readwrite');
        const store = tx.objectStore(IDB_STORE_NAME);
        const record: UndoBlobIdbRecord = {
          blobKey,
          bytes: ownedBuffer,
          createdAt: Date.now(),
        };
        store.put(record);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
    if (ok) {
      idbUsedInSession = true;
    }
    return ok;
  } catch {
    return false;
  } finally {
    try {
      db.close();
    } catch {
      // ignore
    }
  }
}

async function getFromIdb(blobKey: string): Promise<Uint8Array | null> {
  const db = await openIdb();
  if (!db) return null;
  try {
    return await new Promise<Uint8Array | null>((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE_NAME, 'readonly');
        const req = tx.objectStore(IDB_STORE_NAME).get(blobKey);
        req.onsuccess = () => {
          const rec = req.result as UndoBlobIdbRecord | Uint8Array | ArrayBuffer | undefined;
          if (!rec) {
            resolve(null);
            return;
          }
          if (rec instanceof Uint8Array) {
            resolve(new Uint8Array(rec));
            return;
          }
          if (rec instanceof ArrayBuffer) {
            resolve(new Uint8Array(rec));
            return;
          }
          if (rec.bytes instanceof ArrayBuffer) {
            resolve(new Uint8Array(rec.bytes));
            return;
          }
          if ((rec.bytes as unknown) instanceof Uint8Array) {
            resolve(new Uint8Array(rec.bytes as unknown as Uint8Array));
            return;
          }
          resolve(null);
        };
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  } catch {
    return null;
  } finally {
    try {
      db.close();
    } catch {
      // ignore
    }
  }
}

async function deleteKeysFromIdb(keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  const db = await openIdb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE_NAME, 'readwrite');
        const store = tx.objectStore(IDB_STORE_NAME);
        for (let i = 0; i < keys.length; i++) {
          store.delete(keys[i]);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  } catch {
    // ignore
  } finally {
    try {
      db.close();
    } catch {
      // ignore
    }
  }
}

async function listKeysFromIdb(): Promise<string[]> {
  const db = await openIdb();
  if (!db) return [];
  try {
    return await new Promise<string[]>((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE_NAME, 'readonly');
        const req = tx.objectStore(IDB_STORE_NAME).getAllKeys();
        req.onsuccess = () => {
          const raw = (req.result || []) as unknown[];
          resolve(raw.filter((k): k is string => typeof k === 'string'));
        };
        req.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });
  } catch {
    return [];
  } finally {
    try {
      db.close();
    } catch {
      // ignore
    }
  }
}

async function listKeysFromOpfs(dir: FileSystemDirectoryHandle): Promise<string[]> {
  const names: string[] = [];
  try {
    const iterable = dir as FileSystemDirectoryHandle & {
      keys?: () => AsyncIterableIterator<string>;
      entries?: () => AsyncIterableIterator<[string, FileSystemHandle]>;
    };
    if (typeof iterable.keys === 'function') {
      for await (const key of iterable.keys()) {
        if (typeof key === 'string') names.push(key);
      }
    } else if (typeof iterable.entries === 'function') {
      for await (const [name] of iterable.entries()) {
        if (typeof name === 'string') names.push(name);
      }
    }
  } catch {
    // ignore enumeration error
  }
  return names;
}

async function persistUndoBlobToDisk(
  blobKey: string,
  bytes: Uint8Array,
  onError?: (error: unknown) => void
): Promise<void> {
  // 1. Primary backend: OPFS
  const dir = await getOpfsDir();
  if (dir) {
    let writable: FileSystemWritableFileStream | null = null;
    try {
      const fileHandle = await dir.getFileHandle(blobKey, { create: true });
      writable = await fileHandle.createWritable();
      await writable.write(bytes as unknown as BufferSource);
      await writable.close();
      writable = null;
      // If the key was deleted while this background write was in flight, clean up the file
      if (!liveSessionKeys.has(blobKey)) {
        try {
          await dir.removeEntry(blobKey);
        } catch {
          // ignore
        }
      }
      return;
    } catch (opfsErr) {
      if (writable) {
        try {
          await writable.abort();
        } catch {
          // ignore
        }
      }
      // Clean up partial file if created
      try {
        await dir.removeEntry(blobKey);
      } catch {
        // ignore
      }
      if (isQuotaError(opfsErr)) {
        onError?.(opfsErr);
        return;
      }
      // OPFS write unsupported (e.g., restricted iframe / older Safari) -> fall back to IndexedDB
      opfsAvailable = false;
      opfsDirPromise = null;
    }
  }

  // 2. Fallback backend: IndexedDB
  if (!liveSessionKeys.has(blobKey)) return;
  try {
    const saved = await putInIdb(blobKey, bytes);
    if (saved) {
      if (!liveSessionKeys.has(blobKey)) {
        try {
          await deleteKeysFromIdb([blobKey]);
        } catch {
          // ignore
        }
      }
      return;
    }
    onError?.(new Error('Could not persist structural undo snapshot to storage.'));
  } catch (idbErr) {
    onError?.(idbErr);
  }
}

/**
 * Persists a binary PDF undo snapshot to an in-memory LRU cache and OPFS (primary) with
 * transparent IndexedDB fallback. Large blobs (>= 8 MB) persist to disk asynchronously in
 * the background so structural PDF ops return immediately without blocking on OPFS I/O.
 * Never throws on disk quota or storage errors; reports failures via optional onError callback.
 */
export async function putUndoBlob(
  blobKey: string,
  bytes: Uint8Array,
  onError?: (error: unknown) => void
): Promise<void> {
  if (!blobKey || !bytes || bytes.byteLength === 0) return;

  liveSessionKeys.add(blobKey);
  setMemoryCacheEntry(blobKey, bytes);

  const writePromise = persistUndoBlobToDisk(blobKey, bytes, onError).finally(() => {
    if (pendingWrites.get(blobKey) === writePromise) {
      pendingWrites.delete(blobKey);
    }
  });
  pendingWrites.set(blobKey, writePromise);

  if (bytes.byteLength >= BACKGROUND_PERSIST_THRESHOLD_BYTES) {
    void writePromise;
    return;
  }

  await writePromise;
}

/**
 * Reads a binary PDF undo snapshot from the in-memory LRU cache (instant), or from
 * OPFS (primary) / IndexedDB (fallback), awaiting any in-flight background write first.
 */
export async function getUndoBlob(blobKey: string): Promise<Uint8Array | null> {
  if (!blobKey) return null;

  const cached = memoryUndoCache.get(blobKey);
  if (cached) {
    memoryUndoCache.delete(blobKey);
    memoryUndoCache.set(blobKey, cached);
    return cached;
  }

  const inFlight = pendingWrites.get(blobKey);
  if (inFlight) {
    try {
      await inFlight;
    } catch {
      // ignore write failure and still attempt read
    }
    const cachedAfterWait = memoryUndoCache.get(blobKey);
    if (cachedAfterWait) {
      memoryUndoCache.delete(blobKey);
      memoryUndoCache.set(blobKey, cachedAfterWait);
      return cachedAfterWait;
    }
  }

  const dir = await getOpfsDir();
  if (dir) {
    try {
      const fileHandle = await dir.getFileHandle(blobKey);
      const file = await fileHandle.getFile();
      if (file && file.size > 0) {
        const buf = await file.arrayBuffer();
        return new Uint8Array(buf);
      }
    } catch {
      // Not found in OPFS or OPFS error — try IDB fallback below
    }
  }

  try {
    return await getFromIdb(blobKey);
  } catch {
    return null;
  }
}

/**
 * Deletes a single undo snapshot blob from scratch storage and memory cache.
 */
export async function deleteUndoBlob(blobKey: string): Promise<void> {
  if (!blobKey) return;
  liveSessionKeys.delete(blobKey);
  evictMemoryCacheKey(blobKey);
  pendingWrites.delete(blobKey);

  if (rustResidentKeys.has(blobKey)) {
    rustResidentKeys.delete(blobKey);
    void getDesktopBridge()
      ?.structuralDeleteSnapshots?.([blobKey])
      .catch(() => {
        // ignore Rust snapshot cleanup error
      });
    return;
  }

  const dir = await getOpfsDir();
  if (dir) {
    try {
      await dir.removeEntry(blobKey);
    } catch {
      // ignore missing file
    }
  }

  if (idbUsedInSession || !opfsAvailable) {
    try {
      await deleteKeysFromIdb([blobKey]);
    } catch {
      // ignore
    }
  }
}

/**
 * Deletes multiple undo snapshot blobs from scratch storage and memory cache.
 */
export async function deleteUndoBlobs(blobKeys: string[]): Promise<void> {
  if (!blobKeys || blobKeys.length === 0) return;
  const uniqueKeys = Array.from(new Set(blobKeys.filter(Boolean)));
  if (uniqueKeys.length === 0) return;

  const rustKeysToDelete: string[] = [];
  const diskKeys: string[] = [];
  for (let i = 0; i < uniqueKeys.length; i++) {
    const key = uniqueKeys[i];
    liveSessionKeys.delete(key);
    evictMemoryCacheKey(key);
    pendingWrites.delete(key);
    if (rustResidentKeys.has(key)) {
      rustResidentKeys.delete(key);
      rustKeysToDelete.push(key);
    } else {
      diskKeys.push(key);
    }
  }

  if (rustKeysToDelete.length > 0) {
    void getDesktopBridge()
      ?.structuralDeleteSnapshots?.(rustKeysToDelete)
      .catch(() => {
        // ignore Rust snapshot cleanup error
      });
  }

  if (diskKeys.length === 0) return;

  const dir = await getOpfsDir();
  if (dir) {
    await Promise.all(
      diskKeys.map(async (key) => {
        try {
          await dir.removeEntry(key);
        } catch {
          // ignore missing file
        }
      })
    );
  }

  if (idbUsedInSession || !opfsAvailable) {
    try {
      await deleteKeysFromIdb(diskKeys);
    } catch {
      // ignore
    }
  }
}

/**
 * Deletes all undo snapshot blobs belonging to a specific tab
 * (matching both "undo_" + tabId + "_" and "flat_undo_" + tabId + "_").
 */
export async function deleteUndoBlobsForTab(tabId: string): Promise<void> {
  if (!tabId) return;
  const prefix = `undo_${tabId}_`;
  const flatPrefix = `flat_undo_${tabId}_`;
  const matchesTab = (key: string): boolean =>
    key.startsWith(prefix) || key.startsWith(flatPrefix);

  for (const key of Array.from(liveSessionKeys)) {
    if (matchesTab(key)) {
      liveSessionKeys.delete(key);
    }
  }
  for (const key of Array.from(memoryUndoCache.keys())) {
    if (matchesTab(key)) {
      evictMemoryCacheKey(key);
    }
  }
  for (const key of Array.from(pendingWrites.keys())) {
    if (matchesTab(key)) {
      pendingWrites.delete(key);
    }
  }
  const matchingRustKeys: string[] = [];
  for (const key of Array.from(rustResidentKeys)) {
    if (matchesTab(key)) {
      rustResidentKeys.delete(key);
      matchingRustKeys.push(key);
    }
  }
  if (matchingRustKeys.length > 0) {
    void getDesktopBridge()
      ?.structuralDeleteSnapshots?.(matchingRustKeys)
      .catch(() => {
        // ignore Rust snapshot cleanup error
      });
  }

  const dir = await getOpfsDir();
  if (dir) {
    try {
      const names = await listKeysFromOpfs(dir);
      const matching = names.filter((n) => matchesTab(n));
      if (matching.length > 0) {
        await Promise.all(
          matching.map(async (name) => {
            try {
              await dir.removeEntry(name);
            } catch {
              // ignore
            }
          })
        );
      }
    } catch {
      // ignore
    }
  }

  try {
    const idbKeys = await listKeysFromIdb();
    const matchingIdb = idbKeys.filter((k) => matchesTab(k));
    if (matchingIdb.length > 0) {
      await deleteKeysFromIdb(matchingIdb);
    }
  } catch {
    // ignore
  }
}

/**
 * Sweeps orphaned undo blobs left behind by closed tabs or a prior browser crash/session.
 * Called once on app startup after workspace tabs hydrate.
 */
export async function sweepStaleUndoBlobs(activeTabIds: string[]): Promise<void> {
  const activePrefixes = activeTabIds
    .filter(Boolean)
    .flatMap((id) => [`undo_${id}_`, `flat_undo_${id}_`]);

  const shouldDeleteKey = (key: string): boolean => {
    if (liveSessionKeys.has(key)) return false;
    const belongsToActiveTab = activePrefixes.some((prefix) => key.startsWith(prefix));
    if (!belongsToActiveTab) return true;
    // Even if the tab ID was restored from IndexedDB workspace persistence, undo stacks
    // are session-scoped and not restored across reloads — delete prior-session crash leftovers.
    const ts = extractBlobTimestamp(key);
    if (ts !== null && ts < SESSION_BOOT_MS) {
      return true;
    }
    return false;
  };

  const dir = await getOpfsDir();
  if (dir) {
    try {
      const names = await listKeysFromOpfs(dir);
      const staleOpfs = names.filter(shouldDeleteKey);
      if (staleOpfs.length > 0) {
        await Promise.all(
          staleOpfs.map(async (name) => {
            try {
              await dir.removeEntry(name);
            } catch {
              // ignore
            }
          })
        );
      }
    } catch {
      // ignore
    }
  }

  try {
    const idbKeys = await listKeysFromIdb();
    const staleIdb = idbKeys.filter(shouldDeleteKey);
    if (staleIdb.length > 0) {
      await deleteKeysFromIdb(staleIdb);
    }
  } catch {
    // ignore
  }
}
