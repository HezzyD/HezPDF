import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  FileWarning,
  Layers,
  Lock,
  Scan,
  Type,
  X,
} from 'lucide-react';
import {
  FlatBoundsNorm,
  FlatEditMutationResult,
  FlatImageObject,
  FlatJoinParagraphRequest,
  FlatObjectTransformOp,
  FlatPageInspectionResult,
  FlatPathObject,
  FlatTextLineObject,
  getDesktopBridge,
} from '../utils/desktopBridge';
import { FlatEditFilters, FlatEditScope, ToolId } from '../types/pdf';
import { BASE_TIER_Z, OVERLAY_TIER_Z } from '../utils/uiStacking';

export type FlatEditableItem =
  | {
      kind: 'text';
      id: string;
      boundsNorm: FlatBoundsNorm;
      objectPaths: number[][];
      isSharedForm: boolean;
      inFormXObject: boolean;
      line: FlatTextLineObject;
    }
  | {
      kind: 'image';
      id: string;
      boundsNorm: FlatBoundsNorm;
      objectPaths: number[][];
      isSharedForm: boolean;
      inFormXObject: boolean;
      image: FlatImageObject;
    }
  | {
      kind: 'shape';
      id: string;
      boundsNorm: FlatBoundsNorm;
      objectPaths: number[][];
      isSharedForm: boolean;
      inFormXObject: boolean;
      path: FlatPathObject;
    };

export type FlatPdfEditModalPayload =
  | {
      kind: 'shared-form';
      objectLabel?: string;
    }
  | {
      kind: 'scanned-page';
      pageNumber: number;
    }
  | {
      kind: 'paths-truncated';
      pageNumber: number;
      shownCount: number;
      totalPathCount: number;
    }
  | {
      kind: 'missing-glyphs';
      fontName: string;
      rawFontName: string;
      newText: string;
      errorMessage: string;
    }
  | {
      kind: 'missing-font-variant';
      fontName: string;
      requestedVariant: string;
      line: FlatTextLineObject;
      pageNumber: number;
      desiredBold?: boolean;
      desiredItalic?: boolean;
    }
  | {
      kind: 'error';
      title: string;
      message: string;
    };

export interface FlatMissingGlyphsContext {
  pageNumber: number;
  selectionRange?: { start: number; end: number } | null;
  isParagraph?: boolean;
  paragraphRequest?: FlatJoinParagraphRequest | null;
}

export interface FlatInlineParagraphSession {
  pageNumber: number;
  lines: FlatTextLineObject[];
  unionBoundsNorm: FlatBoundsNorm;
  draftText: string;
  originalText: string;
  maxWidthPt: number;
  lineHeightPt: number;
  align: 'left' | 'center' | 'right';
  fontId: string | null;
  fontName: string;
  fontSizePt: number;
  fillColorHex: string;
  isBold: boolean;
  isItalic: boolean;
  letterSpacingPt: number;
}

type ResizeHandleId = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

interface DragMoveState {
  kind: 'move';
  startClientX: number;
  startClientY: number;
  dxPx: number;
  dyPx: number;
  didMove: boolean;
  clickedId: string;
  wasAlreadySelectedMulti: boolean;
  coalesceKey: string;
  items: FlatEditableItem[];
}

interface DragResizeState {
  kind: 'resize';
  handle: ResizeHandleId;
  startClientX: number;
  startClientY: number;
  origUnionNorm: FlatBoundsNorm;
  scaleX: number;
  scaleY: number;
  pivotXNorm: number;
  pivotYNorm: number;
  didMove: boolean;
  coalesceKey: string;
  items: FlatEditableItem[];
}

interface DragMarqueeState {
  kind: 'marquee';
  startNormX: number;
  startNormY: number;
  curNormX: number;
  curNormY: number;
  startClientX: number;
  startClientY: number;
  additive: boolean;
  baseSelectedIds: string[];
  didDrag: boolean;
}

type ActivePointerOp = DragMoveState | DragResizeState | DragMarqueeState;

interface InlineTextEditState {
  line: FlatTextLineObject;
  originalText: string;
  draftText: string;
}

// ============================================================================
// Module-level lazy inspection cache keyed by (docKey, docRevision, pageNumber)
// ============================================================================

const MAX_INSPECTION_CACHE_ENTRIES = 120;
const flatPageInspectionCache = new Map<string, FlatPageInspectionResult>();
const inFlightInspections = new Map<string, Promise<FlatPageInspectionResult | null>>();

function makeInspectionCacheKey(docKey: string, docRevision: number, pageNumber: number): string {
  return `${docKey}::${docRevision}::${pageNumber}`;
}

export function getCachedFlatPageInspection(
  docKey: string,
  docRevision: number,
  pageNumber: number
): FlatPageInspectionResult | null {
  const key = makeInspectionCacheKey(docKey, docRevision, pageNumber);
  const hit = flatPageInspectionCache.get(key) ?? null;
  if (hit) {
    // Refresh LRU recency
    flatPageInspectionCache.delete(key);
    flatPageInspectionCache.set(key, hit);
  }
  return hit;
}

export function clearFlatPageInspectionCache(docKey: string, pageNumber?: number): void {
  const docPrefix = `${docKey}::`;
  for (const key of Array.from(flatPageInspectionCache.keys())) {
    if (!key.startsWith(docPrefix)) continue;
    if (pageNumber === undefined || key.endsWith(`::${pageNumber}`)) {
      flatPageInspectionCache.delete(key);
    }
  }
  for (const key of Array.from(inFlightInspections.keys())) {
    if (!key.startsWith(docPrefix)) continue;
    if (pageNumber === undefined || key.endsWith(`::${pageNumber}`)) {
      inFlightInspections.delete(key);
    }
  }
}

function storeInspectionCache(
  docKey: string,
  docRevision: number,
  pageNumber: number,
  result: FlatPageInspectionResult
): void {
  // Evict stale revisions of the same (docKey, pageNumber)
  const docPrefix = `${docKey}::`;
  const pageSuffix = `::${pageNumber}`;
  for (const k of Array.from(flatPageInspectionCache.keys())) {
    if (k.startsWith(docPrefix) && k.endsWith(pageSuffix)) {
      flatPageInspectionCache.delete(k);
    }
  }
  const key = makeInspectionCacheKey(docKey, docRevision, pageNumber);
  flatPageInspectionCache.set(key, result);
  while (flatPageInspectionCache.size > MAX_INSPECTION_CACHE_ENTRIES) {
    const oldestKey = flatPageInspectionCache.keys().next().value;
    if (!oldestKey) break;
    flatPageInspectionCache.delete(oldestKey);
  }
}

function computeUnionBounds(items: FlatEditableItem[]): FlatBoundsNorm | null {
  if (items.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const item of items) {
    const b = item.boundsNorm;
    if (b.x < minX) minX = b.x;
    if (b.y < minY) minY = b.y;
    if (b.x + b.width > maxX) maxX = b.x + b.width;
    if (b.y + b.height > maxY) maxY = b.y + b.height;
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
  return {
    x: minX,
    y: minY,
    width: Math.max(1e-4, maxX - minX),
    height: Math.max(1e-4, maxY - minY),
  };
}

function rectsIntersect(a: FlatBoundsNorm, b: FlatBoundsNorm): boolean {
  return (
    a.x <= b.x + b.width &&
    a.x + a.width >= b.x &&
    a.y <= b.y + b.height &&
    a.y + a.height >= b.y
  );
}

function pointInBounds(normX: number, normY: number, b: FlatBoundsNorm, padNormX: number, padNormY: number): boolean {
  return (
    normX >= b.x - padNormX &&
    normX <= b.x + b.width + padNormX &&
    normY >= b.y - padNormY &&
    normY <= b.y + b.height + padNormY
  );
}

function getHandleCursor(handle: ResizeHandleId): string {
  switch (handle) {
    case 'nw':
    case 'se':
      return 'nwse-resize';
    case 'ne':
    case 'sw':
      return 'nesw-resize';
    case 'n':
    case 's':
      return 'ns-resize';
    case 'e':
    case 'w':
      return 'ew-resize';
  }
}

function buildReadingOrderSelectableItems(
  items: FlatEditableItem[],
  textOnly: boolean
): FlatEditableItem[] {
  const selectable = items.filter((it) => !it.isSharedForm && (!textOnly || it.kind === 'text'));
  if (selectable.length <= 1) return selectable;

  // Sort top-to-bottom first, then cluster into baseline bands (~half line height tolerance)
  // so reading order is deterministic and transitive across multi-column / same-line spans.
  const byY = [...selectable].sort((a, b) => {
    const dy = a.boundsNorm.y - b.boundsNorm.y;
    if (Math.abs(dy) > 1e-5) return dy;
    return a.boundsNorm.x - b.boundsNorm.x;
  });

  interface RowBand {
    items: FlatEditableItem[];
    avgCy: number;
    avgH: number;
    minY: number;
  }

  const bands: RowBand[] = [];
  for (const it of byY) {
    const cy = it.boundsNorm.y + it.boundsNorm.height * 0.5;
    const h = Math.max(1e-4, it.boundsNorm.height);
    const lastBand = bands[bands.length - 1];
    if (lastBand) {
      const tol = Math.max(h, lastBand.avgH) * 0.5;
      if (Math.abs(cy - lastBand.avgCy) <= tol) {
        const count = lastBand.items.length;
        lastBand.items.push(it);
        lastBand.avgCy = (lastBand.avgCy * count + cy) / (count + 1);
        lastBand.avgH = (lastBand.avgH * count + h) / (count + 1);
        if (it.boundsNorm.y < lastBand.minY) lastBand.minY = it.boundsNorm.y;
        continue;
      }
    }
    bands.push({
      items: [it],
      avgCy: cy,
      avgH: h,
      minY: it.boundsNorm.y,
    });
  }

  bands.sort((a, b) => a.minY - b.minY);
  const ordered: FlatEditableItem[] = [];
  for (const band of bands) {
    band.items.sort((a, b) => a.boundsNorm.x - b.boundsNorm.x || a.boundsNorm.y - b.boundsNorm.y);
    ordered.push(...band.items);
  }
  return ordered;
}

function isSharedFormError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return msg.includes('SHARED_FORM_XOBJECT');
}

function isMissingGlyphsError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return msg.includes('MISSING_GLYPHS');
}

function extractMissingGlyphsHint(errorMessage: string): string | null {
  const idx = errorMessage.indexOf('MISSING_GLYPHS');
  if (idx < 0) return null;
  const tail = errorMessage.slice(idx + 'MISSING_GLYPHS'.length).replace(/^[:\s-]+/, '').trim();
  return tail.length > 0 ? tail : null;
}

export interface FlatPdfEditOverlayProps {
  docKey: string;
  docRevision: number;
  pageNumber: number;
  widthPx: number;
  heightPx: number;
  scale: number;
  activeTool: ToolId;
  isReadOnly?: boolean;
  isFormMode?: boolean;
  scope: FlatEditScope;
  filters: FlatEditFilters;
  selectedItemIds: string[];
  hasBlockingModal?: boolean;
  onSelectItems: (pageNumber: number, itemIds: string[], selectedObjects: FlatEditableItem[]) => void;
  onCommitMutation: (
    pageNumber: number,
    result: FlatEditMutationResult,
    label?: string
  ) => Promise<void>;
  onInspectionLoaded?: (pageNumber: number, result: FlatPageInspectionResult) => void;
  onShowModal: (modal: FlatPdfEditModalPayload) => void;
  onMissingGlyphsError?: (
    line: FlatTextLineObject,
    newText: string,
    errorMessage: string,
    context?: FlatMissingGlyphsContext
  ) => void;
  onExitToHand: () => void;
  onInlineEditingChange?: (editing: boolean) => void;
  inlineParagraphSession?: FlatInlineParagraphSession | null;
  onUpdateInlineParagraphText?: (nextText: string) => void;
  onCommitInlineParagraph?: (opts: { exitToHand: boolean }) => Promise<void>;
}

export const FlatPdfEditOverlay: React.FC<FlatPdfEditOverlayProps> = ({
  docKey,
  docRevision,
  pageNumber,
  widthPx,
  heightPx,
  scale,
  activeTool,
  isReadOnly = false,
  isFormMode = false,
  scope,
  filters,
  selectedItemIds,
  hasBlockingModal = false,
  onSelectItems,
  onCommitMutation,
  onInspectionLoaded,
  onShowModal,
  onMissingGlyphsError,
  onExitToHand,
  onInlineEditingChange,
  inlineParagraphSession = null,
  onUpdateInlineParagraphText,
  onCommitInlineParagraph,
}) => {
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const paragraphTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const [inspection, setInspection] = useState<FlatPageInspectionResult | null>(() =>
    docKey ? getCachedFlatPageInspection(docKey, docRevision, pageNumber) : null
  );
  const [hoveredItemId, setHoveredItemId] = useState<string | null>(null);
  const [pointerOp, setPointerOp] = useState<ActivePointerOp | null>(null);
  const pointerOpRef = useRef<ActivePointerOp | null>(null);
  pointerOpRef.current = pointerOp;

  const [inlineEdit, setInlineEdit] = useState<InlineTextEditState | null>(null);
  const inlineEditRef = useRef<InlineTextEditState | null>(null);
  inlineEditRef.current = inlineEdit;

  const isMutatingRef = useRef<boolean>(false);
  const committingInlineRef = useRef<boolean>(false);
  const nudgeSessionRef = useRef<{ key: string; ts: number } | null>(null);
  const selectionAnchorIdRef = useRef<string | null>(null);

  const isActive = activeTool === 'flat-edit' && !isReadOnly && !isFormMode;
  const isParagraphEditingOnPage = Boolean(
    inlineParagraphSession && inlineParagraphSession.pageNumber === pageNumber
  );

  useEffect(() => {
    onInlineEditingChange?.(inlineEdit !== null || isParagraphEditingOnPage);
  }, [inlineEdit, isParagraphEditingOnPage, onInlineEditingChange]);

  // Clear Shift+Click anchor when selection empties or page/revision changes
  useEffect(() => {
    if (selectedItemIds.length === 0) {
      selectionAnchorIdRef.current = null;
    }
  }, [selectedItemIds.length]);

  useEffect(() => {
    selectionAnchorIdRef.current = null;
    // Close any open single-line inline editor once the document revision advances (e.g. after modal font replacement)
    setInlineEdit(null);
  }, [docKey, docRevision, pageNumber]);

  useEffect(() => {
    return () => {
      onInlineEditingChange?.(false);
    };
  }, [onInlineEditingChange]);

  // Lazy per-page inspection whenever activeTool === 'flat-edit' and (docKey, docRevision, pageNumber) changes
  useEffect(() => {
    if (!isActive || !docKey) return;
    const cached = getCachedFlatPageInspection(docKey, docRevision, pageNumber);
    if (cached) {
      setInspection(cached);
      onInspectionLoaded?.(pageNumber, cached);
      return;
    }

    const desktop = getDesktopBridge();
    if (!desktop?.flatEditInspectPage) {
      return;
    }

    let cancelled = false;
    const key = makeInspectionCacheKey(docKey, docRevision, pageNumber);
    let promise = inFlightInspections.get(key);
    if (!promise) {
      promise = desktop
        .flatEditInspectPage(docKey, pageNumber - 1)
        .then((res) => {
          storeInspectionCache(docKey, docRevision, pageNumber, res);
          return res;
        })
        .catch((err) => {
          console.warn(`[HezPDF] flatEditInspectPage failed for page ${pageNumber}:`, err);
          return null;
        })
        .finally(() => {
          inFlightInspections.delete(key);
        });
      inFlightInspections.set(key, promise);
    }

    void promise.then((res) => {
      if (cancelled || !res) return;
      setInspection(res);
      onInspectionLoaded?.(pageNumber, res);
    });

    return () => {
      cancelled = true;
    };
  }, [isActive, docKey, docRevision, pageNumber, onInspectionLoaded]);

  // Clear local transient interaction states if tool turns off
  useEffect(() => {
    if (!isActive) {
      setHoveredItemId(null);
      setPointerOp(null);
      setInlineEdit(null);
    }
  }, [isActive]);

  // Flatten filtered editable items from inspection
  const items = useMemo<FlatEditableItem[]>(() => {
    if (!inspection) return [];
    const out: FlatEditableItem[] = [];
    if (filters.images) {
      for (const image of inspection.images) {
        out.push({
          kind: 'image',
          id: image.id,
          boundsNorm: image.boundsNorm,
          objectPaths: [image.objectPath],
          isSharedForm: image.isSharedForm,
          inFormXObject: image.inFormXObject,
          image,
        });
      }
    }
    if (filters.shapes) {
      for (const path of inspection.paths) {
        out.push({
          kind: 'shape',
          id: path.id,
          boundsNorm: path.boundsNorm,
          objectPaths: [path.objectPath],
          isSharedForm: path.isSharedForm,
          inFormXObject: path.inFormXObject,
          path,
        });
      }
    }
    if (filters.text) {
      for (const line of inspection.textLines) {
        out.push({
          kind: 'text',
          id: line.id,
          boundsNorm: line.boundsNorm,
          objectPaths: line.objectPaths,
          isSharedForm: line.isSharedForm,
          inFormXObject: line.inFormXObject,
          line,
        });
      }
    }
    return out;
  }, [inspection, filters.text, filters.images, filters.shapes]);

  const itemsById = useMemo(() => {
    const map = new Map<string, FlatEditableItem>();
    for (const it of items) {
      map.set(it.id, it);
    }
    return map;
  }, [items]);

  const selectedSet = useMemo(() => new Set(selectedItemIds), [selectedItemIds]);

  const selectedItems = useMemo(
    () => items.filter((it) => selectedSet.has(it.id)),
    [items, selectedSet]
  );

  const selectedUnionNorm = useMemo(() => computeUnionBounds(selectedItems), [selectedItems]);

  const hoveredItem = hoveredItemId ? itemsById.get(hoveredItemId) ?? null : null;

  // Hit test with priority: text > shape > image, then smallest area first
  const hitTestPoint = useCallback(
    (normX: number, normY: number): FlatEditableItem | null => {
      if (items.length === 0 || widthPx <= 0 || heightPx <= 0) return null;
      const padX = 3 / Math.max(1, widthPx);
      const padY = 3 / Math.max(1, heightPx);

      const candidates: FlatEditableItem[] = [];
      for (const it of items) {
        if (pointInBounds(normX, normY, it.boundsNorm, padX, padY)) {
          candidates.push(it);
        }
      }
      if (candidates.length === 0) return null;

      const kindRank = (k: FlatEditableItem['kind']) => (k === 'text' ? 0 : k === 'shape' ? 1 : 2);
      candidates.sort((a, b) => {
        const kr = kindRank(a.kind) - kindRank(b.kind);
        if (kr !== 0) return kr;
        const areaA = a.boundsNorm.width * a.boundsNorm.height;
        const areaB = b.boundsNorm.width * b.boundsNorm.height;
        return areaA - areaB;
      });
      return candidates[0];
    },
    [items, widthPx, heightPx]
  );

  const clientToNorm = useCallback(
    (clientX: number, clientY: number): { normX: number; normY: number } | null => {
      const el = overlayRef.current;
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      return {
        normX: Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)),
        normY: Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)),
      };
    },
    []
  );

  const selectIdsWithObjects = useCallback(
    (ids: string[]) => {
      const unique = Array.from(new Set(ids));
      const objs = unique
        .map((id) => itemsById.get(id))
        .filter((v): v is FlatEditableItem => Boolean(v));
      onSelectItems(pageNumber, unique, objs);
    },
    [itemsById, onSelectItems, pageNumber]
  );

  // ============================================================================
  // Inline text commit routine (shared by blur / click-away & Escape)
  // ============================================================================

  const commitInlineTextEdit = useCallback(
    async (opts: { exitToHand: boolean }) => {
      const cur = inlineEditRef.current;
      if (!cur || committingInlineRef.current) {
        if (opts.exitToHand) onExitToHand();
        return;
      }
      committingInlineRef.current = true;
      const { line, originalText, draftText } = cur;
      const ta = textareaRef.current;
      const selectionRange =
        ta &&
        typeof ta.selectionStart === 'number' &&
        typeof ta.selectionEnd === 'number' &&
        ta.selectionEnd > ta.selectionStart
          ? { start: ta.selectionStart, end: ta.selectionEnd }
          : null;

      let paragraphReq: FlatJoinParagraphRequest | null = null;
      let didSucceed = false;
      try {
        if (draftText === originalText) {
          // Zero IPC call when text is unchanged
          setInlineEdit(null);
          didSucceed = true;
          return;
        }
        const desktop = getDesktopBridge();
        if (!desktop) {
          setInlineEdit(null);
          didSucceed = true;
          return;
        }

        isMutatingRef.current = true;
        let result: FlatEditMutationResult;
        if (!draftText.includes('\n')) {
          if (!desktop.flatEditUpdateTextLine) return;
          result = await desktop.flatEditUpdateTextLine(docKey, pageNumber - 1, {
            objectPaths: line.objectPaths,
            newText: draftText,
            align: line.detectedAlign,
          });
        } else {
          if (!desktop.flatEditJoinParagraph) return;
          paragraphReq = {
            lineObjectPaths: [line.objectPaths],
            newText: draftText,
            lineHeightPt: Math.max(6, line.fontSizePt * 1.25),
            align: line.detectedAlign,
            noWrap: true,
          };
          result = await desktop.flatEditJoinParagraph(docKey, pageNumber - 1, paragraphReq);
        }
        setInlineEdit(null);
        await onCommitMutation(pageNumber, result, 'Edit flat PDF text');
        didSucceed = true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err ?? '');
        if (isSharedFormError(err)) {
          onShowModal({ kind: 'shared-form', objectLabel: 'text line' });
        } else if (isMissingGlyphsError(err)) {
          if (onMissingGlyphsError) {
            onMissingGlyphsError(line, draftText, msg, {
              pageNumber,
              selectionRange,
              isParagraph: draftText.includes('\n'),
              paragraphRequest: paragraphReq,
            });
          } else {
            onShowModal({
              kind: 'missing-glyphs',
              fontName: line.fontName || line.rawFontName,
              rawFontName: line.rawFontName,
              newText: draftText,
              errorMessage: msg,
            });
          }
        } else {
          onShowModal({
            kind: 'error',
            title: 'Could Not Update PDF Text',
            message: msg || 'An unexpected error occurred while updating flat PDF text.',
          });
        }
      } finally {
        isMutatingRef.current = false;
        committingInlineRef.current = false;
        if (opts.exitToHand && didSucceed) {
          onExitToHand();
        }
      }
    },
    [
      docKey,
      pageNumber,
      onCommitMutation,
      onShowModal,
      onMissingGlyphsError,
      onExitToHand,
    ]
  );

  // Focus & auto-size inline textarea when opened
  useEffect(() => {
    if (!inlineEdit) return;
    const ta = textareaRef.current;
    if (!ta) return;
    ta.focus();
    const len = ta.value.length;
    ta.setSelectionRange(len, len);
  }, [inlineEdit?.line.id]);

  // Focus inline paragraph textarea when opened on this page
  useEffect(() => {
    if (!isParagraphEditingOnPage) return;
    const ta = paragraphTextareaRef.current;
    if (!ta) return;
    ta.focus();
    const len = ta.value.length;
    ta.setSelectionRange(len, len);
  }, [isParagraphEditingOnPage]);

  // Auto-size inline paragraph textarea height cleanly as text or lineHeight changes
  useEffect(() => {
    if (!isParagraphEditingOnPage || !inlineParagraphSession) return;
    const ta = paragraphTextareaRef.current;
    if (!ta) return;
    const minBoxH = Math.max(
      24,
      inlineParagraphSession.unionBoundsNorm.height * heightPx + 8
    );
    ta.style.height = 'auto';
    ta.style.height = `${Math.max(minBoxH, ta.scrollHeight + 4)}px`;
  }, [
    isParagraphEditingOnPage,
    inlineParagraphSession?.draftText,
    inlineParagraphSession?.fontSizePt,
    inlineParagraphSession?.lineHeightPt,
    inlineParagraphSession?.letterSpacingPt,
    inlineParagraphSession?.isBold,
    inlineParagraphSession?.isItalic,
    scale,
    heightPx,
  ]);

  // Click-away listener while inline text editor is active
  useEffect(() => {
    if (!inlineEdit) return;
    const onWindowPointerDown = (e: PointerEvent) => {
      if (hasBlockingModal) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (textareaRef.current && textareaRef.current.contains(target)) {
        return;
      }
      if (
        target.closest(
          '[data-ribbon-toolbar="true"], [data-ribbon-popover="true"], [role="dialog"]'
        )
      ) {
        return;
      }
      void commitInlineTextEdit({ exitToHand: false });
    };
    window.addEventListener('pointerdown', onWindowPointerDown, true);
    return () => window.removeEventListener('pointerdown', onWindowPointerDown, true);
  }, [inlineEdit, hasBlockingModal, commitInlineTextEdit]);

  // Click-away listener while inline paragraph editor is active on this page
  useEffect(() => {
    if (!isParagraphEditingOnPage || !onCommitInlineParagraph) return;
    const onWindowPointerDown = (e: PointerEvent) => {
      if (hasBlockingModal) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (paragraphTextareaRef.current && paragraphTextareaRef.current.contains(target)) {
        return;
      }
      if (
        target.closest(
          '[data-ribbon-toolbar="true"], [data-ribbon-popover="true"], [role="dialog"]'
        )
      ) {
        return;
      }
      void onCommitInlineParagraph({ exitToHand: false });
    };
    window.addEventListener('pointerdown', onWindowPointerDown, true);
    return () => window.removeEventListener('pointerdown', onWindowPointerDown, true);
  }, [isParagraphEditingOnPage, hasBlockingModal, onCommitInlineParagraph]);

  // ============================================================================
  // Delete / Backspace & Arrow-key Nudge for selected flat objects on this page
  // ============================================================================

  useEffect(() => {
    if (
      !isActive ||
      selectedItems.length === 0 ||
      inlineEdit !== null ||
      isParagraphEditingOnPage ||
      hasBlockingModal
    ) {
      return;
    }

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const activeEl = document.activeElement as HTMLElement | null;
      const isEditable = (el: HTMLElement | null): boolean => {
        if (!el) return false;
        if (el.isContentEditable) return true;
        return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT';
      };
      if (isEditable(target) || isEditable(activeEl)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        e.stopPropagation();
        if (isMutatingRef.current) return;
        const shared = selectedItems.find((it) => it.isSharedForm);
        if (shared) {
          onShowModal({ kind: 'shared-form', objectLabel: shared.kind });
          return;
        }
        const desktop = getDesktopBridge();
        if (!desktop?.flatEditDeleteObjects) return;
        const allPaths = selectedItems.flatMap((it) => it.objectPaths);
        if (allPaths.length === 0) return;

        isMutatingRef.current = true;
        void desktop
          .flatEditDeleteObjects(docKey, pageNumber - 1, allPaths)
          .then(async (result) => {
            onSelectItems(pageNumber, [], []);
            await onCommitMutation(pageNumber, result, 'Delete flat PDF object');
          })
          .catch((err) => {
            if (isSharedFormError(err)) {
              onShowModal({ kind: 'shared-form' });
            } else {
              console.error('[HezPDF] flatEditDeleteObjects failed:', err);
            }
          })
          .finally(() => {
            isMutatingRef.current = false;
          });
        return;
      }

      if (
        e.key === 'ArrowUp' ||
        e.key === 'ArrowDown' ||
        e.key === 'ArrowLeft' ||
        e.key === 'ArrowRight'
      ) {
        e.preventDefault();
        e.stopPropagation();
        if (isMutatingRef.current) return;
        const shared = selectedItems.find((it) => it.isSharedForm);
        if (shared) {
          onShowModal({ kind: 'shared-form', objectLabel: shared.kind });
          return;
        }
        const desktop = getDesktopBridge();
        if (!desktop?.flatEditTransformObjects) return;

        const stepPt = e.shiftKey ? 10 : 1;
        const pageW = Math.max(1, inspection?.widthPt || widthPx / Math.max(0.01, scale) || 612);
        const pageH = Math.max(1, inspection?.heightPt || heightPx / Math.max(0.01, scale) || 792);
        const dxNorm =
          e.key === 'ArrowLeft' ? -stepPt / pageW : e.key === 'ArrowRight' ? stepPt / pageW : 0;
        const dyNorm =
          e.key === 'ArrowUp' ? -stepPt / pageH : e.key === 'ArrowDown' ? stepPt / pageH : 0;

        const now = Date.now();
        if (!nudgeSessionRef.current || now - nudgeSessionRef.current.ts > 600) {
          nudgeSessionRef.current = {
            key: `flat-nudge-${pageNumber}-${now}-${Math.random().toString(36).slice(2, 6)}`,
            ts: now,
          };
        } else {
          nudgeSessionRef.current.ts = now;
        }
        const coalesceKey = nudgeSessionRef.current.key;

        const ops: FlatObjectTransformOp[] = selectedItems.map((it) => ({
          objectPaths: it.objectPaths,
          dxNorm,
          dyNorm,
        }));

        isMutatingRef.current = true;
        void desktop
          .flatEditTransformObjects(docKey, pageNumber - 1, ops, coalesceKey)
          .then(async (result) => {
            await onCommitMutation(pageNumber, result, 'Nudge flat PDF object');
          })
          .catch((err) => {
            if (isSharedFormError(err)) {
              onShowModal({ kind: 'shared-form' });
            } else {
              console.error('[HezPDF] flatEditTransformObjects (nudge) failed:', err);
            }
          })
          .finally(() => {
            isMutatingRef.current = false;
          });
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [
    isActive,
    selectedItems,
    inlineEdit,
    hasBlockingModal,
    docKey,
    pageNumber,
    inspection?.widthPt,
    inspection?.heightPt,
    widthPx,
    heightPx,
    scale,
    onSelectItems,
    onCommitMutation,
    onShowModal,
  ]);

  // ============================================================================
  // Global pointermove / pointerup for active move, resize, or marquee drag
  // ============================================================================

  useEffect(() => {
    if (!pointerOp) return;

    const onWindowPointerMove = (e: PointerEvent) => {
      const op = pointerOpRef.current;
      if (!op) return;

      if (op.kind === 'move') {
        const dxPx = e.clientX - op.startClientX;
        const dyPx = e.clientY - op.startClientY;
        const didMove = op.didMove || Math.hypot(dxPx, dyPx) >= 3;
        setPointerOp({ ...op, dxPx, dyPx, didMove });
        return;
      }

      if (op.kind === 'resize') {
        const dxNorm = (e.clientX - op.startClientX) / Math.max(1, widthPx);
        const dyNorm = (e.clientY - op.startClientY) / Math.max(1, heightPx);
        const didMove = op.didMove || Math.hypot(e.clientX - op.startClientX, e.clientY - op.startClientY) >= 2;
        const box = op.origUnionNorm;
        const bw = Math.max(1e-4, box.width);
        const bh = Math.max(1e-4, box.height);

        let scaleX = 1;
        let scaleY = 1;
        if (op.handle.includes('e')) {
          scaleX = Math.max(0.05, (bw + dxNorm) / bw);
        } else if (op.handle.includes('w')) {
          scaleX = Math.max(0.05, (bw - dxNorm) / bw);
        }
        if (op.handle.includes('s')) {
          scaleY = Math.max(0.05, (bh + dyNorm) / bh);
        } else if (op.handle.includes('n')) {
          scaleY = Math.max(0.05, (bh - dyNorm) / bh);
        }

        const isCorner = op.handle.length === 2;
        if (isCorner && e.shiftKey) {
          const uniform = Math.abs(scaleX - 1) >= Math.abs(scaleY - 1) ? scaleX : scaleY;
          scaleX = Math.max(0.05, uniform);
          scaleY = Math.max(0.05, uniform);
        }

        setPointerOp({ ...op, scaleX, scaleY, didMove });
        return;
      }

      if (op.kind === 'marquee') {
        const pt = clientToNorm(e.clientX, e.clientY);
        if (!pt) return;
        const didDrag =
          op.didDrag || Math.hypot(e.clientX - op.startClientX, e.clientY - op.startClientY) >= 4;
        setPointerOp({
          ...op,
          curNormX: pt.normX,
          curNormY: pt.normY,
          didDrag,
        });
      }
    };

    const onWindowPointerUp = () => {
      const op = pointerOpRef.current;
      setPointerOp(null);
      if (!op) return;

      if (op.kind === 'marquee') {
        if (!op.didDrag) {
          if (!op.additive) {
            onSelectItems(pageNumber, [], []);
            if (inspection?.pageClassification.isLikelyScan) {
              onShowModal({ kind: 'scanned-page', pageNumber });
            }
          }
          return;
        }
        const marqueeBounds: FlatBoundsNorm = {
          x: Math.min(op.startNormX, op.curNormX),
          y: Math.min(op.startNormY, op.curNormY),
          width: Math.abs(op.curNormX - op.startNormX),
          height: Math.abs(op.curNormY - op.startNormY),
        };
        const hitIds = items
          .filter((it) => !it.isSharedForm && rectsIntersect(it.boundsNorm, marqueeBounds))
          .map((it) => it.id);
        const nextIds = op.additive ? [...op.baseSelectedIds, ...hitIds] : hitIds;
        selectIdsWithObjects(nextIds);
        return;
      }

      if (op.kind === 'move') {
        if (!op.didMove) {
          if (op.wasAlreadySelectedMulti) {
            selectIdsWithObjects([op.clickedId]);
          }
          return;
        }
        const dxNorm = op.dxPx / Math.max(1, widthPx);
        const dyNorm = op.dyPx / Math.max(1, heightPx);
        if (Math.abs(dxNorm) < 1e-5 && Math.abs(dyNorm) < 1e-5) return;

        const desktop = getDesktopBridge();
        if (!desktop?.flatEditTransformObjects || isMutatingRef.current) return;

        const ops: FlatObjectTransformOp[] = op.items.map((it) => ({
          objectPaths: it.objectPaths,
          dxNorm,
          dyNorm,
        }));

        isMutatingRef.current = true;
        void desktop
          .flatEditTransformObjects(docKey, pageNumber - 1, ops, op.coalesceKey)
          .then(async (result) => {
            await onCommitMutation(pageNumber, result, 'Move flat PDF object');
          })
          .catch((err) => {
            if (isSharedFormError(err)) {
              onShowModal({ kind: 'shared-form' });
            } else {
              console.error('[HezPDF] flatEditTransformObjects (move) failed:', err);
            }
          })
          .finally(() => {
            isMutatingRef.current = false;
          });
        return;
      }

      if (op.kind === 'resize') {
        if (!op.didMove) return;
        if (Math.abs(op.scaleX - 1) < 1e-4 && Math.abs(op.scaleY - 1) < 1e-4) return;

        const desktop = getDesktopBridge();
        if (!desktop?.flatEditTransformObjects || isMutatingRef.current) return;

        const ops: FlatObjectTransformOp[] = op.items.map((it) => ({
          objectPaths: it.objectPaths,
          scaleX: op.scaleX,
          scaleY: op.scaleY,
          pivotXNorm: op.pivotXNorm,
          pivotYNorm: op.pivotYNorm,
        }));

        isMutatingRef.current = true;
        void desktop
          .flatEditTransformObjects(docKey, pageNumber - 1, ops, op.coalesceKey)
          .then(async (result) => {
            await onCommitMutation(pageNumber, result, 'Resize flat PDF object');
          })
          .catch((err) => {
            if (isSharedFormError(err)) {
              onShowModal({ kind: 'shared-form' });
            } else {
              console.error('[HezPDF] flatEditTransformObjects (resize) failed:', err);
            }
          })
          .finally(() => {
            isMutatingRef.current = false;
          });
      }
    };

    window.addEventListener('pointermove', onWindowPointerMove);
    window.addEventListener('pointerup', onWindowPointerUp);
    window.addEventListener('pointercancel', onWindowPointerUp);
    return () => {
      window.removeEventListener('pointermove', onWindowPointerMove);
      window.removeEventListener('pointerup', onWindowPointerUp);
      window.removeEventListener('pointercancel', onWindowPointerUp);
    };
  }, [
    pointerOp !== null,
    widthPx,
    heightPx,
    clientToNorm,
    items,
    inspection?.pageClassification.isLikelyScan,
    docKey,
    pageNumber,
    onSelectItems,
    selectIdsWithObjects,
    onCommitMutation,
    onShowModal,
  ]);

  // ============================================================================
  // Overlay pointer handlers
  // ============================================================================

  const handleOverlayPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (pointerOpRef.current || inlineEditRef.current || isParagraphEditingOnPage) return;
      const pt = clientToNorm(e.clientX, e.clientY);
      if (!pt) {
        setHoveredItemId(null);
        return;
      }
      const hit = hitTestPoint(pt.normX, pt.normY);
      setHoveredItemId(hit ? hit.id : null);
    },
    [clientToNorm, hitTestPoint, isParagraphEditingOnPage]
  );

  const handleOverlayPointerLeave = useCallback(() => {
    if (!pointerOpRef.current) {
      setHoveredItemId(null);
    }
  }, []);

  const handleOverlayPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!isActive || e.button !== 0) return;
      if (inlineEditRef.current || isParagraphEditingOnPage) return;

      const pt = clientToNorm(e.clientX, e.clientY);
      if (!pt) return;

      const hit = hitTestPoint(pt.normX, pt.normY);
      const isToggleModifier = e.ctrlKey || e.metaKey;
      const isRangeModifier = e.shiftKey;

      e.stopPropagation();

      if (!hit) {
        setPointerOp({
          kind: 'marquee',
          startNormX: pt.normX,
          startNormY: pt.normY,
          curNormX: pt.normX,
          curNormY: pt.normY,
          startClientX: e.clientX,
          startClientY: e.clientY,
          additive: isToggleModifier || isRangeModifier,
          baseSelectedIds: [...selectedItemIds],
          didDrag: false,
        });
        return;
      }

      if (hit.isSharedForm) {
        onShowModal({
          kind: 'shared-form',
          objectLabel: hit.kind === 'text' ? 'text line' : hit.kind,
        });
        return;
      }

      const alreadySelected = selectedSet.has(hit.id);

      // True Shift+Click reading-order range selection
      if (isRangeModifier) {
        const anchorId = selectionAnchorIdRef.current;
        const anchorItem = anchorId ? itemsById.get(anchorId) : undefined;
        if (anchorItem && !anchorItem.isSharedForm) {
          const restrictToText = anchorItem.kind === 'text' && hit.kind === 'text';
          const ordered = buildReadingOrderSelectableItems(items, restrictToText);
          const anchorIdx = ordered.findIndex((it) => it.id === anchorItem.id);
          const hitIdx = ordered.findIndex((it) => it.id === hit.id);
          if (anchorIdx >= 0 && hitIdx >= 0) {
            const start = Math.min(anchorIdx, hitIdx);
            const end = Math.max(anchorIdx, hitIdx);
            const rangeIds = ordered.slice(start, end + 1).map((it) => it.id);
            const nextIds = isToggleModifier ? [...selectedItemIds, ...rangeIds] : rangeIds;
            selectIdsWithObjects(nextIds);
            return;
          }
        }
        // Fallback when no valid anchor exists yet on this page
        selectionAnchorIdRef.current = hit.id;
        selectIdsWithObjects(isToggleModifier ? [...selectedItemIds, hit.id] : [hit.id]);
        return;
      }

      // Ctrl/Meta+Click individual toggle
      if (isToggleModifier) {
        const nextIds = alreadySelected
          ? selectedItemIds.filter((id) => id !== hit.id)
          : [...selectedItemIds, hit.id];
        if (!alreadySelected) {
          selectionAnchorIdRef.current = hit.id;
        } else if (selectionAnchorIdRef.current === hit.id) {
          selectionAnchorIdRef.current = nextIds.length > 0 ? nextIds[nextIds.length - 1] : null;
        }
        selectIdsWithObjects(nextIds);
        return;
      }

      selectionAnchorIdRef.current = hit.id;

      let dragItems: FlatEditableItem[];
      let wasAlreadySelectedMulti = false;
      if (alreadySelected) {
        dragItems = selectedItems;
        wasAlreadySelectedMulti = selectedItems.length > 1;
      } else {
        selectIdsWithObjects([hit.id]);
        dragItems = [hit];
      }

      setPointerOp({
        kind: 'move',
        startClientX: e.clientX,
        startClientY: e.clientY,
        dxPx: 0,
        dyPx: 0,
        didMove: false,
        clickedId: hit.id,
        wasAlreadySelectedMulti,
        coalesceKey: `flat-drag-${pageNumber}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        items: dragItems,
      });
    },
    [
      isActive,
      isParagraphEditingOnPage,
      clientToNorm,
      hitTestPoint,
      items,
      itemsById,
      selectedItemIds,
      selectedSet,
      selectedItems,
      pageNumber,
      selectIdsWithObjects,
      onShowModal,
    ]
  );

  const handleOverlayDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!isActive || isParagraphEditingOnPage) return;
      const pt = clientToNorm(e.clientX, e.clientY);
      if (!pt) return;
      const hit = hitTestPoint(pt.normX, pt.normY);
      if (!hit || hit.kind !== 'text') return;

      e.preventDefault();
      e.stopPropagation();

      if (hit.isSharedForm) {
        onShowModal({ kind: 'shared-form', objectLabel: 'text line' });
        return;
      }

      setPointerOp(null);
      selectIdsWithObjects([hit.id]);
      setInlineEdit({
        line: hit.line,
        originalText: hit.line.text,
        draftText: hit.line.text,
      });
    },
    [isActive, clientToNorm, hitTestPoint, selectIdsWithObjects, onShowModal]
  );

  const startResizeHandle = useCallback(
    (handle: ResizeHandleId, e: React.PointerEvent<HTMLDivElement>) => {
      if (!isActive || e.button !== 0 || !selectedUnionNorm || selectedItems.length === 0) return;
      e.preventDefault();
      e.stopPropagation();

      const shared = selectedItems.find((it) => it.isSharedForm);
      if (shared) {
        onShowModal({ kind: 'shared-form', objectLabel: shared.kind });
        return;
      }

      const box = selectedUnionNorm;
      const pivotXNorm = handle.includes('e')
        ? box.x
        : handle.includes('w')
        ? box.x + box.width
        : box.x + box.width / 2;
      const pivotYNorm = handle.includes('s')
        ? box.y
        : handle.includes('n')
        ? box.y + box.height
        : box.y + box.height / 2;

      setPointerOp({
        kind: 'resize',
        handle,
        startClientX: e.clientX,
        startClientY: e.clientY,
        origUnionNorm: box,
        scaleX: 1,
        scaleY: 1,
        pivotXNorm,
        pivotYNorm,
        didMove: false,
        coalesceKey: `flat-resize-${pageNumber}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        items: selectedItems,
      });
    },
    [isActive, selectedUnionNorm, selectedItems, pageNumber, onShowModal]
  );

  if (!isActive) return null;

  // Dynamic cursor
  let cursorStyle: React.CSSProperties['cursor'] = 'default';
  if (pointerOp?.kind === 'move') {
    cursorStyle = 'move';
  } else if (pointerOp?.kind === 'resize') {
    cursorStyle = getHandleCursor(pointerOp.handle);
  } else if (pointerOp?.kind === 'marquee') {
    cursorStyle = 'crosshair';
  } else if (inlineEdit) {
    cursorStyle = 'text';
  } else if (hoveredItem) {
    if (hoveredItem.isSharedForm) {
      cursorStyle = 'not-allowed';
    } else if (selectedSet.has(hoveredItem.id)) {
      cursorStyle = hoveredItem.kind === 'text' ? 'move' : 'move';
    } else if (hoveredItem.kind === 'text') {
      cursorStyle = 'text';
    } else {
      cursorStyle = 'pointer';
    }
  }

  // Transform helper for live preview during move/resize
  const getLiveBoxPx = (b: FlatBoundsNorm, isSelectedItem: boolean) => {
    let x = b.x * widthPx;
    let y = b.y * heightPx;
    let w = b.width * widthPx;
    let h = b.height * heightPx;

    if (isSelectedItem && pointerOp?.kind === 'move' && pointerOp.didMove) {
      x += pointerOp.dxPx;
      y += pointerOp.dyPx;
    } else if (isSelectedItem && pointerOp?.kind === 'resize' && pointerOp.didMove) {
      const px = pointerOp.pivotXNorm * widthPx;
      const py = pointerOp.pivotYNorm * heightPx;
      x = px + (x - px) * pointerOp.scaleX;
      y = py + (y - py) * pointerOp.scaleY;
      w = w * pointerOp.scaleX;
      h = h * pointerOp.scaleY;
    }

    return { x, y, w: Math.max(4, w), h: Math.max(4, h) };
  };

  const liveUnionPx = selectedUnionNorm ? getLiveBoxPx(selectedUnionNorm, true) : null;

  // In 'flat-only' scope, mount above annotations so flat-edit owns all page pointers cleanly.
  // In 'everything' scope, sit just below annotations when idle so annotations remain clickable,
  // and elevate above annotations while actively dragging/resizing/marqueing/inline-editing.
  const overlayZIndex =
    scope === 'flat-only' || pointerOp !== null || inlineEdit !== null || isParagraphEditingOnPage
      ? BASE_TIER_Z.CANVAS.ANNOTATION_HANDLE + 4
      : BASE_TIER_Z.CANVAS.VECTOR_ANNOTATIONS - 1;

  const resizeHandles: Array<{ id: ResizeHandleId; left: number; top: number }> = liveUnionPx
    ? [
        { id: 'nw', left: liveUnionPx.x, top: liveUnionPx.y },
        { id: 'n', left: liveUnionPx.x + liveUnionPx.w / 2, top: liveUnionPx.y },
        { id: 'ne', left: liveUnionPx.x + liveUnionPx.w, top: liveUnionPx.y },
        { id: 'e', left: liveUnionPx.x + liveUnionPx.w, top: liveUnionPx.y + liveUnionPx.h / 2 },
        { id: 'se', left: liveUnionPx.x + liveUnionPx.w, top: liveUnionPx.y + liveUnionPx.h },
        { id: 's', left: liveUnionPx.x + liveUnionPx.w / 2, top: liveUnionPx.y + liveUnionPx.h },
        { id: 'sw', left: liveUnionPx.x, top: liveUnionPx.y + liveUnionPx.h },
        { id: 'w', left: liveUnionPx.x, top: liveUnionPx.y + liveUnionPx.h / 2 },
      ]
    : [];

  return (
    <div
      ref={overlayRef}
      data-flat-edit-overlay="true"
      data-flat-edit-page={pageNumber}
      onPointerMove={handleOverlayPointerMove}
      onPointerLeave={handleOverlayPointerLeave}
      onPointerDown={handleOverlayPointerDown}
      onDoubleClick={handleOverlayDoubleClick}
      className="absolute inset-0 select-none"
      style={{
        zIndex: overlayZIndex,
        cursor: cursorStyle,
      }}
    >
      {/* Hover outline */}
      {hoveredItem &&
        !selectedSet.has(hoveredItem.id) &&
        !pointerOp &&
        !isParagraphEditingOnPage &&
        inlineEdit?.line.id !== hoveredItem.id && (() => {
          const box = getLiveBoxPx(hoveredItem.boundsNorm, false);
          return (
            <div
              className={`pointer-events-none absolute box-border rounded-[2px] ${
                hoveredItem.isSharedForm
                  ? 'border border-dashed border-amber-500 bg-amber-400/10'
                  : 'border border-dashed border-blue-500/80 bg-blue-500/5'
              }`}
              style={{
                left: `${box.x}px`,
                top: `${box.y}px`,
                width: `${box.w}px`,
                height: `${box.h}px`,
              }}
            >
              {hoveredItem.isSharedForm && (
                <span className="absolute -top-4 left-0 inline-flex items-center gap-0.5 px-1 py-0.5 rounded bg-amber-600 text-white text-[9px] font-semibold leading-none whitespace-nowrap shadow-xs">
                  <Lock className="w-2.5 h-2.5" />
                  Shared
                </span>
              )}
            </div>
          );
        })()}

      {/* Per-item selection outlines */}
      {!isParagraphEditingOnPage &&
        selectedItems.map((it) => {
          if (inlineEdit?.line.id === it.id) return null;
          const box = getLiveBoxPx(it.boundsNorm, true);
          return (
            <div
              key={it.id}
              className="pointer-events-none absolute box-border rounded-[2px] border border-blue-600/80 bg-blue-500/8"
              style={{
                left: `${box.x}px`,
                top: `${box.y}px`,
                width: `${box.w}px`,
                height: `${box.h}px`,
              }}
            />
          );
        })}

      {/* Union selection bounding box + 8 resize handles */}
      {liveUnionPx && !inlineEdit && !isParagraphEditingOnPage && (
        <>
          <div
            className="pointer-events-none absolute box-border border-[1.5px] border-blue-600 rounded-[2px]"
            style={{
              left: `${liveUnionPx.x}px`,
              top: `${liveUnionPx.y}px`,
              width: `${liveUnionPx.w}px`,
              height: `${liveUnionPx.h}px`,
              boxShadow: '0 0 0 2px rgba(37, 99, 235, 0.14)',
            }}
          />
          {pointerOp?.kind !== 'move' &&
            resizeHandles.map((h) => (
              <div
                key={h.id}
                data-flat-resize-handle={h.id}
                onPointerDown={(e) => startResizeHandle(h.id, e)}
                className="absolute w-[8px] h-[8px] rounded-[2px] bg-white border-[1.5px] border-blue-600 shadow-xs hover:bg-blue-600 transition-colors"
                style={{
                  left: `${h.left - 4}px`,
                  top: `${h.top - 4}px`,
                  cursor: getHandleCursor(h.id),
                }}
              />
            ))}
        </>
      )}

      {/* Drag-box marquee */}
      {pointerOp?.kind === 'marquee' && pointerOp.didDrag && (
        <div
          className="pointer-events-none absolute border border-blue-600 bg-blue-500/12 rounded-[1px]"
          style={{
            left: `${Math.min(pointerOp.startNormX, pointerOp.curNormX) * widthPx}px`,
            top: `${Math.min(pointerOp.startNormY, pointerOp.curNormY) * heightPx}px`,
            width: `${Math.abs(pointerOp.curNormX - pointerOp.startNormX) * widthPx}px`,
            height: `${Math.abs(pointerOp.curNormY - pointerOp.startNormY) * heightPx}px`,
          }}
        />
      )}

      {/* White-backed inline text editor (single line) */}
      {inlineEdit && !isParagraphEditingOnPage && (() => {
        const line = inlineEdit.line;
        const leftPx = line.boundsNorm.x * widthPx;
        const topPx = line.boundsNorm.y * heightPx;
        const minW = Math.max(48, line.boundsNorm.width * widthPx + 16);
        const fontSizePx = Math.max(7, line.fontSizePt * scale);
        const lineCount = Math.max(1, inlineEdit.draftText.split('\n').length);
        const minH = Math.max(
          line.boundsNorm.height * heightPx + 4,
          lineCount * fontSizePx * 1.25 + 6
        );
        const rotationTransform =
          Math.abs(line.rotationDeg) > 0.5 ? `rotate(${line.rotationDeg}deg)` : undefined;

        return (
          <textarea
            ref={textareaRef}
            data-flat-inline-editor="true"
            value={inlineEdit.draftText}
            onChange={(e) =>
              setInlineEdit((prev) => (prev ? { ...prev, draftText: e.target.value } : null))
            }
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                void commitInlineTextEdit({ exitToHand: true });
                return;
              }
              // Enter inserts a newline naturally inside <textarea> (does NOT commit).
              // Stop propagation so global canvas shortcuts never fire while typing.
              e.stopPropagation();
            }}
            onBlur={(e) => {
              if (hasBlockingModal) return;
              const related = e.relatedTarget as HTMLElement | null;
              if (
                related?.closest(
                  '[data-ribbon-toolbar="true"], [data-ribbon-popover="true"], [role="dialog"]'
                )
              ) {
                return;
              }
              void commitInlineTextEdit({ exitToHand: false });
            }}
            spellCheck={false}
            className="absolute bg-white border border-blue-500 ring-2 ring-blue-500/40 rounded-[2px] shadow-md outline-none resize-none overflow-hidden px-1 py-0.5 leading-[1.25]"
            style={{
              left: `${Math.max(0, leftPx - 4)}px`,
              top: `${Math.max(0, topPx - 2)}px`,
              minWidth: `${minW}px`,
              width: `${Math.min(Math.max(minW, widthPx - Math.max(0, leftPx - 4) - 4), Math.max(minW, inlineEdit.draftText.length * fontSizePx * 0.65 + 24))}px`,
              minHeight: `${minH}px`,
              fontSize: `${fontSizePx}px`,
              color: line.fillColorHex || '#0F172A',
              fontWeight: line.isBold ? 700 : 400,
              fontStyle: line.isItalic ? 'italic' : 'normal',
              textAlign: line.detectedAlign,
              transform: rotationTransform,
              transformOrigin: 'top left',
              zIndex: BASE_TIER_Z.CANVAS.ANNOTATION_HANDLE + 8,
            }}
          />
        );
      })()}

      {/* White-backed inline multi-line paragraph editor (Join into Paragraph) */}
      {isParagraphEditingOnPage && inlineParagraphSession && (() => {
        const s = inlineParagraphSession;
        const leftPx = Math.max(0, s.unionBoundsNorm.x * widthPx - 4);
        const topPx = Math.max(0, s.unionBoundsNorm.y * heightPx - 2);
        const boxW = Math.min(
          Math.max(64, widthPx - leftPx - 4),
          Math.max(64, s.unionBoundsNorm.width * widthPx + 12)
        );
        const fontSizePx = Math.max(7, s.fontSizePt * scale);
        const lineHeightPx = Math.max(fontSizePx * 0.9, s.lineHeightPt * scale);
        const minH = Math.max(s.unionBoundsNorm.height * heightPx + 8, lineHeightPx * 2 + 8);

        return (
          <textarea
            ref={paragraphTextareaRef}
            data-flat-inline-editor="true"
            data-flat-inline-paragraph="true"
            value={s.draftText}
            onChange={(e) => onUpdateInlineParagraphText?.(e.target.value)}
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                void onCommitInlineParagraph?.({ exitToHand: true });
                return;
              }
              // Enter inserts a newline naturally inside <textarea>
              e.stopPropagation();
            }}
            spellCheck={false}
            className="absolute bg-white/95 border border-blue-600 ring-2 ring-blue-500/40 rounded-[2px] shadow-lg outline-none resize-none overflow-hidden px-1 py-0.5"
            style={{
              left: `${leftPx}px`,
              top: `${topPx}px`,
              width: `${boxW}px`,
              minHeight: `${minH}px`,
              fontSize: `${fontSizePx}px`,
              lineHeight: `${lineHeightPx}px`,
              color: s.fillColorHex || '#0F172A',
              fontWeight: s.isBold ? 700 : 400,
              fontStyle: s.isItalic ? 'italic' : 'normal',
              textAlign: s.align,
              letterSpacing:
                s.letterSpacingPt !== 0 ? `${s.letterSpacingPt * scale}px` : undefined,
              zIndex: BASE_TIER_Z.CANVAS.ANNOTATION_HANDLE + 9,
            }}
          />
        );
      })()}
    </div>
  );
};

// ============================================================================
// Dismissible Popup Modal for Flat-Edit Edge Cases
// ============================================================================

export interface FlatPdfEditNoticeModalProps {
  modal: FlatPdfEditModalPayload | null;
  onClose: () => void;
  onOpenFixScan?: () => void;
  onOpenFontReplacementForVariant?: (payload: {
    pageNumber: number;
    line: FlatTextLineObject;
    requestedVariant: string;
    desiredBold?: boolean;
    desiredItalic?: boolean;
  }) => void;
  onLoadCustomFontForVariant?: (payload: {
    pageNumber: number;
    line: FlatTextLineObject;
    desiredBold?: boolean;
    desiredItalic?: boolean;
  }) => void;
}

export const FlatPdfEditNoticeModal: React.FC<FlatPdfEditNoticeModalProps> = ({
  modal,
  onClose,
  onOpenFixScan,
  onOpenFontReplacementForVariant,
  onLoadCustomFontForVariant,
}) => {
  useEffect(() => {
    if (!modal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [modal, onClose]);

  if (!modal) return null;

  let title = '';
  let subtitle = '';
  let body: React.ReactNode = null;
  let accentBg = 'bg-amber-50/90 border-amber-200/80';
  let iconWrap = 'bg-amber-100 border-amber-300/70 text-amber-700';
  let icon: React.ReactNode = <AlertTriangle className="w-4 h-4" />;
  let primaryAction: { label: string; onClick: () => void } | null = null;
  let secondaryAction: { label: string; onClick: () => void } | null = null;

  if (modal.kind === 'shared-form') {
    title = 'Locked Shared Element';
    subtitle = 'Form XObject shared across multiple pages';
    accentBg = 'bg-amber-50/90 border-amber-200/80';
    iconWrap = 'bg-amber-100 border-amber-300/70 text-amber-700';
    icon = <Lock className="w-4 h-4" />;
    body = (
      <p className="text-[12.5px] leading-relaxed text-slate-700">
        This {modal.objectLabel || 'element'} is part of a PDF Form XObject shared across multiple
        pages (such as a repeating letterhead, header, or watermark). It is locked in Edit Flat PDF
        to prevent unintended changes from corrupting other pages in the document.
      </p>
    );
  } else if (modal.kind === 'scanned-page') {
    title = 'Scanned Page Detected';
    subtitle = `Page ${modal.pageNumber} appears to be a flat scan image`;
    accentBg = 'bg-sky-50/90 border-sky-200/80';
    iconWrap = 'bg-sky-100 border-sky-300/70 text-sky-700';
    icon = <Scan className="w-4 h-4" />;
    body = (
      <div className="space-y-2 text-[12.5px] leading-relaxed text-slate-700">
        <p>
          Page {modal.pageNumber} consists of a scanned image with no native PDF text objects, so
          individual lines of text cannot be edited directly as flat PDF text.
        </p>
        <p className="text-[12px] text-slate-600">
          You can still move, resize, or delete the page image, use <strong>Typewriter</strong> to
          place new text on top, or run <strong>Fix Scan</strong> to clean up and OCR this page.
        </p>
      </div>
    );
    if (onOpenFixScan) {
      primaryAction = {
        label: 'Open Fix Scan',
        onClick: () => {
          onClose();
          onOpenFixScan();
        },
      };
    }
  } else if (modal.kind === 'paths-truncated') {
    title = 'Complex Vector Drawing';
    subtitle = `Page ${modal.pageNumber} exceeds interactive vector path cap`;
    accentBg = 'bg-slate-50 border-slate-200';
    iconWrap = 'bg-slate-100 border-slate-300/80 text-slate-700';
    icon = <Layers className="w-4 h-4" />;
    body = (
      <p className="text-[12.5px] leading-relaxed text-slate-700">
        Page {modal.pageNumber} contains{' '}
        <strong>{modal.totalPathCount.toLocaleString()}</strong> vector paths (typical of CAD
        drawings or blueprints). To keep editing fast and responsive, Edit Flat PDF exposes the
        first <strong>{modal.shownCount.toLocaleString()}</strong> paths interactively while all
        text lines and images remain fully editable.
      </p>
    );
  } else if (modal.kind === 'missing-font-variant') {
    title = `${modal.requestedVariant} Font Face Not Installed`;
    subtitle = modal.fontName || 'PDF Text Font';
    accentBg = 'bg-amber-50/90 border-amber-200/80';
    iconWrap = 'bg-amber-100 border-amber-300/70 text-amber-700';
    icon = <Type className="w-4 h-4" />;
    body = (
      <div className="space-y-2 text-[12.5px] leading-relaxed text-slate-700">
        <p>
          A dedicated <strong>{modal.requestedVariant}</strong> font face for{' '}
          <strong>{modal.fontName}</strong> is not installed on this computer, so it cannot be
          applied automatically without choosing a substitute font.
        </p>
        <p className="text-[12px] text-slate-600">
          You can select a matching Bold/Italic replacement font from your system fonts or load a
          custom <code className="font-mono text-[11px]">.ttf</code> /{' '}
          <code className="font-mono text-[11px]">.otf</code> font file.
        </p>
      </div>
    );
    if (onOpenFontReplacementForVariant) {
      const payload = {
        pageNumber: modal.pageNumber,
        line: modal.line,
        requestedVariant: modal.requestedVariant,
        desiredBold: modal.desiredBold,
        desiredItalic: modal.desiredItalic,
      };
      primaryAction = {
        label: 'Choose Replacement Font',
        onClick: () => {
          onClose();
          onOpenFontReplacementForVariant(payload);
        },
      };
    }
    if (onLoadCustomFontForVariant) {
      const payload = {
        pageNumber: modal.pageNumber,
        line: modal.line,
        desiredBold: modal.desiredBold,
        desiredItalic: modal.desiredItalic,
      };
      secondaryAction = {
        label: 'Load .ttf / .otf...',
        onClick: () => {
          onClose();
          onLoadCustomFontForVariant(payload);
        },
      };
    }
  } else if (modal.kind === 'missing-glyphs') {
    const missingDetail = extractMissingGlyphsHint(modal.errorMessage);
    title = 'Embedded Font Missing Characters';
    subtitle = modal.fontName || modal.rawFontName || 'Subsetted PDF Font';
    accentBg = 'bg-indigo-50/90 border-indigo-200/80';
    iconWrap = 'bg-indigo-100 border-indigo-300/70 text-indigo-700';
    icon = <Type className="w-4 h-4" />;
    body = (
      <div className="space-y-2 text-[12.5px] leading-relaxed text-slate-700">
        <p>
          The embedded font subset <strong>{modal.fontName || modal.rawFontName}</strong> does not
          contain glyphs for some characters in your edited text, so it cannot be updated in-place
          without substituting a font.
        </p>
        {missingDetail && (
          <div className="rounded-md border border-indigo-200/80 bg-indigo-50/60 px-3 py-2 text-[11.5px] font-mono text-indigo-900 break-all">
            {missingDetail}
          </div>
        )}
      </div>
    );
  } else if (modal.kind === 'error') {
    title = modal.title || 'Edit Flat PDF Error';
    subtitle = 'Flat PDF operation failed';
    accentBg = 'bg-red-50/90 border-red-200/80';
    iconWrap = 'bg-red-100 border-red-300/70 text-red-700';
    icon = <AlertTriangle className="w-4 h-4" />;
    body = (
      <div className="space-y-2 text-[12.5px] leading-relaxed text-slate-700">
        <p>The flat PDF edit could not be applied:</p>
        <div className="rounded-md border border-red-200/80 bg-red-50/70 px-3 py-2 text-[11.5px] font-mono text-red-900 break-words">
          {modal.message}
        </div>
      </div>
    );
  } else {
    icon = <FileWarning className="w-4 h-4" />;
  }

  return (
    <div
      className="fixed inset-0 flex items-center justify-center bg-slate-900/50 backdrop-blur-[1px] p-4"
      style={{ zIndex: OVERLAY_TIER_Z.TOAST - 10 }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="flat-edit-notice-modal-title"
        className="w-full max-w-[440px] rounded-xl border border-slate-200 bg-white shadow-2xl overflow-hidden"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className={`flex items-center justify-between gap-2.5 px-5 py-3.5 border-b ${accentBg}`}>
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className={`w-7 h-7 rounded-lg border flex items-center justify-center shrink-0 ${iconWrap}`}
            >
              {icon}
            </div>
            <div className="min-w-0">
              <h3
                id="flat-edit-notice-modal-title"
                className="text-sm font-semibold text-slate-900 leading-tight"
              >
                {title}
              </h3>
              {subtitle && (
                <p className="text-[11px] text-slate-600 leading-tight mt-0.5 truncate">
                  {subtitle}
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-black/5 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 py-4">{body}</div>

        <div className="flex items-center justify-end gap-2 px-5 py-3 bg-slate-50 border-t border-slate-200/80">
          {secondaryAction && (
            <button
              type="button"
              onClick={secondaryAction.onClick}
              className="px-3 py-1.5 rounded-md border border-slate-300 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-100 transition-colors cursor-pointer"
            >
              {secondaryAction.label}
            </button>
          )}
          {primaryAction && (
            <button
              type="button"
              onClick={primaryAction.onClick}
              className="px-3.5 py-1.5 rounded-md border border-blue-600 bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 transition-colors cursor-pointer"
            >
              {primaryAction.label}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className={`px-3.5 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
              primaryAction || secondaryAction
                ? 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                : 'border border-slate-900 bg-slate-900 text-white hover:bg-slate-800'
            }`}
          >
            {primaryAction ? 'Cancel' : 'Got It'}
          </button>
        </div>
      </div>
    </div>
  );
};
