import { ImportedPageGroup } from '../types/pdf';

function makeGroupId(prefix = 'grp'): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function makePageId(groupId: string, index: number): string {
  return `${groupId}-pg-${index}-${Math.random().toString(36).slice(2, 6)}`;
}

export function finalizePageGroup(
  group: ImportedPageGroup
): ImportedPageGroup {
  const paired = group.pageNumbers.map((pageNumber, idx) => ({
    pageNumber,
    pageId: group.pageIds?.[idx] || makePageId(group.id, idx),
  }));
  const seen = new Set<number>();
  const dedupedSorted = paired
    .filter((item) => Number.isFinite(item.pageNumber) && item.pageNumber >= 1)
    .sort((a, b) => a.pageNumber - b.pageNumber)
    .filter((item) => {
      if (seen.has(item.pageNumber)) return false;
      seen.add(item.pageNumber);
      return true;
    });

  const pageNumbers = dedupedSorted.map((item) => item.pageNumber);
  const pageIds = dedupedSorted.map((item) => item.pageId);
  const startPage = pageNumbers.length > 0 ? pageNumbers[0] : 0;
  const endPage = pageNumbers.length > 0 ? pageNumbers[pageNumbers.length - 1] : 0;

  return {
    ...group,
    pageCount: pageNumbers.length,
    startPage,
    endPage,
    pageNumbers,
    pageIds,
  };
}

export function createPageGroupFromRange(params: {
  id?: string;
  fileName: string;
  startPage: number;
  pageCount: number;
  insertedAt?: number;
  isPinned?: boolean;
  isBaseDocument?: boolean;
}): ImportedPageGroup {
  const safeCount = Math.max(0, Math.floor(params.pageCount));
  const safeStart = Math.max(1, Math.floor(params.startPage));
  const id = params.id || makeGroupId(params.isBaseDocument ? 'base' : 'imp');
  const pageNumbers = Array.from({ length: safeCount }, (_, i) => safeStart + i);
  const pageIds = pageNumbers.map((_, i) => makePageId(id, i));

  return finalizePageGroup({
    id,
    fileName: params.fileName || 'Document.pdf',
    pageCount: safeCount,
    startPage: safeCount > 0 ? safeStart : 0,
    endPage: safeCount > 0 ? safeStart + safeCount - 1 : 0,
    pageNumbers,
    pageIds,
    insertedAt: params.insertedAt ?? Date.now(),
    isPinned: Boolean(params.isPinned),
    isBaseDocument: Boolean(params.isBaseDocument),
  });
}

/**
 * Normalizes ImportedPageGroup[] so every valid page 1..totalPages belongs to
 * an identifiable group and out-of-range/duplicate pages are pruned cleanly.
 */
export function normalizeImportedPageGroups(
  groups: ImportedPageGroup[] | undefined,
  totalPages: number,
  fallbackFileName: string,
  fallbackTimestamp = Date.now()
): ImportedPageGroup[] {
  const safeTotal = Math.max(0, Math.floor(totalPages));
  if (safeTotal === 0) return [];

  if (!groups || groups.length === 0) {
    return [
      createPageGroupFromRange({
        fileName: fallbackFileName || 'Document.pdf',
        startPage: 1,
        pageCount: safeTotal,
        insertedAt: fallbackTimestamp,
        isBaseDocument: true,
        isPinned: false,
      }),
    ];
  }

  const assignedPages = new Set<number>();
  const normalized: ImportedPageGroup[] = [];

  for (const raw of groups) {
    if (!raw) continue;
    const rawPages =
      Array.isArray(raw.pageNumbers) && raw.pageNumbers.length > 0
        ? raw.pageNumbers
        : raw.startPage >= 1 && raw.endPage >= raw.startPage
        ? Array.from(
            { length: raw.endPage - raw.startPage + 1 },
            (_, i) => raw.startPage + i
          )
        : [];

    const nextPageNumbers: number[] = [];
    const nextPageIds: string[] = [];
    const groupId = raw.id || makeGroupId();

    rawPages.forEach((p, idx) => {
      const pageNum = Math.floor(p);
      if (pageNum >= 1 && pageNum <= safeTotal && !assignedPages.has(pageNum)) {
        assignedPages.add(pageNum);
        nextPageNumbers.push(pageNum);
        nextPageIds.push(raw.pageIds?.[idx] || makePageId(groupId, idx));
      }
    });

    if (nextPageNumbers.length > 0) {
      normalized.push(
        finalizePageGroup({
          id: groupId,
          fileName: raw.fileName || fallbackFileName || 'Document.pdf',
          pageCount: nextPageNumbers.length,
          startPage: nextPageNumbers[0],
          endPage: nextPageNumbers[nextPageNumbers.length - 1],
          pageNumbers: nextPageNumbers,
          pageIds: nextPageIds,
          insertedAt: typeof raw.insertedAt === 'number' ? raw.insertedAt : fallbackTimestamp,
          isPinned: Boolean(raw.isPinned),
          isBaseDocument: Boolean(raw.isBaseDocument),
          ...(raw.stackId ? { stackId: raw.stackId } : {}),
        })
      );
    }
  }

  const unassigned: number[] = [];
  for (let p = 1; p <= safeTotal; p++) {
    if (!assignedPages.has(p)) {
      unassigned.push(p);
    }
  }

  if (unassigned.length > 0) {
    if (normalized.length === 0) {
      normalized.push(
        createPageGroupFromRange({
          fileName: fallbackFileName || 'Document.pdf',
          startPage: 1,
          pageCount: safeTotal,
          insertedAt: fallbackTimestamp,
          isBaseDocument: true,
        })
      );
    } else {
      const targetIdx = normalized.findIndex((g) => g.isBaseDocument);
      const attachIdx = targetIdx !== -1 ? targetIdx : 0;
      const target = normalized[attachIdx];
      normalized[attachIdx] = finalizePageGroup({
        ...target,
        pageNumbers: [...target.pageNumbers, ...unassigned],
        pageIds: [
          ...target.pageIds,
          ...unassigned.map((_, idx) => makePageId(target.id, target.pageIds.length + idx)),
        ],
      });
    }
  }

  normalized.sort((a, b) => {
    if (a.startPage !== b.startPage) return a.startPage - b.startPage;
    return a.insertedAt - b.insertedAt;
  });

  return sanitizeContiguousStacks(normalized);
}

/**
 * Ensures every stackId spans a contiguous run of >= 2 groups.
 * Non-contiguous runs sharing an old stackId are split into distinct IDs,
 * and singleton runs have stackId removed.
 */
export function sanitizeContiguousStacks(groups: ImportedPageGroup[]): ImportedPageGroup[] {
  if (groups.length === 0) return groups;
  const seenStackIds = new Set<string>();
  const result = groups.map((g) => ({ ...g }));
  let i = 0;
  while (i < result.length) {
    const sid = result[i].stackId;
    if (!sid) {
      i += 1;
      continue;
    }
    let j = i + 1;
    while (j < result.length && result[j].stackId === sid) {
      j += 1;
    }
    const runLen = j - i;
    if (runLen < 2) {
      delete result[i].stackId;
    } else if (seenStackIds.has(sid)) {
      const freshId = makeGroupId('stack');
      seenStackIds.add(freshId);
      for (let k = i; k < j; k++) {
        result[k].stackId = freshId;
      }
    } else {
      seenStackIds.add(sid);
    }
    i = j;
  }
  return result;
}

/**
 * Splits a multi-page ImportedPageGroup into individual 1-page ImportedPageGroup
 * entries while preserving fileName, pageIds, metadata, and exact page order.
 */
export function splitPageGroupToSinglePages(
  group: ImportedPageGroup
): ImportedPageGroup[] {
  const normalized = finalizePageGroup(group);
  if (normalized.pageNumbers.length <= 1) {
    return [normalized];
  }
  return normalized.pageNumbers.map((pageNum, idx) => {
    const id = `${normalized.id}-sp-${idx}-${Math.random().toString(36).slice(2, 6)}`;
    const pageId = normalized.pageIds?.[idx] || makePageId(id, 0);
    return finalizePageGroup({
      id,
      fileName: normalized.fileName,
      pageCount: 1,
      startPage: pageNum,
      endPage: pageNum,
      pageNumbers: [pageNum],
      pageIds: [pageId],
      insertedAt: normalized.insertedAt + idx * 0.001,
      isPinned: normalized.isPinned,
      isBaseDocument: normalized.isBaseDocument,
      ...(normalized.stackId ? { stackId: normalized.stackId } : {}),
    });
  });
}

/**
 * Re-collapses an auto-split single-document group list back into one base group
 * while preserving all pageNumbers and stable pageIds in page order.
 */
export function collapseAutoSplitGroups(
  groups: ImportedPageGroup[],
  fallbackFileName: string
): ImportedPageGroup[] {
  if (groups.length <= 1) return groups;
  const paired: Array<{ pageNumber: number; pageId: string }> = [];
  for (const g of groups) {
    g.pageNumbers.forEach((p, idx) => {
      paired.push({
        pageNumber: p,
        pageId: g.pageIds?.[idx] || makePageId(g.id, idx),
      });
    });
  }
  paired.sort((a, b) => a.pageNumber - b.pageNumber);
  const first = groups[0];
  const baseId = makeGroupId('base');
  return [
    finalizePageGroup({
      id: baseId,
      fileName: first?.fileName || fallbackFileName || 'Document.pdf',
      pageCount: paired.length,
      startPage: paired[0]?.pageNumber ?? 0,
      endPage: paired[paired.length - 1]?.pageNumber ?? 0,
      pageNumbers: paired.map((p) => p.pageNumber),
      pageIds: paired.map((p) => p.pageId),
      insertedAt: first?.insertedAt ?? Date.now(),
      isPinned: Boolean(first?.isPinned),
      isBaseDocument: true,
    }),
  ];
}

export function shiftPageGroupsOnInsert(
  existingGroups: ImportedPageGroup[],
  insertAtPage: number,
  insertedBatches: Array<{
    fileName: string;
    pageCount: number;
    insertedAt?: number;
    isPinned?: boolean;
  }>,
  fallbackBaseFileName: string,
  prevTotalPages: number
): ImportedPageGroup[] {
  const validBatches = insertedBatches.filter((b) => b.pageCount > 0);
  const totalInserted = validBatches.reduce((sum, b) => sum + b.pageCount, 0);
  if (totalInserted === 0) {
    return existingGroups;
  }

  const baseGroups =
    existingGroups.length > 0 || prevTotalPages === 0
      ? existingGroups
      : normalizeImportedPageGroups(undefined, prevTotalPages, fallbackBaseFileName);

  const shiftedExisting = baseGroups.map((g) => {
    const nextPages = g.pageNumbers.map((p) =>
      p >= insertAtPage ? p + totalInserted : p
    );
    return finalizePageGroup({
      ...g,
      pageNumbers: nextPages,
    });
  });

  let cursor = insertAtPage;
  const newGroups: ImportedPageGroup[] = validBatches.map((batch) => {
    const grp = createPageGroupFromRange({
      fileName: batch.fileName,
      startPage: cursor,
      pageCount: batch.pageCount,
      insertedAt: batch.insertedAt ?? Date.now(),
      isPinned: batch.isPinned,
      isBaseDocument: false,
    });
    cursor += batch.pageCount;
    return grp;
  });

  return sanitizeContiguousStacks(
    [...shiftedExisting, ...newGroups].sort((a, b) => {
      if (a.startPage !== b.startPage) return a.startPage - b.startPage;
      return a.insertedAt - b.insertedAt;
    })
  );
}

export function shiftPageGroupsOnDelete(
  existingGroups: ImportedPageGroup[],
  deletedPages: number[],
  fallbackBaseFileName: string,
  prevTotalPages: number
): ImportedPageGroup[] {
  const deleteSet = new Set(deletedPages);
  if (deleteSet.size === 0) return existingGroups;

  const baseGroups =
    existingGroups.length > 0 || prevTotalPages === 0
      ? existingGroups
      : normalizeImportedPageGroups(undefined, prevTotalPages, fallbackBaseFileName);

  const nextGroups: ImportedPageGroup[] = [];
  for (const g of baseGroups) {
    const nextPages: number[] = [];
    const nextIds: string[] = [];
    g.pageNumbers.forEach((p, idx) => {
      if (deleteSet.has(p)) return;
      const deletedBefore = deletedPages.filter((d) => d < p).length;
      nextPages.push(p - deletedBefore);
      nextIds.push(g.pageIds?.[idx] || makePageId(g.id, idx));
    });
    if (nextPages.length > 0) {
      nextGroups.push(
        finalizePageGroup({
          ...g,
          pageNumbers: nextPages,
          pageIds: nextIds,
        })
      );
    }
  }

  return sanitizeContiguousStacks(nextGroups.sort((a, b) => a.startPage - b.startPage));
}

export function remapPageGroupsOnExtract(
  existingGroups: ImportedPageGroup[],
  pageMap: Map<number, number>,
  fallbackFileName: string,
  prevTotalPages: number
): ImportedPageGroup[] {
  if (pageMap.size === 0) return [];
  const baseGroups =
    existingGroups.length > 0 || prevTotalPages === 0
      ? existingGroups
      : normalizeImportedPageGroups(undefined, prevTotalPages, fallbackFileName);

  const remapped: ImportedPageGroup[] = [];
  for (const g of baseGroups) {
    const nextPages: number[] = [];
    const nextIds: string[] = [];
    g.pageNumbers.forEach((oldPage, idx) => {
      const mapped = pageMap.get(oldPage);
      if (mapped !== undefined) {
        nextPages.push(mapped);
        nextIds.push(g.pageIds?.[idx] || makePageId(g.id, idx));
      }
    });
    if (nextPages.length > 0) {
      remapped.push(
        finalizePageGroup({
          ...g,
          id: makeGroupId(g.isBaseDocument ? 'base' : 'ext'),
          pageNumbers: nextPages,
          pageIds: nextIds,
        })
      );
    }
  }

  if (remapped.length === 0) {
    return [
      createPageGroupFromRange({
        fileName: fallbackFileName,
        startPage: 1,
        pageCount: pageMap.size,
        isBaseDocument: true,
      }),
    ];
  }

  return sanitizeContiguousStacks(remapped.sort((a, b) => a.startPage - b.startPage));
}

export function remapPageGroupsOnReorder(
  existingGroups: ImportedPageGroup[],
  newOrderOldPages: number[],
  fallbackFileName: string,
  totalPages: number
): ImportedPageGroup[] {
  const oldToNew = new Map<number, number>();
  newOrderOldPages.forEach((oldPage, idx) => {
    oldToNew.set(oldPage, idx + 1);
  });

  const baseGroups =
    existingGroups.length > 0 || totalPages === 0
      ? existingGroups
      : normalizeImportedPageGroups(undefined, totalPages, fallbackFileName);

  const nextGroups: ImportedPageGroup[] = [];
  for (const g of baseGroups) {
    const nextPages: number[] = [];
    const nextIds: string[] = [];
    g.pageNumbers.forEach((oldPage, idx) => {
      const nextPage = oldToNew.get(oldPage);
      if (nextPage !== undefined) {
        nextPages.push(nextPage);
        nextIds.push(g.pageIds?.[idx] || makePageId(g.id, idx));
      }
    });
    if (nextPages.length > 0) {
      nextGroups.push(
        finalizePageGroup({
          ...g,
          pageNumbers: nextPages,
          pageIds: nextIds,
        })
      );
    }
  }

  return sanitizeContiguousStacks(nextGroups.sort((a, b) => a.startPage - b.startPage));
}

export function formatPageGroupRanges(pageNumbers: number[]): string {
  if (!pageNumbers || pageNumbers.length === 0) return '—';
  const sorted = Array.from(new Set(pageNumbers)).sort((a, b) => a - b);
  const runs: string[] = [];
  let start = sorted[0];
  let end = sorted[0];

  for (let i = 1; i < sorted.length; i++) {
    const curr = sorted[i];
    if (curr === end + 1) {
      end = curr;
    } else {
      runs.push(start === end ? `${start}` : `${start}–${end}`);
      start = curr;
      end = curr;
    }
  }
  runs.push(start === end ? `${start}` : `${start}–${end}`);
  return runs.join(', ');
}

export function shiftRecordOnInsert<T>(
  record: Record<number, T> | undefined,
  shiftFrom: number,
  delta: number,
  updateItem?: (item: T, nextPage: number) => T
): Record<number, T> {
  if (!record) return {};
  const next: Record<number, T> = {};
  Object.entries(record).forEach(([k, val]) => {
    const p = Number(k);
    if (!Number.isFinite(p) || val === undefined) return;
    const nextPage = p >= shiftFrom ? p + delta : p;
    next[nextPage] = updateItem ? updateItem(val, nextPage) : val;
  });
  return next;
}

export function shiftRecordOnDelete<T>(
  record: Record<number, T> | undefined,
  deletedPages: number[],
  updateItem?: (item: T, nextPage: number) => T
): Record<number, T> {
  if (!record) return {};
  const deleteSet = new Set(deletedPages);
  const next: Record<number, T> = {};
  Object.entries(record).forEach(([k, val]) => {
    const p = Number(k);
    if (!Number.isFinite(p) || deleteSet.has(p) || val === undefined) return;
    const deletedBefore = deletedPages.filter((d) => d < p).length;
    const nextPage = p - deletedBefore;
    next[nextPage] = updateItem ? updateItem(val, nextPage) : val;
  });
  return next;
}

export function remapRecordOnPageMap<T>(
  record: Record<number, T> | undefined,
  pageMap: Map<number, number>,
  updateItem?: (item: T, nextPage: number) => T
): Record<number, T> {
  if (!record) return {};
  const next: Record<number, T> = {};
  Object.entries(record).forEach(([k, val]) => {
    const p = Number(k);
    const mapped = pageMap.get(p);
    if (mapped !== undefined && val !== undefined) {
      next[mapped] = updateItem ? updateItem(val, mapped) : val;
    }
  });
  return next;
}
