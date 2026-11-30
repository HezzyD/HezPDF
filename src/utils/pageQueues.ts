import { PageQueue } from '../types/pdf';

interface SaveFilePickerOptionsLite {
  suggestedName?: string;
  types?: Array<{
    description?: string;
    accept: Record<string, string[]>;
  }>;
}

interface WritableFileStreamLite {
  write: (data: Uint8Array | Blob | string) => Promise<void>;
  close: () => Promise<void>;
}

interface FileHandleLite {
  createWritable: () => Promise<WritableFileStreamLite>;
}

interface DirectoryHandleLite {
  getDirectoryHandle: (name: string, options?: { create?: boolean }) => Promise<DirectoryHandleLite>;
}

interface FileSystemAccessWindow extends Window {
  showSaveFilePicker?: (options?: SaveFilePickerOptionsLite) => Promise<FileHandleLite>;
  showDirectoryPicker?: (options?: { mode?: 'read' | 'readwrite' }) => Promise<DirectoryHandleLite>;
}

export function normalizeQueuePages(pages: number[], maxPages?: number): number[] {
  if (!Array.isArray(pages) || pages.length === 0) return [];
  const limit =
    typeof maxPages === 'number' && Number.isFinite(maxPages) && maxPages >= 1
      ? Math.floor(maxPages)
      : Infinity;
  const seen = new Set<number>();
  const result: number[] = [];
  for (let i = 0; i < pages.length; i++) {
    const raw = pages[i];
    if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
    const p = Math.floor(raw);
    if (p < 1 || p > limit || seen.has(p)) continue;
    seen.add(p);
    result.push(p);
  }
  result.sort((a, b) => a - b);
  return result;
}

export function sanitizePageQueues(queues: unknown, maxPages?: number): PageQueue[] {
  if (!Array.isArray(queues)) return [];
  const now = Date.now();
  const seenIds = new Set<string>();
  const sanitized: PageQueue[] = [];
  for (let i = 0; i < queues.length; i++) {
    const raw = queues[i] as Partial<PageQueue> | null | undefined;
    if (!raw || typeof raw !== 'object') continue;
    const id =
      typeof raw.id === 'string' && raw.id.trim()
        ? raw.id.trim()
        : `pq-${now}-${i}-${Math.random().toString(36).slice(2, 6)}`;
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    const name =
      typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : `Queue ${sanitized.length + 1}`;
    const pages = normalizeQueuePages(Array.isArray(raw.pages) ? raw.pages : [], maxPages);
    const createdAt =
      typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : now;
    const updatedAt =
      typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : createdAt;
    sanitized.push({
      id,
      name,
      pages,
      createdAt,
      updatedAt,
    });
  }
  return sanitized;
}

/**
 * Formats 1-based page numbers into compact, no-space printer-ready ranges
 * (e.g. [1,3,4,5,7,9,10] -> "1,3-5,7,9-10").
 */
export function formatPageRange(pages: number[]): string {
  const sorted = normalizeQueuePages(pages);
  if (sorted.length === 0) return '';

  const parts: string[] = [];
  let start = sorted[0];
  let end = sorted[0];

  for (let i = 1; i < sorted.length; i++) {
    const curr = sorted[i];
    if (curr === end + 1) {
      end = curr;
    } else {
      parts.push(start === end ? `${start}` : `${start}-${end}`);
      start = curr;
      end = curr;
    }
  }
  parts.push(start === end ? `${start}` : `${start}-${end}`);
  return parts.join(',');
}

export function buildQueueArtifactName(queueName: string, pages: number[]): string {
  const sanitizedName = (queueName || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.+$/g, '')
    .trim();
  const baseName = sanitizedName || 'Page Queue';
  const rangeStr = formatPageRange(pages);
  if (!rangeStr) return baseName;
  return `${baseName} ${rangeStr}`;
}

function downloadEmptyTextFileFallback(fileName: string): void {
  const blob = new Blob([new Uint8Array(0)], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function saveEmptyQueueTextFile(
  queueName: string,
  pages: number[]
): Promise<'saved' | 'downloaded' | 'cancelled'> {
  const suggestedName = `${buildQueueArtifactName(queueName, pages)}.txt`;
  const win = typeof window !== 'undefined' ? (window as FileSystemAccessWindow) : null;

  if (win && typeof win.showSaveFilePicker === 'function') {
    try {
      const handle = await win.showSaveFilePicker({
        suggestedName,
        types: [
          {
            description: 'Text Document',
            accept: { 'text/plain': ['.txt'] },
          },
        ],
      });
      const writable = await handle.createWritable();
      await writable.write(new Uint8Array(0));
      await writable.close();
      return 'saved';
    } catch (err) {
      const errName = (err as { name?: string })?.name;
      if (errName === 'AbortError') {
        return 'cancelled';
      }
      // Fall back to direct 0-byte download when blocked by iframe SecurityError / NotAllowedError
      downloadEmptyTextFileFallback(suggestedName);
      return 'downloaded';
    }
  }

  downloadEmptyTextFileFallback(suggestedName);
  return 'downloaded';
}

export async function createEmptyQueueFolder(
  queueName: string,
  pages: number[]
): Promise<{ status: 'created' | 'unsupported' | 'cancelled'; folderName: string }> {
  const folderName = buildQueueArtifactName(queueName, pages);
  const win = typeof window !== 'undefined' ? (window as FileSystemAccessWindow) : null;

  if (!win || typeof win.showDirectoryPicker !== 'function') {
    return { status: 'unsupported', folderName };
  }

  try {
    const dirHandle = await win.showDirectoryPicker({ mode: 'readwrite' });
    await dirHandle.getDirectoryHandle(folderName, { create: true });
    return { status: 'created', folderName };
  } catch (err) {
    const errName = (err as { name?: string })?.name;
    if (errName === 'AbortError') {
      return { status: 'cancelled', folderName };
    }
    return { status: 'unsupported', folderName };
  }
}

export function shiftPageQueuesOnInsert(
  queues: PageQueue[],
  insertAtPage: number,
  insertedCount: number
): PageQueue[] {
  if (!queues || queues.length === 0 || insertedCount <= 0) return queues || [];
  const now = Date.now();
  return queues.map((q) => {
    let changed = false;
    const nextPages = q.pages.map((p) => {
      if (p >= insertAtPage) {
        changed = true;
        return p + insertedCount;
      }
      return p;
    });
    if (!changed) return q;
    return {
      ...q,
      pages: normalizeQueuePages(nextPages),
      updatedAt: now,
    };
  });
}

export function shiftPageQueuesOnDelete(
  queues: PageQueue[],
  deletedPages: number[]
): PageQueue[] {
  if (!queues || queues.length === 0 || deletedPages.length === 0) return queues || [];
  const deleteSet = new Set(deletedPages);
  const sortedDeleted = Array.from(deleteSet).sort((a, b) => a - b);
  const now = Date.now();

  return queues.map((q) => {
    let changed = false;
    const nextPages: number[] = [];
    for (let i = 0; i < q.pages.length; i++) {
      const p = q.pages[i];
      if (deleteSet.has(p)) {
        changed = true;
        continue;
      }
      let deletedBefore = 0;
      for (let j = 0; j < sortedDeleted.length; j++) {
        if (sortedDeleted[j] < p) deletedBefore++;
        else break;
      }
      if (deletedBefore > 0) changed = true;
      nextPages.push(p - deletedBefore);
    }
    if (!changed) return q;
    return {
      ...q,
      pages: normalizeQueuePages(nextPages),
      updatedAt: now,
    };
  });
}

export function remapPageQueuesOnReorder(
  queues: PageQueue[],
  pageMap: Map<number, number>
): PageQueue[] {
  if (!queues || queues.length === 0 || pageMap.size === 0) return queues || [];
  const now = Date.now();
  return queues.map((q) => {
    const nextPages: number[] = [];
    for (let i = 0; i < q.pages.length; i++) {
      const mapped = pageMap.get(q.pages[i]);
      if (mapped !== undefined) {
        nextPages.push(mapped);
      }
    }
    const normalized = normalizeQueuePages(nextPages);
    const same =
      normalized.length === q.pages.length &&
      normalized.every((p, idx) => p === q.pages[idx]);
    if (same) return q;
    return {
      ...q,
      pages: normalized,
      updatedAt: now,
    };
  });
}

export function remapPageQueuesOnExtract(
  queues: PageQueue[],
  pageMap: Map<number, number>
): PageQueue[] {
  if (!queues || queues.length === 0 || pageMap.size === 0) return [];
  const now = Date.now();
  const remapped: PageQueue[] = [];
  for (let i = 0; i < queues.length; i++) {
    const q = queues[i];
    const nextPages: number[] = [];
    for (let j = 0; j < q.pages.length; j++) {
      const mapped = pageMap.get(q.pages[j]);
      if (mapped !== undefined) {
        nextPages.push(mapped);
      }
    }
    const normalized = normalizeQueuePages(nextPages);
    if (normalized.length > 0) {
      remapped.push({
        ...q,
        pages: normalized,
        updatedAt: now,
      });
    }
  }
  return remapped;
}
