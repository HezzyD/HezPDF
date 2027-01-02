import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronsDown,
  Crosshair,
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
  SystemFontEntry,
  getDesktopBridge,
} from '../utils/desktopBridge';
import {
  FlatEditFilters,
  FlatEditScope,
  PersistedFlatJoinedParagraph,
  ToolId,
} from '../types/pdf';
import {
  LayoutTextItemInput,
  segmentAndOrderPageTextItems,
} from '../utils/ocrTextLayout';
import { BASE_TIER_Z, OVERLAY_TIER_Z } from '../utils/uiStacking';
import {
  getRegisteredCustomFontCssFamily,
  registerCustomFlatEditFontFace,
} from '../utils/customFontRegistry';
import {
  registerFlatInlineAlignUpdater,
  registerFlatInlineEditFlusher,
  runFlatEditSerialized,
  setActiveFlatParagraphEffectiveWidthPt,
} from '../utils/flatEditMutex';
import {
  buildSmartJoinedTextFromFlatLines,
  computeMedianFlatLineStepPt,
  sortFlatTextLinesTopToBottom,
} from '../utils/flatEditConversion';
import {
  computeFlatCssLetterSpacingPx,
  computeFlatInlineHorizontalLayout,
  computeFlatInlineTopPx,
  computeFlatPreviewScaleX,
  measureFlatCssFontMetrics,
  measureFlatHorizontalInkMetrics,
  measureTrackedTextVisualWidthPx,
} from '../utils/flatEditLayout';
import {
  ensureEmbeddedFlatFontLoaded,
  getEmbeddedFlatFontsVersion,
  getLoadedEmbeddedFlatFontFamily,
  subscribeEmbeddedFlatFonts,
} from '../utils/flatEditEmbeddedFonts';

export { getRegisteredCustomFontCssFamily, registerCustomFlatEditFontFace };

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
      docKey?: string;
      fontName: string;
      requestedVariant: string;
      line: FlatTextLineObject;
      pageNumber: number;
      desiredBold?: boolean;
      desiredItalic?: boolean;
      isParagraph?: boolean;
      paragraphRequest?: FlatJoinParagraphRequest | null;
      newText?: string;
      onCommittedSuccess?: () => void;
    }
  | {
      kind: 'error';
      title: string;
      message: string;
    };

export interface FlatMissingGlyphsContext {
  docKey?: string;
  pageNumber: number;
  selectionRange?: { start: number; end: number } | null;
  isParagraph?: boolean;
  paragraphRequest?: FlatJoinParagraphRequest | null;
}

export interface FlatInlineParagraphSession {
  docKey?: string;
  pageNumber: number;
  lines: FlatTextLineObject[];
  unionBoundsNorm: FlatBoundsNorm;
  draftText: string;
  originalText: string;
  maxWidthPt: number;
  originalMaxWidthPt?: number;
  lineHeightPt: number;
  align: 'left' | 'center' | 'right';
  originalAlign?: 'left' | 'center' | 'right';
  fontId: string | null;
  fontName: string;
  fontSizePt: number;
  originalFontSizePt?: number;
  fillColorHex: string;
  originalFillColorHex?: string;
  isBold: boolean;
  isItalic: boolean;
  letterSpacingPt: number;
  boldEdited?: boolean;
  italicEdited?: boolean;
  lineHeightEdited?: boolean;
  letterSpacingEdited?: boolean;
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
  clickedUnitIds: string[];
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
  isTextBoxResize: boolean;
  liveRectNorm: FlatBoundsNorm;
  matchedPersistedPara: PersistedFlatJoinedParagraph | null;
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
  sampledBgColor: string;
  align: 'left' | 'center' | 'right';
  initialAlign: 'left' | 'center' | 'right';
  customBoxXNorm?: number;
  customBoxWidthPt?: number;
  customBoxHeightPt?: number;
  persistedBoxId?: string;
}

function findEnclosingScrollContainer(el: HTMLElement | null): HTMLElement | null {
  let cur = el?.parentElement ?? null;
  while (cur) {
    const style = window.getComputedStyle(cur);
    if (
      (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
      cur.scrollHeight > cur.clientHeight + 1
    ) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

function measureTextareaScrollHeightPreservingScroll(ta: HTMLTextAreaElement): {
  scrollHeight: number;
  scroller: HTMLElement | null;
  prevScrollTop: number | null;
} {
  const scroller = findEnclosingScrollContainer(ta);
  const prevScrollTop = scroller ? scroller.scrollTop : null;
  const prevHeight = ta.style.height;
  ta.style.height = '0px';
  const scrollHeight = ta.scrollHeight;
  ta.style.height = prevHeight;
  if (scroller && prevScrollTop !== null && scroller.scrollTop !== prevScrollTop) {
    scroller.scrollTop = prevScrollTop;
  }
  return { scrollHeight, scroller, prevScrollTop };
}

const INTERACTIVE_CLICK_AWAY_SELECTOR =
  'button, input, textarea, select, a, label, [role="button"], [role="menuitem"], [role="tab"], [role="option"], [role="listbox"], [contenteditable="true"], [data-ribbon-toolbar="true"], [data-ribbon-popover="true"], [role="dialog"], [data-flat-inline-helper="true"]';

/**
 * Focuses an inline <textarea> and optionally moves its caret to the end while snapshotting
 * and restoring the enclosing PDF viewport's scrollTop/scrollLeft synchronously, on the next
 * microtask, and on the next animation frame so Blink/WebView2 never jumps scroll on focus or
 * setSelectionRange.
 */
function focusTextareaPreservingViewportScroll(
  ta: HTMLTextAreaElement,
  moveCaretToEnd: boolean
): void {
  const scroller =
    (ta.closest('[data-pdf-viewport="true"]') as HTMLElement | null) ??
    findEnclosingScrollContainer(ta);
  const prevScrollTop = scroller ? scroller.scrollTop : null;
  const prevScrollLeft = scroller ? scroller.scrollLeft : null;

  ta.focus({ preventScroll: true });
  if (moveCaretToEnd) {
    const len = ta.value.length;
    try {
      ta.setSelectionRange(len, len);
    } catch {
      // Ignore selection errors if detached
    }
  }

  const restoreScroll = () => {
    if (!scroller) return;
    if (prevScrollTop !== null && scroller.scrollTop !== prevScrollTop) {
      scroller.scrollTop = prevScrollTop;
    }
    if (prevScrollLeft !== null && scroller.scrollLeft !== prevScrollLeft) {
      scroller.scrollLeft = prevScrollLeft;
    }
  };
  restoreScroll();
  queueMicrotask(restoreScroll);
  window.requestAnimationFrame(restoreScroll);
}

// ============================================================================
// WYSIWYG Helpers: Custom FontFace Registry, Canvas BG Sampler & Text Measurer
// ============================================================================

export function buildWysiwygCssFontFamily(
  fontName: string | null | undefined,
  fontId?: string | null,
  embeddedCssFamily?: string | null
): string {
  const customLoaded = getRegisteredCustomFontCssFamily(fontId);
  const raw = (fontName || '').trim();
  // Strip PDF 6-letter subset prefix (e.g., "ABCDEF+Arial-BoldMT")
  const noPrefix = raw.replace(/^[A-Z]{6}\+/, '');
  const cleaned = noPrefix
    .replace(/(?:[-,](?:BoldItalic|BoldOblique|Bold|Italic|Oblique|Regular|Medium|SemiBold|Light|Roman|MT|PSMT))+$/i, '')
    .replace(/PSMT$/i, '')
    .replace(/MT$/i, '')
    .trim();

  const lower = (cleaned || noPrefix).toLowerCase();
  let generic: 'monospace' | 'serif' | 'sans-serif' = 'sans-serif';
  if (
    lower.includes('courier') ||
    lower.includes('consolas') ||
    lower.includes('mono') ||
    lower.includes('menlo') ||
    lower.includes('monaco') ||
    lower.includes('fixed')
  ) {
    generic = 'monospace';
  } else if (
    lower.includes('times') ||
    lower.includes('georgia') ||
    lower.includes('garamond') ||
    lower.includes('cambria') ||
    lower.includes('palatino') ||
    lower.includes('minion') ||
    lower.includes('baskerville') ||
    lower.includes('serif')
  ) {
    generic = 'serif';
  }

  const stack: string[] = [];
  if (embeddedCssFamily) {
    stack.push(`"${embeddedCssFamily.replace(/"/g, '')}"`);
  }
  if (customLoaded) {
    stack.push(`"${customLoaded}"`);
  }
  if (cleaned) {
    stack.push(`"${cleaned.replace(/"/g, '')}"`);
  }
  if (generic === 'serif') {
    stack.push('"Times New Roman"', 'Georgia', 'serif');
  } else if (generic === 'monospace') {
    stack.push('"Courier New"', 'Consolas', 'monospace');
  } else {
    stack.push('Arial', 'Helvetica', 'sans-serif');
  }
  return stack.join(', ');
}

function medianChannel(values: number[]): number {
  if (values.length === 0) return 255;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`.toUpperCase();
}

function sampleCanvasBorderBackgroundColor(
  canvas: HTMLCanvasElement | null,
  boundsNorm: FlatBoundsNorm
): string {
  if (!canvas || canvas.width <= 0 || canvas.height <= 0) return '#FFFFFF';
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true }) || canvas.getContext('2d');
    if (!ctx) return '#FFFFFF';

    const cw = canvas.width;
    const ch = canvas.height;
    const x0 = Math.round(boundsNorm.x * cw);
    const y0 = Math.round(boundsNorm.y * ch);
    const x1 = Math.round((boundsNorm.x + boundsNorm.width) * cw);
    const y1 = Math.round((boundsNorm.y + boundsNorm.height) * ch);
    const ring = Math.max(2, Math.round(Math.min(cw, ch) * 0.0025));

    const clampX = (x: number) => Math.max(0, Math.min(cw - 1, Math.round(x)));
    const clampY = (y: number) => Math.max(0, Math.min(ch - 1, Math.round(y)));

    const samplePoints: Array<[number, number]> = [];
    const stepsH = 8;
    const stepsV = 4;

    // Top & bottom border strips just outside bbox
    const topY = clampY(y0 - ring);
    const botY = clampY(y1 + ring);
    for (let i = 0; i <= stepsH; i++) {
      const t = i / stepsH;
      const sx = clampX(x0 + (x1 - x0) * t);
      samplePoints.push([sx, topY]);
      samplePoints.push([sx, botY]);
    }
    // Left & right border strips just outside bbox
    const leftX = clampX(x0 - ring);
    const rightX = clampX(x1 + ring);
    for (let i = 1; i < stepsV; i++) {
      const t = i / stepsV;
      const sy = clampY(y0 + (y1 - y0) * t);
      samplePoints.push([leftX, sy]);
      samplePoints.push([rightX, sy]);
    }

    const rs: number[] = [];
    const gs: number[] = [];
    const bs: number[] = [];
    for (const [px, py] of samplePoints) {
      const pixel = ctx.getImageData(px, py, 1, 1).data;
      if (pixel[3] >= 128) {
        rs.push(pixel[0]);
        gs.push(pixel[1]);
        bs.push(pixel[2]);
      }
    }
    if (rs.length === 0) return '#FFFFFF';
    return rgbToHex(medianChannel(rs), medianChannel(gs), medianChannel(bs));
  } catch {
    return '#FFFFFF';
  }
}

// Geometry and CSS font-metric helpers now live in ../utils/flatEditLayout.ts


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

function pointOnHollowRectPerimeter(
  normX: number,
  normY: number,
  b: FlatBoundsNorm,
  tolX: number,
  tolY: number
): boolean {
  if (
    normX < b.x - tolX ||
    normX > b.x + b.width + tolX ||
    normY < b.y - tolY ||
    normY > b.y + b.height + tolY
  ) {
    return false;
  }
  const nearLeft = Math.abs(normX - b.x) <= tolX;
  const nearRight = Math.abs(normX - (b.x + b.width)) <= tolX;
  const nearTop = Math.abs(normY - b.y) <= tolY;
  const nearBottom = Math.abs(normY - (b.y + b.height)) <= tolY;
  return nearLeft || nearRight || nearTop || nearBottom;
}

function buildReadingOrderSelectableItems(
  items: FlatEditableItem[],
  textOnly: boolean,
  pageWidthPt: number,
  pageHeightPt: number
): FlatEditableItem[] {
  const selectable = items.filter((it) => !it.isSharedForm && (!textOnly || it.kind === 'text'));
  if (selectable.length <= 1) return selectable;

  const safeW = Number.isFinite(pageWidthPt) && pageWidthPt > 0 ? pageWidthPt : 612;
  const safeH = Number.isFinite(pageHeightPt) && pageHeightPt > 0 ? pageHeightPt : 792;

  const layoutInputs: LayoutTextItemInput<FlatEditableItem>[] = selectable.map((it) => ({
    x: it.boundsNorm.x * safeW,
    y: it.boundsNorm.y * safeH,
    width: Math.max(0.5, it.boundsNorm.width * safeW),
    height: Math.max(2, it.boundsNorm.height * safeH),
    text: it.kind === 'text' ? it.line.text : '',
    angleDeg: it.kind === 'text' ? it.line.rotationDeg : 0,
    data: it,
  }));

  const segmented = segmentAndOrderPageTextItems(layoutInputs, {
    pageWidthPt: safeW,
    pageHeightPt: safeH,
  });
  return segmented.items.map((entry) => entry.data);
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

export interface FlatEditContextMenuRequest {
  clientX: number;
  clientY: number;
  docKey: string;
  docRevision: number;
  pageNumber: number;
  pageWidthPt: number;
  pageHeightPt: number;
  widthPx: number;
  heightPx: number;
  scale: number;
  hitItem: FlatEditableItem;
  selectedObjects: FlatEditableItem[];
  persistedParagraph: PersistedFlatJoinedParagraph | null;
  onEditText?: () => void;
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
    label?: string,
    targetDocKey?: string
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
  onInlineEditAlignChange?: (align: 'left' | 'center' | 'right' | null) => void;
  inlineParagraphSession?: FlatInlineParagraphSession | null;
  onUpdateInlineParagraphText?: (nextText: string) => void;
  onCommitInlineParagraph?: (opts: {
    exitToHand: boolean;
    maxWidthPtOverride?: number;
  }) => Promise<void>;
  autoGrowRight?: boolean;
  autoGrowDown?: boolean;
  onSpotlightAutoGrowHeight?: () => void;
  pageCanvasRef?: React.RefObject<HTMLCanvasElement | null>;
  persistedJoinedParagraphs?: PersistedFlatJoinedParagraph[];
  onOpenPersistedParagraph?: (
    paragraph: PersistedFlatJoinedParagraph,
    matchingLines: FlatTextLineObject[]
  ) => void;
  onPersistJoinedParagraph?: (
    docKey: string,
    entry: PersistedFlatJoinedParagraph
  ) => void;
  customFontVersion?: number;
  onContextMenu?: (request: FlatEditContextMenuRequest) => void;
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
  onInlineEditAlignChange,
  inlineParagraphSession = null,
  onUpdateInlineParagraphText,
  onCommitInlineParagraph,
  autoGrowRight = false,
  autoGrowDown = true,
  onSpotlightAutoGrowHeight,
  pageCanvasRef,
  persistedJoinedParagraphs,
  onOpenPersistedParagraph,
  onPersistJoinedParagraph,
  customFontVersion = 0,
  onContextMenu,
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
  const paraEffectiveMaxWidthPtRef = useRef<number | null>(null);
  const singleEffectiveMaxWidthPtRef = useRef<number>(0);
  const singleLineHeightPtRef = useRef<number>(12);
  const singleLineHeightPxRef = useRef<number>(12);
  const commitInlineTextEditRef = useRef<(opts: { exitToHand: boolean }) => Promise<void>>(
    async () => {}
  );
  const isMountedRef = useRef<boolean>(true);
  const latestDocKeyRef = useRef<string>(docKey);
  latestDocKeyRef.current = docKey;
  const latestPageNumberRef = useRef<number>(pageNumber);
  latestPageNumberRef.current = pageNumber;

  const [singleOverflowing, setSingleOverflowing] = useState<boolean>(false);
  const [paraOverflowing, setParaOverflowing] = useState<boolean>(false);
  const [singleFitHeightPx, setSingleFitHeightPx] = useState<number | null>(null);
  const [paraFitHeightPx, setParaFitHeightPx] = useState<number | null>(null);
  const [paraHasUserEdited, setParaHasUserEdited] = useState<boolean>(false);
  const [embeddedFontVersion, setEmbeddedFontVersion] = useState<number>(() =>
    getEmbeddedFlatFontsVersion()
  );

  useEffect(() => {
    return subscribeEmbeddedFlatFonts(() => {
      setEmbeddedFontVersion((v) => v + 1);
    });
  }, []);

  const prewarmEmbeddedFontForLine = useCallback(
    (line: FlatTextLineObject | null | undefined) => {
      if (!docKey || !line || !line.isEmbedded) return;
      const objectPath = line.objectPaths[0];
      if (!objectPath || objectPath.length === 0) return;
      void ensureEmbeddedFlatFontLoaded({
        docKey,
        docRevision,
        pageIndex: pageNumber - 1,
        objectPath,
        fontKey: line.fontKey,
        rawFontName: line.rawFontName,
        isBold: line.isBold,
        isItalic: line.isItalic,
        isEmbedded: line.isEmbedded,
      });
    },
    [docKey, docRevision, pageNumber]
  );

  const isActive = activeTool === 'flat-edit' && !isReadOnly && !isFormMode;
  const isParagraphEditingOnPage = Boolean(
    inlineParagraphSession && inlineParagraphSession.pageNumber === pageNumber
  );

  useEffect(() => {
    onInlineEditingChange?.(inlineEdit !== null || isParagraphEditingOnPage);
  }, [inlineEdit, isParagraphEditingOnPage, onInlineEditingChange]);

  useEffect(() => {
    onInlineEditAlignChange?.(inlineEdit ? inlineEdit.align : null);
  }, [inlineEdit?.align, inlineEdit !== null, onInlineEditAlignChange]);

  // Reset paragraph active-typing width state when opening/closing a paragraph session or toggling Auto Grow Sides off
  useEffect(() => {
    if (!isParagraphEditingOnPage || !autoGrowRight) {
      setParaHasUserEdited(false);
    }
    if (!isParagraphEditingOnPage) {
      paraEffectiveMaxWidthPtRef.current = null;
      setActiveFlatParagraphEffectiveWidthPt(docKey, pageNumber, null);
    }
  }, [
    docKey,
    pageNumber,
    isParagraphEditingOnPage,
    inlineParagraphSession?.originalText,
    inlineParagraphSession?.pageNumber,
    autoGrowRight,
  ]);

  // Clear overflow warning states & one-time fit-height overrides when closing editors, changing targets/zoom, or re-enabling Auto Grow Height
  useEffect(() => {
    if (!inlineEdit || autoGrowDown) {
      setSingleOverflowing(false);
    }
    setSingleFitHeightPx(null);
  }, [inlineEdit?.line.id, docKey, docRevision, pageNumber, scale, autoGrowDown]);

  useEffect(() => {
    if (!isParagraphEditingOnPage || autoGrowDown) {
      setParaOverflowing(false);
    }
    setParaFitHeightPx(null);
  }, [
    isParagraphEditingOnPage,
    inlineParagraphSession?.originalText,
    inlineParagraphSession?.pageNumber,
    docKey,
    docRevision,
    pageNumber,
    scale,
    autoGrowDown,
  ]);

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
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      const cur = inlineEditRef.current;
      if (
        cur &&
        (cur.draftText !== cur.originalText || cur.align !== cur.initialAlign) &&
        !committingInlineRef.current
      ) {
        void commitInlineTextEditRef.current({ exitToHand: false });
      }
      setActiveFlatParagraphEffectiveWidthPt(
        latestDocKeyRef.current,
        latestPageNumberRef.current,
        null
      );
      onInlineEditingChange?.(false);
      onInlineEditAlignChange?.(null);
    };
  }, [onInlineEditingChange, onInlineEditAlignChange]);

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

  // Flatten filtered editable items from inspection
  const items = useMemo<FlatEditableItem[]>(() => {
    if (!inspection) return [];
    const out: FlatEditableItem[] = [];
    const showWhiteOrHidden = Boolean(filters.showWhiteOrHidden);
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
        if (path.isWhiteOrHidden === true && !showWhiteOrHidden) {
          continue;
        }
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
  }, [inspection, filters.text, filters.images, filters.shapes, filters.showWhiteOrHidden]);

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

  // Pre-warm embedded PDF fonts for selected flat text items & active inline editors
  useEffect(() => {
    if (!isActive || selectedItems.length === 0) return;
    const seen = new Set<string>();
    for (const it of selectedItems) {
      if (it.kind !== 'text' || !it.line.isEmbedded) continue;
      const sig = `${it.line.fontKey || it.line.rawFontName}|${it.line.isBold ? 1 : 0}|${
        it.line.isItalic ? 1 : 0
      }`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      prewarmEmbeddedFontForLine(it.line);
      if (seen.size >= 8) break;
    }
  }, [isActive, selectedItems, prewarmEmbeddedFontForLine]);

  useEffect(() => {
    if (!inlineEdit?.line?.isEmbedded) return;
    prewarmEmbeddedFontForLine(inlineEdit.line);
  }, [inlineEdit?.line, prewarmEmbeddedFontForLine]);

  useEffect(() => {
    if (!isParagraphEditingOnPage || !inlineParagraphSession) return;
    const primary = inlineParagraphSession.lines[0];
    if (primary?.isEmbedded) {
      prewarmEmbeddedFontForLine(primary);
    }
  }, [isParagraphEditingOnPage, inlineParagraphSession?.lines[0], prewarmEmbeddedFontForLine]);

  const pagePersistedParagraphs = useMemo<PersistedFlatJoinedParagraph[]>(
    () => (persistedJoinedParagraphs ?? []).filter((p) => p.pageNumber === pageNumber),
    [persistedJoinedParagraphs, pageNumber]
  );

  const nonSharedTextItems = useMemo(
    () =>
      items.filter(
        (it): it is Extract<FlatEditableItem, { kind: 'text' }> =>
          it.kind === 'text' && !it.isSharedForm
      ),
    [items]
  );

  const getPersistedParagraphLineItems = useCallback(
    (para: PersistedFlatJoinedParagraph): Array<Extract<FlatEditableItem, { kind: 'text' }>> => {
      // Apply a small 0.0008 lookup tolerance strictly at query time so stored unionBoundsNorm
      // remains exact and never creeps across saves.
      const tol = 0.0008;
      const ub = para.unionBoundsNorm;
      const ubLeft = Math.max(0, ub.x - tol);
      const ubTop = Math.max(0, ub.y - tol);
      const ubRight = Math.min(1, ub.x + ub.width + tol);
      const ubBottom = Math.min(1, ub.y + ub.height + tol);
      const scored: Array<{
        item: Extract<FlatEditableItem, { kind: 'text' }>;
        overlapScore: number;
        edgeMargin: number;
      }> = [];

      for (const it of nonSharedTextItems) {
        const b = it.boundsNorm;
        const cx = b.x + b.width * 0.5;
        const cy = b.y + b.height * 0.5;
        if (cx < ubLeft || cx > ubRight || cy < ubTop || cy > ubBottom) continue;

        const vOverlap = Math.max(0, Math.min(b.y + b.height, ubBottom) - Math.max(b.y, ubTop));
        const vOverlapRatio = vOverlap / Math.max(1e-6, b.height);
        if (vOverlapRatio < 0.35) continue;

        const hOverlap = Math.max(0, Math.min(b.x + b.width, ubRight) - Math.max(b.x, ubLeft));
        const hOverlapRatio = hOverlap / Math.max(1e-6, b.width);
        const edgeMargin = Math.min(cx - ubLeft, ubRight - cx, cy - ubTop, ubBottom - cy);
        scored.push({
          item: it,
          overlapScore: vOverlapRatio * 2 + hOverlapRatio,
          edgeMargin,
        });
      }

      if (
        typeof para.expectedLineCount === 'number' &&
        para.expectedLineCount > 0 &&
        scored.length > para.expectedLineCount
      ) {
        scored.sort(
          (a, b) =>
            b.overlapScore - a.overlapScore ||
            b.edgeMargin - a.edgeMargin ||
            a.item.boundsNorm.y - b.item.boundsNorm.y
        );
        return scored
          .slice(0, para.expectedLineCount)
          .map((s) => s.item)
          .sort(
            (a, b) => a.boundsNorm.y - b.boundsNorm.y || a.boundsNorm.x - b.boundsNorm.x
          );
      }

      return scored.map((s) => s.item);
    },
    [nonSharedTextItems]
  );

  const getPersistedParagraphBoundsNorm = useCallback(
    (
      para: PersistedFlatJoinedParagraph,
      linesInPara: ReadonlyArray<FlatEditableItem>
    ): FlatBoundsNorm | null => {
      const base = computeUnionBounds(linesInPara as FlatEditableItem[]);
      if (!base) return null;
      const pageW = inspection?.widthPt || widthPx / Math.max(0.01, scale) || 612;
      const pageH = inspection?.heightPt || heightPx / Math.max(0.01, scale) || 792;
      const persistedW =
        Number.isFinite(para.maxWidthPt) && para.maxWidthPt >= 24
          ? para.maxWidthPt / Math.max(1, pageW)
          : 0;
      const persistedH =
        typeof para.customHeightPt === 'number' &&
        Number.isFinite(para.customHeightPt) &&
        para.customHeightPt >= 8
          ? para.customHeightPt / Math.max(1, pageH)
          : 0;

      let x = base.x;
      let width = base.width;
      if (persistedW > width) {
        const targetW = Math.min(1, persistedW);
        if (para.align === 'right') {
          x = Math.max(0, base.x + base.width - targetW);
        } else if (para.align === 'center') {
          x = Math.max(0, Math.min(1 - targetW, base.x + base.width * 0.5 - targetW * 0.5));
        }
        width = Math.min(1 - x, targetW);
      }
      const height = Math.min(1 - base.y, Math.max(base.height, persistedH));
      return { x, y: base.y, width, height };
    },
    [inspection?.widthPt, inspection?.heightPt, widthPx, heightPx, scale]
  );

  const findPersistedParagraphForLine = useCallback(
    (
      lineBoundsNorm: FlatBoundsNorm
    ): {
      para: PersistedFlatJoinedParagraph;
      linesInPara: Array<Extract<FlatEditableItem, { kind: 'text' }>>;
    } | null => {
      if (pagePersistedParagraphs.length === 0) return null;
      const cx = lineBoundsNorm.x + lineBoundsNorm.width * 0.5;
      const cy = lineBoundsNorm.y + lineBoundsNorm.height * 0.5;
      let bestMatch: {
        para: PersistedFlatJoinedParagraph;
        linesInPara: Array<Extract<FlatEditableItem, { kind: 'text' }>>;
        area: number;
      } | null = null;
      const tol = 0.0008;
      for (const para of pagePersistedParagraphs) {
        const ub = para.unionBoundsNorm;
        const ubLeft = Math.max(0, ub.x - tol);
        const ubTop = Math.max(0, ub.y - tol);
        const ubRight = Math.min(1, ub.x + ub.width + tol);
        const ubBottom = Math.min(1, ub.y + ub.height + tol);
        if (cx < ubLeft || cx > ubRight || cy < ubTop || cy > ubBottom) {
          continue;
        }
        const linesInPara = getPersistedParagraphLineItems(para);
        if (linesInPara.length === 0) continue;
        const area = ub.width * ub.height;
        if (
          !bestMatch ||
          (linesInPara.length >= 2 && bestMatch.linesInPara.length < 2) ||
          (linesInPara.length >= 2 === (bestMatch.linesInPara.length >= 2) && area < bestMatch.area)
        ) {
          bestMatch = { para, linesInPara, area };
        }
      }
      return bestMatch ? { para: bestMatch.para, linesInPara: bestMatch.linesInPara } : null;
    },
    [pagePersistedParagraphs, getPersistedParagraphLineItems]
  );

  const matchedSelectedPersistedPara = useMemo<PersistedFlatJoinedParagraph | null>(() => {
    if (
      pagePersistedParagraphs.length === 0 ||
      selectedItems.length === 0 ||
      !selectedItems.every((it) => it.kind === 'text')
    ) {
      return null;
    }
    for (const para of pagePersistedParagraphs) {
      const linesInPara = getPersistedParagraphLineItems(para);
      if (
        linesInPara.length === selectedItems.length &&
        linesInPara.every((it) => selectedSet.has(it.id))
      ) {
        return para;
      }
    }
    return null;
  }, [pagePersistedParagraphs, selectedItems, selectedSet, getPersistedParagraphLineItems]);

  // Any selected line belonging to a matched persisted multi-line paragraph has its individual
  // per-line blue border suppressed so only the unified paragraph box renders.
  const selectedUnifiedParagraphLineIds = useMemo<Set<string>>(() => {
    const suppressed = new Set<string>();
    if (pagePersistedParagraphs.length === 0 || selectedItems.length === 0) return suppressed;
    for (const para of pagePersistedParagraphs) {
      const linesInPara = getPersistedParagraphLineItems(para);
      if (linesInPara.length >= 2 && linesInPara.every((it) => selectedSet.has(it.id))) {
        for (const it of linesInPara) {
          suppressed.add(it.id);
        }
      }
    }
    return suppressed;
  }, [pagePersistedParagraphs, selectedItems.length, selectedSet, getPersistedParagraphLineItems]);

  const selectedUnionNorm = useMemo(() => {
    if (matchedSelectedPersistedPara) {
      return getPersistedParagraphBoundsNorm(matchedSelectedPersistedPara, selectedItems);
    }
    return computeUnionBounds(selectedItems);
  }, [selectedItems, matchedSelectedPersistedPara, getPersistedParagraphBoundsNorm]);

  const hoveredItem = hoveredItemId ? itemsById.get(hoveredItemId) ?? null : null;

  const hoveredPersistedParaInfo = useMemo(() => {
    if (!hoveredItem || hoveredItem.kind !== 'text' || hoveredItem.isSharedForm) return null;
    const match = findPersistedParagraphForLine(hoveredItem.boundsNorm);
    if (!match) return null;
    const boundsNorm = getPersistedParagraphBoundsNorm(match.para, match.linesInPara);
    if (!boundsNorm) return null;
    return {
      para: match.para,
      linesInPara: match.linesInPara,
      boundsNorm,
    };
  }, [hoveredItem, findPersistedParagraphForLine, getPersistedParagraphBoundsNorm]);

  // Hit test with hollow-shape perimeter detection and priority:
  // (1) text over shapes/images, (2) smaller area over larger enclosing frames
  const hitTestPoint = useCallback(
    (normX: number, normY: number): FlatEditableItem | null => {
      if (items.length === 0 || widthPx <= 0 || heightPx <= 0) return null;
      const padX = 3 / Math.max(1, widthPx);
      const padY = 3 / Math.max(1, heightPx);
      const hollowEdgeTolX = 7 / Math.max(1, widthPx);
      const hollowEdgeTolY = 7 / Math.max(1, heightPx);

      const candidates: FlatEditableItem[] = [];
      for (const it of items) {
        if (it.kind === 'shape' && it.path.fillColorHex === null) {
          if (pointOnHollowRectPerimeter(normX, normY, it.boundsNorm, hollowEdgeTolX, hollowEdgeTolY)) {
            candidates.push(it);
          }
          continue;
        }
        if (pointInBounds(normX, normY, it.boundsNorm, padX, padY)) {
          candidates.push(it);
        }
      }
      if (candidates.length === 0) return null;

      candidates.sort((a, b) => {
        const textRankA = a.kind === 'text' ? 0 : 1;
        const textRankB = b.kind === 'text' ? 0 : 1;
        if (textRankA !== textRankB) return textRankA - textRankB;
        const areaA = Math.max(0, a.boundsNorm.width) * Math.max(0, a.boundsNorm.height);
        const areaB = Math.max(0, b.boundsNorm.width) * Math.max(0, b.boundsNorm.height);
        if (Math.abs(areaA - areaB) > 1e-7) return areaA - areaB;
        const shapeRankA = a.kind === 'shape' ? 0 : 1;
        const shapeRankB = b.kind === 'shape' ? 0 : 1;
        return shapeRankA - shapeRankB;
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
      const capturedDocKey = docKey;
      const capturedPageNumber = pageNumber;
      const { line, originalText, draftText, align, initialAlign } = cur;
      const isTextChanged = draftText !== originalText;
      const isAlignChanged = align !== initialAlign;
      const ta = textareaRef.current;
      const selectionRange =
        ta &&
        typeof ta.selectionStart === 'number' &&
        typeof ta.selectionEnd === 'number' &&
        ta.selectionEnd > ta.selectionStart
          ? { start: ta.selectionStart, end: ta.selectionEnd }
          : null;

      const pageW = inspection?.widthPt || widthPx / Math.max(0.01, scale) || 612;
      const pageH = inspection?.heightPt || heightPx / Math.max(0.01, scale) || 792;
      const lineInkWidthPt = line.boundsNorm.width * pageW;
      const hasWiderCustomBox =
        typeof cur.customBoxWidthPt === 'number' && cur.customBoxWidthPt > lineInkWidthPt + 2;

      const isSoftWrapped =
        !autoGrowRight &&
        Boolean(ta) &&
        ta!.scrollHeight > Math.max(6, singleLineHeightPxRef.current) * 1.35;
      const shouldUseParagraphJoin =
        draftText.includes('\n') ||
        isSoftWrapped ||
        (hasWiderCustomBox && (isAlignChanged || cur.persistedBoxId !== undefined));
      const capturedScrollHeightPx = ta ? ta.scrollHeight : 0;

      const effectiveMaxWidthPt =
        hasWiderCustomBox && typeof cur.customBoxWidthPt === 'number'
          ? cur.customBoxWidthPt
          : singleEffectiveMaxWidthPtRef.current > 0
          ? singleEffectiveMaxWidthPtRef.current
          : Math.max(
              24,
              Math.round(
                ((Math.max(
                  line.boundsNorm.width * widthPx,
                  cur.customBoxWidthPt ? cur.customBoxWidthPt * scale : 0
                )) /
                  Math.max(0.01, scale)) *
                  10
              ) / 10
            );
      const effectiveLineHeightPt =
        singleLineHeightPtRef.current > 0
          ? singleLineHeightPtRef.current
          : Math.max(6, Math.round(line.fontSizePt * 1.25 * 10) / 10);

      let paragraphReq: FlatJoinParagraphRequest | null = null;
      let didSucceed = false;
      try {
        if (!isTextChanged && !isAlignChanged) {
          // Zero IPC call when neither text nor alignment changed
          if (isMountedRef.current) setInlineEdit(null);
          didSucceed = true;
          return;
        }
        if (!isTextChanged && isAlignChanged && !hasWiderCustomBox) {
          // Tight single line with unchanged text & changed alignment: persist alignment box without a pointless PDF rewrite
          if (onPersistJoinedParagraph) {
            onPersistJoinedParagraph(capturedDocKey, {
              id:
                cur.persistedBoxId ??
                `fpara-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              pageNumber: capturedPageNumber,
              unionBoundsNorm: { ...line.boundsNorm },
              lineHeightPt: effectiveLineHeightPt,
              align,
              maxWidthPt: Math.max(24, Math.round(lineInkWidthPt * 10) / 10),
              expectedLineCount: 1,
              ...(cur.customBoxHeightPt && cur.customBoxHeightPt > 8
                ? { customHeightPt: cur.customBoxHeightPt }
                : {}),
            });
          }
          if (isMountedRef.current) setInlineEdit(null);
          didSucceed = true;
          return;
        }
        const desktop = getDesktopBridge();
        if (!desktop) {
          if (isMountedRef.current) setInlineEdit(null);
          didSucceed = true;
          return;
        }

        isMutatingRef.current = true;
        await runFlatEditSerialized(capturedDocKey, async () => {
          let result: FlatEditMutationResult;

          if (!shouldUseParagraphJoin) {
            if (!desktop.flatEditUpdateTextLine) return;
            result = await desktop.flatEditUpdateTextLine(capturedDocKey, capturedPageNumber - 1, {
              objectPaths: line.objectPaths,
              newText: draftText,
              align,
            });
          } else {
            if (!desktop.flatEditJoinParagraph) return;
            paragraphReq = {
              lineObjectPaths: [line.objectPaths],
              newText: draftText,
              maxWidthPt: effectiveMaxWidthPt,
              lineHeightPt: effectiveLineHeightPt,
              align,
              letterSpacingPt: null,
              noWrap: !hasWiderCustomBox && autoGrowRight,
            };
            result = await desktop.flatEditJoinParagraph(
              capturedDocKey,
              capturedPageNumber - 1,
              paragraphReq
            );
          }
          if (isMountedRef.current) {
            setInlineEdit(null);
          } else {
            inlineEditRef.current = null;
          }
          await onCommitMutation(
            capturedPageNumber,
            result,
            'Edit flat PDF text',
            capturedDocKey
          );
          if ((shouldUseParagraphJoin || cur.persistedBoxId || isAlignChanged) && onPersistJoinedParagraph) {
            const boxWidthPt = shouldUseParagraphJoin
              ? effectiveMaxWidthPt
              : Math.max(24, Math.round(lineInkWidthPt * 10) / 10);
            const hasRustBounds =
              result.createdBoundsNorm != null &&
              Number.isFinite(result.createdBoundsNorm.x) &&
              Number.isFinite(result.createdBoundsNorm.y) &&
              Number.isFinite(result.createdBoundsNorm.width) &&
              Number.isFinite(result.createdBoundsNorm.height) &&
              result.createdBoundsNorm.width > 0 &&
              result.createdBoundsNorm.height > 0;

            const avgCharW = Math.max(3, (line.fontSizePt || 12) * 0.45);
            const charsPerLine = Math.max(8, Math.floor(boxWidthPt / avgCharW));
            const estLines = draftText
              .split(/\r?\n/)
              .reduce((acc, rawLine) => acc + Math.max(1, Math.ceil(rawLine.length / charsPerLine)), 0);

            let tightBoundsNorm: FlatBoundsNorm;
            if (hasRustBounds) {
              tightBoundsNorm = { ...result.createdBoundsNorm! };
            } else {
              const widthNorm = Math.min(
                1,
                Math.max(line.boundsNorm.width, boxWidthPt / Math.max(1, pageW))
              );
              let x =
                hasWiderCustomBox && typeof cur.customBoxXNorm === 'number'
                  ? cur.customBoxXNorm
                  : line.boundsNorm.x;
              if (!hasWiderCustomBox) {
                if (align === 'right') {
                  x = Math.max(0, line.boundsNorm.x + line.boundsNorm.width - widthNorm);
                } else if (align === 'center') {
                  x = Math.max(
                    0,
                    Math.min(
                      1 - widthNorm,
                      line.boundsNorm.x + line.boundsNorm.width * 0.5 - widthNorm * 0.5
                    )
                  );
                }
              }
              const clampedW = Math.min(1 - x, widthNorm);
              const estHeightNorm =
                (estLines * effectiveLineHeightPt) / Math.max(1, pageH);
              const measuredHeightNorm =
                capturedScrollHeightPx > 0 && heightPx > 0 ? capturedScrollHeightPx / heightPx : 0;
              // Keep tight line-matching bounds strictly to actual text height (never inflated by customHeightPt)
              const heightNorm = shouldUseParagraphJoin
                ? Math.min(
                    1 - line.boundsNorm.y,
                    Math.max(line.boundsNorm.height, Math.min(estHeightNorm, measuredHeightNorm || estHeightNorm))
                  )
                : Math.min(1 - line.boundsNorm.y, line.boundsNorm.height);
              tightBoundsNorm = {
                x,
                y: line.boundsNorm.y,
                width: clampedW,
                height: heightNorm,
              };
            }

            const expectedLineCount =
              typeof result.createdLineCount === 'number' && result.createdLineCount > 0
                ? result.createdLineCount
                : shouldUseParagraphJoin
                ? estLines
                : 1;

            onPersistJoinedParagraph(capturedDocKey, {
              id:
                cur.persistedBoxId ??
                `fpara-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              pageNumber: capturedPageNumber,
              unionBoundsNorm: tightBoundsNorm,
              lineHeightPt: effectiveLineHeightPt,
              align,
              maxWidthPt: boxWidthPt,
              expectedLineCount,
              ...(cur.customBoxHeightPt && cur.customBoxHeightPt > 8
                ? { customHeightPt: cur.customBoxHeightPt }
                : {}),
            });
          }
          didSucceed = true;
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err ?? '');
        if (isSharedFormError(err)) {
          onShowModal({ kind: 'shared-form', objectLabel: 'text line' });
        } else if (isMissingGlyphsError(err)) {
          if (onMissingGlyphsError) {
            onMissingGlyphsError(line, draftText, msg, {
              docKey: capturedDocKey,
              pageNumber: capturedPageNumber,
              selectionRange,
              isParagraph: shouldUseParagraphJoin,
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
      autoGrowRight,
      inspection?.widthPt,
      inspection?.heightPt,
      widthPx,
      heightPx,
      scale,
      onCommitMutation,
      onPersistJoinedParagraph,
      onShowModal,
      onMissingGlyphsError,
      onExitToHand,
    ]
  );
  commitInlineTextEditRef.current = commitInlineTextEdit;

  // Register imperative flusher & live alignment updater while single-line inline edit is active
  useEffect(() => {
    if (!inlineEdit) return;
    const flusherId = `${docKey}::${pageNumber}`;
    const unregisterFlush = registerFlatInlineEditFlusher(flusherId, docKey, () =>
      commitInlineTextEditRef.current({ exitToHand: false })
    );
    const unregisterAlign = registerFlatInlineAlignUpdater(flusherId, docKey, (nextAlign) => {
      if (!inlineEditRef.current) return false;
      setInlineEdit((prev) => (prev ? { ...prev, align: nextAlign } : null));
      window.requestAnimationFrame(() => {
        if (textareaRef.current && document.activeElement !== textareaRef.current) {
          focusTextareaPreservingViewportScroll(textareaRef.current, false);
        }
      });
      return true;
    });
    return () => {
      unregisterFlush();
      unregisterAlign();
    };
  }, [docKey, pageNumber, inlineEdit !== null]);

  // Clear local transient interaction states if tool turns off (auto-committing dirty single-line edit)
  useEffect(() => {
    if (!isActive) {
      setHoveredItemId(null);
      setPointerOp(null);
      const currentInline = inlineEditRef.current;
      if (
        currentInline &&
        (currentInline.draftText !== currentInline.originalText ||
          currentInline.align !== currentInline.initialAlign)
      ) {
        void commitInlineTextEdit({ exitToHand: false });
      } else {
        setInlineEdit(null);
      }
    }
  }, [isActive, commitInlineTextEdit]);

  const resolvePageCanvas = useCallback((): HTMLCanvasElement | null => {
    if (pageCanvasRef?.current) return pageCanvasRef.current;
    return (overlayRef.current?.parentElement?.querySelector('canvas') as HTMLCanvasElement | null) ?? null;
  }, [pageCanvasRef]);

  const paragraphSampledBgColor = useMemo(() => {
    if (!isParagraphEditingOnPage || !inlineParagraphSession) return '#FFFFFF';
    return sampleCanvasBorderBackgroundColor(
      resolvePageCanvas(),
      inlineParagraphSession.unionBoundsNorm
    );
  }, [
    isParagraphEditingOnPage,
    inlineParagraphSession?.unionBoundsNorm.x,
    inlineParagraphSession?.unionBoundsNorm.y,
    inlineParagraphSession?.unionBoundsNorm.width,
    inlineParagraphSession?.unionBoundsNorm.height,
    resolvePageCanvas,
  ]);

  // Focus inline single-line textarea when opened
  useEffect(() => {
    if (!inlineEdit) return;
    const ta = textareaRef.current;
    if (!ta) return;
    focusTextareaPreservingViewportScroll(ta, true);
  }, [inlineEdit?.line.id]);

  // Auto-size single-line inline textarea height cleanly & detect non-blocking overflow when Auto Grow Height is off
  useEffect(() => {
    if (!inlineEdit) return;
    const ta = textareaRef.current;
    if (!ta) return;
    const fontSizePx = Math.max(6, inlineEdit.line.fontSizePt * scale);
    const lineHeightPx = Math.max(fontSizePx * 1.15, inlineEdit.line.boundsNorm.height * heightPx);
    const customBoxH =
      typeof inlineEdit.customBoxHeightPt === 'number' && inlineEdit.customBoxHeightPt > 0
        ? inlineEdit.customBoxHeightPt * scale
        : 0;
    const baseH = Math.max(lineHeightPx, inlineEdit.line.boundsNorm.height * heightPx, customBoxH);
    const { scrollHeight, scroller, prevScrollTop } =
      measureTextareaScrollHeightPreservingScroll(ta);
    let neededH = scrollHeight;
    if (inlineEdit.draftText.endsWith('\n')) {
      const explicitLines = inlineEdit.draftText.split('\n').length;
      neededH = Math.max(neededH, explicitLines * lineHeightPx);
    }
    if (autoGrowDown) {
      ta.style.height = `${Math.max(baseH, neededH)}px`;
      ta.scrollTop = 0;
      setSingleOverflowing(false);
    } else {
      const lockedH = Math.max(baseH, singleFitHeightPx ?? 0);
      ta.style.height = `${lockedH}px`;
      ta.scrollTop = 0;
      setSingleOverflowing(neededH > lockedH + 1.5);
    }
    if (scroller && prevScrollTop !== null && scroller.scrollTop !== prevScrollTop) {
      scroller.scrollTop = prevScrollTop;
    }
  }, [
    inlineEdit?.line.id,
    inlineEdit?.draftText,
    inlineEdit?.line.fontSizePt,
    inlineEdit?.line.letterSpacingPt,
    inlineEdit?.customBoxWidthPt,
    inlineEdit?.customBoxHeightPt,
    autoGrowRight,
    autoGrowDown,
    singleFitHeightPx,
    scale,
    heightPx,
    widthPx,
    customFontVersion,
    embeddedFontVersion,
  ]);

  const handleFitSingleHeightOnce = useCallback(() => {
    if (!inlineEdit) return;
    const ta = textareaRef.current;
    if (!ta) return;
    const fontSizePx = Math.max(6, inlineEdit.line.fontSizePt * scale);
    const lineHeightPx = Math.max(fontSizePx * 1.15, inlineEdit.line.boundsNorm.height * heightPx);
    const customBoxH =
      typeof inlineEdit.customBoxHeightPt === 'number' && inlineEdit.customBoxHeightPt > 0
        ? inlineEdit.customBoxHeightPt * scale
        : 0;
    const baseH = Math.max(lineHeightPx, inlineEdit.line.boundsNorm.height * heightPx, customBoxH);
    const { scrollHeight, scroller, prevScrollTop } =
      measureTextareaScrollHeightPreservingScroll(ta);
    let neededH = scrollHeight;
    if (inlineEdit.draftText.endsWith('\n')) {
      const explicitLines = inlineEdit.draftText.split('\n').length;
      neededH = Math.max(neededH, explicitLines * lineHeightPx);
    }
    const fittedH = Math.max(baseH, Math.ceil(neededH));
    ta.style.height = `${fittedH}px`;
    ta.scrollTop = 0;
    if (scroller && prevScrollTop !== null && scroller.scrollTop !== prevScrollTop) {
      scroller.scrollTop = prevScrollTop;
    }
    setSingleFitHeightPx(fittedH);
    setSingleOverflowing(false);
  }, [inlineEdit, scale, heightPx]);

  // Focus inline paragraph textarea when opened on this page
  useEffect(() => {
    if (!isParagraphEditingOnPage) return;
    const ta = paragraphTextareaRef.current;
    if (!ta) return;
    focusTextareaPreservingViewportScroll(ta, true);
  }, [isParagraphEditingOnPage]);

  // Auto-size inline paragraph textarea height cleanly & detect non-blocking overflow when Auto Grow Height is off
  useEffect(() => {
    if (!isParagraphEditingOnPage || !inlineParagraphSession) return;
    const ta = paragraphTextareaRef.current;
    if (!ta) return;
    const fontSizePx = Math.max(6, inlineParagraphSession.fontSizePt * scale);
    const lineHeightPx = Math.max(fontSizePx * 0.9, inlineParagraphSession.lineHeightPt * scale);
    const baseH = Math.max(lineHeightPx, inlineParagraphSession.unionBoundsNorm.height * heightPx);
    const { scrollHeight, scroller, prevScrollTop } =
      measureTextareaScrollHeightPreservingScroll(ta);
    let neededH = scrollHeight;
    if (inlineParagraphSession.draftText.endsWith('\n')) {
      const explicitLines = inlineParagraphSession.draftText.split('\n').length;
      neededH = Math.max(neededH, explicitLines * lineHeightPx);
    }
    if (autoGrowDown) {
      ta.style.height = `${Math.max(baseH, neededH)}px`;
      ta.scrollTop = 0;
      setParaOverflowing(false);
    } else {
      const lockedH = Math.max(baseH, paraFitHeightPx ?? 0);
      ta.style.height = `${lockedH}px`;
      ta.scrollTop = 0;
      setParaOverflowing(neededH > lockedH + 1.5);
    }
    if (scroller && prevScrollTop !== null && scroller.scrollTop !== prevScrollTop) {
      scroller.scrollTop = prevScrollTop;
    }
  }, [
    isParagraphEditingOnPage,
    inlineParagraphSession?.draftText,
    inlineParagraphSession?.fontSizePt,
    inlineParagraphSession?.lineHeightPt,
    inlineParagraphSession?.letterSpacingPt,
    inlineParagraphSession?.isBold,
    inlineParagraphSession?.isItalic,
    inlineParagraphSession?.fontId,
    autoGrowRight,
    autoGrowDown,
    paraFitHeightPx,
    scale,
    heightPx,
    widthPx,
    customFontVersion,
    embeddedFontVersion,
  ]);

  const handleFitParaHeightOnce = useCallback(() => {
    if (!isParagraphEditingOnPage || !inlineParagraphSession) return;
    const ta = paragraphTextareaRef.current;
    if (!ta) return;
    const fontSizePx = Math.max(6, inlineParagraphSession.fontSizePt * scale);
    const lineHeightPx = Math.max(fontSizePx * 0.9, inlineParagraphSession.lineHeightPt * scale);
    const baseH = Math.max(lineHeightPx, inlineParagraphSession.unionBoundsNorm.height * heightPx);
    const { scrollHeight, scroller, prevScrollTop } =
      measureTextareaScrollHeightPreservingScroll(ta);
    let neededH = scrollHeight;
    if (inlineParagraphSession.draftText.endsWith('\n')) {
      const explicitLines = inlineParagraphSession.draftText.split('\n').length;
      neededH = Math.max(neededH, explicitLines * lineHeightPx);
    }
    const fittedH = Math.max(baseH, Math.ceil(neededH));
    ta.style.height = `${fittedH}px`;
    ta.scrollTop = 0;
    if (scroller && prevScrollTop !== null && scroller.scrollTop !== prevScrollTop) {
      scroller.scrollTop = prevScrollTop;
    }
    setParaFitHeightPx(fittedH);
    setParaOverflowing(false);
  }, [isParagraphEditingOnPage, inlineParagraphSession, scale, heightPx]);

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
          '[data-ribbon-toolbar="true"], [data-ribbon-popover="true"], [role="dialog"], [data-flat-inline-helper="true"]'
        )
      ) {
        return;
      }
      // Prevent WebView2 from natively mouse-focusing <div data-pdf-viewport="true" tabIndex={-1}>
      // when clicking non-interactive paper/viewport background to blur an inline edit.
      if (!target.closest(INTERACTIVE_CLICK_AWAY_SELECTOR)) {
        e.preventDefault();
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
          '[data-ribbon-toolbar="true"], [data-ribbon-popover="true"], [role="dialog"], [data-flat-inline-helper="true"]'
        )
      ) {
        return;
      }
      // Prevent WebView2 from natively mouse-focusing <div data-pdf-viewport="true" tabIndex={-1}>
      // when clicking non-interactive paper/viewport background to blur a paragraph edit.
      if (!target.closest(INTERACTIVE_CLICK_AWAY_SELECTOR)) {
        e.preventDefault();
      }
      void onCommitInlineParagraph({
        exitToHand: false,
        maxWidthPtOverride: paraEffectiveMaxWidthPtRef.current ?? undefined,
      });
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
        void runFlatEditSerialized(docKey, async () => {
          const result = await desktop.flatEditDeleteObjects!(docKey, pageNumber - 1, allPaths);
          onSelectItems(pageNumber, [], []);
          await onCommitMutation(pageNumber, result, 'Delete flat PDF object', docKey);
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
        void runFlatEditSerialized(docKey, async () => {
          const result = await desktop.flatEditTransformObjects!(
            docKey,
            pageNumber - 1,
            ops,
            coalesceKey
          );
          await onCommitMutation(pageNumber, result, 'Nudge flat PDF object', docKey);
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

        if (op.isTextBoxResize) {
          const minWNorm = Math.min(0.9, 24 / Math.max(1, widthPx));
          const minHNorm = Math.min(0.9, 12 / Math.max(1, heightPx));
          let newX = box.x;
          let newRight = box.x + box.width;
          let newY = box.y;
          let newBottom = box.y + box.height;

          if (op.handle.includes('w')) {
            newX = Math.max(0, Math.min(newRight - minWNorm, box.x + dxNorm));
          } else if (op.handle.includes('e')) {
            newRight = Math.min(1, Math.max(newX + minWNorm, box.x + box.width + dxNorm));
          }
          if (op.handle.includes('n')) {
            newY = Math.max(0, Math.min(newBottom - minHNorm, box.y + dyNorm));
          } else if (op.handle.includes('s')) {
            newBottom = Math.min(1, Math.max(newY + minHNorm, box.y + box.height + dyNorm));
          }

          const liveRectNorm: FlatBoundsNorm = {
            x: newX,
            y: newY,
            width: Math.max(minWNorm, newRight - newX),
            height: Math.max(minHNorm, newBottom - newY),
          };
          setPointerOp({
            ...op,
            scaleX: liveRectNorm.width / bw,
            scaleY: liveRectNorm.height / bh,
            liveRectNorm,
            didMove,
          });
          return;
        }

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

        const liveRectNorm: FlatBoundsNorm = {
          x: op.pivotXNorm + (box.x - op.pivotXNorm) * scaleX,
          y: op.pivotYNorm + (box.y - op.pivotYNorm) * scaleY,
          width: box.width * scaleX,
          height: box.height * scaleY,
        };
        setPointerOp({ ...op, scaleX, scaleY, liveRectNorm, didMove });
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
            selectIdsWithObjects(op.clickedUnitIds);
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
        const shiftedPersistedPara =
          matchedSelectedPersistedPara &&
          op.items.length === selectedItems.length &&
          op.items.every((it) => it.kind === 'text')
            ? matchedSelectedPersistedPara
            : null;

        isMutatingRef.current = true;
        void runFlatEditSerialized(docKey, async () => {
          const result = await desktop.flatEditTransformObjects!(
            docKey,
            pageNumber - 1,
            ops,
            op.coalesceKey
          );
          await onCommitMutation(pageNumber, result, 'Move flat PDF object', docKey);
          if (shiftedPersistedPara && onPersistJoinedParagraph) {
            const b = shiftedPersistedPara.unionBoundsNorm;
            const nextX = Math.max(0, Math.min(1 - b.width, b.x + dxNorm));
            const nextY = Math.max(0, Math.min(1 - b.height, b.y + dyNorm));
            onPersistJoinedParagraph(docKey, {
              ...shiftedPersistedPara,
              unionBoundsNorm: {
                x: nextX,
                y: nextY,
                width: Math.min(1 - nextX, b.width),
                height: Math.min(1 - nextY, b.height),
              },
            });
          }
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

        if (op.isTextBoxResize) {
          const newRect = op.liveRectNorm;
          const origRect = op.origUnionNorm;
          const dxNorm = newRect.x - origRect.x;
          const dyNorm = newRect.y - origRect.y;
          const dwNorm = newRect.width - origRect.width;
          const dhNorm = newRect.height - origRect.height;
          if (
            Math.abs(dxNorm) < 1e-4 &&
            Math.abs(dyNorm) < 1e-4 &&
            Math.abs(dwNorm) < 1e-4 &&
            Math.abs(dhNorm) < 1e-4
          ) {
            return;
          }

          const pageW = inspection?.widthPt || widthPx / Math.max(0.01, scale) || 612;
          const pageH = inspection?.heightPt || heightPx / Math.max(0.01, scale) || 792;
          const newWidthPt = Math.max(24, Math.round(newRect.width * pageW * 10) / 10);
          const newHeightPt = Math.max(8, Math.round(newRect.height * pageH * 10) / 10);
          const textLines = op.items
            .filter((it): it is Extract<FlatEditableItem, { kind: 'text' }> => it.kind === 'text')
            .map((it) => it.line);
          if (textLines.length === 0) return;

          const sortedLines = sortFlatTextLinesTopToBottom(textLines);
          const primaryLine = sortedLines[0];
          const matchedPara = op.matchedPersistedPara;
          const align = matchedPara?.align ?? primaryLine.detectedAlign;
          const medianStepPt = computeMedianFlatLineStepPt(sortedLines, pageH);
          const baseFontSizePt = Math.max(6, Math.min(144, primaryLine.fontSizePt || 12));
          const lineHeightPt =
            matchedPara && Number.isFinite(matchedPara.lineHeightPt) && matchedPara.lineHeightPt >= 6
              ? Math.max(6, Math.min(200, Math.round(matchedPara.lineHeightPt * 10) / 10))
              : Math.max(
                  6,
                  Math.min(
                    200,
                    Math.round((medianStepPt ?? Math.max(8, baseFontSizePt * 1.25)) * 10) / 10
                  )
                );

          let naturalMinX = Infinity;
          let naturalMaxX = -Infinity;
          for (const l of sortedLines) {
            naturalMinX = Math.min(naturalMinX, l.boundsNorm.x);
            naturalMaxX = Math.max(naturalMaxX, l.boundsNorm.x + l.boundsNorm.width);
          }
          const naturalWidthPt = Math.max(12, (naturalMaxX - naturalMinX) * pageW);

          const originShifted = Math.abs(dxNorm) > 1e-4 || Math.abs(dyNorm) > 1e-4;
          const widthChanged = Math.abs(dwNorm) * pageW > 1.5;
          const isNarrowed = newWidthPt < naturalWidthPt - 1.5;
          const isMultiLineOrParagraph = sortedLines.length >= 2 || Boolean(matchedPara);
          const shouldReflow = widthChanged && (isNarrowed || isMultiLineOrParagraph);

          const persistResizedBox = (
            mutationResult?: FlatEditMutationResult | null,
            estimatedTextHeightNorm = 0,
            fallbackLineCount?: number
          ) => {
            if (!onPersistJoinedParagraph) return;
            const hasRustBounds =
              mutationResult?.createdBoundsNorm != null &&
              Number.isFinite(mutationResult.createdBoundsNorm.x) &&
              Number.isFinite(mutationResult.createdBoundsNorm.y) &&
              Number.isFinite(mutationResult.createdBoundsNorm.width) &&
              Number.isFinite(mutationResult.createdBoundsNorm.height) &&
              mutationResult.createdBoundsNorm.width > 0 &&
              mutationResult.createdBoundsNorm.height > 0;

            let tightBoundsNorm: FlatBoundsNorm;
            if (hasRustBounds) {
              tightBoundsNorm = { ...mutationResult!.createdBoundsNorm! };
            } else {
              // Keep line-matching bounds tight to actual text lines so empty customHeightPt space never swallows lines below
              let tMinX = Infinity;
              let tMinY = Infinity;
              let tMaxX = -Infinity;
              let tMaxY = -Infinity;
              for (const l of sortedLines) {
                tMinX = Math.min(tMinX, l.boundsNorm.x + dxNorm);
                tMinY = Math.min(tMinY, l.boundsNorm.y + dyNorm);
                tMaxX = Math.max(tMaxX, l.boundsNorm.x + l.boundsNorm.width + dxNorm);
                tMaxY = Math.max(tMaxY, l.boundsNorm.y + l.boundsNorm.height + dyNorm);
              }
              const tightX = Math.max(0, Math.min(1, Number.isFinite(tMinX) ? tMinX : newRect.x));
              const tightY = Math.max(0, Math.min(1, Number.isFinite(tMinY) ? tMinY : newRect.y));
              const tightW = Math.min(
                1 - tightX,
                Math.max(0.005, Number.isFinite(tMaxX - tMinX) ? tMaxX - tMinX : newRect.width)
              );
              const naturalH = Number.isFinite(tMaxY - tMinY) ? Math.max(0.005, tMaxY - tMinY) : newRect.height;
              const tightH = Math.min(
                1 - tightY,
                estimatedTextHeightNorm > 0 ? estimatedTextHeightNorm : naturalH
              );
              tightBoundsNorm = {
                x: tightX,
                y: tightY,
                width: tightW,
                height: tightH,
              };
            }

            const expectedLineCount =
              typeof mutationResult?.createdLineCount === 'number' &&
              mutationResult.createdLineCount > 0
                ? mutationResult.createdLineCount
                : fallbackLineCount ?? matchedPara?.expectedLineCount ?? sortedLines.length;
            const boxHeightPt = Math.max(
              newHeightPt,
              Math.round(tightBoundsNorm.height * pageH * 10) / 10
            );

            onPersistJoinedParagraph(docKey, {
              id:
                matchedPara?.id ??
                `fpara-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              pageNumber,
              unionBoundsNorm: tightBoundsNorm,
              lineHeightPt,
              align,
              maxWidthPt: newWidthPt,
              expectedLineCount,
              ...(boxHeightPt > tightBoundsNorm.height * pageH + 1.5
                ? { customHeightPt: boxHeightPt }
                : {}),
            });
          };

          if (!originShifted && !shouldReflow) {
            // Pure box enlargement (wider or taller single-line box): persist enlarged bounds with zero glyph stretching
            persistResizedBox(null, 0, sortedLines.length);
            return;
          }

          const desktop = getDesktopBridge();
          if (!desktop || isMutatingRef.current) return;

          isMutatingRef.current = true;
          void runFlatEditSerialized(docKey, async () => {
            let translateResult: FlatEditMutationResult | null = null;
            if (originShifted && desktop.flatEditTransformObjects) {
              const translateOps: FlatObjectTransformOp[] = op.items.map((it) => ({
                objectPaths: it.objectPaths,
                dxNorm,
                dyNorm,
                scaleX: 1,
                scaleY: 1,
              }));
              translateResult = await desktop.flatEditTransformObjects(
                docKey,
                pageNumber - 1,
                translateOps,
                op.coalesceKey
              );
            }

            let finalResult: FlatEditMutationResult | null = translateResult;
            let estimatedHeightNorm = 0;
            let estimatedLineCount = sortedLines.length;

            if (shouldReflow && desktop.flatEditJoinParagraph) {
              const joinedText =
                sortedLines.length >= 2
                  ? buildSmartJoinedTextFromFlatLines(sortedLines, pageNumber, pageW, pageH)
                  : primaryLine.text;
              const reflowReq: FlatJoinParagraphRequest = {
                lineObjectPaths: sortedLines.map((l) => l.objectPaths),
                newText: joinedText,
                maxWidthPt: newWidthPt,
                lineHeightPt,
                align,
                letterSpacingPt: null,
                noWrap: false,
              };
              const joinResult = await desktop.flatEditJoinParagraph(
                docKey,
                pageNumber - 1,
                reflowReq
              );
              finalResult = translateResult
                ? {
                    ...joinResult,
                    undoSnapshotKey: translateResult.undoSnapshotKey ?? joinResult.undoSnapshotKey,
                  }
                : joinResult;
              const avgCharW = Math.max(3, baseFontSizePt * 0.45);
              const charsPerLine = Math.max(6, Math.floor(newWidthPt / avgCharW));
              estimatedLineCount = joinedText
                .split(/\r?\n/)
                .reduce(
                  (acc, rawLine) => acc + Math.max(1, Math.ceil(rawLine.length / charsPerLine)),
                  0
                );
              estimatedHeightNorm = (estimatedLineCount * lineHeightPt) / Math.max(1, pageH);
            }

            if (finalResult) {
              await onCommitMutation(
                pageNumber,
                finalResult,
                shouldReflow ? 'Reflow flat PDF text box' : 'Resize flat PDF text box',
                docKey
              );
              persistResizedBox(finalResult, estimatedHeightNorm, estimatedLineCount);
            }
          })
            .catch((err) => {
              if (isSharedFormError(err)) {
                onShowModal({ kind: 'shared-form', objectLabel: 'text line' });
              } else {
                console.error('[HezPDF] flat text box resize/reflow failed:', err);
              }
            })
            .finally(() => {
              isMutatingRef.current = false;
            });
          return;
        }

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
        void runFlatEditSerialized(docKey, async () => {
          const result = await desktop.flatEditTransformObjects!(
            docKey,
            pageNumber - 1,
            ops,
            op.coalesceKey
          );
          await onCommitMutation(pageNumber, result, 'Resize flat PDF object', docKey);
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
    scale,
    clientToNorm,
    items,
    selectedItems,
    matchedSelectedPersistedPara,
    inspection?.widthPt,
    inspection?.heightPt,
    inspection?.pageClassification.isLikelyScan,
    docKey,
    pageNumber,
    onSelectItems,
    selectIdsWithObjects,
    onCommitMutation,
    onPersistJoinedParagraph,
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
      if (hit && hit.kind === 'text' && hit.line.isEmbedded) {
        prewarmEmbeddedFontForLine(hit.line);
      }
    },
    [clientToNorm, hitTestPoint, isParagraphEditingOnPage, prewarmEmbeddedFontForLine]
  );

  const handleOverlayPointerLeave = useCallback(() => {
    if (!pointerOpRef.current) {
      setHoveredItemId(null);
    }
  }, []);

  const handleOverlayPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!isActive || e.button !== 0) return;
      if (inlineEditRef.current || isParagraphEditingOnPage) {
        e.preventDefault();
        return;
      }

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

      const hitParaMatch =
        hit.kind === 'text' ? findPersistedParagraphForLine(hit.boundsNorm) : null;
      const unitItems: FlatEditableItem[] =
        hitParaMatch && hitParaMatch.linesInPara.length >= 2 ? hitParaMatch.linesInPara : [hit];
      const unitIds = unitItems.map((it) => it.id);
      const alreadySelected = unitIds.every((id) => selectedSet.has(id));

      // True Shift+Click reading-order range selection (column-gutter & XY-cut order)
      if (isRangeModifier) {
        const anchorId = selectionAnchorIdRef.current;
        const anchorItem = anchorId ? itemsById.get(anchorId) : undefined;
        if (anchorItem && !anchorItem.isSharedForm) {
          const restrictToText = anchorItem.kind === 'text' && hit.kind === 'text';
          const pageW = inspection?.widthPt || widthPx / Math.max(0.01, scale) || 612;
          const pageH = inspection?.heightPt || heightPx / Math.max(0.01, scale) || 792;
          const ordered = buildReadingOrderSelectableItems(items, restrictToText, pageW, pageH);
          const anchorIdx = ordered.findIndex((it) => it.id === anchorItem.id);
          const hitIdx = ordered.findIndex((it) => it.id === hit.id);
          if (anchorIdx >= 0 && hitIdx >= 0) {
            const start = Math.min(anchorIdx, hitIdx);
            const end = Math.max(anchorIdx, hitIdx);
            const rangeIds = ordered.slice(start, end + 1).map((it) => it.id);
            const nextIds = isToggleModifier
              ? [...selectedItemIds, ...rangeIds, ...unitIds]
              : [...rangeIds, ...unitIds];
            selectIdsWithObjects(nextIds);
            return;
          }
        }
        // Fallback when no valid anchor exists yet on this page
        selectionAnchorIdRef.current = hit.id;
        selectIdsWithObjects(isToggleModifier ? [...selectedItemIds, ...unitIds] : unitIds);
        return;
      }

      // Ctrl/Meta+Click toggle (treats persisted joined paragraph as one cohesive unit)
      if (isToggleModifier) {
        const unitIdSet = new Set(unitIds);
        const nextIds = alreadySelected
          ? selectedItemIds.filter((id) => !unitIdSet.has(id))
          : [...selectedItemIds, ...unitIds];
        if (!alreadySelected) {
          selectionAnchorIdRef.current = hit.id;
        } else if (selectionAnchorIdRef.current && unitIdSet.has(selectionAnchorIdRef.current)) {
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
        wasAlreadySelectedMulti = selectedItems.length > unitIds.length;
      } else {
        selectIdsWithObjects(unitIds);
        dragItems = unitItems;
      }

      setPointerOp({
        kind: 'move',
        startClientX: e.clientX,
        startClientY: e.clientY,
        dxPx: 0,
        dyPx: 0,
        didMove: false,
        clickedId: hit.id,
        clickedUnitIds: unitIds,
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
      findPersistedParagraphForLine,
      items,
      itemsById,
      inspection?.widthPt,
      inspection?.heightPt,
      widthPx,
      heightPx,
      scale,
      selectedItemIds,
      selectedSet,
      selectedItems,
      pageNumber,
      selectIdsWithObjects,
      onShowModal,
    ]
  );

  const openInlineEditForTextItem = useCallback(
    (hit: Extract<FlatEditableItem, { kind: 'text' }>) => {
      if (hit.isSharedForm) {
        onShowModal({ kind: 'shared-form', objectLabel: 'text line' });
        return;
      }

      if (hit.line.isEmbedded) {
        prewarmEmbeddedFontForLine(hit.line);
      }

      // Check tab-persisted joined paragraphs / resized text boxes on this page:
      // - If 2+ live text lines match, reopen inline paragraph mode.
      // - If 1 live text line matches (e.g., user enlarged or aligned a single-line box), open single-line inline edit at that box size & alignment.
      let matchedSinglePersistedBox: PersistedFlatJoinedParagraph | null = null;
      const paraMatch = findPersistedParagraphForLine(hit.boundsNorm);
      if (paraMatch) {
        const matchingLines = paraMatch.linesInPara.map((it) => it.line);
        if (matchingLines.length >= 2 && onOpenPersistedParagraph) {
          if (matchingLines[0]?.isEmbedded) {
            prewarmEmbeddedFontForLine(matchingLines[0]);
          }
          setPointerOp(null);
          const matchingIds = matchingLines.map((l) => l.id);
          selectIdsWithObjects(matchingIds);
          onOpenPersistedParagraph(paraMatch.para, matchingLines);
          return;
        }
        if (matchingLines.length === 1 && matchingLines[0].id === hit.id) {
          matchedSinglePersistedBox = paraMatch.para;
        }
      }

      const sampledBgColor = sampleCanvasBorderBackgroundColor(
        resolvePageCanvas(),
        hit.boundsNorm
      );
      const initialAlign = matchedSinglePersistedBox?.align ?? hit.line.detectedAlign;

      setPointerOp(null);
      selectIdsWithObjects([hit.id]);
      setInlineEdit({
        line: hit.line,
        originalText: hit.line.text,
        draftText: hit.line.text,
        sampledBgColor,
        align: initialAlign,
        initialAlign,
        ...(matchedSinglePersistedBox
          ? {
              customBoxXNorm: matchedSinglePersistedBox.unionBoundsNorm.x,
              customBoxWidthPt: matchedSinglePersistedBox.maxWidthPt,
              customBoxHeightPt: matchedSinglePersistedBox.customHeightPt,
              persistedBoxId: matchedSinglePersistedBox.id,
            }
          : {}),
      });
    },
    [
      findPersistedParagraphForLine,
      onOpenPersistedParagraph,
      prewarmEmbeddedFontForLine,
      resolvePageCanvas,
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
      openInlineEditForTextItem(hit);
    },
    [isActive, isParagraphEditingOnPage, clientToNorm, hitTestPoint, openInlineEditForTextItem]
  );

  const handleOverlayContextMenu = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!isActive || isParagraphEditingOnPage || !onContextMenu) return;
      const target = e.target as HTMLElement | null;
      // Preserve native browser copy/paste context menu when right-clicking inside an active inline <textarea>
      if (
        target?.closest(
          'textarea, [data-flat-inline-editor="true"], [data-flat-inline-helper="true"]'
        )
      ) {
        return;
      }

      const pt = clientToNorm(e.clientX, e.clientY);
      if (!pt) return;
      const hit = hitTestPoint(pt.normX, pt.normY);
      if (!hit) return;

      e.preventDefault();
      e.stopPropagation();

      const paraMatch =
        hit.kind === 'text' && !hit.isSharedForm
          ? findPersistedParagraphForLine(hit.boundsNorm)
          : null;
      const unitItems: FlatEditableItem[] =
        paraMatch && paraMatch.linesInPara.length > 0 ? paraMatch.linesInPara : [hit];
      const unitIds = unitItems.map((it) => it.id);
      const alreadySelected = unitIds.every((id) => selectedSet.has(id));

      let effectiveSelectedObjects: FlatEditableItem[];
      if (alreadySelected) {
        effectiveSelectedObjects = selectedItems;
      } else {
        selectIdsWithObjects(unitIds);
        effectiveSelectedObjects = unitItems;
      }

      let effectivePersistedPara: PersistedFlatJoinedParagraph | null = null;
      if (paraMatch) {
        const paraLineIdSet = new Set(paraMatch.linesInPara.map((l) => l.id));
        if (effectiveSelectedObjects.every((o) => paraLineIdSet.has(o.id))) {
          effectivePersistedPara = paraMatch.para;
        }
      } else if (alreadySelected && matchedSelectedPersistedPara) {
        effectivePersistedPara = matchedSelectedPersistedPara;
      }

      const pageWidthPt = inspection?.widthPt || widthPx / Math.max(0.01, scale) || 612;
      const pageHeightPt = inspection?.heightPt || heightPx / Math.max(0.01, scale) || 792;

      onContextMenu({
        clientX: e.clientX,
        clientY: e.clientY,
        docKey,
        docRevision,
        pageNumber,
        pageWidthPt,
        pageHeightPt,
        widthPx,
        heightPx,
        scale,
        hitItem: hit,
        selectedObjects: effectiveSelectedObjects,
        persistedParagraph: effectivePersistedPara,
        onEditText:
          hit.kind === 'text' && !hit.isSharedForm
            ? () => openInlineEditForTextItem(hit)
            : undefined,
      });
    },
    [
      isActive,
      isParagraphEditingOnPage,
      onContextMenu,
      clientToNorm,
      hitTestPoint,
      findPersistedParagraphForLine,
      selectedSet,
      selectedItems,
      selectIdsWithObjects,
      matchedSelectedPersistedPara,
      inspection?.widthPt,
      inspection?.heightPt,
      widthPx,
      heightPx,
      scale,
      docKey,
      docRevision,
      pageNumber,
      openInlineEditForTextItem,
    ]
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
      const isTextBoxResize = selectedItems.every((it) => it.kind === 'text');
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
        isTextBoxResize,
        liveRectNorm: { ...box },
        matchedPersistedPara: isTextBoxResize ? matchedSelectedPersistedPara : null,
        didMove: false,
        coalesceKey: `flat-resize-${pageNumber}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        items: selectedItems,
      });
    },
    [
      isActive,
      selectedUnionNorm,
      selectedItems,
      matchedSelectedPersistedPara,
      pageNumber,
      onShowModal,
    ]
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
    } else if (
      isSelectedItem &&
      pointerOp?.kind === 'resize' &&
      pointerOp.didMove &&
      !pointerOp.isTextBoxResize
    ) {
      const px = pointerOp.pivotXNorm * widthPx;
      const py = pointerOp.pivotYNorm * heightPx;
      x = px + (x - px) * pointerOp.scaleX;
      y = py + (y - py) * pointerOp.scaleY;
      w = w * pointerOp.scaleX;
      h = h * pointerOp.scaleY;
    }

    return { x, y, w: Math.max(4, w), h: Math.max(4, h) };
  };

  const liveUnionPx =
    pointerOp?.kind === 'resize' && pointerOp.isTextBoxResize && pointerOp.didMove
      ? {
          x: pointerOp.liveRectNorm.x * widthPx,
          y: pointerOp.liveRectNorm.y * heightPx,
          w: Math.max(4, pointerOp.liveRectNorm.width * widthPx),
          h: Math.max(4, pointerOp.liveRectNorm.height * heightPx),
        }
      : selectedUnionNorm
      ? getLiveBoxPx(selectedUnionNorm, true)
      : null;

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
      onContextMenu={handleOverlayContextMenu}
      className="absolute inset-0 select-none"
      style={{
        zIndex: overlayZIndex,
        cursor: cursorStyle,
      }}
    >
      {/* Hover outline (renders unified paragraph box when hovering any line inside a persisted joined/wrapped paragraph) */}
      {hoveredItem &&
        !pointerOp &&
        !isParagraphEditingOnPage &&
        inlineEdit?.line.id !== hoveredItem.id && (() => {
          const isHoveredParaAllSelected =
            hoveredPersistedParaInfo !== null &&
            hoveredPersistedParaInfo.linesInPara.every((it) => selectedSet.has(it.id));
          if (isHoveredParaAllSelected) return null;
          if (!hoveredPersistedParaInfo && selectedSet.has(hoveredItem.id)) return null;
          const hoverBoundsNorm = hoveredPersistedParaInfo
            ? hoveredPersistedParaInfo.boundsNorm
            : hoveredItem.boundsNorm;
          const box = getLiveBoxPx(hoverBoundsNorm, false);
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

      {/* Per-item selection outlines (suppressed for lines belonging to a unified persisted joined/wrapped paragraph) */}
      {!isParagraphEditingOnPage &&
        !matchedSelectedPersistedPara &&
        selectedItems.map((it) => {
          if (inlineEdit?.line.id === it.id) return null;
          if (selectedUnifiedParagraphLineIds.has(it.id)) return null;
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

      {/* WYSIWYG inline text editor (single line) */}
      {inlineEdit && !isParagraphEditingOnPage && (() => {
        const line = inlineEdit.line;
        const lineInkLeftPx = line.boundsNorm.x * widthPx;
        const origTopPx = line.boundsNorm.y * heightPx;
        const origPdfWidthPx = Math.max(12, line.boundsNorm.width * widthPx);
        const customBoxWidthPx =
          typeof inlineEdit.customBoxWidthPt === 'number' && inlineEdit.customBoxWidthPt > 0
            ? inlineEdit.customBoxWidthPt * scale
            : 0;
        const customBoxHeightPx =
          typeof inlineEdit.customBoxHeightPt === 'number' && inlineEdit.customBoxHeightPt > 0
            ? inlineEdit.customBoxHeightPt * scale
            : 0;
        const hasWiderCustomBox = customBoxWidthPx > origPdfWidthPx + 2;
        const anchorLeftPx =
          hasWiderCustomBox && typeof inlineEdit.customBoxXNorm === 'number'
            ? inlineEdit.customBoxXNorm * widthPx
            : lineInkLeftPx;
        const origWidthPx = hasWiderCustomBox ? customBoxWidthPx : origPdfWidthPx;
        const fontSizePx = Math.max(6, line.fontSizePt * scale);
        const lineHeightPx = Math.max(fontSizePx * 1.15, line.boundsNorm.height * heightPx);
        const origHeightPx = Math.max(
          lineHeightPx,
          line.boundsNorm.height * heightPx,
          customBoxHeightPx
        );
        const embeddedCssFamily = line.isEmbedded
          ? getLoadedEmbeddedFlatFontFamily({
              docKey,
              docRevision,
              pageIndex: pageNumber - 1,
              fontKey: line.fontKey,
              rawFontName: line.rawFontName,
              isBold: line.isBold,
              isItalic: line.isItalic,
            })
          : null;
        const cssFontFamily = buildWysiwygCssFontFamily(
          line.fontName || line.rawFontName,
          null,
          embeddedCssFamily
        );
        const fontWeight = line.isBold ? 700 : 400;
        const fontStyle = line.isItalic ? 'italic' : 'normal';
        const cssFontSpec = `${fontStyle} ${fontWeight} ${fontSizePx}px ${cssFontFamily}`;
        const lineLetterSpacingPx =
          typeof line.letterSpacingPt === 'number' && Number.isFinite(line.letterSpacingPt)
            ? line.letterSpacingPt * scale
            : 0;

        const activeAlign = inlineEdit.align;
        const fontMetrics = measureFlatCssFontMetrics(cssFontSpec, fontSizePx);
        const inkMetrics = measureFlatHorizontalInkMetrics(
          inlineEdit.originalText,
          cssFontSpec,
          fontSizePx,
          activeAlign
        );
        const metricTolerancePx = Math.max(6, fontSizePx * 0.35);

        const previewScaleX = computeFlatPreviewScaleX({
          originalText: inlineEdit.originalText,
          origWidthPx: origPdfWidthPx,
          cssFontSpec,
          letterSpacingPx: lineLetterSpacingPx,
          availableVisualWidthPx: origWidthPx + metricTolerancePx,
        });
        const singleCssLetterSpacingPx = computeFlatCssLetterSpacingPx(
          lineLetterSpacingPx,
          previewScaleX
        );

        const leftCompPx =
          activeAlign === 'left'
            ? (inkMetrics.lsbPx + inkMetrics.leadingSpacePx) * previewScaleX
            : 0;
        const rightCompPx =
          activeAlign === 'right'
            ? (inkMetrics.rsbPx + Math.max(0, singleCssLetterSpacingPx)) * previewScaleX
            : 0;
        const baseFixedVisualWidthPx =
          origWidthPx + leftCompPx + rightCompPx + metricTolerancePx;

        // Preserve AV=2 no-wrap guarantee even when previewScaleX === 1.0 and autoGrowRight === false:
        // ensure initial single-line visual width accommodates full measured CSS advance + trailing tracking.
        const origMeasuredWithTrailingTrackingPx =
          measureTrackedTextVisualWidthPx(
            inlineEdit.originalText,
            cssFontSpec,
            previewScaleX,
            lineLetterSpacingPx
          ) +
          Math.max(0, singleCssLetterSpacingPx) * previewScaleX;
        const safeInitialVisualWidthPx = Math.max(
          baseFixedVisualWidthPx,
          origMeasuredWithTrailingTrackingPx + leftCompPx + rightCompPx + 2
        );

        const finalTopPx = computeFlatInlineTopPx({
          baselineYNorm: line.baselineYNorm,
          origTopPx,
          heightPx,
          lineHeightPx,
          metrics: fontMetrics,
        });

        let desiredVisualWidthPx = safeInitialVisualWidthPx;
        if (autoGrowRight) {
          const growBufferPx = Math.max(12, fontSizePx * 0.6);
          const draftMeasuredW =
            measureTrackedTextVisualWidthPx(
              inlineEdit.draftText,
              cssFontSpec,
              previewScaleX,
              lineLetterSpacingPx
            ) + growBufferPx;
          desiredVisualWidthPx =
            activeAlign === 'left'
              ? Math.max(safeInitialVisualWidthPx, origWidthPx + leftCompPx + growBufferPx, draftMeasuredW)
              : Math.max(safeInitialVisualWidthPx, origWidthPx + rightCompPx, draftMeasuredW);
        }

        const {
          finalLeftPx,
          finalWidthPx,
          layoutLeftPx,
          layoutWidthPx,
          transformOrigin,
        } = computeFlatInlineHorizontalLayout({
          origLeftPx: anchorLeftPx,
          origWidthPx,
          pageWidthPx: widthPx,
          align: activeAlign,
          fontSizePx,
          leftSideBearingPx: fontMetrics.leftSideBearingPx,
          inkMetrics,
          previewScaleX,
          cssLetterSpacingPx: singleCssLetterSpacingPx,
          desiredVisualWidthPx,
        });

        // Track true visual/box width (excluding preview side-bearing & metricTolerancePx padding)
        // so promoting a single-line edit to a paragraph never compounds padding into maxWidthPt.
        const trueSingleBoxWidthPx = autoGrowRight
          ? Math.max(origWidthPx, finalWidthPx - leftCompPx - rightCompPx - metricTolerancePx)
          : origWidthPx;
        singleEffectiveMaxWidthPtRef.current = Math.max(
          24,
          Math.round((trueSingleBoxWidthPx / Math.max(0.01, scale)) * 10) / 10
        );
        singleLineHeightPtRef.current = Math.max(
          6,
          Math.round((lineHeightPx / Math.max(0.01, scale)) * 10) / 10
        );
        singleLineHeightPxRef.current = lineHeightPx;

        const isRotated = Math.abs(line.rotationDeg) > 0.5;
        const transforms: string[] = [];
        if (isRotated) transforms.push(`rotate(${line.rotationDeg}deg)`);
        if (previewScaleX !== 1) transforms.push(`scaleX(${previewScaleX})`);
        const combinedTransform = transforms.length > 0 ? transforms.join(' ') : undefined;

        const showSingleOverflowCallout = !autoGrowDown && singleOverflowing;
        const calloutLeftPx = Math.max(
          4,
          Math.min(finalLeftPx, Math.max(4, widthPx - 320))
        );
        const calloutTopPx = finalTopPx + Math.max(origHeightPx, singleFitHeightPx ?? 0) + 8;

        return (
          <>
            <textarea
              ref={textareaRef}
              rows={1}
              data-flat-inline-editor="true"
              value={inlineEdit.draftText}
              onChange={(e) => {
                const candidateText = e.currentTarget.value;
                setInlineEdit((prev) => (prev ? { ...prev, draftText: candidateText } : null));
              }}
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
                    '[data-ribbon-toolbar="true"], [data-ribbon-popover="true"], [role="dialog"], [data-flat-inline-helper="true"]'
                  )
                ) {
                  return;
                }
                void commitInlineTextEdit({ exitToHand: false });
              }}
              spellCheck={false}
              className="absolute"
              style={{
                left: `${layoutLeftPx}px`,
                top: `${finalTopPx}px`,
                width: `${layoutWidthPx}px`,
                minHeight: `${origHeightPx}px`,
                padding: 0,
                margin: 0,
                border: 'none',
                borderRadius: 0,
                boxShadow: showSingleOverflowCallout
                  ? 'inset 0 -2px 0 0 #2563EB'
                  : 'none',
                overflow: 'hidden',
                resize: 'none',
                outline: showSingleOverflowCallout
                  ? '1.5px solid #2563EB'
                  : '1px dashed rgba(37, 99, 235, 0.75)',
                outlineOffset: '0px',
                backgroundColor: inlineEdit.sampledBgColor,
                fontFamily: cssFontFamily,
                fontSize: `${fontSizePx}px`,
                lineHeight: `${lineHeightPx}px`,
                color: line.fillColorHex || '#000000',
                fontWeight,
                fontStyle,
                fontKerning: 'none',
                fontVariantLigatures: 'none',
                textAlign: activeAlign,
                letterSpacing:
                  singleCssLetterSpacingPx !== 0 ? `${singleCssLetterSpacingPx}px` : undefined,
                whiteSpace: autoGrowRight ? 'pre' : 'pre-wrap',
                transform: combinedTransform,
                transformOrigin,
                zIndex: BASE_TIER_Z.CANVAS.ANNOTATION_HANDLE + 8,
              }}
            />
            {showSingleOverflowCallout && (
              <div
                data-flat-inline-helper="true"
                onMouseDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                }}
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                }}
                style={{
                  left: `${calloutLeftPx}px`,
                  top: `${calloutTopPx}px`,
                  zIndex: BASE_TIER_Z.CANVAS.ANNOTATION_HANDLE + 12,
                }}
                className="absolute px-2 py-1 rounded-md bg-blue-600 text-white text-[11px] font-semibold shadow-xl border border-blue-400 flex items-center gap-1.5 whitespace-nowrap select-none"
              >
                <span className="absolute -top-1.5 left-4 w-2.5 h-2.5 rotate-45 bg-blue-600 border-l border-t border-blue-400" />
                <span className="relative z-10 pr-0.5">Text exceeds box height</span>
                <button
                  type="button"
                  data-flat-inline-helper="true"
                  title="Expand only this box once to fit the current text"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  onPointerDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    handleFitSingleHeightOnce();
                  }}
                  className="relative z-10 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white/15 hover:bg-white/25 text-white border border-blue-300/70 text-[11px] font-semibold transition-colors cursor-pointer"
                >
                  <ChevronsDown className="w-3 h-3 shrink-0" />
                  <span>Fit Height</span>
                </button>
                {onSpotlightAutoGrowHeight && (
                  <button
                    type="button"
                    data-flat-inline-helper="true"
                    title="Show where to turn on Auto Grow Height"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                    }}
                    onPointerDown={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                    }}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      onSpotlightAutoGrowHeight();
                    }}
                    className="relative z-10 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 text-[11px] font-semibold transition-colors cursor-pointer"
                  >
                    <Crosshair className="w-3 h-3 shrink-0" />
                    <span>Auto Grow</span>
                  </button>
                )}
              </div>
            )}
          </>
        );
      })()}

      {/* WYSIWYG inline multi-line paragraph editor (Join into Paragraph) */}
      {isParagraphEditingOnPage && inlineParagraphSession && (() => {
        const s = inlineParagraphSession;
        const primaryLine = s.lines[0];
        const origLeftPx = s.unionBoundsNorm.x * widthPx;
        const origTopPx = s.unionBoundsNorm.y * heightPx;
        const origWidthPx = Math.max(24, s.unionBoundsNorm.width * widthPx);
        const fontSizePx = Math.max(6, s.fontSizePt * scale);
        const lineHeightPx = Math.max(fontSizePx * 0.9, s.lineHeightPt * scale);
        const origHeightPx = Math.max(lineHeightPx, s.unionBoundsNorm.height * heightPx);
        const originalIsBold = Boolean(primaryLine?.isBold);
        const originalIsItalic = Boolean(primaryLine?.isItalic);
        const canUseEmbeddedParaFont = Boolean(
          primaryLine?.isEmbedded &&
            !s.fontId &&
            s.isBold === originalIsBold &&
            s.isItalic === originalIsItalic
        );
        const embeddedParaCssFamily =
          canUseEmbeddedParaFont && primaryLine
            ? getLoadedEmbeddedFlatFontFamily({
                docKey,
                docRevision,
                pageIndex: pageNumber - 1,
                fontKey: primaryLine.fontKey,
                rawFontName: primaryLine.rawFontName,
                isBold: originalIsBold,
                isItalic: originalIsItalic,
              })
            : null;
        const cssFontFamily = buildWysiwygCssFontFamily(
          s.fontName,
          s.fontId,
          embeddedParaCssFamily
        );
        const fontWeight = s.isBold ? 700 : 400;
        const fontStyle = s.isItalic ? 'italic' : 'normal';
        const cssFontSpec = `${fontStyle} ${fontWeight} ${fontSizePx}px ${cssFontFamily}`;
        const paraLetterSpacingPx =
          typeof s.letterSpacingPt === 'number' && Number.isFinite(s.letterSpacingPt)
            ? s.letterSpacingPt * scale
            : 0;
        const primaryRotation = primaryLine?.rotationDeg ?? 0;

        const fontMetrics = measureFlatCssFontMetrics(cssFontSpec, fontSizePx);
        const paraOriginalVisualLinesText =
          s.lines.length > 0 ? s.lines.map((l) => l.text).join('\n') : s.originalText;
        const paraInkMetrics = measureFlatHorizontalInkMetrics(
          paraOriginalVisualLinesText,
          cssFontSpec,
          fontSizePx,
          s.align
        );
        const metricTolerancePx = Math.max(6, fontSizePx * 0.35);

        // Match fallback CSS font width to original PDF ink width; reset to 1.0 when user picks a new font
        let paraPreviewScaleX = 1;
        if (!s.fontId && s.lines.length > 0) {
          let bestLine = s.lines[0];
          for (const l of s.lines) {
            if (l.text.trim().length > bestLine.text.trim().length) {
              bestLine = l;
            }
          }
          const bestOrigWidthPx = bestLine.boundsNorm.width * widthPx;
          const bestLineLetterSpacingPx =
            typeof bestLine.letterSpacingPt === 'number' && Number.isFinite(bestLine.letterSpacingPt)
              ? bestLine.letterSpacingPt * scale
              : 0;
          paraPreviewScaleX = computeFlatPreviewScaleX({
            originalText: bestLine.text,
            origWidthPx: bestOrigWidthPx,
            cssFontSpec,
            letterSpacingPx: bestLineLetterSpacingPx,
            availableVisualWidthPx: origWidthPx + metricTolerancePx,
            resetScaleX: Boolean(s.fontId),
          });
        }
        const paraCssLetterSpacingPx = computeFlatCssLetterSpacingPx(
          paraLetterSpacingPx,
          paraPreviewScaleX
        );

        const leftCompPx =
          s.align === 'left'
            ? (paraInkMetrics.lsbPx + paraInkMetrics.leadingSpacePx) * paraPreviewScaleX
            : 0;
        const rightCompPx =
          s.align === 'right'
            ? (paraInkMetrics.rsbPx + Math.max(0, paraCssLetterSpacingPx)) * paraPreviewScaleX
            : 0;

        // Always anchor to the paragraph's true WYSIWYG union width (+ small metric tolerance) on open.
        // Only widen horizontally if Auto Grow Sides is enabled AND the user actively types text exceeding width
        // (matching Textbox auto-grow behavior and preventing unwrapped multi-line paragraphs from blowing to page width).
        const baseAnchorWidthPx = origWidthPx + leftCompPx + rightCompPx + metricTolerancePx;

        const finalTopPx = computeFlatInlineTopPx({
          baselineYNorm: primaryLine?.baselineYNorm,
          origTopPx,
          heightPx,
          lineHeightPx,
          metrics: fontMetrics,
        });

        let desiredWidthPx = baseAnchorWidthPx;
        if (autoGrowRight && paraHasUserEdited && s.draftText !== s.originalText) {
          const growBufferPx = Math.max(12, fontSizePx * 0.6);
          const origMeasuredW =
            s.originalText.length > 0
              ? measureTrackedTextVisualWidthPx(
                  s.originalText,
                  cssFontSpec,
                  paraPreviewScaleX,
                  paraLetterSpacingPx
                )
              : 0;
          const draftMeasuredW =
            s.draftText.length > 0
              ? measureTrackedTextVisualWidthPx(
                  s.draftText,
                  cssFontSpec,
                  paraPreviewScaleX,
                  paraLetterSpacingPx
                )
              : 0;
          if (origMeasuredW <= baseAnchorWidthPx) {
            // Original lines fit inside the paragraph width; grow directly to fit any newly typed wider line.
            if (draftMeasuredW + growBufferPx > baseAnchorWidthPx) {
              desiredWidthPx = draftMeasuredW + growBufferPx;
            }
          } else {
            // Original paragraph was unwrapped multi-line prose; only widen by incremental user-typed overflow
            // beyond the original unwrapped width rather than snapping to full page width.
            const incrementalOverflowPx = Math.max(0, draftMeasuredW - origMeasuredW);
            if (incrementalOverflowPx > 0) {
              desiredWidthPx = baseAnchorWidthPx + incrementalOverflowPx + growBufferPx;
            }
          }
        }

        const {
          finalLeftPx,
          finalWidthPx,
          layoutLeftPx,
          layoutWidthPx,
          transformOrigin: paraTransformOrigin,
        } = computeFlatInlineHorizontalLayout({
          origLeftPx,
          origWidthPx,
          pageWidthPx: widthPx,
          align: s.align,
          fontSizePx,
          leftSideBearingPx: fontMetrics.leftSideBearingPx,
          inkMetrics: paraInkMetrics,
          previewScaleX: paraPreviewScaleX,
          cssLetterSpacingPx: paraCssLetterSpacingPx,
          desiredVisualWidthPx: desiredWidthPx,
        });

        // Track widened paragraph width in PDF points (excluding preview padding) so both
        // click-away/Escape and external flushes commit exact width without padding creep.
        const trueWidenedParaWidthPx = Math.max(
          origWidthPx,
          finalWidthPx - leftCompPx - rightCompPx - metricTolerancePx
        );
        const effectiveMaxWidthPt =
          autoGrowRight && paraHasUserEdited && finalWidthPx > baseAnchorWidthPx + 0.5
            ? Math.max(
                s.maxWidthPt,
                Math.round((trueWidenedParaWidthPx / Math.max(0.01, scale)) * 10) / 10
              )
            : null;
        paraEffectiveMaxWidthPtRef.current = effectiveMaxWidthPt;
        setActiveFlatParagraphEffectiveWidthPt(docKey, pageNumber, effectiveMaxWidthPt);

        const paraTransforms: string[] = [];
        if (Math.abs(primaryRotation) > 0.5) paraTransforms.push(`rotate(${primaryRotation}deg)`);
        if (paraPreviewScaleX !== 1) paraTransforms.push(`scaleX(${paraPreviewScaleX})`);
        const combinedParaTransform =
          paraTransforms.length > 0 ? paraTransforms.join(' ') : undefined;

        const showParaOverflowCallout = !autoGrowDown && paraOverflowing;
        const paraCalloutLeftPx = Math.max(
          4,
          Math.min(finalLeftPx, Math.max(4, widthPx - 320))
        );
        const paraCalloutTopPx = finalTopPx + Math.max(origHeightPx, paraFitHeightPx ?? 0) + 8;

        return (
          <>
            <textarea
              ref={paragraphTextareaRef}
              rows={1}
              data-flat-inline-editor="true"
              data-flat-inline-paragraph="true"
              value={s.draftText}
              onChange={(e) => {
                const candidateText = e.currentTarget.value;
                setParaHasUserEdited(true);
                onUpdateInlineParagraphText?.(candidateText);
              }}
              onPointerDown={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  void onCommitInlineParagraph?.({
                    exitToHand: true,
                    maxWidthPtOverride: paraEffectiveMaxWidthPtRef.current ?? undefined,
                  });
                  return;
                }
                // Enter inserts a newline naturally inside <textarea>
                e.stopPropagation();
              }}
              spellCheck={false}
              className="absolute"
              style={{
                left: `${layoutLeftPx}px`,
                top: `${finalTopPx}px`,
                width: `${layoutWidthPx}px`,
                minHeight: `${origHeightPx}px`,
                padding: 0,
                margin: 0,
                border: 'none',
                borderRadius: 0,
                boxShadow: showParaOverflowCallout
                  ? 'inset 0 -2px 0 0 #2563EB'
                  : 'none',
                overflow: 'hidden',
                resize: 'none',
                outline: showParaOverflowCallout
                  ? '1.5px solid #2563EB'
                  : '1px dashed rgba(37, 99, 235, 0.75)',
                outlineOffset: '0px',
                backgroundColor: paragraphSampledBgColor,
                fontFamily: cssFontFamily,
                fontSize: `${fontSizePx}px`,
                lineHeight: `${lineHeightPx}px`,
                color: s.fillColorHex || '#000000',
                fontWeight,
                fontStyle,
                fontKerning: 'none',
                fontVariantLigatures: 'none',
                textAlign: s.align,
                letterSpacing:
                  paraCssLetterSpacingPx !== 0 ? `${paraCssLetterSpacingPx}px` : undefined,
                whiteSpace: 'pre-wrap',
                transform: combinedParaTransform,
                transformOrigin: paraTransformOrigin,
                zIndex: BASE_TIER_Z.CANVAS.ANNOTATION_HANDLE + 9,
              }}
            />
            {showParaOverflowCallout && (
              <div
                data-flat-inline-helper="true"
                onMouseDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                }}
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                }}
                style={{
                  left: `${paraCalloutLeftPx}px`,
                  top: `${paraCalloutTopPx}px`,
                  zIndex: BASE_TIER_Z.CANVAS.ANNOTATION_HANDLE + 12,
                }}
                className="absolute px-2 py-1 rounded-md bg-blue-600 text-white text-[11px] font-semibold shadow-xl border border-blue-400 flex items-center gap-1.5 whitespace-nowrap select-none"
              >
                <span className="absolute -top-1.5 left-4 w-2.5 h-2.5 rotate-45 bg-blue-600 border-l border-t border-blue-400" />
                <span className="relative z-10 pr-0.5">Text exceeds box height</span>
                <button
                  type="button"
                  data-flat-inline-helper="true"
                  title="Expand only this box once to fit the current text"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  onPointerDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    handleFitParaHeightOnce();
                  }}
                  className="relative z-10 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white/15 hover:bg-white/25 text-white border border-blue-300/70 text-[11px] font-semibold transition-colors cursor-pointer"
                >
                  <ChevronsDown className="w-3 h-3 shrink-0" />
                  <span>Fit Height</span>
                </button>
                {onSpotlightAutoGrowHeight && (
                  <button
                    type="button"
                    data-flat-inline-helper="true"
                    title="Show where to turn on Auto Grow Height"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                    }}
                    onPointerDown={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                    }}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      onSpotlightAutoGrowHeight();
                    }}
                    className="relative z-10 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 text-[11px] font-semibold transition-colors cursor-pointer"
                  >
                    <Crosshair className="w-3 h-3 shrink-0" />
                    <span>Auto Grow</span>
                  </button>
                )}
              </div>
            )}
          </>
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
    docKey?: string;
    pageNumber: number;
    line: FlatTextLineObject;
    requestedVariant: string;
    desiredBold?: boolean;
    desiredItalic?: boolean;
    isParagraph?: boolean;
    paragraphRequest?: FlatJoinParagraphRequest | null;
    newText?: string;
    onCommittedSuccess?: () => void;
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
        docKey: modal.docKey,
        pageNumber: modal.pageNumber,
        line: modal.line,
        requestedVariant: modal.requestedVariant,
        desiredBold: modal.desiredBold,
        desiredItalic: modal.desiredItalic,
        isParagraph: modal.isParagraph,
        paragraphRequest: modal.paragraphRequest,
        newText: modal.newText,
        onCommittedSuccess: modal.onCommittedSuccess,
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
