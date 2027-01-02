import {
  PdfAnnotation,
  UndoHistoryEntry,
  isFlatParagraphMetadataUndoPayload,
  isStructuralUndoPayload,
} from '../types/pdf';
import { formatToolOrTypeLabel } from './styleCapabilities';

export interface HistoryActionItem {
  steps: number;
  label: string;
}

function formatAnnotationShortLabel(annot: PdfAnnotation): string {
  const baseLabel =
    annot.type === 'image-stamp' && annot.imageDataUrl
      ? 'Image / Stamp'
      : formatToolOrTypeLabel(annot.type);

  const trimmed = annot.text?.replace(/\s+/g, ' ').trim();
  if (trimmed) {
    const snippet = trimmed.length > 20 ? `${trimmed.slice(0, 20)}…` : trimmed;
    return `${baseLabel}: "${snippet}"`;
  }
  return baseLabel;
}

export function describeAnnotationTransition(
  before: PdfAnnotation[],
  after: PdfAnnotation[]
): string {
  const beforeMap = new Map<string, PdfAnnotation>();
  for (const item of before) {
    beforeMap.set(item.id, item);
  }
  const afterMap = new Map<string, PdfAnnotation>();
  for (const item of after) {
    afterMap.set(item.id, item);
  }

  const added = after.filter((a) => !beforeMap.has(a.id));
  const removed = before.filter((b) => !afterMap.has(b.id));
  const modified: Array<{ before: PdfAnnotation; after: PdfAnnotation }> = [];

  for (const a of after) {
    const b = beforeMap.get(a.id);
    if (b && JSON.stringify(b) !== JSON.stringify(a)) {
      modified.push({ before: b, after: a });
    }
  }

  if (added.length > 0 && removed.length === 0 && modified.length === 0) {
    return added.length === 1
      ? `Add ${formatAnnotationShortLabel(added[0])}`
      : `Add ${added.length} markups`;
  }

  if (removed.length > 0 && added.length === 0 && modified.length === 0) {
    return removed.length === 1
      ? `Delete ${formatAnnotationShortLabel(removed[0])}`
      : `Delete ${removed.length} markups`;
  }

  if (added.length > 0 && removed.length > 0) {
    return `Replace ${removed.length} with ${added.length} markup${added.length === 1 ? '' : 's'}`;
  }

  if (modified.length === 1) {
    const { before: b, after: a } = modified[0];
    const typeLabel =
      a.type === 'image-stamp' && a.imageDataUrl
        ? 'Image / Stamp'
        : formatToolOrTypeLabel(a.type);

    if (b.text !== a.text || JSON.stringify(b.runs) !== JSON.stringify(a.runs)) {
      return `Edit text (${typeLabel})`;
    }
    if (b.rotation !== a.rotation) {
      return `Rotate ${typeLabel}`;
    }
    if (b.pageNumber !== a.pageNumber) {
      return `Move ${typeLabel} to p.${a.pageNumber}`;
    }
    const geometryChanged =
      b.x !== a.x ||
      b.y !== a.y ||
      b.width !== a.width ||
      b.height !== a.height ||
      b.x2 !== a.x2 ||
      b.y2 !== a.y2 ||
      b.pointerX !== a.pointerX ||
      b.pointerY !== a.pointerY ||
      JSON.stringify(b.rects) !== JSON.stringify(a.rects) ||
      JSON.stringify(b.inkPaths) !== JSON.stringify(a.inkPaths);

    if (!geometryChanged && JSON.stringify(b.style) !== JSON.stringify(a.style)) {
      return `Format ${typeLabel}`;
    }
    if (
      b.width !== a.width ||
      b.height !== a.height ||
      b.x2 !== a.x2 ||
      b.y2 !== a.y2 ||
      b.pointerX !== a.pointerX ||
      b.pointerY !== a.pointerY
    ) {
      if (b.x === a.x && b.y === a.y) {
        return `Resize ${typeLabel}`;
      }
      if (b.width === a.width && b.height === a.height) {
        return `Move ${typeLabel}`;
      }
      return `Edit ${typeLabel}`;
    }
    if (b.x !== a.x || b.y !== a.y) {
      return `Move ${typeLabel}`;
    }
    if (b.fieldName !== a.fieldName || JSON.stringify(b.formField) !== JSON.stringify(a.formField)) {
      return `Edit field properties`;
    }
    return `Edit ${typeLabel}`;
  }

  if (modified.length > 1) {
    const allText = modified.every(
      ({ before: b, after: a }) =>
        b.text !== a.text || JSON.stringify(b.runs) !== JSON.stringify(a.runs)
    );
    if (allText) return `Edit text (${modified.length} markups)`;

    const allStyle = modified.every(
      ({ before: b, after: a }) =>
        b.x === a.x &&
        b.y === a.y &&
        b.width === a.width &&
        b.height === a.height &&
        JSON.stringify(b.style) !== JSON.stringify(a.style)
    );
    if (allStyle) return `Format ${modified.length} markups`;

    const allMove = modified.every(
      ({ before: b, after: a }) =>
        (b.x !== a.x || b.y !== a.y) && b.width === a.width && b.height === a.height
    );
    if (allMove) return `Move / Align ${modified.length} markups`;

    return `Edit ${modified.length} markups`;
  }

  if (added.length === 0 && removed.length === 0 && modified.length === 0) {
    return `Reorder markup${after.length > 1 ? 's' : ''}`;
  }

  return 'Edit annotations';
}

function extractEntryAnnotations(entry: UndoHistoryEntry): PdfAnnotation[] | null {
  if (isFlatParagraphMetadataUndoPayload(entry)) return null;
  return isStructuralUndoPayload(entry) ? entry.annotations : entry;
}

function resolveNearestAnnotations(
  stack: UndoHistoryEntry[],
  startIndex: number,
  step: 1 | -1,
  fallback: PdfAnnotation[]
): PdfAnnotation[] {
  for (let idx = startIndex; idx >= 0 && idx < stack.length; idx += step) {
    const annots = extractEntryAnnotations(stack[idx]);
    if (annots !== null) return annots;
  }
  return fallback;
}

export function buildUndoHistoryItems(
  undoStack: UndoHistoryEntry[],
  currentAnnotations: PdfAnnotation[]
): HistoryActionItem[] {
  const items: HistoryActionItem[] = [];
  for (let i = 0; i < undoStack.length; i += 1) {
    const entryIndex = undoStack.length - 1 - i;
    const entry = undoStack[entryIndex];
    if (
      (isStructuralUndoPayload(entry) || isFlatParagraphMetadataUndoPayload(entry)) &&
      entry.label?.trim()
    ) {
      items.push({
        steps: i + 1,
        label: entry.label,
      });
      continue;
    }
    const before = extractEntryAnnotations(entry) ?? currentAnnotations;
    const after =
      i === 0
        ? currentAnnotations
        : resolveNearestAnnotations(undoStack, entryIndex + 1, 1, currentAnnotations);
    items.push({
      steps: i + 1,
      label: describeAnnotationTransition(before, after),
    });
  }
  return items;
}

export function buildRedoHistoryItems(
  redoStack: UndoHistoryEntry[],
  currentAnnotations: PdfAnnotation[]
): HistoryActionItem[] {
  const items: HistoryActionItem[] = [];
  for (let i = 0; i < redoStack.length; i += 1) {
    const entry = redoStack[i];
    if (
      (isStructuralUndoPayload(entry) || isFlatParagraphMetadataUndoPayload(entry)) &&
      entry.label?.trim()
    ) {
      items.push({
        steps: i + 1,
        label: entry.label,
      });
      continue;
    }
    const before =
      i === 0
        ? currentAnnotations
        : resolveNearestAnnotations(redoStack, i - 1, -1, currentAnnotations);
    const after = extractEntryAnnotations(entry) ?? currentAnnotations;
    items.push({
      steps: i + 1,
      label: describeAnnotationTransition(before, after),
    });
  }
  return items;
}
