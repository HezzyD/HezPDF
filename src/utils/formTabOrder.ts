import { PageTabOrderMode, PdfAnnotation } from '../types/pdf';
import { isFormFieldType } from './styleCapabilities';

const DEFAULT_ROW_TOLERANCE = 0.012;
const MAX_ROW_TOLERANCE = 0.035;
const COLUMN_TOLERANCE = 0.025;

function computeRowTolerance(fields: PdfAnnotation[]): number {
  if (fields.length === 0) return DEFAULT_ROW_TOLERANCE;
  const heights = fields
    .map((f) => Math.max(0, f.height || 0))
    .filter((h) => Number.isFinite(h) && h > 0)
    .sort((a, b) => a - b);
  if (heights.length === 0) return DEFAULT_ROW_TOLERANCE;
  const mid = Math.floor(heights.length / 2);
  const median =
    heights.length % 2 === 0 ? (heights[mid - 1] + heights[mid]) / 2 : heights[mid];
  return Math.max(DEFAULT_ROW_TOLERANCE, Math.min(MAX_ROW_TOLERANCE, median * 0.5));
}

function getCenterY(f: PdfAnnotation): number {
  return f.y + (f.height || 0) / 2;
}

function clusterByRows(fields: PdfAnnotation[]): PdfAnnotation[][] {
  if (fields.length === 0) return [];
  const rowTol = computeRowTolerance(fields);
  const sortedByY = [...fields].sort(
    (a, b) =>
      getCenterY(a) - getCenterY(b) ||
      a.y - b.y ||
      a.x - b.x ||
      (a.createdAt || 0) - (b.createdAt || 0) ||
      a.id.localeCompare(b.id)
  );

  const rows: Array<{ anchorCy: number; items: PdfAnnotation[] }> = [];
  for (const field of sortedByY) {
    const cy = getCenterY(field);
    const lastRow = rows[rows.length - 1];
    if (lastRow && Math.abs(cy - lastRow.anchorCy) <= rowTol) {
      lastRow.items.push(field);
    } else {
      rows.push({ anchorCy: cy, items: [field] });
    }
  }

  return rows.map((row) =>
    row.items.sort(
      (a, b) =>
        a.x - b.x ||
        a.y - b.y ||
        (a.createdAt || 0) - (b.createdAt || 0) ||
        a.id.localeCompare(b.id)
    )
  );
}

function clusterByColumns(fields: PdfAnnotation[]): PdfAnnotation[][] {
  if (fields.length === 0) return [];
  const sortedByX = [...fields].sort(
    (a, b) =>
      a.x - b.x ||
      getCenterY(a) - getCenterY(b) ||
      a.y - b.y ||
      (a.createdAt || 0) - (b.createdAt || 0) ||
      a.id.localeCompare(b.id)
  );

  const cols: Array<{ anchorX: number; items: PdfAnnotation[] }> = [];
  for (const field of sortedByX) {
    const lastCol = cols[cols.length - 1];
    if (lastCol && Math.abs(field.x - lastCol.anchorX) <= COLUMN_TOLERANCE) {
      lastCol.items.push(field);
    } else {
      cols.push({ anchorX: field.x, items: [field] });
    }
  }

  return cols.map((col) =>
    col.items.sort(
      (a, b) =>
        getCenterY(a) - getCenterY(b) ||
        a.y - b.y ||
        a.x - b.x ||
        (a.createdAt || 0) - (b.createdAt || 0) ||
        a.id.localeCompare(b.id)
    )
  );
}

/**
 * Sorts a page's form fields according to the page's Tab Order mode:
 * - 'R' (Row): top-to-bottom by row-tolerance band, then left-to-right within each row.
 * - 'C' (Column): left-to-right by column-tolerance band, then top-to-bottom within each column.
 * - 'manual': numbered fields ascending by `tabOrderIndex`, followed by unassigned (`End`) fields in clean Row order.
 */
export function sortFormFieldsByMode(
  fields: PdfAnnotation[],
  mode: PageTabOrderMode = 'R'
): PdfAnnotation[] {
  if (fields.length <= 1) return [...fields];

  if (mode === 'R') {
    return clusterByRows(fields).flat();
  }

  if (mode === 'C') {
    return clusterByColumns(fields).flat();
  }

  // 'manual' mode: numbered fields first (ascending by tabOrderIndex), unassigned ('End') fields last in Row order
  const numbered: PdfAnnotation[] = [];
  const unassigned: PdfAnnotation[] = [];
  for (const field of fields) {
    const idx = field.formField?.tabOrderIndex;
    if (typeof idx === 'number' && Number.isFinite(idx)) {
      numbered.push(field);
    } else {
      unassigned.push(field);
    }
  }

  const rowOrderRank = new Map<string, number>();
  clusterByRows(fields)
    .flat()
    .forEach((f, i) => rowOrderRank.set(f.id, i));

  numbered.sort(
    (a, b) =>
      (a.formField?.tabOrderIndex ?? 0) - (b.formField?.tabOrderIndex ?? 0) ||
      (rowOrderRank.get(a.id) ?? 0) - (rowOrderRank.get(b.id) ?? 0)
  );

  const sortedUnassigned = clusterByRows(unassigned).flat();
  return [...numbered, ...sortedUnassigned];
}

/**
 * Detects whether a set of selected fields spans multiple rows and/or multiple columns
 * using the same tolerance bands as Row/Column sorting.
 */
export function detectBoxLayoutDimensions(fields: PdfAnnotation[]): {
  isMultiRow: boolean;
  isMultiCol: boolean;
} {
  if (fields.length <= 1) {
    return { isMultiRow: false, isMultiCol: false };
  }
  const rows = clusterByRows(fields);
  const cols = clusterByColumns(fields);
  return {
    isMultiRow: rows.length > 1,
    isMultiCol: cols.length > 1,
  };
}

/**
 * Computes the default 1-based Start # for a Tab Order bounding box or single-field click:
 * - Subsequent edits in the same Tab Order session: `lastAssignedTabNumber + 1`.
 * - First edit in the session (`lastAssignedTabNumber === null`): highest assigned `tabOrderIndex`
 *   among numbered fields strictly above `boxTopY` + 1 (or `1` if none above are numbered).
 */
export function computeDefaultBoxStartIndex(
  allPageFields: PdfAnnotation[],
  selectedIds: string[],
  boxTopY: number,
  lastAssignedTabNumber: number | null
): number {
  if (lastAssignedTabNumber !== null && Number.isFinite(lastAssignedTabNumber)) {
    return Math.max(1, Math.floor(lastAssignedTabNumber) + 1);
  }

  const selectedSet = new Set(selectedIds);
  let maxAbove = 0;
  for (const field of allPageFields) {
    if (selectedSet.has(field.id)) continue;
    const idx = field.formField?.tabOrderIndex;
    if (typeof idx !== 'number' || !Number.isFinite(idx) || idx <= 0) continue;
    if (getCenterY(field) < boxTopY) {
      if (idx > maxAbove) {
        maxAbove = Math.floor(idx);
      }
    }
  }

  return maxAbove > 0 ? maxAbove + 1 : 1;
}

/**
 * Splices `orderedSelectedIds` into the page's numbered fields at 1-based position `startIndex`,
 * re-numbering all numbered fields `1..N` with zero duplicates or gaps while leaving all other
 * unassigned (`End`) fields unassigned.
 */
export function applyTabOrderGroup(
  allPageFields: PdfAnnotation[],
  orderedSelectedIds: string[],
  startIndex: number
): { updates: Map<string, number | undefined>; lastAssigned: number } {
  const selectedSet = new Set(orderedSelectedIds);
  const rowRank = new Map<string, number>();
  clusterByRows(allPageFields)
    .flat()
    .forEach((f, i) => rowRank.set(f.id, i));

  const otherNumbered = allPageFields
    .filter(
      (f) =>
        !selectedSet.has(f.id) &&
        typeof f.formField?.tabOrderIndex === 'number' &&
        Number.isFinite(f.formField.tabOrderIndex)
    )
    .sort(
      (a, b) =>
        (a.formField?.tabOrderIndex ?? 0) - (b.formField?.tabOrderIndex ?? 0) ||
        (rowRank.get(a.id) ?? 0) - (rowRank.get(b.id) ?? 0)
    );

  const clampedStart = Math.max(
    1,
    Math.min(otherNumbered.length + 1, Math.floor(Number.isFinite(startIndex) ? startIndex : 1))
  );
  const insertIdx = clampedStart - 1;

  const mergedIds = [
    ...otherNumbered.slice(0, insertIdx).map((f) => f.id),
    ...orderedSelectedIds,
    ...otherNumbered.slice(insertIdx).map((f) => f.id),
  ];

  const updates = new Map<string, number | undefined>();
  mergedIds.forEach((id, i) => {
    updates.set(id, i + 1);
  });

  const lastAssigned =
    orderedSelectedIds.length > 0
      ? clampedStart + orderedSelectedIds.length - 1
      : Math.max(0, clampedStart - 1);

  return { updates, lastAssigned };
}

/**
 * Clears `tabOrderIndex` to `undefined` (`End`) for all `targetIds`, and re-compacts
 * all remaining numbered fields on the page to `1..M` with zero gaps.
 */
export function clearTabOrderGroup(
  allPageFields: PdfAnnotation[],
  targetIds: string[]
): Map<string, number | undefined> {
  const targetSet = new Set(targetIds);
  const updates = new Map<string, number | undefined>();

  for (const id of targetSet) {
    updates.set(id, undefined);
  }

  const rowRank = new Map<string, number>();
  clusterByRows(allPageFields)
    .flat()
    .forEach((f, i) => rowRank.set(f.id, i));

  const remainingNumbered = allPageFields
    .filter(
      (f) =>
        !targetSet.has(f.id) &&
        typeof f.formField?.tabOrderIndex === 'number' &&
        Number.isFinite(f.formField.tabOrderIndex)
    )
    .sort(
      (a, b) =>
        (a.formField?.tabOrderIndex ?? 0) - (b.formField?.tabOrderIndex ?? 0) ||
        (rowRank.get(a.id) ?? 0) - (rowRank.get(b.id) ?? 0)
    );

  remainingNumbered.forEach((field, i) => {
    updates.set(field.id, i + 1);
  });

  return updates;
}

/**
 * Snapshots a page's current geometric order ('R' or 'C') into sequential 1..N `tabOrderIndex` values.
 */
export function snapshotGeometricTabOrder(
  pageFields: PdfAnnotation[],
  sourceMode: PageTabOrderMode
): Map<string, number> {
  const ordered = sortFormFieldsByMode(pageFields, sourceMode === 'C' ? 'C' : 'R');
  const map = new Map<string, number>();
  ordered.forEach((field, i) => {
    map.set(field.id, i + 1);
  });
  return map;
}

/**
 * Returns true if a form field can receive keyboard focus in Fill Mode.
 */
export function isFocusableFillFormField(annot: PdfAnnotation): boolean {
  if (!isFormFieldType(annot.type)) return false;
  const ff = annot.formField;
  if (ff?.readOnly || ff?.hidden || ff?.noView) return false;
  return true;
}

/**
 * Returns all focusable Fill Mode form fields across the entire document, ordered by pageNumber
 * ascending and within each page strictly by `sortFormFieldsByMode(pageFields, pageTabOrders[pageNum])`.
 */
export function getOrderedFocusableFormFields(
  allAnnotations: PdfAnnotation[],
  pageTabOrders?: Record<number, PageTabOrderMode>
): PdfAnnotation[] {
  const byPage = new Map<number, PdfAnnotation[]>();
  for (const annot of allAnnotations) {
    if (!isFocusableFillFormField(annot)) continue;
    const arr = byPage.get(annot.pageNumber) || [];
    arr.push(annot);
    byPage.set(annot.pageNumber, arr);
  }
  const pageNums = Array.from(byPage.keys()).sort((a, b) => a - b);
  const result: PdfAnnotation[] = [];
  for (const pageNum of pageNums) {
    const mode = pageTabOrders?.[pageNum] ?? 'R';
    const sorted = sortFormFieldsByMode(byPage.get(pageNum) || [], mode);
    result.push(...sorted);
  }
  return result;
}
