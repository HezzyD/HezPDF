import * as pdfjsLib from 'pdfjs-dist';
import type { PDFPageProxy } from 'pdfjs-dist';
import type {
  AnnotationStyle,
  OcrResultBlock,
  PdfAnnotation,
  SnapOffsetSettings,
  VectorLineSnapTarget,
} from '../types/pdf';
import {
  DEFAULT_SNAP_OFFSET_SETTINGS,
  deduplicateVectorLineSnapTargets,
  extractPageSnapTargets,
  getFontDescentPt,
  isLineEquivalentTextItem,
  resolveAdjacentLabelBaselineForVectorLine,
  segmentPdfTextItem,
} from './snapEngine';
import { isFormFieldType, toExcelSafeMappingName } from './styleCapabilities';
import {
  computeBoxHeightPtForAutoMaxFont,
  getEffectiveFieldBorderWidthPt,
  getSingleLineBaselineOffsetFromBottomPt,
} from './formFieldFit';

export interface FormRecognitionOptions {
  detectTextFields: boolean;
  detectCheckboxesAndRadios: boolean;
  detectTableCells: boolean;
  borderlessOversizePct?: number;
}

export const DEFAULT_FORM_RECOGNITION_OPTIONS: FormRecognitionOptions = {
  detectTextFields: true,
  detectCheckboxesAndRadios: true,
  detectTableCells: true,
  borderlessOversizePct: 20,
};

export type FormRecognitionPageScope = 'current' | 'all' | 'following' | 'custom';

export interface FormRecognitionRequest {
  pageScope?: FormRecognitionPageScope;
  customRange?: string;
  options?: Partial<FormRecognitionOptions>;
}

export interface FormRecognitionToolStyles {
  textFieldStyle: AnnotationStyle;
  checkboxStyle: AnnotationStyle;
  radioStyle: AnnotationStyle;
}

export interface RecognizeFormFieldsParams {
  page: PDFPageProxy;
  pageNumber: number;
  existingPageAnnotations: PdfAnnotation[];
  /** Shared case-insensitive set of already-used field names across the document (mutated in place as names are allocated). */
  usedFieldNames?: Set<string>;
  /** Shared case-insensitive set of already-used mapping names across the document (mutated in place). */
  usedMappingNames?: Set<string>;
  ocrBlocks?: OcrResultBlock[];
  rasterLines?: VectorLineSnapTarget[];
  toolStyles: FormRecognitionToolStyles;
  options?: Partial<FormRecognitionOptions>;
  snapOffsetSettings?: SnapOffsetSettings;
}

interface RectPt {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

interface PrintedToken {
  text: string;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  baselineY: number;
  fontSize: number;
  isUnderscoreRun: boolean;
}

interface PrintedLabel {
  text: string;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  baselineY: number;
  fontSize: number;
}

interface MarkCandidate {
  kind: 'checkbox' | 'radio';
  sourceShape: 'square' | 'circle';
  sourceOrigin: 'vector' | 'inline';
  isImageMark?: boolean;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  cx: number;
  cy: number;
  w: number;
  h: number;
  label?: string;
  labelSide?: 'right' | 'left';
  labelBox?: PrintedLabel;
}

let _proportionalMeasureCtx: CanvasRenderingContext2D | null | undefined;
const _proportionalWidthCache = new Map<string, number>();

function getFallbackProportionalCharWeight(ch: string): number {
  if (ch === ' ') return 0.28;
  if (/[ilI1|!.,;:'`[\]()]/.test(ch)) return 0.3;
  if (/[fjrt]/.test(ch)) return 0.38;
  if (/[MW@#%&]/.test(ch)) return 0.88;
  if (/[A-Z0-9☐□▢◻⬜○◯⚪]/.test(ch)) return 0.72;
  if (/[mw]/.test(ch)) return 0.78;
  return 0.54;
}

function measureProportionalTextWidth(text: string): number {
  if (!text) return 0;
  const cached = _proportionalWidthCache.get(text);
  if (cached !== undefined) return cached;

  if (_proportionalMeasureCtx === undefined) {
    try {
      if (typeof document !== 'undefined') {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.font = '16px Helvetica, Arial, sans-serif';
        }
        _proportionalMeasureCtx = ctx;
      } else {
        _proportionalMeasureCtx = null;
      }
    } catch {
      _proportionalMeasureCtx = null;
    }
  }

  let width = 0;
  if (_proportionalMeasureCtx) {
    width = _proportionalMeasureCtx.measureText(text).width;
  }
  if (!Number.isFinite(width) || width <= 0) {
    for (let i = 0; i < text.length; i++) {
      width += getFallbackProportionalCharWeight(text[i]) * 16;
    }
  }

  if (_proportionalWidthCache.size > 4000) {
    _proportionalWidthCache.clear();
  }
  _proportionalWidthCache.set(text, width);
  return width;
}

interface TableCellCandidate {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  w: number;
  h: number;
  tokensInside: PrintedToken[];
}

const CHECKBOX_GLYPH_RE = /[☐□▢◻⬜]/;
const RADIO_GLYPH_RE = /[○◯⚪]/;
const INLINE_BRACKET_CHECK_RE = /\[\s{0,3}\]/g;
const INLINE_PAREN_RADIO_RE = /\(\s{1,3}\)/g;

const UNIT_WORD_RE =
  /^(?:psi|psid|%|percent|\$|usd|ft|in|mm|cm|lbs?|oz|kg|hrs?|mins?|sec|days?|wks?|mos?|yrs?)(?:\s*\([A-Za-z0-9]+\))?$/i;
const OPTION_ONLY_WORD_RE =
  /^(?:yes|no|y|n|true|false|pass|fail|passed|failed|n\/a|na|ok|agree|disagree)$/i;
const BANNER_EXCLUDE_WORD_RE =
  /^(?:yes|no|n\/a|na|pass|fail|ok|psi|psid|date|name|size|type|make|model|serial|phone|email|notes|total|none)$/i;

const RADIO_PAIR_SETS: Array<[RegExp, RegExp]> = [
  [/^yes$/i, /^no$/i],
  [/^true$/i, /^false$/i],
  [/^male$/i, /^female$/i],
  [/^m$/i, /^f$/i],
  [/^agree$/i, /^disagree$/i],
  [/^approve(?:d)?$/i, /^deny|denied|reject(?:ed)?$/i],
  [/^pass$/i, /^fail$/i],
];

function applyMatrix(m: number[], x: number, y: number): { x: number; y: number } {
  return {
    x: m[0] * x + m[2] * y + m[4],
    y: m[1] * x + m[3] * y + m[5],
  };
}

function rectArea(r: RectPt): number {
  return Math.max(0, r.x2 - r.x1) * Math.max(0, r.y2 - r.y1);
}

function rectIntersectionArea(a: RectPt, b: RectPt): number {
  const ix1 = Math.max(a.x1, b.x1);
  const iy1 = Math.max(a.y1, b.y1);
  const ix2 = Math.min(a.x2, b.x2);
  const iy2 = Math.min(a.y2, b.y2);
  if (ix2 <= ix1 || iy2 <= iy1) return 0;
  return (ix2 - ix1) * (iy2 - iy1);
}

function rectsCollide(a: RectPt, b: RectPt, minOverlapRatio = 0.25): boolean {
  const inter = rectIntersectionArea(a, b);
  if (inter <= 0) return false;
  const minArea = Math.min(rectArea(a), rectArea(b));
  if (minArea <= 0) return false;
  if (inter / minArea >= minOverlapRatio) return true;
  const acx = (a.x1 + a.x2) * 0.5;
  const acy = (a.y1 + a.y2) * 0.5;
  const bcx = (b.x1 + b.x2) * 0.5;
  const bcy = (b.y1 + b.y2) * 0.5;
  const aCenterInB = acx >= b.x1 && acx <= b.x2 && acy >= b.y1 && acy <= b.y2;
  const bCenterInA = bcx >= a.x1 && bcx <= a.x2 && bcy >= a.y1 && bcy <= a.y2;
  return aCenterInB || bCenterInA;
}

function cleanLabelToBaseName(raw: string | undefined, maxLen = 42): string {
  if (!raw) return '';
  let s = raw
    .replace(/[☐□▢◻⬜○◯⚪]/g, ' ')
    .replace(/\[\s*\]/g, ' ')
    .replace(/\(\s*\)/g, ' ')
    .replace(/[_•·▪■□●○*]+/g, ' ')
    .replace(/^\s*\d{1,2}[.)]\s*/, '')
    .replace(/[:;,\-–—]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (s.length > maxLen) {
    s = s.slice(0, maxLen).trim();
  }
  return s;
}

function isUnitOnlyLabel(raw: string | undefined): boolean {
  if (!raw) return false;
  const cleaned = cleanLabelToBaseName(raw, 48);
  return cleaned.length > 0 && UNIT_WORD_RE.test(cleaned);
}

function composeFieldLabelParts(parts: Array<string | undefined>): string {
  const accepted: string[] = [];
  const acceptedNorms: string[] = [];

  for (const raw of parts) {
    const cleaned = cleanLabelToBaseName(raw, 42);
    if (!cleaned) continue;
    const norm = cleaned.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (!norm) continue;

    // Skip if already represented in an earlier segment
    const duplicate = acceptedNorms.some(
      (prev) => prev === norm || prev.includes(norm) || (norm.length >= 6 && norm.includes(prev))
    );
    if (duplicate) {
      // If the newer segment is a richer superset of the previous segment (e.g. "Check Valve 1" vs "Valve"), replace
      const subIdx = acceptedNorms.findIndex((prev) => norm.length > prev.length && norm.includes(prev));
      if (subIdx !== -1 && !acceptedNorms.some((prev, idx) => idx !== subIdx && prev.includes(norm))) {
        accepted[subIdx] = cleaned;
        acceptedNorms[subIdx] = norm;
      }
      continue;
    }

    accepted.push(cleaned);
    acceptedNorms.push(norm);
  }

  return accepted.join(' ').trim();
}

function toFriendlyFieldName(
  rawLabel: string | undefined,
  fallback: string,
  maxLen = 64
): string {
  const cleaned = cleanLabelToBaseName(rawLabel, maxLen);
  if (!cleaned) return fallback;
  const compact = cleaned
    .replace(/[^A-Za-z0-9\s_-]/g, '')
    .trim()
    .replace(/\s+/g, '_');
  return compact || fallback;
}

const GENERIC_CONTACT_BASE_RE =
  /^(?:address|street|city|state|zip(?:_?code)?|postal(?:_?code)?|phone(?:_?number)?|telephone|fax|email|e_?mail|contact|website)$/i;

const ENTITY_ANCHOR_PATTERNS: Array<{ re: RegExp; prefix: string }> = [
  { re: /\btesting\s+company\b/i, prefix: 'Testing_Company' },
  { re: /\bbusiness\b/i, prefix: 'Business' },
  { re: /\bcompany\b/i, prefix: 'Company' },
  { re: /\bcustomer\b/i, prefix: 'Customer' },
  { re: /\bclient\b/i, prefix: 'Client' },
  { re: /\bowner\b/i, prefix: 'Owner' },
  { re: /\bpremises\b/i, prefix: 'Premises' },
  { re: /\bservice\b/i, prefix: 'Service' },
  { re: /\bcontractor\b/i, prefix: 'Contractor' },
  { re: /\bapplicant\b/i, prefix: 'Applicant' },
  { re: /\bemployer\b/i, prefix: 'Employer' },
  { re: /\bbilling\b/i, prefix: 'Billing' },
  { re: /\bshipping\b/i, prefix: 'Shipping' },
  { re: /\btester\b/i, prefix: 'Tester' },
  { re: /\binspector\b/i, prefix: 'Inspector' },
];

const SIGNATURE_LABEL_RE = /\b(?:signature|signed)\b/i;
const SIGNATURE_FIELD_EXCLUDE_RE =
  /\b(?:signature\s+date|date\s+signed|date\s+of\s+signature|sign\s+date|signed\s+date|print(?:ed)?\s+name|name\s+printed)\b/i;
const SIGNATURE_FIELD_SIGNED_BY_DATE_RE = /\bsigned\s+by\b.*\bdate\b/i;

function isTrueSignatureFieldLabel(rawLabel: string): boolean {
  const norm = rawLabel
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_\-/\\]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!norm) return false;
  if (SIGNATURE_FIELD_EXCLUDE_RE.test(norm) || SIGNATURE_FIELD_SIGNED_BY_DATE_RE.test(norm)) {
    return false;
  }
  return SIGNATURE_LABEL_RE.test(norm);
}

const ATTESTATION_PROSE_RE = /\b(?:certify|undersigned|declare|warrant|perjury|acknowledge)\b/i;
const DOC_TITLE_WORD_RE = /\b(?:report|form|sheet|certificate|application|record)\b/i;

function isSectionBannerLabel(
  lbl: PrintedLabel,
  medianFontPt: number,
  pageH: number
): string | null {
  if (lbl.text.trim().endsWith(':')) return null;
  const cleaned = cleanLabelToBaseName(lbl.text, 52);
  if (cleaned.length < 4 || cleaned.length > 48) return null;

  let letterCount = 0;
  let upperCount = 0;
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (ch >= 'A' && ch <= 'Z') {
      letterCount++;
      upperCount++;
    } else if (ch >= 'a' && ch <= 'z') {
      letterCount++;
    }
  }
  if (letterCount < 4) return null;
  if (upperCount / letterCount < 0.8) return null;

  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length === 1) {
    if (BANNER_EXCLUDE_WORD_RE.test(cleaned)) return null;
    if (cleaned.length < 6 && lbl.fontSize < medianFontPt * 1.1) return null;
  }

  // Exclude page-top document titles (e.g. "BACKFLOW TEST REPORT") from acting as local section banners
  if (pageH > 0 && lbl.yMin < pageH * 0.08 && DOC_TITLE_WORD_RE.test(cleaned)) {
    return null;
  }

  return cleaned;
}

function hasSectionBannerBetween(
  topY: number,
  bottomY: number,
  labels: PrintedLabel[],
  medianFontPt: number,
  pageH: number
): boolean {
  for (const lbl of labels) {
    if (lbl.yMin < topY - 1 || lbl.yMax > bottomY + 1) continue;
    if (isSectionBannerLabel(lbl, medianFontPt, pageH)) return true;
  }
  return false;
}

function findNearestSectionBannerAbove(
  fieldX: number,
  fieldY: number,
  labels: PrintedLabel[],
  enclosedRects: RectPt[],
  structuralHLines: VectorLineSnapTarget[],
  pageW: number,
  medianFontPt = 10,
  pageH = 0
): string | null {
  // Meaningful table/container rects (exclude tiny checkboxes and giant full-page outer frames)
  const containerRects = enclosedRects.filter((r) => {
    const w = r.x2 - r.x1;
    const h = r.y2 - r.y1;
    if (w < 22 || h < 8.5) return false;
    if (pageW > 0 && pageH > 0 && w > pageW * 0.92 && h > pageH * 0.5) return false;
    return true;
  });

  /**
   * Expand downward from a starting table/container rect through contiguously stacked
   * table rows sharing a horizontal edge and overlapping horizontally in the same column stack.
   */
  const computeContiguousTableBounds = (seed: RectPt): RectPt => {
    let x1 = seed.x1;
    let y1 = seed.y1;
    let x2 = seed.x2;
    let y2 = seed.y2;
    const used = new Set<RectPt>([seed]);
    let grew = true;
    while (grew) {
      grew = false;
      const curW = x2 - x1;
      for (const r of containerRects) {
        if (used.has(r)) continue;
        // Must start at or right below the current bottom border (touching row)
        if (r.y1 < y1 - 2 || r.y1 > y2 + 4 || r.y2 <= y2 + 1) continue;
        const rW = r.x2 - r.x1;
        const ovX = Math.min(x2, r.x2) - Math.max(x1, r.x1);
        if (ovX < Math.min(curW, rW) * 0.25) continue;
        used.add(r);
        if (r.y2 > y2) y2 = r.y2;
        grew = true;
      }
    }
    return { x1, y1, x2, y2 };
  };

  interface BannerCandidate {
    lbl: PrintedLabel;
    text: string;
    dist: number;
    spanX1: number;
    spanX2: number;
    tableBounds: RectPt | null;
  }

  const validCandidates: BannerCandidate[] = [];

  for (const lbl of labels) {
    const dist = fieldY - lbl.yMax;
    if (dist < -2) continue;

    const cleaned = isSectionBannerLabel(lbl, medianFontPt, pageH);
    if (!cleaned) continue;

    const bannerCx = (lbl.xMin + lbl.xMax) * 0.5;
    const bannerCy = (lbl.yMin + lbl.yMax) * 0.5;

    // Find enclosed table/container box containing this banner OR starting right below it
    let associatedTable: RectPt | null = null;
    for (const r of containerRects) {
      const containsBanner =
        bannerCx >= r.x1 - 2 &&
        bannerCx <= r.x2 + 2 &&
        bannerCy >= r.y1 - 2 &&
        bannerCy <= r.y2 + 2;
      const startsRightBelow =
        r.y1 - lbl.yMax >= -2 &&
        r.y1 - lbl.yMax <= 22 &&
        Math.min(r.x2, lbl.xMax) - Math.max(r.x1, lbl.xMin) >=
          Math.min(r.x2 - r.x1, lbl.xMax - lbl.xMin) * 0.35;

      if (!containsBanner && !startsRightBelow) continue;

      const stackBounds = computeContiguousTableBounds(r);
      if (
        !associatedTable ||
        stackBounds.y2 - stackBounds.y1 > associatedTable.y2 - associatedTable.y1
      ) {
        associatedTable = stackBounds;
      }
    }

    // Rule 1c: If the banner belongs to an enclosed table/container box that ends above fieldY, reject
    if (associatedTable && fieldY > associatedTable.y2 + 6) {
      continue;
    }

    // Check if both banner and field belong to the same contiguous table/column stack
    const inSameTableStack = Boolean(
      associatedTable &&
        fieldY <= associatedTable.y2 + 6 &&
        fieldX >= associatedTable.x1 - 6 &&
        fieldX <= associatedTable.x2 + 6
    );

    // If the banner is inside a narrow side-by-side table stack that excludes fieldX horizontally, reject
    if (
      associatedTable &&
      associatedTable.x2 - associatedTable.x1 < pageW * 0.65 &&
      (fieldX < associatedTable.x1 - 16 || fieldX > associatedTable.x2 + 16)
    ) {
      continue;
    }

    // Rule 2: Vertical reach cap of 200 pt unless both belong to the same contiguous table/column stack
    if (dist > 200 && !inSameTableStack) {
      continue;
    }

    // Rule 1a: Reject if a multi-word prose paragraph (>= 8 words or >= 45 chars, not ending in ':')
    // sits vertically between banner.yMax and fieldY
    let blockedByProse = false;
    for (const other of labels) {
      if (other === lbl) continue;
      const otherMidY = (other.yMin + other.yMax) * 0.5;
      if (otherMidY <= lbl.yMax + 1 || otherMidY >= fieldY - 1) continue;
      const trimmed = other.text.trim();
      if (!trimmed || trimmed.endsWith(':')) continue;
      const wordCount = trimmed.split(/\s+/).filter(Boolean).length;
      if (wordCount < 8 && trimmed.length < 45) continue;
      if (isSectionBannerLabel(other, medianFontPt, pageH)) continue;

      const proseW = other.xMax - other.xMin;
      const overlapsFieldBand =
        proseW >= pageW * 0.35 ||
        (other.xMax >= Math.min(fieldX, lbl.xMin) - 20 &&
          other.xMin <= Math.max(fieldX, lbl.xMax) + 40);
      if (overlapsFieldBand) {
        blockedByProse = true;
        break;
      }
    }
    if (blockedByProse) continue;

    // Rule 1b: Reject if a thick horizontal divider bar (thicknessPt >= 1.5 and width >= pageW * 0.45)
    // sits vertically between banner.yMax and fieldY
    let blockedByDivider = false;
    for (const h of structuralHLines) {
      if (h.posPt <= lbl.yMax + 1 || h.posPt >= fieldY - 1) continue;
      const len = h.endPt - h.startPt;
      if ((h.thicknessPt ?? 0) < 1.5 || len < pageW * 0.45) continue;
      if (
        h.startPt <= Math.max(fieldX, lbl.xMax) + 20 &&
        h.endPt >= Math.min(fieldX, lbl.xMin) - 20
      ) {
        blockedByDivider = true;
        break;
      }
    }
    if (blockedByDivider) continue;

    const spanX1 = associatedTable ? Math.min(lbl.xMin, associatedTable.x1) : lbl.xMin;
    const spanX2 = associatedTable ? Math.max(lbl.xMax, associatedTable.x2) : lbl.xMax;
    validCandidates.push({
      lbl,
      text: cleaned,
      dist,
      spanX1,
      spanX2,
      tableBounds: associatedTable,
    });
  }

  if (validCandidates.length === 0) return null;

  // Rule 3: Horizontal / side-by-side tie-breaking
  // Sort by vertical proximity first, then group candidates sitting on the same row (within 14 pt)
  validCandidates.sort((a, b) => a.dist - b.dist);

  const horizDistToSpan = (c: BannerCandidate): number => {
    if (fieldX < c.spanX1) return c.spanX1 - fieldX;
    if (fieldX > c.spanX2) return fieldX - c.spanX2;
    return 0;
  };
  const coversFieldX = (c: BannerCandidate): boolean =>
    fieldX >= c.spanX1 - 16 && fieldX <= c.spanX2 + 16;

  // Group into vertical rows (banners whose yMax is within 14 pt of each other)
  const rows: BannerCandidate[][] = [];
  for (const cand of validCandidates) {
    const existingRow = rows.find((row) => Math.abs(row[0].lbl.yMax - cand.lbl.yMax) <= 14);
    if (existingRow) {
      existingRow.push(cand);
    } else {
      rows.push([cand]);
    }
  }

  // Pick the best banner on the closest row; if a row has multiple side-by-side banners,
  // prefer the one whose horizontal span covers fieldX (or closest xMin), rejecting a banner
  // whose xMax is far to the left when another banner sits above fieldX.
  for (const row of rows) {
    if (row.length === 1) {
      return row[0].text;
    }

    const covering = row.filter(coversFieldX);
    if (covering.length > 0) {
      covering.sort((a, b) => {
        const aSpanW = a.spanX2 - a.spanX1;
        const bSpanW = b.spanX2 - b.spanX1;
        if (Math.abs(aSpanW - bSpanW) > 12) return aSpanW - bSpanW;
        return Math.abs(a.lbl.xMin - fieldX) - Math.abs(b.lbl.xMin - fieldX);
      });
      return covering[0].text;
    }

    // Neither strictly covers fieldX: prefer smallest horizontal distance to span, then closest xMin
    const ranked = row.slice().sort((a, b) => {
      const hd = horizDistToSpan(a) - horizDistToSpan(b);
      if (Math.abs(hd) > 8) return hd;
      return Math.abs(a.lbl.xMin - fieldX) - Math.abs(b.lbl.xMin - fieldX);
    });
    return ranked[0].text;
  }

  return validCandidates[0].text;
}

/**
 * Walk upward in the same left-aligned column (within 80 pt, stopping at horizontal borders/dividers
 * or prose paragraphs) to find an entity-anchor prefix (e.g. Testing_Company, Business, Owner)
 * for generic contact/detail fields like Address, Phone, City, State, Zip, Email.
 */
function findVerticalEntityAnchor(
  baseName: string,
  fieldRect: RectPt,
  labels: PrintedLabel[],
  structuralHLines: VectorLineSnapTarget[],
  enclosedRects: RectPt[],
  fieldLabelXMin?: number
): string | null {
  const normBase = baseName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  if (!normBase || !GENERIC_CONTACT_BASE_RE.test(normBase)) return null;

  const fieldCx = (fieldRect.x1 + fieldRect.x2) * 0.5;
  const fieldCy = (fieldRect.y1 + fieldRect.y2) * 0.5;
  const anchorColX = fieldLabelXMin !== undefined ? fieldLabelXMin : fieldRect.x1;

  // Enclosing box (if any) containing this field — don't cross out of a closed container box
  const fieldBoxes = enclosedRects.filter(
    (r) =>
      r.x2 - r.x1 >= 22 &&
      r.y2 - r.y1 >= 8.5 &&
      fieldCx >= r.x1 + 1 &&
      fieldCx <= r.x2 - 1 &&
      fieldCy >= r.y1 + 1 &&
      fieldCy <= r.y2 - 1
  );

  // Gather candidate labels in the same left-aligned column within 80 pt above, closest first
  const candidates = labels
    .filter((lbl) => {
      const dist = fieldRect.y1 - lbl.yMax;
      if (dist < -2 || dist > 80) return false;
      const sameLabelCol =
        fieldLabelXMin !== undefined && Math.abs(lbl.xMin - fieldLabelXMin) <= 18;
      const nearFieldLeft =
        Math.abs(lbl.xMin - fieldRect.x1) <= 130 && lbl.xMin <= fieldRect.x1 + 24;
      return sameLabelCol || nearFieldLeft;
    })
    .sort((a, b) => b.yMax - a.yMax);

  const hasHorizontalDividerBetween = (lblYMax: number, lblXMin: number): boolean => {
    const colLeft = Math.min(anchorColX, lblXMin);
    for (const h of structuralHLines) {
      if (h.posPt <= lblYMax + 2 || h.posPt >= fieldRect.y1 - 1) continue;
      const len = h.endPt - h.startPt;
      if (len < 24) continue;
      // Only stop on borders/dividers that cross the label column (not writing lines to the right of a label)
      const crossesLabelCol = h.startPt <= colLeft + 12 && h.endPt >= colLeft + 24;
      const wideDivider =
        len >= 160 && h.startPt <= colLeft + 24 && h.endPt >= Math.min(fieldRect.x2, colLeft + 120);
      if (crossesLabelCol || wideDivider) return true;
    }
    return false;
  };

  for (const lbl of candidates) {
    // Stop if we crossed a horizontal border/divider between this label and the field
    if (hasHorizontalDividerBetween(lbl.yMax, lbl.xMin)) {
      break;
    }

    // Stop if this label sits outside a closed box that strictly encloses the field (or inside a separate box)
    const lblCx = (lbl.xMin + lbl.xMax) * 0.5;
    const lblCy = (lbl.yMin + lbl.yMax) * 0.5;
    const crossedBoxBoundary = fieldBoxes.some(
      (b) => !(lblCx >= b.x1 - 1 && lblCx <= b.x2 + 1 && lblCy >= b.y1 - 1 && lblCy <= b.y2 + 1)
    );
    if (crossedBoxBoundary) break;

    const inDifferentBox = enclosedRects.some(
      (r) =>
        r.x2 - r.x1 >= 22 &&
        r.y2 - r.y1 >= 8.5 &&
        lblCx >= r.x1 + 1 &&
        lblCx <= r.x2 - 1 &&
        lblCy >= r.y1 + 1 &&
        lblCy <= r.y2 - 1 &&
        !(fieldCx >= r.x1 - 1 && fieldCx <= r.x2 + 1 && fieldCy >= r.y1 - 1 && fieldCy <= r.y2 + 1)
    );
    if (inDifferentBox) break;

    const trimmed = lbl.text.trim();
    // Stop at prose paragraphs (long multi-word sentences without a trailing colon)
    const wordCount = trimmed.split(/\s+/).filter(Boolean).length;
    if ((trimmed.length >= 75 || wordCount >= 12) && !trimmed.endsWith(':')) {
      break;
    }

    for (const pattern of ENTITY_ANCHOR_PATTERNS) {
      if (pattern.re.test(trimmed)) {
        return pattern.prefix;
      }
    }
  }

  return null;
}

interface SignatureZoneRoleResult {
  roleName: string;
  isSameRowSignatureDate: boolean;
}

/**
 * Detect whether a field sits in a Signature / Certification zone (same-row Signature/Signed,
 * Signature/Signed within 90 pt above, or attestation prose within 140 pt above with no
 * intervening section banner) and map bare Date / Name / Title / Address / Phone accordingly.
 */
function inferSignatureZoneRole(
  baseName: string,
  fieldRect: RectPt,
  labels: PrintedLabel[],
  createdFields: Array<{ rawBaseName: string; rect: RectPt }>,
  medianFontPt: number,
  pageH: number,
  hasEntityAnchor: boolean
): SignatureZoneRoleResult | null {
  const normBase = baseName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  let mappedRole: string | null = null;
  if (normBase === 'date') {
    mappedRole = 'Signature_Date';
  } else if (normBase === 'name' || normBase === 'print_name' || normBase === 'printed_name') {
    mappedRole = 'Signer_Name';
  } else if (normBase === 'title') {
    mappedRole = 'Signer_Title';
  } else if (normBase === 'address' && !hasEntityAnchor) {
    mappedRole = 'Signer_Address';
  } else if (
    (normBase === 'phone' || normBase === 'telephone' || normBase === 'phone_number') &&
    !hasEntityAnchor
  ) {
    mappedRole = 'Signer_Phone';
  }
  if (!mappedRole) return null;

  const fieldMidY = (fieldRect.y1 + fieldRect.y2) * 0.5;
  let hasSameRowSignature = false;
  let inSignatureZone = false;

  // 1. Check same-row or within 90 pt above for Signature / Signed labels
  for (const lbl of labels) {
    if (!SIGNATURE_LABEL_RE.test(lbl.text)) continue;
    const lblMidY = (lbl.yMin + lbl.yMax) * 0.5;
    const sameRowCenter = Math.abs(lblMidY - fieldMidY) <= 16;
    const captionUnderSameRowLine =
      lbl.yMin >= fieldRect.y1 - 8 && lbl.yMin <= fieldRect.y2 + 18 && lbl.xMax <= fieldRect.x1 + 12;
    if (sameRowCenter || captionUnderSameRowLine) {
      hasSameRowSignature = true;
      inSignatureZone = true;
      break;
    }
    const distAbove = fieldRect.y1 - lbl.yMax;
    if (
      distAbove >= -4 &&
      distAbove <= 90 &&
      !hasSectionBannerBetween(lbl.yMax, fieldRect.y1, labels, medianFontPt, pageH)
    ) {
      inSignatureZone = true;
    }
  }

  // 2. Check same-row or within 90 pt above for created Signature / Signed fields
  if (!hasSameRowSignature) {
    for (const f of createdFields) {
      if (f.rect === fieldRect) continue;
      if (!SIGNATURE_LABEL_RE.test(f.rawBaseName)) continue;
      const fMidY = (f.rect.y1 + f.rect.y2) * 0.5;
      if (Math.abs(fMidY - fieldMidY) <= 16) {
        hasSameRowSignature = true;
        inSignatureZone = true;
        break;
      }
      const distAbove = fieldRect.y1 - f.rect.y2;
      if (
        distAbove >= -4 &&
        distAbove <= 90 &&
        !hasSectionBannerBetween(f.rect.y2, fieldRect.y1, labels, medianFontPt, pageH)
      ) {
        inSignatureZone = true;
      }
    }
  }

  // 3. Check attestation prose within 140 pt above with no intervening section banner
  if (!inSignatureZone) {
    for (const lbl of labels) {
      if (!ATTESTATION_PROSE_RE.test(lbl.text)) continue;
      const distAbove = fieldRect.y1 - lbl.yMax;
      if (
        distAbove >= -2 &&
        distAbove <= 140 &&
        !hasSectionBannerBetween(lbl.yMax, fieldRect.y1, labels, medianFontPt, pageH)
      ) {
        inSignatureZone = true;
        break;
      }
    }
  }

  if (!inSignatureZone) return null;
  return {
    roleName: mappedRole,
    isSameRowSignatureDate: normBase === 'date' && hasSameRowSignature,
  };
}

function allocateUniqueName(
  rawLabel: string | undefined,
  fallbackPrefix: string,
  usedFieldNames: Set<string>,
  usedMappingNames: Set<string>,
  sectionBanner?: string | null
): { fieldName: string; mappingName: string } {
  const base = toFriendlyFieldName(rawLabel, fallbackPrefix, 64);
  let candidate = base;

  if (usedFieldNames.has(candidate.toLowerCase()) && sectionBanner) {
    const compactBanner = toFriendlyFieldName(sectionBanner, '', 28).replace(/_+$/, '');
    if (compactBanner && !base.toLowerCase().startsWith(compactBanner.toLowerCase())) {
      const bannerCandidate = `${compactBanner}_${base}`;
      if (!usedFieldNames.has(bannerCandidate.toLowerCase())) {
        candidate = bannerCandidate;
      }
    }
  }

  let suffix = 2;
  while (usedFieldNames.has(candidate.toLowerCase())) {
    candidate = `${base}_${suffix}`;
    suffix += 1;
  }
  usedFieldNames.add(candidate.toLowerCase());

  const baseMapping = toExcelSafeMappingName(candidate) || toExcelSafeMappingName(fallbackPrefix) || 'Field';
  let mappingCandidate = baseMapping;
  let mapSuffix = 2;
  while (usedMappingNames.has(mappingCandidate.toLowerCase())) {
    mappingCandidate = `${baseMapping}_${mapSuffix}`;
    mapSuffix += 1;
  }
  usedMappingNames.add(mappingCandidate.toLowerCase());

  return { fieldName: candidate, mappingName: mappingCandidate };
}

/**
 * Extract small closed Bezier-curve circles (7–24 pt) from a PDF page's operator list
 * for vector radio button detection.
 */
async function extractSmallVectorCircles(
  page: PDFPageProxy,
  vpTransform: number[],
  pageW: number,
  pageH: number
): Promise<RectPt[]> {
  const circles: RectPt[] = [];
  try {
    const opList = await page.getOperatorList();
    const { OPS } = pdfjsLib;
    const ctmStack: number[][] = [];
    let ctm: number[] = [1, 0, 0, 1, 0, 0];

    interface PendingCurveLoop {
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
      curveCount: number;
      lineCount: number;
      startX: number;
      startY: number;
      endX: number;
      endY: number;
      closed: boolean;
    }

    const maybeRecordLoop = (loop: PendingCurveLoop | null) => {
      if (!loop) return;
      if (loop.curveCount < 2 || loop.curveCount > 12) return;
      if (loop.lineCount > 2) return;
      const distClose = Math.hypot(loop.endX - loop.startX, loop.endY - loop.startY);
      if (!loop.closed && distClose > 2.5) return;
      const w = loop.maxX - loop.minX;
      const h = loop.maxY - loop.minY;
      if (w < 6.5 || w > 24.5 || h < 6.5 || h > 24.5) return;
      const ratio = w / h;
      if (ratio < 0.72 || ratio > 1.38) return;
      if (loop.minX < 1 || loop.maxX > pageW - 1 || loop.minY < 1 || loop.maxY > pageH - 1) return;
      circles.push({ x1: loop.minX, y1: loop.minY, x2: loop.maxX, y2: loop.maxY });
    };

    const addPt = (loop: PendingCurveLoop, p: { x: number; y: number }) => {
      if (p.x < loop.minX) loop.minX = p.x;
      if (p.x > loop.maxX) loop.maxX = p.x;
      if (p.y < loop.minY) loop.minY = p.y;
      if (p.y > loop.maxY) loop.maxY = p.y;
    };

    let activeLoop: PendingCurveLoop | null = null;
    let pendingLoops: PendingCurveLoop[] = [];
    let curX = 0;
    let curY = 0;

    for (let i = 0; i < opList.fnArray.length; i++) {
      const fn = opList.fnArray[i];
      const args = opList.argsArray[i];

      if (fn === OPS.save) {
        ctmStack.push([...ctm]);
      } else if (fn === OPS.restore) {
        ctm = ctmStack.pop() || [1, 0, 0, 1, 0, 0];
      } else if (fn === OPS.paintFormXObjectBegin) {
        ctmStack.push([...ctm]);
        if (Array.isArray(args) && Array.isArray(args[0]) && args[0].length >= 6) {
          ctm = pdfjsLib.Util.transform(ctm, args[0] as number[]);
        }
      } else if (fn === OPS.paintFormXObjectEnd) {
        ctm = ctmStack.pop() || [1, 0, 0, 1, 0, 0];
      } else if (fn === OPS.transform && Array.isArray(args) && args.length >= 6) {
        ctm = pdfjsLib.Util.transform(ctm, args as number[]);
      } else if (fn === OPS.constructPath && Array.isArray(args) && args.length >= 2) {
        const paintOp = Number(args[0]);
        const isPainted =
          paintOp === OPS.stroke ||
          paintOp === OPS.closeStroke ||
          paintOp === OPS.fill ||
          paintOp === OPS.eoFill ||
          paintOp === OPS.fillStroke ||
          paintOp === OPS.eoFillStroke ||
          paintOp === OPS.closeFillStroke ||
          paintOp === OPS.closeEOFillStroke;
        if (!isPainted) continue;

        const rawData = Array.isArray(args[1]) ? args[1][0] : args[1];
        if (!rawData || typeof rawData.length !== 'number') continue;

        const combined = pdfjsLib.Util.transform(vpTransform, ctm);
        let loop: PendingCurveLoop | null = null;
        let idx = 0;
        while (idx < rawData.length) {
          const subOp = rawData[idx++];
          if (subOp === 0) {
            if (loop) maybeRecordLoop(loop);
            const p = applyMatrix(combined, rawData[idx++], rawData[idx++]);
            loop = {
              minX: p.x,
              minY: p.y,
              maxX: p.x,
              maxY: p.y,
              curveCount: 0,
              lineCount: 0,
              startX: p.x,
              startY: p.y,
              endX: p.x,
              endY: p.y,
              closed: false,
            };
          } else if (subOp === 1) {
            const p = applyMatrix(combined, rawData[idx++], rawData[idx++]);
            if (loop) {
              addPt(loop, p);
              loop.endX = p.x;
              loop.endY = p.y;
              loop.lineCount += 1;
            }
          } else if (subOp === 2) {
            const c1 = applyMatrix(combined, rawData[idx++], rawData[idx++]);
            const c2 = applyMatrix(combined, rawData[idx++], rawData[idx++]);
            const p = applyMatrix(combined, rawData[idx++], rawData[idx++]);
            if (loop) {
              // Bezier hull bounds (weighted toward endpoints for circle tightness)
              addPt(loop, p);
              addPt(loop, { x: (loop.endX + c1.x + c2.x + p.x) * 0.25, y: (loop.endY + c1.y + c2.y + p.y) * 0.25 });
              loop.endX = p.x;
              loop.endY = p.y;
              loop.curveCount += 1;
            }
          } else if (subOp === 3) {
            const c1 = applyMatrix(combined, rawData[idx++], rawData[idx++]);
            const p = applyMatrix(combined, rawData[idx++], rawData[idx++]);
            if (loop) {
              addPt(loop, p);
              addPt(loop, { x: (loop.endX + 2 * c1.x + p.x) * 0.25, y: (loop.endY + 2 * c1.y + p.y) * 0.25 });
              loop.endX = p.x;
              loop.endY = p.y;
              loop.curveCount += 1;
            }
          } else if (subOp === 4) {
            if (loop) {
              loop.closed = true;
              loop.endX = loop.startX;
              loop.endY = loop.startY;
            }
          } else {
            break;
          }
        }
        if (loop) maybeRecordLoop(loop);
      } else if (fn === OPS.moveTo && Array.isArray(args) && args.length >= 2) {
        const combined = pdfjsLib.Util.transform(vpTransform, ctm);
        const p = applyMatrix(combined, args[0], args[1]);
        curX = p.x;
        curY = p.y;
        activeLoop = {
          minX: p.x,
          minY: p.y,
          maxX: p.x,
          maxY: p.y,
          curveCount: 0,
          lineCount: 0,
          startX: p.x,
          startY: p.y,
          endX: p.x,
          endY: p.y,
          closed: false,
        };
        pendingLoops.push(activeLoop);
      } else if (fn === OPS.lineTo && Array.isArray(args) && args.length >= 2) {
        const combined = pdfjsLib.Util.transform(vpTransform, ctm);
        const p = applyMatrix(combined, args[0], args[1]);
        if (activeLoop) {
          addPt(activeLoop, p);
          activeLoop.endX = p.x;
          activeLoop.endY = p.y;
          activeLoop.lineCount += 1;
        }
        curX = p.x;
        curY = p.y;
      } else if (fn === OPS.curveTo && Array.isArray(args) && args.length >= 6) {
        const combined = pdfjsLib.Util.transform(vpTransform, ctm);
        const c1 = applyMatrix(combined, args[0], args[1]);
        const c2 = applyMatrix(combined, args[2], args[3]);
        const p = applyMatrix(combined, args[4], args[5]);
        if (activeLoop) {
          addPt(activeLoop, p);
          addPt(activeLoop, { x: (curX + c1.x + c2.x + p.x) * 0.25, y: (curY + c1.y + c2.y + p.y) * 0.25 });
          activeLoop.endX = p.x;
          activeLoop.endY = p.y;
          activeLoop.curveCount += 1;
        }
        curX = p.x;
        curY = p.y;
      } else if (
        (fn === OPS.curveTo2 || fn === OPS.curveTo3) &&
        Array.isArray(args) &&
        args.length >= 4
      ) {
        const combined = pdfjsLib.Util.transform(vpTransform, ctm);
        const c = applyMatrix(combined, args[0], args[1]);
        const p = applyMatrix(combined, args[2], args[3]);
        if (activeLoop) {
          addPt(activeLoop, p);
          addPt(activeLoop, { x: (curX + 2 * c.x + p.x) * 0.25, y: (curY + 2 * c.y + p.y) * 0.25 });
          activeLoop.endX = p.x;
          activeLoop.endY = p.y;
          activeLoop.curveCount += 1;
        }
        curX = p.x;
        curY = p.y;
      } else if (fn === OPS.closePath) {
        if (activeLoop) {
          activeLoop.closed = true;
          activeLoop.endX = activeLoop.startX;
          activeLoop.endY = activeLoop.startY;
        }
      } else if (fn === OPS.endPath) {
        pendingLoops = [];
        activeLoop = null;
      } else if (
        fn === OPS.stroke ||
        fn === OPS.closeStroke ||
        fn === OPS.fill ||
        fn === OPS.eoFill ||
        fn === OPS.fillStroke ||
        fn === OPS.eoFillStroke ||
        fn === OPS.closeFillStroke ||
        fn === OPS.closeEOFillStroke
      ) {
        for (const l of pendingLoops) maybeRecordLoop(l);
        pendingLoops = [];
        activeLoop = null;
      }
    }
  } catch {
    // Graceful fallback if operator stream cannot be inspected
  }

  // Deduplicate concentric or double-stroked circles (e.g. outer ring + inner ring)
  const deduped: RectPt[] = [];
  for (const c of circles) {
    const cx = (c.x1 + c.x2) * 0.5;
    const cy = (c.y1 + c.y2) * 0.5;
    const existingIdx = deduped.findIndex((d) => {
      const dcx = (d.x1 + d.x2) * 0.5;
      const dcy = (d.y1 + d.y2) * 0.5;
      return Math.hypot(cx - dcx, cy - dcy) <= 4;
    });
    if (existingIdx === -1) {
      deduped.push(c);
    } else {
      // Keep the outer (larger) circle bounds
      const prev = deduped[existingIdx];
      if (rectArea(c) > rectArea(prev)) {
        deduped[existingIdx] = c;
      }
    }
  }
  return deduped;
}

/**
 * Extract small checkbox-sized raster/inline image widgets (e.g. Excel form-control checkboxes
 * exported as ~26x17 pt images with side padding) by walking the page operator list with CTM tracking.
 */
async function extractSmallImageMarks(
  page: PDFPageProxy,
  vpTransform: number[],
  pageW: number,
  pageH: number
): Promise<RectPt[]> {
  const rawImages: RectPt[] = [];
  try {
    const opList = await page.getOperatorList();
    const { OPS } = pdfjsLib;
    const ctmStack: number[][] = [];
    let ctm: number[] = [1, 0, 0, 1, 0, 0];

    for (let i = 0; i < opList.fnArray.length; i++) {
      const fn = opList.fnArray[i];
      const args = opList.argsArray[i];

      if (fn === OPS.save) {
        ctmStack.push([...ctm]);
      } else if (fn === OPS.restore) {
        ctm = ctmStack.pop() || [1, 0, 0, 1, 0, 0];
      } else if (fn === OPS.paintFormXObjectBegin) {
        ctmStack.push([...ctm]);
        if (Array.isArray(args) && Array.isArray(args[0]) && args[0].length >= 6) {
          ctm = pdfjsLib.Util.transform(ctm, args[0] as number[]);
        }
      } else if (fn === OPS.paintFormXObjectEnd) {
        ctm = ctmStack.pop() || [1, 0, 0, 1, 0, 0];
      } else if (fn === OPS.transform && Array.isArray(args) && args.length >= 6) {
        ctm = pdfjsLib.Util.transform(ctm, args as number[]);
      } else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject) {
        const combined = pdfjsLib.Util.transform(vpTransform, ctm);
        const p0 = applyMatrix(combined, 0, 0);
        const p1 = applyMatrix(combined, 1, 0);
        const p2 = applyMatrix(combined, 1, 1);
        const p3 = applyMatrix(combined, 0, 1);

        const x1 = Math.min(p0.x, p1.x, p2.x, p3.x);
        const y1 = Math.min(p0.y, p1.y, p2.y, p3.y);
        const x2 = Math.max(p0.x, p1.x, p2.x, p3.x);
        const y2 = Math.max(p0.y, p1.y, p2.y, p3.y);
        const w = x2 - x1;
        const h = y2 - y1;

        if (w < 7 || w > 32 || h < 7 || h > 26) continue;
        const ratio = w / h;
        if (ratio < 0.55 || ratio > 1.85) continue;
        if (x1 < 2 || x2 > pageW - 2 || y1 < 2 || y2 > pageH - 2) continue;

        rawImages.push({ x1, y1, x2, y2 });
      }
    }
  } catch {
    // Graceful fallback if operator stream cannot be inspected
  }

  const deduped: RectPt[] = [];
  for (const img of rawImages) {
    const cx = (img.x1 + img.x2) * 0.5;
    const cy = (img.y1 + img.y2) * 0.5;
    const exists = deduped.some((d) => {
      const dcx = (d.x1 + d.x2) * 0.5;
      const dcy = (d.y1 + d.y2) * 0.5;
      return Math.hypot(cx - dcx, cy - dcy) <= 4;
    });
    if (!exists) deduped.push(img);
  }
  return deduped;
}

/**
 * Extract printed tokens (native PDF text segmented via snapEngine.ts + OCR fallback)
 * and inline Unicode / bracket checkbox & radio marks.
 */
async function extractPrintedTokensAndInlineMarks(
  page: PDFPageProxy,
  vpTransform: number[],
  pageW: number,
  pageH: number,
  ocrBlocks?: OcrResultBlock[]
): Promise<{
  tokens: PrintedToken[];
  inlineMarks: MarkCandidate[];
  inlineUnderlineSegments: VectorLineSnapTarget[];
}> {
  const tokens: PrintedToken[] = [];
  const inlineMarks: MarkCandidate[] = [];
  const inlineUnderlineSegments: VectorLineSnapTarget[] = [];
  const singleUnderscoreTokens: PrintedToken[] = [];

  try {
    const textContent = await page.getTextContent();
    for (const item of textContent.items) {
      if (!('str' in item) || !item.str || !item.str.trim()) continue;
      const tx = pdfjsLib.Util.transform(vpTransform, item.transform);
      const fontSize = Math.hypot(tx[2], tx[3]);
      if (!Number.isFinite(fontSize) || fontSize < 3 || fontSize > 160) continue;
      const x = tx[4];
      const baselineY = tx[5];
      if (!Number.isFinite(x) || !Number.isFinite(baselineY)) continue;
      if (x < -10 || x > pageW + 10 || baselineY < -10 || baselineY > pageH + 10) continue;

      const xScale = Math.hypot(item.transform[0], item.transform[1]);
      const ratio = xScale > 0 ? Math.hypot(tx[0], tx[1]) / xScale : 1;
      const rawW =
        typeof item.width === 'number' && Number.isFinite(item.width) && item.width > 0
          ? item.width * (Number.isFinite(ratio) && ratio > 0 ? ratio : 1)
          : Math.max(fontSize * 0.5, item.str.length * fontSize * 0.5);

      const yMin = baselineY - fontSize * 0.85;
      const yMax = baselineY + fontSize * 0.22;

      // Scan for inline Unicode checkbox/radio glyphs or bracket patterns like "[ ]" / "( )"
      const fullStr = item.str;
      let cachedTotalW: number | null = null;
      const measureInlineGlyphSpan = (
        startIdx: number,
        matchStr: string
      ): { mx1: number; actualGlyphW: number } => {
        if (cachedTotalW === null) {
          cachedTotalW = measureProportionalTextWidth(fullStr);
        }
        if (cachedTotalW > 0 && fullStr.length > 0) {
          const prefixW =
            startIdx > 0 ? measureProportionalTextWidth(fullStr.slice(0, startIdx)) : 0;
          const glyphW = measureProportionalTextWidth(matchStr);
          const mx1 = x + (prefixW / cachedTotalW) * rawW;
          const actualGlyphW = Math.max(2, (glyphW / cachedTotalW) * rawW);
          return { mx1, actualGlyphW };
        }
        const fallbackCharW = fullStr.length > 0 ? rawW / fullStr.length : fontSize * 0.55;
        return {
          mx1: x + startIdx * fallbackCharW,
          actualGlyphW: Math.max(2, matchStr.length * fallbackCharW),
        };
      };

      for (let ci = 0; ci < fullStr.length; ci++) {
        const ch = fullStr[ci];
        const isBoxGlyph = CHECKBOX_GLYPH_RE.test(ch);
        const isRadioGlyph = RADIO_GLYPH_RE.test(ch);
        if (isBoxGlyph || isRadioGlyph) {
          const { mx1, actualGlyphW } = measureInlineGlyphSpan(ci, ch);
          const centerX = mx1 + actualGlyphW * 0.5;
          const mw = Math.max(8, Math.min(20, Math.max(actualGlyphW, fontSize * 0.85)));
          const mh = mw;
          const bx1 = centerX - mw * 0.5;
          const my2 = baselineY + fontSize * 0.08;
          const my1 = my2 - mh;
          inlineMarks.push({
            kind: isRadioGlyph ? 'radio' : 'checkbox',
            sourceShape: isRadioGlyph ? 'circle' : 'square',
            sourceOrigin: 'inline',
            x1: bx1,
            y1: my1,
            x2: bx1 + mw,
            y2: my2,
            cx: centerX,
            cy: my1 + mh * 0.5,
            w: mw,
            h: mh,
          });
        }
      }

      const scanInlinePattern = (
        re: RegExp,
        kind: 'checkbox' | 'radio',
        sourceShape: 'square' | 'circle'
      ) => {
        re.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = re.exec(fullStr)) !== null) {
          const { mx1, actualGlyphW } = measureInlineGlyphSpan(m.index, m[0]);
          const centerX = mx1 + actualGlyphW * 0.5;
          const mw = Math.max(8, Math.min(20, actualGlyphW));
          const mh = Math.max(8, Math.min(20, fontSize * 0.92));
          const bx1 = centerX - mw * 0.5;
          const my2 = baselineY + fontSize * 0.1;
          const my1 = my2 - mh;
          inlineMarks.push({
            kind,
            sourceShape,
            sourceOrigin: 'inline',
            x1: bx1,
            y1: my1,
            x2: bx1 + mw,
            y2: my2,
            cx: centerX,
            cy: my1 + mh * 0.5,
            w: mw,
            h: mh,
          });
        }
      };
      scanInlinePattern(INLINE_BRACKET_CHECK_RE, 'checkbox', 'square');
      scanInlinePattern(INLINE_PAREN_RADIO_RE, 'radio', 'circle');

      // Segment mixed runs (e.g. "Date: _________") using snapEngine's segmentPdfTextItem
      const pieces = segmentPdfTextItem(fullStr, x, x + rawW);
      for (const piece of pieces) {
        const trimmed = piece.text.trim();
        if (!trimmed) continue;
        const txMin = Math.min(piece.xMin, piece.xMax);
        const txMax = Math.max(piece.xMin, piece.xMax);
        const isUnderscore =
          piece.classification === 'line-equivalent' || isLineEquivalentTextItem(trimmed);
        if (!isUnderscore && /^[_＿]$/.test(trimmed)) {
          singleUnderscoreTokens.push({
            text: trimmed,
            xMin: txMin,
            xMax: txMax,
            yMin,
            yMax,
            baselineY,
            fontSize,
            isUnderscoreRun: false,
          });
          continue;
        }
        if (isUnderscore && txMax - txMin >= 1) {
          inlineUnderlineSegments.push({
            orientation: 'h',
            posPt: baselineY + fontSize * 0.12,
            startPt: txMin,
            endPt: txMax,
            source: 'text-grid',
            origin: 'line-equiv-text',
            baselineYPt: baselineY,
            fontSizePt: fontSize,
            thicknessPt: 1,
          });
        }
        tokens.push({
          text: trimmed,
          xMin: txMin,
          xMax: txMax,
          yMin,
          yMax,
          baselineY,
          fontSize,
          isUnderscoreRun: isUnderscore,
        });
      }
    }
  } catch {
    // Graceful fallback if getTextContent fails
  }

  // Merge OCR blocks for scanned pages (skip OCR tokens that overlap native text)
  if (ocrBlocks && ocrBlocks.length > 0) {
    for (const blk of ocrBlocks) {
      const trimmed = (blk.text || '').trim();
      if (!trimmed) continue;
      const bx1 = blk.x * pageW;
      const by1 = blk.y * pageH;
      const bx2 = (blk.x + blk.width) * pageW;
      const by2 = (blk.y + blk.height) * pageH;
      const bh = Math.max(6, by2 - by1);
      const rect: RectPt = { x1: bx1, y1: by1, x2: bx2, y2: by2 };

      const overlapsNative = tokens.some((t) =>
        rectsCollide(rect, { x1: t.xMin, y1: t.yMin, x2: t.xMax, y2: t.yMax }, 0.35)
      );
      if (overlapsNative) continue;

      const isUnderscore = isLineEquivalentTextItem(trimmed);
      const baselineY = by2 - bh * 0.16;
      const fontSize = Math.max(7, Math.min(28, bh * 0.88));
      tokens.push({
        text: trimmed,
        xMin: bx1,
        xMax: bx2,
        yMin: by1,
        yMax: by2,
        baselineY,
        fontSize,
        isUnderscoreRun: isUnderscore,
      });

      if (isUnderscore && bx2 - bx1 >= 24) {
        inlineUnderlineSegments.push({
          orientation: 'h',
          posPt: by2,
          startPt: bx1,
          endPt: bx2,
          source: 'text-grid',
          origin: 'line-equiv-text',
          baselineYPt: baselineY,
          fontSizePt: fontSize,
          thicknessPt: 1,
        });
      }
    }
  }

  // Absorb leading/trailing single-underscore ("_") tokens into adjacent inlineUnderlineSegments
  // or promote touching pairs/chains of single underscores on the same baseline into a line-equiv-text segment.
  if (singleUnderscoreTokens.length > 0) {
    const absorbedIndices = new Set<number>();

    // Pass 1: Fixed-point absorb into existing inlineUnderlineSegments
    let absorbedAny = true;
    while (absorbedAny) {
      absorbedAny = false;
      for (let i = 0; i < singleUnderscoreTokens.length; i++) {
        if (absorbedIndices.has(i)) continue;
        const u = singleUnderscoreTokens[i];
        const yTol = Math.max(1.5, u.fontSize * 0.22);
        const xTol = Math.max(2.0, u.fontSize * 0.45);
        let matchedSeg: VectorLineSnapTarget | undefined;
        for (let k = 0; k < inlineUnderlineSegments.length; k++) {
          const seg = inlineUnderlineSegments[k];
          const segRefY = seg.baselineYPt ?? seg.posPt;
          const sameBaseline = Math.abs(u.baselineY - segRefY) <= yTol;
          if (sameBaseline && u.xMin <= seg.endPt + xTol && u.xMax >= seg.startPt - xTol) {
            matchedSeg = seg;
            break;
          }
        }
        if (matchedSeg) {
          matchedSeg.startPt = Math.min(matchedSeg.startPt, u.xMin);
          matchedSeg.endPt = Math.max(matchedSeg.endPt, u.xMax);
          absorbedIndices.add(i);
          absorbedAny = true;
        }
      }
    }

    // Pass 2: Merge touching pairs/chains of remaining single-underscore tokens on the same baseline
    const remainingIndices: number[] = [];
    for (let i = 0; i < singleUnderscoreTokens.length; i++) {
      if (!absorbedIndices.has(i)) remainingIndices.push(i);
    }
    remainingIndices.sort(
      (a, b) =>
        singleUnderscoreTokens[a].baselineY - singleUnderscoreTokens[b].baselineY ||
        singleUnderscoreTokens[a].xMin - singleUnderscoreTokens[b].xMin
    );
    const clusters: number[][] = [];
    for (const idx of remainingIndices) {
      const u = singleUnderscoreTokens[idx];
      let joinedCluster: number[] | undefined;
      for (let c = clusters.length - 1; c >= 0; c--) {
        const cluster = clusters[c];
        const last = singleUnderscoreTokens[cluster[cluster.length - 1]];
        const maxFont = Math.max(u.fontSize, last.fontSize);
        const yTol = Math.max(1.5, maxFont * 0.22);
        const xTol = Math.max(2.0, maxFont * 0.45);
        if (Math.abs(u.baselineY - last.baselineY) > yTol) continue;
        let cMinX = Infinity;
        let cMaxX = -Infinity;
        for (const mIdx of cluster) {
          if (singleUnderscoreTokens[mIdx].xMin < cMinX) cMinX = singleUnderscoreTokens[mIdx].xMin;
          if (singleUnderscoreTokens[mIdx].xMax > cMaxX) cMaxX = singleUnderscoreTokens[mIdx].xMax;
        }
        if (u.xMin <= cMaxX + xTol && u.xMax >= cMinX - xTol) {
          joinedCluster = cluster;
          break;
        }
      }
      if (joinedCluster) {
        joinedCluster.push(idx);
      } else {
        clusters.push([idx]);
      }
    }
    for (const cluster of clusters) {
      if (cluster.length < 2) continue;
      let startPt = Infinity;
      let endPt = -Infinity;
      let maxFont = 0;
      let baselineSum = 0;
      for (const idx of cluster) {
        const u = singleUnderscoreTokens[idx];
        startPt = Math.min(startPt, u.xMin);
        endPt = Math.max(endPt, u.xMax);
        maxFont = Math.max(maxFont, u.fontSize);
        baselineSum += u.baselineY;
        absorbedIndices.add(idx);
      }
      const avgBaselineY = baselineSum / cluster.length;
      inlineUnderlineSegments.push({
        orientation: 'h',
        posPt: avgBaselineY + maxFont * 0.12,
        startPt,
        endPt,
        source: 'text-grid',
        origin: 'line-equiv-text',
        baselineYPt: avgBaselineY,
        fontSizePt: maxFont,
        thicknessPt: 1,
      });
    }

    // Keep only genuinely isolated standalone "_" items that did not attach to any underline
    for (let i = 0; i < singleUnderscoreTokens.length; i++) {
      if (!absorbedIndices.has(i)) {
        tokens.push(singleUnderscoreTokens[i]);
      }
    }
  }

  return { tokens, inlineMarks, inlineUnderlineSegments };
}

/**
 * Group adjacent non-underscore text tokens on the same baseline into clean label phrases.
 */
function buildPrintedLabels(tokens: PrintedToken[]): PrintedLabel[] {
  const usable = tokens
    .filter((t) => !t.isUnderscoreRun && cleanLabelToBaseName(t.text).length > 0)
    .sort((a, b) => a.baselineY - b.baselineY || a.xMin - b.xMin);

  const labels: PrintedLabel[] = [];
  for (const tok of usable) {
    // Strip embedded glyph-only tokens
    const textWithoutMarks = tok.text
      .replace(/[☐□▢◻⬜○◯⚪]/g, ' ')
      .replace(/\[\s*\]/g, ' ')
      .replace(/\(\s*\)/g, ' ')
      .trim();
    if (!textWithoutMarks) continue;

    // Check if we can merge with the last label on the same baseline
    const prev = labels[labels.length - 1];
    if (
      prev &&
      Math.abs(prev.baselineY - tok.baselineY) <= Math.max(3, Math.min(prev.fontSize, tok.fontSize) * 0.45) &&
      tok.xMin >= prev.xMax - 2 &&
      tok.xMin - prev.xMax <= Math.max(8, Math.max(prev.fontSize, tok.fontSize) * 0.95) &&
      !prev.text.endsWith(':') &&
      prev.text.length + textWithoutMarks.length <= 54
    ) {
      prev.text = `${prev.text} ${textWithoutMarks}`.replace(/\s+/g, ' ').trim();
      prev.xMax = Math.max(prev.xMax, tok.xMax);
      prev.yMin = Math.min(prev.yMin, tok.yMin);
      prev.yMax = Math.max(prev.yMax, tok.yMax);
      prev.fontSize = (prev.fontSize + tok.fontSize) * 0.5;
    } else {
      labels.push({
        text: textWithoutMarks,
        xMin: tok.xMin,
        xMax: tok.xMax,
        yMin: tok.yMin,
        yMax: tok.yMax,
        baselineY: tok.baselineY,
        fontSize: tok.fontSize,
      });
    }
  }
  return labels;
}

/**
 * Extract atomic enclosed rectangles formed by axis-aligned horizontal and vertical vector/raster lines.
 * Used both for small vector checkboxes (7–24 pt) and table cells / boxed form regions.
 */
function extractAtomicEnclosedRects(
  hLines: VectorLineSnapTarget[],
  vLines: VectorLineSnapTarget[],
  pageW: number,
  pageH: number
): RectPt[] {
  const endpointTol = 3.2;
  const defaultMatchTol = 2.0;
  // Filter to reasonable line counts (skip extreme CAD hatching if any)
  if (hLines.length < 2 || vLines.length < 2) return [];
  const sortedH = [...hLines].sort((a, b) => a.posPt - b.posPt || a.startPt - b.startPt);
  const sortedV = [...vLines].sort((a, b) => a.posPt - b.posPt || a.startPt - b.startPt);

  // Cluster unique coordinates within eps
  const clusterCoords = (vals: number[], eps: number): number[] => {
    const out: number[] = [];
    for (const v of vals) {
      if (out.length === 0 || Math.abs(v - out[out.length - 1]) > eps) {
        out.push(v);
      }
    }
    return out;
  };

  const findBestHSegment = (
    y: number,
    x1: number,
    x2: number,
    matchTol = defaultMatchTol
  ): VectorLineSnapTarget | null => {
    let best: VectorLineSnapTarget | null = null;
    let bestDist = Infinity;
    for (const h of sortedH) {
      if (h.posPt < y - matchTol) continue;
      if (h.posPt > y + matchTol) break;
      if (h.startPt <= x1 + endpointTol && h.endPt >= x2 - endpointTol) {
        const d = Math.abs(h.posPt - y);
        if (d < bestDist) {
          bestDist = d;
          best = h;
        }
      }
    }
    return best;
  };

  const findBestVSegment = (
    x: number,
    y1: number,
    y2: number,
    matchTol = defaultMatchTol
  ): VectorLineSnapTarget | null => {
    let best: VectorLineSnapTarget | null = null;
    let bestDist = Infinity;
    for (const v of sortedV) {
      if (v.posPt < x - matchTol) continue;
      if (v.posPt > x + matchTol) break;
      if (v.startPt <= y1 + endpointTol && v.endPt >= y2 - endpointTol) {
        const d = Math.abs(v.posPt - x);
        if (d < bestDist) {
          bestDist = d;
          best = v;
        }
      }
    }
    return best;
  };

  const rects: RectPt[] = [];

  // Guard complexity on ultra-dense pages
  const hLimit = sortedH.slice(0, 600);
  const vLimit = sortedV.slice(0, 600);

  // Local atomic cell discovery per horizontal top segment:
  // Avoids global cross-table X/Y clustering drift and unrelated-column Y truncation.
  for (let hi = 0; hi < hLimit.length; hi++) {
    const topH = hLimit[hi];
    // Gather activeXs ONLY from vertical lines in vLimit that actually touch topH
    const localXs: number[] = [];
    for (const v of vLimit) {
      if (v.posPt < topH.startPt - endpointTol) continue;
      if (v.posPt > topH.endPt + endpointTol) break;
      if (v.startPt <= topH.posPt + endpointTol && v.endPt >= topH.posPt + 5) {
        localXs.push(v.posPt);
      }
    }
    const activeXs = clusterCoords(localXs, 1.2);
    if (activeXs.length < 2) continue;

    for (let xi = 0; xi < activeXs.length - 1; xi++) {
      const x1 = activeXs[xi];
      // Find the nearest x2 > x1 connected along topH by a horizontal segment
      let x2: number | null = null;
      let topLine: VectorLineSnapTarget | null = null;
      for (let xj = xi + 1; xj < activeXs.length; xj++) {
        const candX2 = activeXs[xj];
        if (candX2 - x1 < 6.5) continue;
        const candTop = findBestHSegment(topH.posPt, x1, candX2, defaultMatchTol);
        if (candTop) {
          x2 = candX2;
          topLine = candTop;
          break;
        }
      }
      if (x2 === null || !topLine) continue;

      // Find candidate bottom lines directly from hLimit that span [x1, x2] below topLine,
      // already sorted ascending by posPt.
      for (let hj = hi + 1; hj < hLimit.length; hj++) {
        const botLine = hLimit[hj];
        if (botLine.posPt < topLine.posPt + 6.5) continue;
        if (botLine.startPt > x1 + endpointTol || botLine.endPt < x2 - endpointTol) continue;

        const leftV = findBestVSegment(x1, topLine.posPt, botLine.posPt, defaultMatchTol);
        const rightV = findBestVSegment(x2, topLine.posPt, botLine.posPt, defaultMatchTol);
        if (!leftV || !rightV) {
          // Vertical sides do not continuously reach this bottom line, so no deeper bottom line can close (x1, x2)
          break;
        }

        const rx1 = leftV.posPt;
        const ry1 = topLine.posPt;
        const rx2 = rightV.posPt;
        const ry2 = botLine.posPt;
        const w = rx2 - rx1;
        const h = ry2 - ry1;
        // Reject giant page frames
        if (w >= 5 && h >= 6.5 && !(w > pageW * 0.94 && h > pageH * 0.9)) {
          rects.push({ x1: rx1, y1: ry1, x2: rx2, y2: ry2 });
        }
        break; // Atomic minimal cell found
      }
    }
  }

  // Deduplicate rects whose four edges are all within <= 1.5 pt of an already-kept rect
  const dedupedRects: RectPt[] = [];
  for (const r of rects) {
    const isDup = dedupedRects.some(
      (kept) =>
        Math.abs(kept.x1 - r.x1) <= 1.5 &&
        Math.abs(kept.y1 - r.y1) <= 1.5 &&
        Math.abs(kept.x2 - r.x2) <= 1.5 &&
        Math.abs(kept.y2 - r.y2) <= 1.5
    );
    if (!isDup) {
      dedupedRects.push(r);
    }
  }

  return dedupedRects;
}

function isRadioPairLabels(a?: string, b?: string): boolean {
  if (!a || !b) return false;
  const ca = cleanLabelToBaseName(a);
  const cb = cleanLabelToBaseName(b);
  if (!ca || !cb) return false;
  return RADIO_PAIR_SETS.some(
    ([r1, r2]) => (r1.test(ca) && r2.test(cb)) || (r1.test(cb) && r2.test(ca))
  );
}

function computeMedianFontSize(labels: PrintedLabel[], fallbackPt: number): number {
  if (labels.length === 0) return fallbackPt;
  const sizes = labels
    .map((l) => l.fontSize)
    .filter((s) => Number.isFinite(s) && s >= 6 && s <= 24)
    .sort((a, b) => a - b);
  if (sizes.length === 0) return fallbackPt;
  return sizes[Math.floor(sizes.length / 2)];
}

/**
 * Find the nearest printed label for a checkbox or radio mark (prefer right, fallback left).
 */
function findNearestMarkLabel(
  mark: { x1: number; y1: number; x2: number; y2: number; cy: number; h: number },
  labels: PrintedLabel[]
): { label: PrintedLabel; side: 'right' | 'left' } | null {
  let bestRight: { label: PrintedLabel; dist: number } | null = null;
  let bestLeft: { label: PrintedLabel; dist: number } | null = null;

  for (const lbl of labels) {
    const lblMidY = (lbl.yMin + lbl.yMax) * 0.5;
    if (Math.abs(lblMidY - mark.cy) > Math.max(9, mark.h * 0.85, lbl.fontSize * 0.9)) continue;

    // Right of mark
    if (lbl.xMin >= mark.x2 - 3 && lbl.xMin - mark.x2 <= 32) {
      const dist = Math.max(0, lbl.xMin - mark.x2);
      if (!bestRight || dist < bestRight.dist) {
        bestRight = { label: lbl, dist };
      }
    }
    // Left of mark
    if (lbl.xMax <= mark.x1 + 3 && mark.x1 - lbl.xMax <= 24) {
      const dist = Math.max(0, mark.x1 - lbl.xMax);
      if (!bestLeft || dist < bestLeft.dist) {
        bestLeft = { label: lbl, dist };
      }
    }
  }

  if (bestRight) return { label: bestRight.label, side: 'right' };
  if (bestLeft) return { label: bestLeft.label, side: 'left' };
  return null;
}

/**
 * Re-center deduplicated checkbox/radio marks (both inline glyph and vector) against actual
 * rendered canvas ink pixels so slightly offset marks align tightly on the printed symbol.
 * Skips rendering if there are no marks or if canvas is unavailable.
 */
async function recenterMarksWithCanvasInk(
  page: PDFPageProxy,
  vp: { width: number; height: number },
  marks: MarkCandidate[]
): Promise<void> {
  if (marks.length === 0) return;
  if (typeof document === 'undefined' || vp.width <= 0 || vp.height <= 0) return;

  const scale = 2;
  const renderVp = page.getViewport({ scale });
  const canvasW = Math.max(1, Math.ceil(renderVp.width));
  const canvasH = Math.max(1, Math.ceil(renderVp.height));

  let canvas: HTMLCanvasElement | null = null;
  try {
    canvas = document.createElement('canvas');
    canvas.width = canvasW;
    canvas.height = canvasH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvasW, canvasH);
    await page.render({
      canvas,
      canvasContext: ctx,
      viewport: renderVp,
    }).promise;

    const padXPt = 6;
    const padYPt = 4;

    for (const mark of marks) {
      const winX1 = Math.max(0, Math.floor((mark.x1 - padXPt) * scale));
      const winY1 = Math.max(0, Math.floor((mark.y1 - padYPt) * scale));
      const winX2 = Math.min(canvasW, Math.ceil((mark.x2 + padXPt) * scale));
      const winY2 = Math.min(canvasH, Math.ceil((mark.y2 + padYPt) * scale));
      const winW = winX2 - winX1;
      const winH = winY2 - winY1;
      if (winW < 6 || winH < 6) continue;

      const img = ctx.getImageData(winX1, winY1, winW, winH).data;
      const mask = new Uint8Array(winW * winH);
      for (let i = 0, p = 0; i < img.length; i += 4, p++) {
        const a = img[i + 3];
        if (a < 40) continue;
        const lum = 0.299 * img[i] + 0.587 * img[i + 1] + 0.114 * img[i + 2];
        if (lum < 185) {
          mask[p] = 1;
        }
      }

      // Strip thin table border lines running along the outer 2px edges of the search window
      const rowEdgeStrip = Math.min(2, Math.floor(winH / 4));
      for (let ly = 0; ly < winH; ly++) {
        if (ly >= rowEdgeStrip && ly < winH - rowEdgeStrip) continue;
        let darkCount = 0;
        const rowOff = ly * winW;
        for (let lx = 0; lx < winW; lx++) {
          if (mask[rowOff + lx]) darkCount++;
        }
        if (darkCount >= winW * 0.72) {
          for (let lx = 0; lx < winW; lx++) mask[rowOff + lx] = 0;
        }
      }
      const colEdgeStrip = Math.min(2, Math.floor(winW / 4));
      for (let lx = 0; lx < winW; lx++) {
        if (lx >= colEdgeStrip && lx < winW - colEdgeStrip) continue;
        let darkCount = 0;
        for (let ly = 0; ly < winH; ly++) {
          if (mask[ly * winW + lx]) darkCount++;
        }
        if (darkCount >= winH * 0.72) {
          for (let ly = 0; ly < winH; ly++) mask[ly * winW + lx] = 0;
        }
      }

      const estCxLocal = mark.cx * scale - winX1;
      const estCyLocal = mark.cy * scale - winY1;
      const isPaddedImageMark = Boolean(mark.isImageMark);
      const minW = isPaddedImageMark ? 6 : Math.max(6, mark.w * 0.55);
      const maxW = isPaddedImageMark ? Math.min(24, mark.w + 2) : Math.min(24, mark.w * 1.45);
      const minH = isPaddedImageMark ? 6 : Math.max(6, mark.h * 0.55);
      const maxH = isPaddedImageMark ? Math.min(24, mark.h + 2) : Math.min(24, mark.h * 1.45);
      const maxCenterDxPx = (isPaddedImageMark ? mark.w * 0.5 + 2 : 5) * scale;
      const maxCenterDyPx = (isPaddedImageMark ? mark.h * 0.5 + 2 : 4) * scale;

      const matchesMarkInkGuard = (
        minX: number,
        minY: number,
        maxX: number,
        maxY: number
      ): boolean => {
        const inkX1 = (winX1 + minX) / scale;
        const inkY1 = (winY1 + minY) / scale;
        const inkX2 = (winX1 + maxX + 1) / scale;
        const inkY2 = (winY1 + maxY + 1) / scale;
        const inkW = inkX2 - inkX1;
        const inkH = inkY2 - inkY1;
        if (inkW < minW || inkW > maxW || inkH < minH || inkH > maxH) return false;
        const aspect = inkW / inkH;
        if (aspect < 0.7 || aspect > 1.42) return false;
        const inkCx = (inkX1 + inkX2) * 0.5;
        const inkCy = (inkY1 + inkY2) * 0.5;
        if (isPaddedImageMark) {
          if (
            inkCx < mark.x1 - 2 ||
            inkCx > mark.x2 + 2 ||
            inkCy < mark.y1 - 2 ||
            inkCy > mark.y2 + 2
          ) {
            return false;
          }
        } else if (Math.abs(inkCx - mark.cx) > 5 || Math.abs(inkCy - mark.cy) > 4) {
          return false;
        }
        return true;
      };

      // Connected-component labeling (8-connected BFS) to isolate the printed glyph cleanly
      const visited = new Uint8Array(winW * winH);
      interface InkComp {
        minX: number;
        minY: number;
        maxX: number;
        maxY: number;
        count: number;
        cx: number;
        cy: number;
        wPt: number;
        hPt: number;
      }
      const components: InkComp[] = [];
      const queue = new Int32Array(winW * winH);

      for (let ly = 0; ly < winH; ly++) {
        for (let lx = 0; lx < winW; lx++) {
          const startIdx = ly * winW + lx;
          if (!mask[startIdx] || visited[startIdx]) continue;

          let head = 0;
          let tail = 0;
          queue[tail++] = startIdx;
          visited[startIdx] = 1;

          let minX = lx;
          let maxX = lx;
          let minY = ly;
          let maxY = ly;
          let count = 0;

          while (head < tail) {
            const idx = queue[head++];
            const cy = Math.floor(idx / winW);
            const cx = idx - cy * winW;
            count++;
            if (cx < minX) minX = cx;
            if (cx > maxX) maxX = cx;
            if (cy < minY) minY = cy;
            if (cy > maxY) maxY = cy;

            for (let dy = -1; dy <= 1; dy++) {
              const ny = cy + dy;
              if (ny < 0 || ny >= winH) continue;
              const nyOff = ny * winW;
              for (let dx = -1; dx <= 1; dx++) {
                if (dx === 0 && dy === 0) continue;
                const nx = cx + dx;
                if (nx < 0 || nx >= winW) continue;
                const nIdx = nyOff + nx;
                if (mask[nIdx] && !visited[nIdx]) {
                  visited[nIdx] = 1;
                  queue[tail++] = nIdx;
                }
              }
            }
          }

          if (count < 8) continue;
          const wPt = (maxX - minX + 1) / scale;
          const hPt = (maxY - minY + 1) / scale;
          components.push({
            minX,
            minY,
            maxX,
            maxY,
            count,
            cx: (minX + maxX + 1) * 0.5,
            cy: (minY + maxY + 1) * 0.5,
            wPt,
            hPt,
          });
        }
      }

      let bestBox: { minX: number; minY: number; maxX: number; maxY: number; score: number } | null =
        null;

      for (const comp of components) {
        if (!matchesMarkInkGuard(comp.minX, comp.minY, comp.maxX, comp.maxY)) continue;
        const dx = Math.abs(comp.cx - estCxLocal);
        const dy = Math.abs(comp.cy - estCyLocal);
        if (dx > maxCenterDxPx || dy > maxCenterDyPx) continue;

        const dist = Math.hypot(dx, dy);
        if (!bestBox || dist < bestBox.score) {
          bestBox = {
            minX: comp.minX,
            minY: comp.minY,
            maxX: comp.maxX,
            maxY: comp.maxY,
            score: dist,
          };
        }
      }

      // Secondary fallback for split glyphs like "[ ]" or "( )" whose left/right brackets are two nearby components
      if (!bestBox && components.length >= 2) {
        const bracketSearchDxPx = (mark.w * 0.65 + 5) * scale;
        const bracketSearchDyPx = 4.5 * scale;
        const bracketCands = components.filter(
          (c) =>
            c.hPt >= 5.5 &&
            c.hPt <= 24 &&
            c.wPt <= 10 &&
            Math.abs(c.cy - estCyLocal) <= bracketSearchDyPx &&
            Math.abs(c.cx - estCxLocal) <= bracketSearchDxPx
        );
        for (let i = 0; i < bracketCands.length; i++) {
          for (let j = i + 1; j < bracketCands.length; j++) {
            const a = bracketCands[i];
            const b = bracketCands[j];
            if (Math.abs(a.cy - b.cy) > 3 * scale) continue;
            const minX = Math.min(a.minX, b.minX);
            const maxX = Math.max(a.maxX, b.maxX);
            const minY = Math.min(a.minY, b.minY);
            const maxY = Math.max(a.maxY, b.maxY);
            if (!matchesMarkInkGuard(minX, minY, maxX, maxY)) continue;
            const dist = Math.hypot(
              (minX + maxX + 1) * 0.5 - estCxLocal,
              (minY + maxY + 1) * 0.5 - estCyLocal
            );
            if (!bestBox || dist < bestBox.score) {
              bestBox = { minX, minY, maxX, maxY, score: dist };
            }
          }
        }
      }

      if (bestBox && matchesMarkInkGuard(bestBox.minX, bestBox.minY, bestBox.maxX, bestBox.maxY)) {
        const inkX1 = (winX1 + bestBox.minX) / scale;
        const inkY1 = (winY1 + bestBox.minY) / scale;
        const inkX2 = (winX1 + bestBox.maxX + 1) / scale;
        const inkY2 = (winY1 + bestBox.maxY + 1) / scale;
        const inkW = inkX2 - inkX1;
        const inkH = inkY2 - inkY1;
        mark.x1 = inkX1;
        mark.y1 = inkY1;
        mark.x2 = inkX2;
        mark.y2 = inkY2;
        mark.cx = (inkX1 + inkX2) * 0.5;
        mark.cy = (inkY1 + inkY2) * 0.5;
        mark.w = inkW;
        mark.h = inkH;
      }
    }
  } catch (err) {
    console.warn('Form recognition ink recenter skipped:', err);
  } finally {
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }
}

interface LabelSearchObstructions {
  vLines: VectorLineSnapTarget[];
  hBlanks: Array<{ startPt: number; endPt: number; posPt: number }>;
  marks: MarkCandidate[];
}

interface WritingLineLabelResult {
  label: PrintedLabel | null;
  unitSuffix?: string;
  side?: 'left' | 'below' | 'above' | 'right';
}

/**
 * Find the nearest printed label for a horizontal writing line or underscore run.
 * Checks: (1) unobstructed left on same baseline (up to 130 pt for aligned columns, preferring closer / colon labels),
 * (2) directly below (signature/date captions), (3) directly above, (4) immediately to the right (unit/suffix labels).
 * Unit-only labels (e.g. "psi", "psid (B)") are demoted to unitSuffix while continuing to search for the actual prompt.
 */
function findLabelForWritingLine(
  lineStartX: number,
  lineEndX: number,
  lineY: number,
  labels: PrintedLabel[],
  obstructions?: LabelSearchObstructions
): WritingLineLabelResult {
  let unitSuffix: string | undefined;
  let unitFallbackLabel: PrintedLabel | null = null;

  const recordUnitIfNeeded = (lbl: PrintedLabel) => {
    const cleaned = cleanLabelToBaseName(lbl.text, 48);
    if (!cleaned) return;
    if (!unitSuffix) {
      unitSuffix = cleaned;
      unitFallbackLabel = lbl;
    }
  };

  // Pre-scan right-side unit/suffix label so even when a left/above prompt exists we keep the unit suffix
  let bestRightPrompt: { label: PrintedLabel; dist: number } | null = null;
  let bestRightUnit: { label: PrintedLabel; dist: number } | null = null;
  for (const lbl of labels) {
    const lblMidY = (lbl.yMin + lbl.yMax) * 0.5;
    if (Math.abs(lblMidY - (lineY - 4)) > 10) continue;
    if (lbl.xMin < lineEndX - 2) continue;
    const gap = lbl.xMin - lineEndX;
    if (gap > 32) continue;
    const dist = Math.max(0, gap);
    if (isUnitOnlyLabel(lbl.text)) {
      if (!bestRightUnit || dist < bestRightUnit.dist) {
        bestRightUnit = { label: lbl, dist };
      }
    } else if (!bestRightPrompt || dist < bestRightPrompt.dist) {
      bestRightPrompt = { label: lbl, dist };
    }
  }
  if (bestRightUnit) {
    recordUnitIfNeeded(bestRightUnit.label);
  }

  const isLeftSpanUnobstructed = (fromX: number, toX: number): boolean => {
    if (!obstructions) return true;
    const spanLeft = fromX + 2;
    const spanRight = toX - 2;
    if (spanRight <= spanLeft) return true;

    for (const v of obstructions.vLines) {
      if (v.posPt <= spanLeft || v.posPt >= spanRight) continue;
      if (v.startPt <= lineY + 3 && v.endPt >= lineY - 9) {
        return false;
      }
    }
    for (const b of obstructions.hBlanks) {
      if (Math.abs(b.posPt - lineY) > 8) continue;
      if (
        Math.abs(b.startPt - lineStartX) < 2 &&
        Math.abs(b.endPt - lineEndX) < 2 &&
        Math.abs(b.posPt - lineY) < 2
      ) {
        continue;
      }
      const ov = Math.min(spanRight, b.endPt) - Math.max(spanLeft, b.startPt);
      if (ov > 3) return false;
    }
    for (const m of obstructions.marks) {
      if (Math.abs(m.cy - (lineY - 4)) > 10) continue;
      if (m.cx > spanLeft && m.cx < spanRight) return false;
    }
    return true;
  };

  // 1. Left on same baseline (up to 130 pt if unobstructed; prefer closer labels and colon-ending labels)
  let bestLeft: { label: PrintedLabel; score: number } | null = null;
  for (const lbl of labels) {
    if (Math.abs(lbl.baselineY - lineY) > Math.max(9, lbl.fontSize * 0.9)) continue;
    const gap = lineStartX - lbl.xMax;
    if (gap < -6 || gap > 130) continue;
    if (gap > 6 && !isLeftSpanUnobstructed(lbl.xMax, lineStartX)) continue;

    if (isUnitOnlyLabel(lbl.text)) {
      recordUnitIfNeeded(lbl);
      continue;
    }
    const colonBonus = /:\s*$/.test(lbl.text.trim()) ? -10 : 0;
    const score = Math.max(0, gap) + colonBonus;
    if (!bestLeft || score < bestLeft.score) {
      bestLeft = { label: lbl, score };
    }
  }
  if (bestLeft) return { label: bestLeft.label, unitSuffix, side: 'left' };

  // 2. Directly below the line (e.g. "Signature" / "Date" printed under a blank line)
  let bestBelow: { label: PrintedLabel; dist: number } | null = null;
  for (const lbl of labels) {
    const vertGap = lbl.yMin - lineY;
    if (vertGap < -1 || vertGap > 14) continue;
    const overlapX = Math.min(lineEndX, lbl.xMax) - Math.max(lineStartX, lbl.xMin);
    if (overlapX <= 4) continue;
    if (isUnitOnlyLabel(lbl.text)) {
      recordUnitIfNeeded(lbl);
      continue;
    }
    const alignDist = Math.abs(lbl.xMin - lineStartX) * 0.05 + vertGap;
    if (!bestBelow || alignDist < bestBelow.dist) {
      bestBelow = { label: lbl, dist: alignDist };
    }
  }
  if (bestBelow) return { label: bestBelow.label, unitSuffix, side: 'below' };

  // 3. Directly above the line
  let bestAbove: { label: PrintedLabel; dist: number } | null = null;
  for (const lbl of labels) {
    const vertGap = lineY - lbl.yMax;
    if (vertGap < 2 || vertGap > 24) continue;
    const overlapX = Math.min(lineEndX, lbl.xMax) - Math.max(lineStartX, lbl.xMin);
    if (overlapX <= 4 && Math.abs(lbl.xMin - lineStartX) > 12) continue;
    if (isUnitOnlyLabel(lbl.text)) {
      recordUnitIfNeeded(lbl);
      continue;
    }
    const score = vertGap + Math.abs(lbl.xMin - lineStartX) * 0.1;
    if (!bestAbove || score < bestAbove.dist) {
      bestAbove = { label: lbl, dist: score };
    }
  }
  if (bestAbove) return { label: bestAbove.label, unitSuffix, side: 'above' };

  // 4. Right-side non-unit suffix label (or fall back to unit label if nothing else was found)
  if (bestRightPrompt) return { label: bestRightPrompt.label, unitSuffix, side: 'right' };
  return { label: unitFallbackLabel, unitSuffix, side: unitFallbackLabel ? 'right' : undefined };
}

interface TablePointContext {
  cell: TableCellCandidate | null;
  cellPrompt?: string;
  rowLabel?: string;
  colHeader?: string;
}

/**
 * Inspect same-cell text (left/above point, excluding Yes/No option words & unit words),
 * column header cell above, and row label cell to the left for fields sitting inside a table cell.
 */
function getTableContextForPoint(
  cx: number,
  cy: number,
  cellCandidates: TableCellCandidate[],
  filledLabelCells: Array<TableCellCandidate & { text: string }>,
  pageW: number,
  excludeTexts?: Set<string>,
  opts?: {
    ignoredCells?: Set<TableCellCandidate>;
    skipCellPrompt?: boolean;
  }
): TablePointContext {
  let containingCell: TableCellCandidate | null = null;
  let smallestArea = Infinity;
  for (const c of cellCandidates) {
    if (opts?.ignoredCells?.has(c)) continue;
    if (cx >= c.x1 - 1 && cx <= c.x2 + 1 && cy >= c.y1 - 1 && cy <= c.y2 + 1) {
      const area = c.w * c.h;
      if (area < smallestArea) {
        smallestArea = area;
        containingCell = c;
      }
    }
  }
  if (!containingCell) {
    return { cell: null };
  }

  // 1. Same-cell prompt (tokens inside this cell to the left of or above the field, excluding option/unit words)
  let cellPrompt: string | undefined;
  if (!opts?.skipCellPrompt) {
    const promptTokens = containingCell.tokensInside
      .filter((t) => {
        const rawText = cleanLabelToBaseName(t.text, 42);
        if (!rawText) return false;
        if (OPTION_ONLY_WORD_RE.test(rawText)) return false;
        if (isUnitOnlyLabel(rawText)) return false;
        if (excludeTexts && excludeTexts.has(rawText.toLowerCase())) return false;

        const isAbove = t.yMax <= cy - 2 && cy - t.yMax <= 34;
        const isLeftSameRow = Math.abs((t.yMin + t.yMax) * 0.5 - cy) <= 9 && t.xMax <= cx + 2;
        return isAbove || isLeftSameRow;
      })
      .sort((a, b) => {
        if (Math.abs(a.baselineY - b.baselineY) <= 5) return a.xMin - b.xMin;
        return a.baselineY - b.baselineY;
      });

    if (promptTokens.length > 0) {
      // Group into lines and keep only the closest 1-2 lines right above/left of (cx, cy)
      const lines: Array<{ yMax: number; text: string }> = [];
      for (const tok of promptTokens) {
        const last = lines[lines.length - 1];
        if (last && Math.abs(tok.yMax - last.yMax) <= 6) {
          last.text = `${last.text} ${tok.text}`;
          last.yMax = Math.max(last.yMax, tok.yMax);
        } else {
          lines.push({ yMax: tok.yMax, text: tok.text });
        }
      }
      const recentLines = lines.slice(-2).map((l) => l.text).join(' ');
      const cleanedPrompt = cleanLabelToBaseName(recentLines, 42);
      if (cleanedPrompt && !OPTION_ONLY_WORD_RE.test(cleanedPrompt) && !isUnitOnlyLabel(cleanedPrompt)) {
        cellPrompt = cleanedPrompt;
      }
    }
  }

  // 2. Column header cell above in the same column (prefer exact column alignment over spanning headers)
  const colHeaders = filledLabelCells
    .filter((hdr) => {
      if (!hdr.text || isUnitOnlyLabel(hdr.text) || OPTION_ONLY_WORD_RE.test(hdr.text)) return false;
      if (hdr.y2 > containingCell!.y1 + 4) return false;
      if (containingCell!.y1 - hdr.y2 > 260) return false;
      const exactCol =
        Math.abs(hdr.x1 - containingCell!.x1) <= 6 && Math.abs(hdr.x2 - containingCell!.x2) <= 6;
      const spansCol =
        hdr.x1 <= containingCell!.x1 + 6 &&
        hdr.x2 >= containingCell!.x2 - 6 &&
        Math.min(hdr.x2, containingCell!.x2) - Math.max(hdr.x1, containingCell!.x1) >=
          containingCell!.w * 0.7;
      return exactCol || spansCol;
    })
    .sort((a, b) => {
      const aExact =
        Math.abs(a.x1 - containingCell!.x1) <= 6 && Math.abs(a.x2 - containingCell!.x2) <= 6 ? 0 : 1;
      const bExact =
        Math.abs(b.x1 - containingCell!.x1) <= 6 && Math.abs(b.x2 - containingCell!.x2) <= 6 ? 0 : 1;
      if (aExact !== bExact) return aExact - bExact;
      return b.y2 - a.y2;
    });
  const colHeader = colHeaders[0]?.text || undefined;

  // 3. Row label cell to the left on the same row (supports merged multi-row left headers too)
  const rowLabels = filledLabelCells
    .filter((lc) => {
      if (!lc.text || isUnitOnlyLabel(lc.text) || OPTION_ONLY_WORD_RE.test(lc.text)) return false;
      if (lc.x2 > containingCell!.x1 + 6) return false;
      if (containingCell!.x1 - lc.x2 > pageW * 0.75) return false;
      const sameRow =
        Math.abs(lc.y1 - containingCell!.y1) <= 6 && Math.abs(lc.y2 - containingCell!.y2) <= 6;
      const spansRow =
        lc.y1 <= containingCell!.y1 + 6 &&
        lc.y2 >= containingCell!.y2 - 6 &&
        Math.min(lc.y2, containingCell!.y2) - Math.max(lc.y1, containingCell!.y1) >=
          containingCell!.h * 0.6;
      return sameRow || spansRow;
    })
    .sort((a, b) => containingCell!.x1 - a.x2 - (containingCell!.x1 - b.x2));
  const rowLabel = rowLabels[0]?.text || undefined;

  return {
    cell: containingCell,
    cellPrompt,
    rowLabel,
    colHeader,
  };
}

/**
 * Pure async geometry-aware Form Recognition engine for a single PDF page.
 * Reuses snapEngine.ts vector/text/underscore extraction plus OCR blocks and raster lines.
 */
export async function recognizeFormFieldsOnPage(
  params: RecognizeFormFieldsParams
): Promise<PdfAnnotation[]> {
  const {
    page,
    pageNumber,
    existingPageAnnotations,
    ocrBlocks,
    rasterLines,
    toolStyles,
  } = params;

  const options: Required<FormRecognitionOptions> = {
    detectTextFields: params.options?.detectTextFields ?? DEFAULT_FORM_RECOGNITION_OPTIONS.detectTextFields,
    detectCheckboxesAndRadios:
      params.options?.detectCheckboxesAndRadios ??
      DEFAULT_FORM_RECOGNITION_OPTIONS.detectCheckboxesAndRadios,
    detectTableCells: params.options?.detectTableCells ?? DEFAULT_FORM_RECOGNITION_OPTIONS.detectTableCells,
    borderlessOversizePct:
      params.options?.borderlessOversizePct ??
      DEFAULT_FORM_RECOGNITION_OPTIONS.borderlessOversizePct ??
      20,
  };

  if (!options.detectTextFields && !options.detectCheckboxesAndRadios && !options.detectTableCells) {
    return [];
  }

  const vp = page.getViewport({ scale: 1 });
  const pageW = vp.width;
  const pageH = vp.height;
  if (pageW <= 0 || pageH <= 0) return [];

  const usedFieldNames = params.usedFieldNames ?? new Set<string>();
  const usedMappingNames = params.usedMappingNames ?? new Set<string>();
  const twOffsets =
    (params.snapOffsetSettings ?? DEFAULT_SNAP_OFFSET_SETTINGS).typewriter ||
    DEFAULT_SNAP_OFFSET_SETTINGS.typewriter;

  const resolveWritingLineTargetBaselineY = (
    candLine: {
      origin?: VectorLineSnapTarget['origin'];
      baselineYPt?: number;
      posPt: number;
      thicknessPt?: number;
    },
    fontSizePt: number,
    fontFamily?: string,
    fontWeight?: string,
    fontStyle?: string,
    resolvedAdjBaselineY?: number | null
  ): number => {
    if (candLine.origin === 'line-equiv-text' && candLine.baselineYPt !== undefined) {
      return candLine.baselineYPt - (fontSizePt * twOffsets.underscoreOffsetPct) / 100;
    }
    if (resolvedAdjBaselineY !== null && resolvedAdjBaselineY !== undefined) {
      return resolvedAdjBaselineY - (fontSizePt * twOffsets.vectorOffsetPct) / 100;
    }
    const thickness = candLine.thicknessPt || 1;
    const topEdgeY = candLine.posPt - thickness / 2;
    const autoVectorOffsetPt = getFontDescentPt(fontSizePt, fontFamily, fontWeight, fontStyle) / 3;
    return topEdgeY - autoVectorOffsetPt - (fontSizePt * twOffsets.vectorOffsetPct) / 100;
  };

  // Seed existing page form fields into collision rects & used name sets
  const occupiedRects: RectPt[] = [];
  for (const a of existingPageAnnotations) {
    if (!isFormFieldType(a.type)) continue;
    occupiedRects.push({
      x1: a.x * pageW,
      y1: a.y * pageH,
      x2: (a.x + a.width) * pageW,
      y2: (a.y + a.height) * pageH,
    });
    if (a.fieldName?.trim()) {
      usedFieldNames.add(a.fieldName.trim().toLowerCase());
    }
    if (a.formField?.mappingName?.trim()) {
      usedMappingNames.add(a.formField.mappingName.trim().toLowerCase());
    }
  }

  // =========================================================================
  // STAGE 1: Geometry & Text Extraction (reusing snapEngine.ts)
  // =========================================================================
  const snapTargets = await extractPageSnapTargets(page);
  const { tokens, inlineMarks, inlineUnderlineSegments } = await extractPrintedTokensAndInlineMarks(
    page,
    vp.transform,
    pageW,
    pageH,
    ocrBlocks
  );
  const labels = buildPrintedLabels(tokens);
  const nonUnderscoreTokens = tokens.filter((t) => !t.isUnderscoreRun);
  const medianFontPt = computeMedianFontSize(labels, toolStyles.textFieldStyle.fontSize || 11);

  const resolveVectorLineLabelBaselineY = (
    lineStartPt: number,
    lineEndPt: number,
    candLine: {
      origin?: VectorLineSnapTarget['origin'];
      posPt: number;
      thicknessPt?: number;
    }
  ): number | null => {
    if (candLine.origin === 'line-equiv-text' || candLine.origin === 'print-margin') {
      return null;
    }
    const thickness = candLine.thicknessPt || 1;
    const topEdgeY = candLine.posPt - thickness / 2;

    let bestLeftColon: { baselineY: number; gap: number } | null = null;
    let bestLeftAny: { baselineY: number; gap: number } | null = null;
    let bestRightAny: { baselineY: number; gap: number } | null = null;

    for (const lbl of labels) {
      if (lbl.fontSize < 5 || lbl.fontSize > 24) continue;
      const delta = topEdgeY - lbl.baselineY;
      const maxDelta = Math.min(4.5, Math.max(2.5, lbl.fontSize * 0.42));
      if (delta < -0.5 || delta > maxDelta) continue;

      if (lbl.xMax <= lineStartPt + 2 && lineStartPt - lbl.xMax <= 20) {
        const gap = Math.max(0, lineStartPt - lbl.xMax);
        const endsWithColon = lbl.text.trimEnd().endsWith(':');
        if (endsWithColon && (!bestLeftColon || gap < bestLeftColon.gap)) {
          bestLeftColon = { baselineY: lbl.baselineY, gap };
        }
        if (!bestLeftAny || gap < bestLeftAny.gap) {
          bestLeftAny = { baselineY: lbl.baselineY, gap };
        }
      }
      if (lbl.xMin >= lineEndPt - 2 && lbl.xMin - lineEndPt <= 18) {
        const gap = Math.max(0, lbl.xMin - lineEndPt);
        if (!bestRightAny || gap < bestRightAny.gap) {
          bestRightAny = { baselineY: lbl.baselineY, gap };
        }
      }
    }

    const chosenLeft = bestLeftColon ?? bestLeftAny;
    let matchedBaselineY: number | null = null;
    if (
      chosenLeft &&
      bestRightAny &&
      Math.abs(chosenLeft.baselineY - bestRightAny.baselineY) <= 1.5
    ) {
      matchedBaselineY = (chosenLeft.baselineY + bestRightAny.baselineY) / 2;
    } else if (chosenLeft) {
      matchedBaselineY = chosenLeft.baselineY;
    } else if (bestRightAny) {
      matchedBaselineY = bestRightAny.baselineY;
    }

    if (matchedBaselineY !== null) {
      return Math.min(matchedBaselineY, topEdgeY - 0.5);
    }

    return resolveAdjacentLabelBaselineForVectorLine(
      {
        orientation: 'h',
        posPt: candLine.posPt,
        startPt: lineStartPt,
        endPt: lineEndPt,
        source: 'vector',
        origin: candLine.origin ?? 'vector',
        thicknessPt: candLine.thicknessPt,
      },
      snapTargets.textLines
    );
  };

  const structuralLines = deduplicateVectorLineSnapTargets([
    ...snapTargets.vectorLines,
    ...(rasterLines || []),
  ]);
  const dedupedUnderscoreLines = deduplicateVectorLineSnapTargets([
    ...snapTargets.vectorLines.filter(
      (l) => l.orientation === 'h' && l.origin === 'line-equiv-text'
    ),
    ...inlineUnderlineSegments,
  ]);

  // Axis-aligned structural lines (vector + raster) for rectangles/boxes/cells/writing lines
  const structuralHLines = structuralLines.filter(
    (l) =>
      l.orientation === 'h' &&
      (l.origin === 'vector' || l.origin === 'raster-line' || l.source === 'vector') &&
      l.origin !== 'text-grid' &&
      l.origin !== 'line-equiv-text' &&
      l.origin !== 'print-margin' &&
      l.origin !== 'annotation'
  );
  const structuralVLines = structuralLines.filter(
    (l) =>
      l.orientation === 'v' &&
      (l.origin === 'vector' || l.origin === 'raster-line' || l.source === 'vector') &&
      l.origin !== 'text-grid' &&
      l.origin !== 'line-equiv-text' &&
      l.origin !== 'print-margin' &&
      l.origin !== 'annotation'
  );
  const underscoreLines = dedupedUnderscoreLines.filter(
    (l) => l.orientation === 'h' && l.origin === 'line-equiv-text'
  );

  const enclosedRects = extractAtomicEnclosedRects(structuralHLines, structuralVLines, pageW, pageH);
  const vectorCircles = options.detectCheckboxesAndRadios
    ? await extractSmallVectorCircles(page, vp.transform, pageW, pageH)
    : [];
  const imageMarks = options.detectCheckboxesAndRadios
    ? await extractSmallImageMarks(page, vp.transform, pageW, pageH)
    : [];

  interface PendingFieldNamingEntry {
    annotations: PdfAnnotation[];
    fallbackPrefix: string;
    rawBaseName: string;
    baseName: string;
    rect: RectPt;
    labelXMin?: number;
    sectionBanner?: string | null;
    tablePrefix?: string;
    tier1Name?: string;
    tier2Name?: string;
    tier3Name?: string;
    forceSignatureDate?: boolean;
    currentName?: string;
    tableColKey?: string;
  }

  const created: PdfAnnotation[] = [];
  const pendingNamingEntries: PendingFieldNamingEntry[] = [];
  const createdAtBase = Date.now();
  let seqId = 1;

  const canPlaceRect = (r: RectPt, minOverlap = 0.25): boolean => {
    if (r.x2 - r.x1 < 5 || r.y2 - r.y1 < 5) return false;
    for (const occ of occupiedRects) {
      if (rectsCollide(r, occ, minOverlap)) return false;
    }
    return true;
  };

  const reserveRect = (r: RectPt) => {
    occupiedRects.push(r);
  };

  // Track bare text cores of placed text fields so Stage 2 tight-row stacking only shrinks font when bare cores collide
  const placedTextFieldCores: RectPt[] = [];

  // Track rects claimed by checkboxes/radios and table cells so later stages don't double-detect their edges
  const claimedStructuralRects: RectPt[] = [];

  // Pre-inventory atomic table cells & static header/row label cells so Stage 4 (checkboxes/radios),
  // Stage 3 (table cells), and Stage 2 (writing lines) can all query same-cell & Row×Col context.
  const cellCandidates: TableCellCandidate[] = [];
  for (const r of enclosedRects) {
    const w = r.x2 - r.x1;
    const h = r.y2 - r.y1;
    if (w < 22 || h < 8.5) continue;
    if (w <= 24.5 && h <= 24.5 && w / h >= 0.72 && w / h <= 1.38) continue;
    if (w > pageW * 0.92 && h > pageH * 0.5) continue;

    const enclosesSmallerRect = enclosedRects.some(
      (inner) =>
        inner !== r &&
        inner.x1 >= r.x1 - 2 &&
        inner.x2 <= r.x2 + 2 &&
        inner.y1 >= r.y1 - 2 &&
        inner.y2 <= r.y2 + 2 &&
        rectArea(inner) < rectArea(r) * 0.85 &&
        inner.x2 - inner.x1 >= 18 &&
        inner.y2 - inner.y1 >= 8.0
    );
    if (enclosesSmallerRect) continue;

    const innerX1 = r.x1 + 1;
    const innerX2 = r.x2 - 1;
    const innerY1 = r.y1 + 1;
    const innerY2 = r.y2 - 1;
    const tokensInside = nonUnderscoreTokens.filter((t) => {
      const tokenW = Math.max(0.5, t.xMax - t.xMin);
      const tokenH = Math.max(0.5, t.yMax - t.yMin);
      const overlapX = Math.min(innerX2, t.xMax) - Math.max(innerX1, t.xMin);
      const overlapY = Math.min(innerY2, t.yMax) - Math.max(innerY1, t.yMin);
      if (overlapX <= 0 || overlapY <= 0) return false;
      return (overlapX >= 3 || overlapX >= tokenW * 0.35) && overlapY >= tokenH * 0.35;
    });

    cellCandidates.push({ x1: r.x1, y1: r.y1, x2: r.x2, y2: r.y2, w, h, tokensInside });
  }

  const cellHasInternalBlank = (cell: TableCellCandidate): boolean => {
    const yTop = cell.y1 + 4;
    const yBot = cell.y2 - 2;
    if (yBot <= yTop) return false;
    const cLeft = cell.x1 + 1;
    const cRight = cell.x2 - 1;
    for (const h of structuralHLines) {
      if (h.posPt <= yTop || h.posPt >= yBot) continue;
      const spanInside = Math.min(cRight, h.endPt) - Math.max(cLeft, h.startPt);
      if (spanInside >= 18) return true;
    }
    for (const u of underscoreLines) {
      const uY =
        u.baselineYPt !== undefined ? u.baselineYPt + (u.fontSizePt || 10) * 0.12 : u.posPt;
      if (uY <= cell.y1 + 3 || uY > cell.y2 + 0.5) continue;
      const spanInside = Math.min(cRight, u.endPt) - Math.max(cLeft, u.startPt);
      if (spanInside >= 18) return true;
    }
    return false;
  };

  const insetRectForTokenProbe = (r: RectPt, insetPt = 1): RectPt => {
    const w = r.x2 - r.x1;
    const h = r.y2 - r.y1;
    const dx = Math.min(insetPt, Math.max(0, (w - 0.5) * 0.5));
    const dy = Math.min(insetPt, Math.max(0, (h - 0.5) * 0.5));
    return {
      x1: r.x1 + dx,
      y1: r.y1 + dy,
      x2: r.x2 - dx,
      y2: r.y2 - dy,
    };
  };

  const rectOverlapsPrintedTokens = (rect: RectPt, list: PrintedToken[]): boolean =>
    list.some((t) => {
      const tokenW = Math.max(0.5, t.xMax - t.xMin);
      const tokenH = Math.max(0.5, t.yMax - t.yMin);
      const ovX = Math.min(rect.x2, t.xMax) - Math.max(rect.x1, t.xMin);
      const ovY = Math.min(rect.y2, t.yMax) - Math.max(rect.y1, t.yMin);
      return ovX > 0 && ovY > 0 && (ovX >= 2 || ovX >= tokenW * 0.25) && ovY >= tokenH * 0.25;
    });

  const filledLabelCells: Array<TableCellCandidate & { text: string }> = [];
  const fillableCells: Array<{
    cell: TableCellCandidate;
    cornerLabel?: string;
    openRect: RectPt;
    fontSizePt: number;
    isInlineLabeled?: boolean;
  }> = [];

  for (const cell of cellCandidates) {
    if (cell.tokensInside.length === 0) {
      const openRect: RectPt = {
        x1: cell.x1,
        y1: cell.y1,
        x2: cell.x2,
        y2: cell.y2,
      };
      if (rectOverlapsPrintedTokens(insetRectForTokenProbe(openRect), nonUnderscoreTokens)) {
        continue;
      }
      fillableCells.push({
        cell,
        openRect,
        fontSizePt: Math.max(8, Math.min(12, medianFontPt)),
      });
      continue;
    }

    // If a cell contains both printed text AND an internal writing line/underscore
    // (e.g. "Opened at / _____ psid (B)"), leave it unclaimed so Stage 2 places a tight
    // baseline-snapped field directly on the internal blank.
    if (cellHasInternalBlank(cell)) {
      continue;
    }

    const labelText = cell.tokensInside
      .slice()
      .sort((a, b) => a.yMin - b.yMin || a.xMin - b.xMin)
      .map((t) => t.text)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    const maxTokenY = Math.max(...cell.tokensInside.map((t) => t.yMax));
    const minTokenX = Math.min(...cell.tokensInside.map((t) => t.xMin));
    const avgTokenFont =
      cell.tokensInside.reduce((acc, t) => acc + t.fontSize, 0) / cell.tokensInside.length;
    const topBandLimit = cell.y1 + Math.min(20, cell.h * 0.48);
    const remainingH = cell.y2 - maxTokenY;

    const isTopLeftCornerLabeled =
      cell.h >= 22 &&
      maxTokenY <= topBandLimit &&
      remainingH >= 12 &&
      minTokenX <= cell.x1 + Math.max(24, cell.w * 0.35) &&
      labelText.length <= 64;

    if (isTopLeftCornerLabeled) {
      const openRect: RectPt = {
        x1: cell.x1,
        y1: maxTokenY + 1,
        x2: cell.x2,
        y2: cell.y2,
      };
      const probeRect = insetRectForTokenProbe(openRect);
      if (
        !rectOverlapsPrintedTokens(probeRect, cell.tokensInside) &&
        !rectOverlapsPrintedTokens(probeRect, nonUnderscoreTokens)
      ) {
        fillableCells.push({
          cell,
          cornerLabel: cleanLabelToBaseName(labelText),
          openRect,
          fontSizePt: Math.max(8, Math.min(12, Math.max(avgTokenFont + 1, medianFontPt))),
        });
      } else {
        filledLabelCells.push({ ...cell, text: cleanLabelToBaseName(labelText) });
      }
    } else {
      // Inline-labeled single-row prompt cell (e.g. "Contract Value: $", "Public Utilities Receipts #:")
      const minBaseline = Math.min(...cell.tokensInside.map((t) => t.baselineY));
      const maxBaseline = Math.max(...cell.tokensInside.map((t) => t.baselineY));
      const maxTokenX = Math.max(...cell.tokensInside.map((t) => t.xMax));
      const inlineStartX = maxTokenX + 2;
      const inlineEndX = cell.x2;
      const isInlineLabeledPromptCell =
        cell.h >= 8.5 &&
        cell.h <= 24 &&
        cell.w >= 60 &&
        maxBaseline - minBaseline <= 3 &&
        /(?:#:|[:$#])\s*$/.test(labelText) &&
        inlineEndX - inlineStartX >= 36;

      if (isInlineLabeledPromptCell) {
        const openRect: RectPt = {
          x1: inlineStartX,
          y1: cell.y1,
          x2: inlineEndX,
          y2: cell.y2,
        };
        const probeRect = insetRectForTokenProbe(openRect);
        if (
          !rectOverlapsPrintedTokens(probeRect, cell.tokensInside) &&
          !rectOverlapsPrintedTokens(probeRect, nonUnderscoreTokens)
        ) {
          fillableCells.push({
            cell,
            cornerLabel: cleanLabelToBaseName(labelText),
            openRect,
            fontSizePt: Math.max(8, Math.min(12, avgTokenFont || medianFontPt)),
            isInlineLabeled: true,
          });
        } else {
          filledLabelCells.push({ ...cell, text: cleanLabelToBaseName(labelText) });
        }
      } else {
        filledLabelCells.push({ ...cell, text: cleanLabelToBaseName(labelText) });
      }
    }
  }

  // Keep deduplicated marks visible to Stage 2 for unobstructed left-label search
  const detectedMarks: MarkCandidate[] = [];

  // =========================================================================
  // STAGE 4 (run early so small box borders aren't misread as table cells/lines):
  // Checkboxes & Radio Buttons
  // =========================================================================
  if (options.detectCheckboxesAndRadios) {
    const rawMarks: MarkCandidate[] = [];

    // 1. Small vector squares (7–24 pt, near 1:1)
    for (const r of enclosedRects) {
      const w = r.x2 - r.x1;
      const h = r.y2 - r.y1;
      if (w < 6.8 || w > 24.5 || h < 6.8 || h > 24.5) continue;
      const ratio = w / h;
      if (ratio < 0.72 || ratio > 1.38) continue;
      // Skip if meaningful printed text fills the square (e.g. a boxed number or letter)
      const hasTextInside = nonUnderscoreTokens.some((t) => {
        const cleaned = t.text.replace(/[☐□▢◻⬜○◯⚪\s]/g, '');
        if (!cleaned) return false;
        const tcx = (t.xMin + t.xMax) * 0.5;
        const tcy = (t.yMin + t.yMax) * 0.5;
        return tcx >= r.x1 + 1 && tcx <= r.x2 - 1 && tcy >= r.y1 + 1 && tcy <= r.y2 - 1;
      });
      if (hasTextInside) continue;
      rawMarks.push({
        kind: 'checkbox',
        sourceShape: 'square',
        sourceOrigin: 'vector',
        x1: r.x1,
        y1: r.y1,
        x2: r.x2,
        y2: r.y2,
        cx: (r.x1 + r.x2) * 0.5,
        cy: (r.y1 + r.y2) * 0.5,
        w,
        h,
      });
      claimedStructuralRects.push(r);
    }

    // 2. Small vector circles (7–24 pt)
    for (const c of vectorCircles) {
      const w = c.x2 - c.x1;
      const h = c.y2 - c.y1;
      const hasTextInside = nonUnderscoreTokens.some((t) => {
        const cleaned = t.text.replace(/[○◯⚪\s]/g, '');
        if (!cleaned) return false;
        const tcx = (t.xMin + t.xMax) * 0.5;
        const tcy = (t.yMin + t.yMax) * 0.5;
        return tcx >= c.x1 + 1 && tcx <= c.x2 - 1 && tcy >= c.y1 + 1 && tcy <= c.y2 - 1;
      });
      if (hasTextInside) continue;
      rawMarks.push({
        kind: 'radio',
        sourceShape: 'circle',
        sourceOrigin: 'vector',
        x1: c.x1,
        y1: c.y1,
        x2: c.x2,
        y2: c.y2,
        cx: (c.x1 + c.x2) * 0.5,
        cy: (c.y1 + c.y2) * 0.5,
        w,
        h,
      });
    }

    // 3. Inline Unicode glyphs & bracket patterns
    for (const im of inlineMarks) {
      rawMarks.push(im);
    }

    // 4. Small Excel / form-control image checkboxes (routed through dedup + canvas ink recentering)
    for (const img of imageMarks) {
      const w = img.x2 - img.x1;
      const h = img.y2 - img.y1;
      rawMarks.push({
        kind: 'checkbox',
        sourceShape: 'square',
        sourceOrigin: 'inline',
        isImageMark: true,
        x1: img.x1,
        y1: img.y1,
        x2: img.x2,
        y2: img.y2,
        cx: (img.x1 + img.x2) * 0.5,
        cy: (img.y1 + img.y2) * 0.5,
        w,
        h,
      });
    }

    // Deduplicate overlapping mark candidates:
    // Always prefer exact vector square/circle coordinates over inline text-run estimates;
    // between same-origin overlapping candidates, prefer radio circle if concentric.
    // Use per-axis center distance (<= 0.45 * minW / minH) + 0.45 area overlap so vertically
    // stacked padded Excel checkboxes (~26x17 pt spaced ~16.6 pt apart) are never merged.
    const marksOverlap = (a: MarkCandidate, b: MarkCandidate): boolean => {
      if (
        Math.abs(a.cx - b.cx) <= Math.min(a.w, b.w) * 0.45 &&
        Math.abs(a.cy - b.cy) <= Math.min(a.h, b.h) * 0.45
      ) {
        return true;
      }
      return rectsCollide(
        { x1: a.x1, y1: a.y1, x2: a.x2, y2: a.y2 },
        { x1: b.x1, y1: b.y1, x2: b.x2, y2: b.y2 },
        0.45
      );
    };
    const marks: MarkCandidate[] = [];
    for (const m of rawMarks) {
      const existingIdx = marks.findIndex((ex) => marksOverlap(ex, m));
      if (existingIdx === -1) {
        marks.push(m);
      } else {
        const existing = marks[existingIdx];
        if (m.sourceOrigin === 'vector' && existing.sourceOrigin !== 'vector') {
          marks[existingIdx] = m;
        } else if (
          m.sourceOrigin === existing.sourceOrigin &&
          m.kind === 'radio' &&
          existing.kind !== 'radio'
        ) {
          marks[existingIdx] = m;
        }
      }
    }

    // Refine deduplicated checkbox/radio marks against rendered canvas ink pixels
    await recenterMarksWithCanvasInk(page, vp, marks);
    detectedMarks.push(...marks);

    // Pair each mark with its nearest label
    for (const m of marks) {
      const found = findNearestMarkLabel(m, labels);
      if (found) {
        m.label = cleanLabelToBaseName(found.label.text);
        m.labelSide = found.side;
        m.labelBox = found.label;
      }
    }

    // Cluster radio groups:
    // (a) Compact enclosed option boxes (2..5 single-col or single-row marks inside a box <= 220x110 pt with no writing lines)
    // (b) Aligned nearby radio circles
    // (c) Aligned Yes/No (or True/False, etc.) checkbox pairs
    const visited = new Set<number>();
    const radioGroups: MarkCandidate[][] = [];
    const standaloneMarks: MarkCandidate[] = [];

    const compactOptionRects = enclosedRects
      .filter((r) => {
        const w = r.x2 - r.x1;
        const h = r.y2 - r.y1;
        return w >= 20 && w <= 220 && h >= 12 && h <= 110;
      })
      .sort((a, b) => rectArea(a) - rectArea(b));

    const rectHasInternalWritingLine = (r: RectPt): boolean => {
      const cLeft = r.x1 + 1;
      const cRight = r.x2 - 1;
      for (const hl of structuralHLines) {
        if (hl.posPt <= r.y1 + 3.5 || hl.posPt >= r.y2 - 3.5) continue;
        const span = Math.min(cRight, hl.endPt) - Math.max(cLeft, hl.startPt);
        if (span >= 18) return true;
      }
      for (const u of underscoreLines) {
        const uY =
          u.baselineYPt !== undefined ? u.baselineYPt + (u.fontSizePt || 10) * 0.12 : u.posPt;
        if (uY <= r.y1 + 2 || uY > r.y2 + 0.5) continue;
        const span = Math.min(cRight, u.endPt) - Math.max(cLeft, u.startPt);
        if (span >= 18) return true;
      }
      return false;
    };

    for (const box of compactOptionRects) {
      if (rectHasInternalWritingLine(box)) continue;
      const enclosedIndices: number[] = [];
      for (let i = 0; i < marks.length; i++) {
        const m = marks[i];
        if (
          m.cx >= box.x1 + 1 &&
          m.cx <= box.x2 - 1 &&
          m.cy >= box.y1 + 1 &&
          m.cy <= box.y2 - 1
        ) {
          enclosedIndices.push(i);
        }
      }
      if (enclosedIndices.length < 2 || enclosedIndices.length > 5) continue;
      if (enclosedIndices.some((idx) => visited.has(idx))) continue;

      const boxMarks = enclosedIndices.map((idx) => marks[idx]);
      const minCx = Math.min(...boxMarks.map((m) => m.cx));
      const maxCx = Math.max(...boxMarks.map((m) => m.cx));
      const minCy = Math.min(...boxMarks.map((m) => m.cy));
      const maxCy = Math.max(...boxMarks.map((m) => m.cy));
      const isSingleCol = maxCx - minCx <= 12;
      const isSingleRow = maxCy - minCy <= 10;
      if (!isSingleCol && !isSingleRow) continue;

      for (const idx of enclosedIndices) visited.add(idx);
      const group = boxMarks.slice().sort((a, b) => a.cy - b.cy || a.cx - b.cx);
      radioGroups.push(group);
    }

    const areRadioClusterNeighbors = (a: MarkCandidate, b: MarkCandidate): boolean => {
      const sameRow = Math.abs(a.cy - b.cy) <= 10 && Math.abs(a.cx - b.cx) <= 175;
      const sameCol = Math.abs(a.cx - b.cx) <= 10 && Math.abs(a.cy - b.cy) <= 34;
      if (!sameRow && !sameCol) return false;
      if (a.kind === 'radio' && b.kind === 'radio') return true;
      return isRadioPairLabels(a.label, b.label);
    };

    for (let i = 0; i < marks.length; i++) {
      if (visited.has(i)) continue;
      // BFS cluster
      const queue = [i];
      const clusterIndices: number[] = [];
      visited.add(i);
      while (queue.length > 0) {
        const cur = queue.shift()!;
        clusterIndices.push(cur);
        for (let j = 0; j < marks.length; j++) {
          if (visited.has(j)) continue;
          if (areRadioClusterNeighbors(marks[cur], marks[j])) {
            visited.add(j);
            queue.push(j);
          }
        }
      }

      if (clusterIndices.length >= 2) {
        const group = clusterIndices
          .map((idx) => marks[idx])
          .sort((a, b) => a.cy - b.cy || a.cx - b.cx);
        radioGroups.push(group);
      } else {
        standaloneMarks.push(marks[i]);
      }
    }

    const oversizeFactor = 1 + Math.max(0, options.borderlessOversizePct) / 100;

    const buildMarkRect = (m: MarkCandidate): RectPt => {
      const side = Math.max(m.w, m.h) * oversizeFactor;
      const clampedSide = Math.max(9, Math.min(34, side));
      const x1 = Math.max(1, Math.min(pageW - clampedSide - 1, m.cx - clampedSide * 0.5));
      const y1 = Math.max(1, Math.min(pageH - clampedSide - 1, m.cy - clampedSide * 0.5));
      return { x1, y1, x2: x1 + clampedSide, y2: y1 + clampedSide };
    };

    // Emit grouped radio buttons
    for (const group of radioGroups) {
      // Infer group question label (to the left of the first option or just above it)
      const first = group[0];
      let groupPromptLabel: string | undefined;
      for (const lbl of labels) {
        const isOptionLbl = group.some((g) => g.labelBox === lbl);
        if (isOptionLbl) continue;
        // Left of first option on same row
        const lblMidY = (lbl.yMin + lbl.yMax) * 0.5;
        if (
          Math.abs(lblMidY - first.cy) <= 12 &&
          lbl.xMax <= first.x1 + 2 &&
          first.x1 - lbl.xMax <= 140
        ) {
          groupPromptLabel = lbl.text;
          break;
        }
        // Directly above first option
        if (
          first.y1 - lbl.yMax >= 1 &&
          first.y1 - lbl.yMax <= 22 &&
          Math.abs(lbl.xMin - first.x1) <= 45
        ) {
          groupPromptLabel = lbl.text;
        }
      }

      const optionLabelSet = new Set(
        group
          .map((g) => (g.label ? g.label.toLowerCase() : ''))
          .filter(Boolean)
      );
      const tableCtx = getTableContextForPoint(
        first.cx,
        first.cy,
        cellCandidates,
        filledLabelCells,
        pageW,
        optionLabelSet
      );
      const composedGroupLabel = tableCtx.cell
        ? composeFieldLabelParts([
            tableCtx.rowLabel,
            tableCtx.colHeader,
            tableCtx.cellPrompt || groupPromptLabel,
          ])
        : cleanLabelToBaseName(groupPromptLabel);

      const validMembers = group
        .map((m) => ({ mark: m, rect: buildMarkRect(m) }))
        .filter(({ rect }) => canPlaceRect(rect, 0.25));
      if (validMembers.length === 0) continue;

      const rawGroupLabel = composedGroupLabel || groupPromptLabel;
      const sectionBanner = findNearestSectionBannerAbove(
        first.cx,
        first.y1,
        labels,
        enclosedRects,
        structuralHLines,
        pageW,
        medianFontPt,
        pageH
      );
      const groupAnnotations: PdfAnnotation[] = [];
      const groupRect: RectPt = {
        x1: Math.min(...validMembers.map((v) => v.rect.x1)),
        y1: Math.min(...validMembers.map((v) => v.rect.y1)),
        x2: Math.max(...validMembers.map((v) => v.rect.x2)),
        y2: Math.max(...validMembers.map((v) => v.rect.y2)),
      };

      const usedExportValues = new Set<string>();
      validMembers.forEach(({ mark, rect }, idx) => {
        const rawExport = toFriendlyFieldName(mark.label, `Option_${idx + 1}`);
        let exportVal = rawExport;
        let expSuffix = 2;
        while (usedExportValues.has(exportVal.toLowerCase())) {
          exportVal = `${rawExport}_${expSuffix}`;
          expSuffix += 1;
        }
        usedExportValues.add(exportVal.toLowerCase());

        reserveRect(rect);
        const annot: PdfAnnotation = {
          id: `form-rec-${createdAtBase}-${pageNumber}-rad-${seqId++}`,
          type: 'form-radio',
          pageNumber,
          x: rect.x1 / pageW,
          y: rect.y1 / pageH,
          width: (rect.x2 - rect.x1) / pageW,
          height: (rect.y2 - rect.y1) / pageH,
          fieldName: '',
          text: '',
          style: { ...toolStyles.radioStyle },
          formField: {
            mappingName: '',
            mappingNameAutoSync: true,
            exportValue: exportVal,
            checked: false,
            defaultChecked: false,
            markStyle: mark.sourceShape === 'square' ? 'check' : 'circle',
            tooltip: composedGroupLabel
              ? `${composedGroupLabel}: ${mark.label || exportVal}`
              : mark.label || undefined,
          },
          createdAt: createdAtBase + seqId,
        };
        created.push(annot);
        groupAnnotations.push(annot);
      });

      pendingNamingEntries.push({
        annotations: groupAnnotations,
        fallbackPrefix: 'RadioGroup',
        rawBaseName: rawGroupLabel || '',
        baseName: toFriendlyFieldName(rawGroupLabel, 'RadioGroup', 64),
        rect: groupRect,
        labelXMin: first.x1,
        sectionBanner,
        tablePrefix:
          tableCtx.cell && (tableCtx.rowLabel || tableCtx.colHeader)
            ? composeFieldLabelParts([tableCtx.rowLabel, tableCtx.colHeader])
            : undefined,
      });
    }

    // Emit standalone checkboxes (and standalone single circles as checkboxes/radios)
    for (const m of standaloneMarks) {
      const rect = buildMarkRect(m);
      if (!canPlaceRect(rect, 0.25)) continue;
      reserveRect(rect);

      const tableCtx = getTableContextForPoint(
        m.cx,
        m.cy,
        cellCandidates,
        filledLabelCells,
        pageW
      );
      const composedMarkLabel = tableCtx.cell
        ? composeFieldLabelParts([
            tableCtx.rowLabel,
            tableCtx.colHeader,
            tableCtx.cellPrompt,
            m.label,
          ])
        : m.label;

      const isRadio = m.kind === 'radio';
      const fallbackPrefix = isRadio ? 'Radio' : 'CheckBox';
      const rawMarkLabel = composedMarkLabel || m.label;
      const sectionBanner = findNearestSectionBannerAbove(
        m.cx,
        m.y1,
        labels,
        enclosedRects,
        structuralHLines,
        pageW,
        medianFontPt,
        pageH
      );

      const annot: PdfAnnotation = {
        id: `form-rec-${createdAtBase}-${pageNumber}-${isRadio ? 'rad' : 'chk'}-${seqId++}`,
        type: isRadio ? 'form-radio' : 'form-checkbox',
        pageNumber,
        x: rect.x1 / pageW,
        y: rect.y1 / pageH,
        width: (rect.x2 - rect.x1) / pageW,
        height: (rect.y2 - rect.y1) / pageH,
        fieldName: '',
        text: '',
        style: isRadio ? { ...toolStyles.radioStyle } : { ...toolStyles.checkboxStyle },
        formField: {
          mappingName: '',
          mappingNameAutoSync: true,
          exportValue: isRadio ? toFriendlyFieldName(m.label, 'Option_1') : 'Yes',
          checked: false,
          defaultChecked: false,
          markStyle: isRadio && m.sourceShape === 'circle' ? 'circle' : 'check',
          tooltip: composedMarkLabel || m.label || undefined,
        },
        createdAt: createdAtBase + seqId,
      };
      created.push(annot);
      pendingNamingEntries.push({
        annotations: [annot],
        fallbackPrefix,
        rawBaseName: rawMarkLabel || '',
        baseName: toFriendlyFieldName(rawMarkLabel, fallbackPrefix, 64),
        rect,
        labelXMin: m.labelBox?.xMin ?? rect.x1,
        sectionBanner,
        tablePrefix:
          tableCtx.cell && (tableCtx.rowLabel || tableCtx.colHeader)
            ? composeFieldLabelParts([tableCtx.rowLabel, tableCtx.colHeader])
            : undefined,
      });
    }
  }

  // =========================================================================
  // STAGE 3: Table Cells & Boxed Regions → Inset form-textfield (with Multiline)
  // =========================================================================
  if (options.detectTableCells) {
    // Record ALL detected atomic table cells (including filled label cells and cells with internal blanks)
    // so Stage 2's isCellEdge skips every table grid border and never spawns phantom writing-line fields.
    for (const cell of cellCandidates) {
      claimedStructuralRects.push({ x1: cell.x1, y1: cell.y1, x2: cell.x2, y2: cell.y2 });
    }

    // Track row numbering per column header for multi-row tables (Row1_Date, Row2_Date, ...)
    const columnKey = (c: { x1: number; x2: number }) =>
      `${Math.round(c.x1 / 4)}_${Math.round(c.x2 / 4)}`;
    const fillableByColumn = new Map<string, typeof fillableCells>();
    for (const item of fillableCells) {
      const key = columnKey(item.cell);
      const list = fillableByColumn.get(key) || [];
      list.push(item);
      fillableByColumn.set(key, list);
    }
    fillableByColumn.forEach((list) => list.sort((a, b) => a.cell.y1 - b.cell.y1));

    for (const item of fillableCells) {
      const { cell, cornerLabel, openRect, fontSizePt } = item;

      if (!canPlaceRect(openRect, 0.25)) continue;

      let inferredLabel = cornerLabel;
      let cellLabelXMin: number | undefined;
      let cellTablePrefix: string | undefined;
      const cellTableCtx = getTableContextForPoint(
        (cell.x1 + cell.x2) * 0.5,
        (cell.y1 + cell.y2) * 0.5,
        cellCandidates,
        filledLabelCells,
        pageW
      );
      if (cellTableCtx.rowLabel || cellTableCtx.colHeader) {
        cellTablePrefix = composeFieldLabelParts([cellTableCtx.rowLabel, cellTableCtx.colHeader]);
      }
      if (!inferredLabel) {
        if (cellTableCtx.rowLabel && cellTableCtx.colHeader) {
          inferredLabel = composeFieldLabelParts([cellTableCtx.rowLabel, cellTableCtx.colHeader]);
        } else if (cellTableCtx.colHeader) {
          const colList = fillableByColumn.get(columnKey(cell)) || [];
          const rowIdx = colList.indexOf(item) + 1;
          inferredLabel =
            colList.length > 1 ? `Row${rowIdx}_${cellTableCtx.colHeader}` : cellTableCtx.colHeader;
        } else if (cellTableCtx.rowLabel) {
          inferredLabel = cellTableCtx.rowLabel;
        }
      }
      if (!inferredLabel) {
        // Nearest printed label outside the box (left, below, above, or right)
        const outsideRes = findLabelForWritingLine(cell.x1, cell.x2, cell.y2, labels, {
          vLines: structuralVLines,
          hBlanks: underscoreLines,
          marks: detectedMarks,
        });
        if (outsideRes.label) {
          inferredLabel = composeFieldLabelParts([outsideRes.label.text, outsideRes.unitSuffix]);
          cellLabelXMin = outsideRes.label.xMin;
        }
      }

      const openW = openRect.x2 - openRect.x1;
      const openH = openRect.y2 - openRect.y1;
      const isMultiline = !item.isInlineLabeled && openH >= Math.max(20, fontSizePt * 1.9);
      let placedRect: RectPt = openRect;
      if (!isMultiline && !item.isInlineLabeled) {
        const calibratedHeightPt = computeBoxHeightPtForAutoMaxFont(
          Math.round(fontSizePt),
          getEffectiveFieldBorderWidthPt(toolStyles.textFieldStyle)
        );
        if (openH > calibratedHeightPt + 2) {
          const midY = (openRect.y1 + openRect.y2) * 0.5;
          let y1 = Math.max(cell.y1, midY - calibratedHeightPt * 0.5);
          let y2 = Math.min(cell.y2, y1 + calibratedHeightPt);
          if (y2 - y1 < calibratedHeightPt) {
            y1 = Math.max(cell.y1, y2 - calibratedHeightPt);
          }
          placedRect = {
            x1: openRect.x1,
            y1,
            x2: openRect.x2,
            y2,
          };
        }
      }
      const placedW = placedRect.x2 - placedRect.x1;
      const placedH = placedRect.y2 - placedRect.y1;
      const cellTextAlign: 'left' | 'center' | 'right' =
        item.isInlineLabeled ? 'left' : openW < 90 ? 'center' : 'left';
      const sectionBanner = findNearestSectionBannerAbove(
        (cell.x1 + cell.x2) * 0.5,
        cell.y1,
        labels,
        enclosedRects,
        structuralHLines,
        pageW,
        medianFontPt,
        pageH
      );

      reserveRect(openRect);
      placedTextFieldCores.push({
        x1: placedRect.x1,
        y1: placedRect.y1,
        x2: placedRect.x2,
        y2: placedRect.y2,
      });
      const annot: PdfAnnotation = {
        id: `form-rec-${createdAtBase}-${pageNumber}-cell-${seqId++}`,
        type: 'form-textfield',
        pageNumber,
        x: placedRect.x1 / pageW,
        y: placedRect.y1 / pageH,
        width: placedW / pageW,
        height: placedH / pageH,
        fieldName: '',
        text: '',
        style: {
          ...toolStyles.textFieldStyle,
          fontSize: Math.round(fontSizePt),
          textAlign: cellTextAlign,
        },
        formField: {
          mappingName: '',
          mappingNameAutoSync: true,
          multiline: isMultiline,
          shrinkToFit: true,
          scrollLongText: false,
          tooltip: inferredLabel || undefined,
        },
        createdAt: createdAtBase + seqId,
      };
      created.push(annot);
      pendingNamingEntries.push({
        annotations: [annot],
        fallbackPrefix: 'Cell',
        rawBaseName: inferredLabel || '',
        baseName: toFriendlyFieldName(inferredLabel, 'Cell', 64),
        rect: placedRect,
        labelXMin: cellLabelXMin ?? cell.x1,
        sectionBanner,
        tablePrefix: cellTablePrefix,
        tableColKey: columnKey(cell),
      });
    }
  }

  // =========================================================================
  // STAGE 2: Writing Lines & Underscore Runs → Baseline-Snapped form-textfield
  // =========================================================================
  if (options.detectTextFields) {
    interface LineCandidate {
      startPt: number;
      endPt: number;
      posPt: number;
      isUnderscore: boolean;
      sourceFontPt?: number;
      origin?: VectorLineSnapTarget['origin'];
      baselineYPt?: number;
      thicknessPt?: number;
      resolvedLabelBaselineY?: number;
    }

    // Check structural line borders against ALL atomic enclosedRects (w >= 22 && h >= 8.5)
    // in addition to claimedStructuralRects so container/mixed-content box edges never spawn text fields.
    const cellEdgeRects: RectPt[] = [
      ...claimedStructuralRects,
      ...enclosedRects.filter((r) => r.x2 - r.x1 >= 22 && r.y2 - r.y1 >= 8.5),
    ];

    const rawLineCandidates: LineCandidate[] = [];

    for (const h of structuralHLines) {
      const len = h.endPt - h.startPt;
      if (len < 18) continue;
      // Skip thick horizontal divider bars
      if ((h.thicknessPt ?? 0) >= 1.6 && len >= pageW * 0.45) continue;
      // Skip lines that are top/bottom borders of any atomic table cell, container box, or checkbox
      // (Internal writing lines sitting inside a cell, not within 3.5 pt of r.y1/r.y2, are kept)
      const isCellEdge = cellEdgeRects.some((r) => {
        const onTopOrBottomBorder =
          Math.abs(h.posPt - r.y1) <= 3.5 || Math.abs(h.posPt - r.y2) <= 3.5;
        if (!onTopOrBottomBorder) return false;
        const overlapX = Math.min(h.endPt, r.x2) - Math.max(h.startPt, r.x1);
        return overlapX >= Math.min(len, r.x2 - r.x1) * 0.65;
      });
      if (isCellEdge) continue;
      rawLineCandidates.push({
        startPt: h.startPt,
        endPt: h.endPt,
        posPt: h.posPt,
        isUnderscore: false,
        origin: h.origin,
        baselineYPt: h.baselineYPt,
        thicknessPt: h.thicknessPt,
      });
    }

    for (const u of underscoreLines) {
      const len = u.endPt - u.startPt;
      if (len < 18) continue;
      rawLineCandidates.push({
        startPt: u.startPt,
        endPt: u.endPt,
        posPt: u.baselineYPt !== undefined ? u.baselineYPt + (u.fontSizePt || 10) * 0.12 : u.posPt,
        isUnderscore: true,
        sourceFontPt: u.fontSizePt,
        origin: u.origin ?? 'line-equiv-text',
        baselineYPt: u.baselineYPt,
        thicknessPt: u.thicknessPt,
      });
    }

    // Clip/split Stage 2 writing lines at structural vertical dividers crossing the row
    // so a Stage 2 writing-line field never crosses a vertical border.
    const lineCandidates: LineCandidate[] = [];
    for (const cand of rawLineCandidates) {
      const rawDividers = structuralVLines
        .filter(
          (vl) =>
            vl.startPt <= cand.posPt + 2 &&
            vl.endPt >= cand.posPt - 10 &&
            vl.posPt > cand.startPt + 6 &&
            vl.posPt < cand.endPt - 6
        )
        .map((vl) => vl.posPt)
        .sort((a, b) => a - b);

      if (rawDividers.length === 0) {
        lineCandidates.push(cand);
        continue;
      }

      const dividers: number[] = [];
      for (const x of rawDividers) {
        if (dividers.length === 0 || x - dividers[dividers.length - 1] > 2) {
          dividers.push(x);
        }
      }

      let curStart = cand.startPt;
      for (const divX of dividers) {
        const subEnd = divX;
        if (subEnd - curStart >= 18) {
          lineCandidates.push({
            ...cand,
            startPt: curStart,
            endPt: subEnd,
          });
        }
        curStart = divX;
      }
      if (cand.endPt - curStart >= 18) {
        lineCandidates.push({
          ...cand,
          startPt: curStart,
          endPt: cand.endPt,
        });
      }
    }

    // Sort top-to-bottom, left-to-right
    lineCandidates.sort((a, b) => a.posPt - b.posPt || a.startPt - b.startPt);

    // Resolve adjacent printed label baselines for native vector writing lines, then propagate
    // across same-row vector writing lines (posPt within ±1.5 pt) so unlabeled sibling blanks
    // share the row's label baseline.
    for (const lc of lineCandidates) {
      if (lc.isUnderscore) continue;
      const adjY = resolveVectorLineLabelBaselineY(lc.startPt, lc.endPt, lc);
      if (adjY !== null) {
        lc.resolvedLabelBaselineY = adjY;
      }
    }
    for (const lc of lineCandidates) {
      if (lc.isUnderscore || lc.resolvedLabelBaselineY !== undefined) continue;
      const thickness = lc.thicknessPt || 1;
      const topEdgeY = lc.posPt - thickness / 2;
      let bestPeerDist = Infinity;
      let bestPeerBaselineY: number | undefined;
      for (const peer of lineCandidates) {
        if (peer === lc || peer.isUnderscore || peer.resolvedLabelBaselineY === undefined) continue;
        if (Math.abs(peer.posPt - lc.posPt) > 1.5) continue;
        const clampedPeerY = Math.min(peer.resolvedLabelBaselineY, topEdgeY - 0.5);
        const delta = topEdgeY - clampedPeerY;
        if (delta < 0.5 || delta > 4.5) continue;
        const horizDist = Math.max(0, lc.startPt - peer.endPt, peer.startPt - lc.endPt);
        if (horizDist < bestPeerDist) {
          bestPeerDist = horizDist;
          bestPeerBaselineY = clampedPeerY;
        }
      }
      if (bestPeerBaselineY !== undefined) {
        lc.resolvedLabelBaselineY = bestPeerBaselineY;
      }
    }

    const labelSearchObstructions: LabelSearchObstructions = {
      vLines: structuralVLines,
      hBlanks: lineCandidates,
      marks: detectedMarks,
    };

    // Identify multi-field container boxes (2+ internal writing lines each having a distinct non-unit same-row label,
    // e.g. Location / Use / Serial # / Manufacturer / Model / Size) so above-row labels aren't prepended across fields,
    // while shared-prompt multi-line boxes (e.g. Remarks: + unlabeled follow-up lines) still inherit their prompt.
    const multiFieldContainerCells = new Set<TableCellCandidate>();
    for (const cell of cellCandidates) {
      const distinctSameRowLabels = new Set<string>();
      for (const lc of lineCandidates) {
        if (lc.posPt <= cell.y1 + 2 || lc.posPt > cell.y2 + 1) continue;
        if (!lc.isUnderscore && (Math.abs(lc.posPt - cell.y1) <= 3.5 || Math.abs(lc.posPt - cell.y2) <= 3.5)) {
          continue;
        }
        const spanInside = Math.min(cell.x2 - 1, lc.endPt) - Math.max(cell.x1 + 1, lc.startPt);
        if (spanInside < 18) continue;

        let sameRowLabel: string | undefined;
        const inlineToks = nonUnderscoreTokens.filter((t) => {
          const d = lc.posPt - t.baselineY;
          if (d < -4 || d > 6) return false;
          const ov = Math.min(lc.endPt, t.xMax) - Math.max(lc.startPt, t.xMin);
          return ov > 2;
        });
        if (inlineToks.length > 0) {
          const inlineText = cleanLabelToBaseName(
            inlineToks
              .slice()
              .sort((a, b) => a.xMin - b.xMin)
              .map((t) => t.text)
              .join(' ')
          );
          if (inlineText && !isUnitOnlyLabel(inlineText)) {
            sameRowLabel = inlineText.toLowerCase();
          }
        }
        if (!sameRowLabel) {
          const res = findLabelForWritingLine(
            lc.startPt,
            lc.endPt,
            lc.posPt,
            labels,
            labelSearchObstructions
          );
          if (res.side === 'left' && res.label && !isUnitOnlyLabel(res.label.text)) {
            const cleaned = cleanLabelToBaseName(res.label.text);
            if (cleaned) sameRowLabel = cleaned.toLowerCase();
          }
        }
        if (sameRowLabel) {
          distinctSameRowLabels.add(sameRowLabel);
          if (distinctSameRowLabels.size >= 2) {
            multiFieldContainerCells.add(cell);
            break;
          }
        }
      }
    }

    const findOverlappingPrintedTokens = (rect: RectPt): PrintedToken[] =>
      nonUnderscoreTokens.filter((t) => {
        const tokenH = Math.max(0.5, t.yMax - t.yMin);
        const ovX = Math.min(rect.x2, t.xMax) - Math.max(rect.x1, t.xMin);
        const ovY = Math.min(rect.y2, t.yMax) - Math.max(rect.y1, t.yMin);
        return ovX >= 3 && ovY >= tokenH * 0.3;
      });

    for (const cand of lineCandidates) {
      const normY = cand.posPt / pageH;
      // Filter decorative header/footer divider bars
      if (normY < 0.06 || normY > 0.94) continue;

      let lineStart = cand.startPt;
      let lineEnd = cand.endPt;

      // Check for printed text sitting directly ON TOP of this horizontal line (underlined heading / inline label)
      const tokensOnLine = nonUnderscoreTokens.filter((t) => {
        const baselineDelta = cand.posPt - t.baselineY;
        const onThisBaseline = baselineDelta >= -4 && baselineDelta <= 6;
        if (!onThisBaseline) return false;
        const overlap = Math.min(lineEnd, t.xMax) - Math.max(lineStart, t.xMin);
        return overlap > 2;
      });

      let inlinePrefixLabel: string | undefined;
      let inlineUnitSuffix: string | undefined;
      if (tokensOnLine.length > 0) {
        let coveredSpan = 0;
        let minTokenX = lineEnd;
        let maxTokenX = lineStart;
        for (const t of tokensOnLine) {
          const ovStart = Math.max(lineStart, t.xMin);
          const ovEnd = Math.min(lineEnd, t.xMax);
          if (ovEnd > ovStart) {
            coveredSpan += ovEnd - ovStart;
          }
          if (t.xMin < minTokenX) minTokenX = t.xMin;
          if (t.xMax > maxTokenX) maxTokenX = t.xMax;
        }
        const totalLen = lineEnd - lineStart;
        const leftEnd = minTokenX - 4;
        const rightStart = maxTokenX + 4;
        const leftSpan = leftEnd - lineStart;
        const rightSpan = lineEnd - rightStart;

        const spanOverlapsText = (sx: number, ex: number): boolean =>
          nonUnderscoreTokens.some((t) => {
            const baselineDelta = cand.posPt - t.baselineY;
            if (baselineDelta < -4 || baselineDelta > 6) return false;
            const ov = Math.min(ex, t.xMax) - Math.max(sx, t.xMin);
            return ov > 2;
          });

        const leftValid = leftSpan >= 18 && !spanOverlapsText(lineStart, leftEnd);
        const rightValid = rightSpan >= 18 && !spanOverlapsText(rightStart, lineEnd);

        // If a structural line is >= 45% covered by text (underlined heading) or neither side has >= 18pt blank -> skip
        if ((!cand.isUnderscore && coveredSpan / totalLen >= 0.45) || (!leftValid && !rightValid)) {
          continue;
        }

        const sortedTokensText = tokensOnLine
          .slice()
          .sort((a, b) => a.xMin - b.xMin)
          .map((t) => t.text)
          .join(' ');

        if (leftValid && (!rightValid || leftSpan > rightSpan)) {
          // Blank sits to the left of the inline text (e.g. "_____ psid")
          lineEnd = leftEnd;
        } else {
          // Blank sits to the right of the inline label (e.g. "Date: _____")
          lineStart = rightStart;
        }

        if (isUnitOnlyLabel(sortedTokensText)) {
          inlineUnitSuffix = cleanLabelToBaseName(sortedTokensText, 48);
        } else {
          inlinePrefixLabel = sortedTokensText;
        }
      }

      const finalWidthPt = lineEnd - lineStart;
      if (finalWidthPt < 18) continue;

      // Pair with nearest label (unobstructed left up to 130 pt, below, above, or right-side unit/suffix)
      const labelResult = findLabelForWritingLine(
        lineStart,
        lineEnd,
        cand.posPt,
        labels,
        labelSearchObstructions
      );
      const pairedLabel = labelResult.label;
      const unitSuffix = inlineUnitSuffix || labelResult.unitSuffix;
      const localPrompt =
        inlinePrefixLabel || (pairedLabel && !isUnitOnlyLabel(pairedLabel.text) ? pairedLabel.text : undefined);
      const hasSameRowLeftOrInlineLabel = Boolean(
        inlinePrefixLabel ||
          (pairedLabel && labelResult.side === 'left' && !isUnitOnlyLabel(pairedLabel.text))
      );

      // Query same-cell & Row×Col context if this writing line sits inside a non-container table cell.
      // Skip cellPrompt whenever the line already has its own non-unit same-row left/inline label.
      const tableCtx = getTableContextForPoint(
        (lineStart + lineEnd) * 0.5,
        cand.posPt - 3,
        cellCandidates,
        filledLabelCells,
        pageW,
        undefined,
        {
          ignoredCells: multiFieldContainerCells,
          skipCellPrompt: hasSameRowLeftOrInlineLabel,
        }
      );

      const resolvedLabelText = tableCtx.cell
        ? composeFieldLabelParts([
            tableCtx.rowLabel,
            tableCtx.colHeader,
            hasSameRowLeftOrInlineLabel ? undefined : tableCtx.cellPrompt,
            localPrompt,
            unitSuffix,
          ])
        : composeFieldLabelParts([localPrompt, unitSuffix]) ||
          cleanLabelToBaseName(pairedLabel?.text);

      // Skip decorative full-width horizontal divider bars (>85% page width with no adjacent label)
      if (!cand.isUnderscore && finalWidthPt / pageW > 0.85 && !resolvedLabelText) {
        continue;
      }
      // Allow short lines & underscore runs (18–35 pt) only when paired with an adjacent label;
      // keep requiring >= 36 pt for unlabeled standalone lines.
      if (finalWidthPt < 36 && !resolvedLabelText) {
        continue;
      }

      // Font-size priority for Stage 2 writing lines (never pull from tiny helper captions below or oversized banners above):
      // 1. Same-row left label ending in ':'
      // 2. Same-row left or right non-caption label
      // 3. Page medianFontPt
      const isRowSpanUnobstructed = (fromX: number, toX: number): boolean => {
        const spanL = fromX + 2;
        const spanR = toX - 2;
        if (spanR <= spanL) return true;
        for (const v of structuralVLines) {
          if (v.posPt <= spanL || v.posPt >= spanR) continue;
          if (v.startPt <= cand.posPt + 3 && v.endPt >= cand.posPt - 9) return false;
        }
        for (const m of detectedMarks) {
          if (Math.abs(m.cy - (cand.posPt - 4)) > 10) continue;
          if (m.cx > spanL && m.cx < spanR) return false;
        }
        return true;
      };

      const isCaptionOrBannerLabel = (lbl: PrintedLabel): boolean => {
        const txt = lbl.text.trim();
        if (!txt) return true;
        if (isSectionBannerLabel(lbl, medianFontPt, pageH)) return true;
        if (/^\([^)]+\)$/.test(txt) && lbl.fontSize < medianFontPt * 0.9) return true;
        if (lbl.fontSize < medianFontPt * 0.72) return true;
        return false;
      };

      const resolveStage2BaseFontPt = (): number => {
        const leftInlineToks = tokensOnLine.filter((t) => t.xMax <= lineStart + 6);
        const leftInlineStr = leftInlineToks
          .slice()
          .sort((a, b) => a.xMin - b.xMin)
          .map((t) => t.text)
          .join(' ')
          .trim();
        const leftInlineFontPt =
          leftInlineToks.length > 0 ? Math.max(...leftInlineToks.map((t) => t.fontSize)) : undefined;

        // Priority 1: Same-row left label ending in ':'
        if (leftInlineStr && /:\s*$/.test(leftInlineStr) && leftInlineFontPt) {
          return leftInlineFontPt;
        }
        if (
          pairedLabel &&
          labelResult.side === 'left' &&
          /:\s*$/.test(pairedLabel.text.trim())
        ) {
          return pairedLabel.fontSize;
        }
        let bestColonLeft: { fontSize: number; gap: number } | null = null;
        for (const lbl of labels) {
          if (Math.abs(lbl.baselineY - cand.posPt) > Math.max(9, lbl.fontSize * 0.9)) continue;
          const gap = lineStart - lbl.xMax;
          if (gap < -6 || gap > 130) continue;
          if (gap > 6 && !isRowSpanUnobstructed(lbl.xMax, lineStart)) continue;
          if (!/:\s*$/.test(lbl.text.trim())) continue;
          const g = Math.max(0, gap);
          if (!bestColonLeft || g < bestColonLeft.gap) {
            bestColonLeft = { fontSize: lbl.fontSize, gap: g };
          }
        }
        if (bestColonLeft) return bestColonLeft.fontSize;

        // Priority 2: Same-row left or right non-caption label
        if (leftInlineStr && leftInlineFontPt && leftInlineFontPt >= medianFontPt * 0.72) {
          return leftInlineFontPt;
        }
        if (
          pairedLabel &&
          (labelResult.side === 'left' || labelResult.side === 'right') &&
          !isCaptionOrBannerLabel(pairedLabel)
        ) {
          return pairedLabel.fontSize;
        }
        let bestSameRowLabel: { fontSize: number; gap: number } | null = null;
        for (const lbl of labels) {
          if (isCaptionOrBannerLabel(lbl)) continue;
          const leftGap = lineStart - lbl.xMax;
          if (
            Math.abs(lbl.baselineY - cand.posPt) <= Math.max(9, lbl.fontSize * 0.9) &&
            leftGap >= -6 &&
            leftGap <= 130 &&
            (leftGap <= 6 || isRowSpanUnobstructed(lbl.xMax, lineStart))
          ) {
            const g = Math.max(0, leftGap);
            if (!bestSameRowLabel || g < bestSameRowLabel.gap) {
              bestSameRowLabel = { fontSize: lbl.fontSize, gap: g };
            }
          }
          const lblMidY = (lbl.yMin + lbl.yMax) * 0.5;
          const rightGap = lbl.xMin - lineEnd;
          if (
            Math.abs(lblMidY - (cand.posPt - 4)) <= 10 &&
            rightGap >= -4 &&
            rightGap <= 32 &&
            (rightGap <= 6 || isRowSpanUnobstructed(lineEnd, lbl.xMin))
          ) {
            const g = Math.max(0, rightGap) + 4;
            if (!bestSameRowLabel || g < bestSameRowLabel.gap) {
              bestSameRowLabel = { fontSize: lbl.fontSize, gap: g };
            }
          }
        }
        if (bestSameRowLabel) return bestSameRowLabel.fontSize;

        // Priority 3: Page medianFontPt (ignore labels strictly below or oversized banners above)
        return medianFontPt;
      };

      let nearbyFontPt = Math.max(8, Math.min(13, resolveStage2BaseFontPt()));
      const adjLabelBaselineY = cand.isUnderscore
        ? null
        : (resolveVectorLineLabelBaselineY(lineStart, lineEnd, cand) ??
          cand.resolvedLabelBaselineY ??
          null);
      const probeTargetBaselineY = resolveWritingLineTargetBaselineY(
        cand,
        nearbyFontPt,
        toolStyles.textFieldStyle.fontFamily,
        toolStyles.textFieldStyle.fontWeight,
        toolStyles.textFieldStyle.fontStyle,
        adjLabelBaselineY
      );

      // Check vertical cap-height clearance from targetBaselineY up to any printed text token's ink bottom
      // (t.baselineY + t.fontSize * 0.15) or existing field text ink bottom overlapping [lineStart, lineEnd].
      // Only shrink nearbyFontPt when actual cap height (fontPt * 0.72) genuinely collides with ink above.
      let availCapH = Infinity;
      for (const t of nonUnderscoreTokens) {
        const ovX = Math.min(lineEnd, t.xMax) - Math.max(lineStart, t.xMin);
        if (ovX < 3) continue;
        // Ignore tokens on the same baseline (already handled by tokensOnLine) or below the line
        if (probeTargetBaselineY - t.baselineY <= 6) continue;
        const tokenInkBottomY = t.baselineY + t.fontSize * 0.15;
        if (tokenInkBottomY >= probeTargetBaselineY) continue;
        const capClearance = probeTargetBaselineY - tokenInkBottomY;
        if (capClearance < availCapH) availCapH = capClearance;
      }
      for (const core of placedTextFieldCores) {
        const ovX = Math.min(lineEnd, core.x2) - Math.max(lineStart, core.x1);
        if (ovX < 3) continue;
        // Ignore same-line duplicates so canPlaceRect skips them cleanly
        if (core.y2 >= probeTargetBaselineY - 3) continue;
        const capClearance = probeTargetBaselineY - core.y2;
        if (capClearance < availCapH) availCapH = capClearance;
      }
      if (availCapH < nearbyFontPt * 0.72) {
        nearbyFontPt = Math.max(6, Math.floor(availCapH / 0.72));
      }

      const isSignatureWritingLine = Boolean(
        resolvedLabelText && isTrueSignatureFieldLabel(resolvedLabelText)
      );

      const textFieldBorderWidthPt = getEffectiveFieldBorderWidthPt(toolStyles.textFieldStyle);
      const calibratedHeightPt = computeBoxHeightPtForAutoMaxFont(
        nearbyFontPt,
        textFieldBorderWidthPt
      );
      const baselineOffsetFromBottomPt = getSingleLineBaselineOffsetFromBottomPt(
        calibratedHeightPt,
        textFieldBorderWidthPt
      );
      const targetBaselineY = resolveWritingLineTargetBaselineY(
        cand,
        nearbyFontPt,
        toolStyles.textFieldStyle.fontFamily,
        toolStyles.textFieldStyle.fontWeight,
        toolStyles.textFieldStyle.fontStyle,
        adjLabelBaselineY
      );
      let fieldY2: number;
      let fieldY1: number;
      if (isSignatureWritingLine) {
        // Size signature fields comfortably above the writing line (~24-32pt, clamped to clear text/cores above)
        // with bottom edge resting just below the writing line so stamped ink lands cleanly on the line.
        const maxClearH = Number.isFinite(availCapH) ? Math.max(18, availCapH) : 32;
        const sigBoxH = Math.max(18, Math.min(32, Math.min(28, maxClearH)));
        fieldY2 = Math.min(pageH - 2, cand.posPt + 2);
        fieldY1 = Math.max(2, fieldY2 - sigBoxH);
      } else {
        fieldY2 = Math.min(pageH - 2, targetBaselineY + baselineOffsetFromBottomPt);
        fieldY1 = Math.max(2, fieldY2 - calibratedHeightPt);
      }

      let fieldRect: RectPt = {
        x1: Math.max(2, lineStart),
        y1: fieldY1,
        x2: Math.min(pageW - 2, lineEnd),
        y2: fieldY2,
      };

      // Guard against cutting through printed words on this writing band (check actual cap-height core band
      // so standard top padding touching the row above does not falsely trim or drop tightly stacked rows).
      const bareCoreRect = (r: RectPt): RectPt => ({
        x1: r.x1,
        y1: Math.max(2, targetBaselineY - nearbyFontPt * 0.72),
        x2: r.x2,
        y2: Math.min(pageH - 2, targetBaselineY + nearbyFontPt * 0.15),
      });
      const overlappingText = findOverlappingPrintedTokens(bareCoreRect(fieldRect));
      if (overlappingText.length > 0) {
        let minOvX = fieldRect.x2;
        let maxOvX = fieldRect.x1;
        for (const t of overlappingText) {
          if (t.xMin < minOvX) minOvX = t.xMin;
          if (t.xMax > maxOvX) maxOvX = t.xMax;
        }
        const leftTrim: RectPt = { ...fieldRect, x2: Math.min(fieldRect.x2, minOvX - 2) };
        const rightTrim: RectPt = { ...fieldRect, x1: Math.max(fieldRect.x1, maxOvX + 2) };
        const leftW = leftTrim.x2 - leftTrim.x1;
        const rightW = rightTrim.x2 - rightTrim.x1;
        const minReqW = resolvedLabelText ? 18 : 36;
        const leftOk =
          leftW >= minReqW && findOverlappingPrintedTokens(bareCoreRect(leftTrim)).length === 0;
        const rightOk =
          rightW >= minReqW && findOverlappingPrintedTokens(bareCoreRect(rightTrim)).length === 0;
        if (leftOk && (!rightOk || leftW >= rightW)) {
          fieldRect = leftTrim;
        } else if (rightOk) {
          fieldRect = rightTrim;
        } else {
          continue;
        }
      }

      // Evaluate at 0.50 overlap threshold AFTER any font-size adjustment so tightly stacked rows with overlapping
      // padding are preserved while true duplicates on the same line are still skipped.
      if (!canPlaceRect(fieldRect, 0.5)) continue;

      // Determine smart horizontal alignment for this Stage 2 writing line
      const actualWidthPt = fieldRect.x2 - fieldRect.x1;
      const resolveStage2TextAlign = (): 'left' | 'center' | 'right' => {
        // Short blank (e.g. State:, Zip:, ____ psi) -> Center
        if (actualWidthPt <= 60) return 'center';

        // Sandwiched inline between printed text on both left and right on the same row
        // (e.g. "Opened at _____ psid", "through _____ only") -> Center
        let nearestLeft: { text: string; gap: number } | null = null;
        for (const lbl of labels) {
          if (Math.abs(lbl.baselineY - cand.posPt) > Math.max(9, lbl.fontSize * 0.9)) continue;
          const gap = fieldRect.x1 - lbl.xMax;
          if (gap < -6 || gap > 28) continue;
          if (gap > 4 && !isRowSpanUnobstructed(lbl.xMax, fieldRect.x1)) continue;
          const g = Math.max(0, gap);
          if (!nearestLeft || g < nearestLeft.gap) {
            nearestLeft = { text: lbl.text.trim(), gap: g };
          }
        }
        let nearestRight: { text: string; gap: number } | null = null;
        for (const lbl of labels) {
          const lblMidY = (lbl.yMin + lbl.yMax) * 0.5;
          if (Math.abs(lblMidY - (cand.posPt - 4)) > 10) continue;
          const gap = lbl.xMin - fieldRect.x2;
          if (gap < -4 || gap > 24) continue;
          if (gap > 4 && !isRowSpanUnobstructed(fieldRect.x2, lbl.xMin)) continue;
          const g = Math.max(0, gap);
          if (!nearestRight || g < nearestRight.gap) {
            nearestRight = { text: lbl.text.trim(), gap: g };
          }
        }
        if (nearestLeft && nearestRight && !/:\s*$/.test(nearestRight.text)) {
          const leftEndsWithColon = /:\s*$/.test(nearestLeft.text);
          if (!leftEndsWithColon || isUnitOnlyLabel(nearestRight.text)) {
            return 'center';
          }
        }

        // Blank <= 288 pt (4 inches) with a centered under-caption directly below it -> Center
        if (actualWidthPt <= 288) {
          const belowLabels = labels.filter((lbl) => {
            const vertGap = lbl.yMin - cand.posPt;
            if (vertGap < -1 || vertGap > 14) return false;
            const ovX = Math.min(fieldRect.x2, lbl.xMax) - Math.max(fieldRect.x1, lbl.xMin);
            if (ovX <= 4) return false;
            const txt = lbl.text.trim();
            if (!txt || /:\s*$/.test(txt)) return false;
            // Ignore labels that belong to a next-row writing line immediately to their right
            const isNextRowFieldLabel = lineCandidates.some(
              (lc) =>
                Math.abs(lc.posPt - lbl.baselineY) <= 6 &&
                lc.startPt - lbl.xMax >= -6 &&
                lc.startPt - lbl.xMax <= 20
            );
            return !isNextRowFieldLabel;
          });
          if (belowLabels.length > 0) {
            const minVertGap = Math.min(...belowLabels.map((l) => l.yMin - cand.posPt));
            const topCaptionRow = belowLabels.filter((l) => l.yMin - cand.posPt <= minVertGap + 4);
            if (topCaptionRow.length === 1) {
              const cap = topCaptionRow[0];
              const capText = cap.text.trim();
              const words = capText.split(/\s+/).filter(Boolean);
              const isParenthesized = /^\([^)]+\)$/.test(capText);
              const isShortCaption =
                capText.length <= 45 &&
                (words.length <= 4 || (isParenthesized && words.length <= 6));
              if (isShortCaption) {
                const lineMidX = (fieldRect.x1 + fieldRect.x2) * 0.5;
                const capMidX = (cap.xMin + cap.xMax) * 0.5;
                const leftMargin = cap.xMin - fieldRect.x1;
                const rightMargin = fieldRect.x2 - cap.xMax;
                const minSidePad = Math.max(4, actualWidthPt * 0.05);
                if (
                  Math.abs(capMidX - lineMidX) <= actualWidthPt * 0.2 &&
                  leftMargin >= minSidePad &&
                  rightMargin >= minSidePad
                ) {
                  return 'center';
                }
              }
            }
          }
        }

        return 'left';
      };
      const lineTextAlign = resolveStage2TextAlign();

      const sectionBanner = findNearestSectionBannerAbove(
        (fieldRect.x1 + fieldRect.x2) * 0.5,
        fieldRect.y1,
        labels,
        enclosedRects,
        structuralHLines,
        pageW,
        medianFontPt,
        pageH
      );
      const labelXMin =
        tokensOnLine.length > 0 && inlinePrefixLabel
          ? Math.min(...tokensOnLine.map((t) => t.xMin))
          : pairedLabel && labelResult.side === 'left'
          ? pairedLabel.xMin
          : undefined;

      reserveRect(fieldRect);
      placedTextFieldCores.push(
        isSignatureWritingLine
          ? {
              x1: fieldRect.x1,
              y1: fieldRect.y1,
              x2: fieldRect.x2,
              y2: fieldRect.y2,
            }
          : {
              x1: fieldRect.x1,
              y1: Math.max(2, targetBaselineY - nearbyFontPt * 0.72),
              x2: fieldRect.x2,
              y2: Math.min(pageH - 2, targetBaselineY + nearbyFontPt * 0.15),
            }
      );
      const annot: PdfAnnotation = isSignatureWritingLine
        ? {
            id: `form-rec-${createdAtBase}-${pageNumber}-sig-${seqId++}`,
            type: 'form-signature',
            pageNumber,
            x: fieldRect.x1 / pageW,
            y: fieldRect.y1 / pageH,
            width: (fieldRect.x2 - fieldRect.x1) / pageW,
            height: (fieldRect.y2 - fieldRect.y1) / pageH,
            fieldName: '',
            style: {
              ...toolStyles.textFieldStyle,
              textAlign: lineTextAlign,
            },
            formField: {
              mappingName: '',
              mappingNameAutoSync: true,
              tooltip: resolvedLabelText || undefined,
            },
            createdAt: createdAtBase + seqId,
          }
        : {
            id: `form-rec-${createdAtBase}-${pageNumber}-txt-${seqId++}`,
            type: 'form-textfield',
            pageNumber,
            x: fieldRect.x1 / pageW,
            y: fieldRect.y1 / pageH,
            width: (fieldRect.x2 - fieldRect.x1) / pageW,
            height: (fieldRect.y2 - fieldRect.y1) / pageH,
            fieldName: '',
            text: '',
            style: {
              ...toolStyles.textFieldStyle,
              fontSize: Math.round(nearbyFontPt),
              textAlign: lineTextAlign,
            },
            formField: {
              mappingName: '',
              mappingNameAutoSync: true,
              multiline: false,
              shrinkToFit: true,
              scrollLongText: false,
              tooltip: resolvedLabelText || undefined,
            },
            createdAt: createdAtBase + seqId,
          };
      created.push(annot);
      const stage2FallbackPrefix = isSignatureWritingLine ? 'Signature' : 'TextField';
      pendingNamingEntries.push({
        annotations: [annot],
        fallbackPrefix: stage2FallbackPrefix,
        rawBaseName: resolvedLabelText || '',
        baseName: toFriendlyFieldName(resolvedLabelText, stage2FallbackPrefix, 64),
        rect: fieldRect,
        labelXMin,
        sectionBanner,
        tablePrefix:
          tableCtx.cell && (tableCtx.rowLabel || tableCtx.colHeader)
            ? composeFieldLabelParts([tableCtx.rowLabel, tableCtx.colHeader])
            : undefined,
        tableColKey: tableCtx.cell
          ? `${Math.round(tableCtx.cell.x1 / 4)}_${Math.round(tableCtx.cell.x2 / 4)}`
          : undefined,
      });
    }

    // -------------------------------------------------------------------------
    // Stacked Label Box Bottom-Row Pass (e.g. unlined "Size:" sitting directly above box bottom border)
    // Keeps Stage 2's isCellEdge filter strictly intact while recovering bottom-row colon-labeled fields
    // inside boxes that already hold 2+ stacked rows of text fields.
    // -------------------------------------------------------------------------
    const stackedBoxCandidates = enclosedRects
      .filter((r) => {
        const w = r.x2 - r.x1;
        const h = r.y2 - r.y1;
        if (w < 80 || h < 40) return false;
        if (w > pageW * 0.92 && h > pageH * 0.5) return false;
        return true;
      })
      .sort((a, b) => rectArea(a) - rectArea(b));

    for (const rect of stackedBoxCandidates) {
      const insideTextFields = created
        .filter((a) => a.type === 'form-textfield')
        .map((a) => {
          const fx1 = a.x * pageW;
          const fy1 = a.y * pageH;
          const fx2 = (a.x + a.width) * pageW;
          const fy2 = (a.y + a.height) * pageH;
          return {
            annot: a,
            x1: fx1,
            y1: fy1,
            x2: fx2,
            y2: fy2,
            cx: (fx1 + fx2) * 0.5,
            cy: (fy1 + fy2) * 0.5,
          };
        })
        .filter(
          (f) => f.cx >= rect.x1 && f.cx <= rect.x2 && f.cy >= rect.y1 && f.cy <= rect.y2
        );

      if (insideTextFields.length < 2) continue;

      // Require at least 2 distinct vertical rows (>= 8 pt apart) to confirm a stacked label box
      const sortedByCy = insideTextFields.slice().sort((a, b) => a.cy - b.cy);
      const distinctRowYs: number[] = [];
      for (const f of sortedByCy) {
        if (distinctRowYs.length === 0 || f.cy - distinctRowYs[distinctRowYs.length - 1] >= 8) {
          distinctRowYs.push(f.cy);
        }
      }
      if (distinctRowYs.length < 2) continue;

      // Look for a left-aligned colon-ending label sitting on the bottom row directly above rect.y2
      const bottomColonLabels = labels
        .filter((lbl) => {
          if (lbl.yMax < rect.y2 - 16 || lbl.yMax > rect.y2 + 2) return false;
          if (lbl.xMin < rect.x1 - 2 || lbl.xMin > rect.x1 + 36) return false;
          if (lbl.xMax >= rect.x2 - 20) return false;
          return /:\s*$/.test(lbl.text.trim());
        })
        .sort((a, b) => a.xMin - b.xMin || b.yMax - a.yMax);

      if (bottomColonLabels.length === 0) continue;

      for (const lbl of bottomColonLabels) {
        const lblMidY = (lbl.yMin + lbl.yMax) * 0.5;
        const rowAlreadyHasField = insideTextFields.some((f) => Math.abs(f.cy - lblMidY) <= 8);
        if (rowAlreadyHasField) continue;

        const fieldsAbove = insideTextFields
          .filter((f) => f.cy < lblMidY - 6)
          .sort((a, b) => b.cy - a.cy);
        if (fieldsAbove.length < 2) continue;

        // Collect fields from the lowest 3 distinct rows above lbl for left-edge column alignment
        const lowestRowCenters: number[] = [];
        const lowestAboveFields: typeof fieldsAbove = [];
        for (const f of fieldsAbove) {
          const matchesExistingRow = lowestRowCenters.some((ry) => Math.abs(ry - f.cy) < 8);
          if (!matchesExistingRow) {
            if (lowestRowCenters.length >= 3) break;
            lowestRowCenters.push(f.cy);
          }
          lowestAboveFields.push(f);
        }

        // Check if >= 2 fields above share an aligned left edge (within +-6 pt) at x1 >= lbl.xMax + 4
        let alignedStartX: number | undefined;
        let bestStartClusterSize = 0;
        for (const seed of lowestAboveFields) {
          const cluster = lowestAboveFields.filter((g) => Math.abs(g.x1 - seed.x1) <= 6);
          if (cluster.length < 2) continue;
          const avgX1 = cluster.reduce((sum, g) => sum + g.x1, 0) / cluster.length;
          if (avgX1 < lbl.xMax + 4) continue;
          if (
            cluster.length > bestStartClusterSize ||
            (cluster.length === bestStartClusterSize &&
              (alignedStartX === undefined || avgX1 < alignedStartX))
          ) {
            bestStartClusterSize = cluster.length;
            alignedStartX = avgX1;
          }
        }
        const blankStart = alignedStartX !== undefined ? alignedStartX : lbl.xMax + 6;

        // Match common right edge of fields above (clamped inside rect.x2 - 1), or fall back to rect.x2 - 2
        let commonEndX: number | undefined;
        let bestEndClusterSize = 0;
        for (const seed of fieldsAbove) {
          const cluster = fieldsAbove.filter((g) => Math.abs(g.x2 - seed.x2) <= 6);
          if (cluster.length < 2) continue;
          const avgX2 = cluster.reduce((sum, g) => sum + g.x2, 0) / cluster.length;
          if (
            cluster.length > bestEndClusterSize ||
            (cluster.length === bestEndClusterSize &&
              (commonEndX === undefined || avgX2 > commonEndX))
          ) {
            bestEndClusterSize = cluster.length;
            commonEndX = avgX2;
          }
        }
        const blankEnd =
          commonEndX !== undefined ? Math.min(rect.x2, commonEndX) : rect.x2;

        if (blankEnd - blankStart < 24) continue;

        const candPosPt = rect.y2;
        let nearbyFontPt = Math.max(8, Math.min(13, lbl.fontSize || medianFontPt));

        // Bare-font-core clearance check above candPosPt (keep standard padding unless bare cores collide)
        let availCoreH = Infinity;
        for (const t of nonUnderscoreTokens) {
          const ovX = Math.min(blankEnd, t.xMax) - Math.max(blankStart, t.xMin);
          if (ovX < 3) continue;
          if (candPosPt - t.baselineY <= 6) continue;
          if (t.yMax >= candPosPt) continue;
          const clearance = candPosPt - t.yMax;
          if (clearance < availCoreH) availCoreH = clearance;
        }
        for (const core of placedTextFieldCores) {
          const ovX = Math.min(blankEnd, core.x2) - Math.max(blankStart, core.x1);
          if (ovX < 3) continue;
          if (core.y2 >= candPosPt - 3) continue;
          const clearance = candPosPt - core.y2;
          if (clearance < availCoreH) availCoreH = clearance;
        }
        if (availCoreH < nearbyFontPt) {
          nearbyFontPt = Math.max(6, Math.floor(availCoreH));
        }

        const textFieldBorderWidthPt = getEffectiveFieldBorderWidthPt(toolStyles.textFieldStyle);
        const calibratedHeightPt = computeBoxHeightPtForAutoMaxFont(
          nearbyFontPt,
          textFieldBorderWidthPt
        );
        const baselineOffsetFromBottomPt = getSingleLineBaselineOffsetFromBottomPt(
          calibratedHeightPt,
          textFieldBorderWidthPt
        );
        const bottomBorderLine = structuralHLines.find(
          (h) =>
            Math.abs(h.posPt - rect.y2) <= 2 &&
            Math.min(h.endPt, rect.x2) - Math.max(h.startPt, rect.x1) >= (rect.x2 - rect.x1) * 0.5
        );
        const bottomBorderCand = {
          origin: bottomBorderLine?.origin,
          posPt: candPosPt,
          thicknessPt: bottomBorderLine?.thicknessPt,
        };
        let bottomAdjBaselineY = resolveVectorLineLabelBaselineY(
          blankStart,
          blankEnd,
          bottomBorderCand
        );
        if (bottomAdjBaselineY === null && lbl.fontSize >= 5 && lbl.fontSize <= 24) {
          const bottomTopEdgeY = candPosPt - (bottomBorderLine?.thicknessPt || 1) / 2;
          const delta = bottomTopEdgeY - lbl.baselineY;
          const maxDelta = Math.min(4.5, Math.max(2.5, lbl.fontSize * 0.42));
          if (delta >= -0.5 && delta <= maxDelta) {
            bottomAdjBaselineY = Math.min(lbl.baselineY, bottomTopEdgeY - 0.5);
          }
        }
        const targetBaselineY = resolveWritingLineTargetBaselineY(
          bottomBorderCand,
          nearbyFontPt,
          toolStyles.textFieldStyle.fontFamily,
          toolStyles.textFieldStyle.fontWeight,
          toolStyles.textFieldStyle.fontStyle,
          bottomAdjBaselineY
        );
        const fieldY2 = Math.min(pageH - 2, targetBaselineY + baselineOffsetFromBottomPt);
        const fieldY1 = Math.max(2, fieldY2 - calibratedHeightPt);

        const fieldRect: RectPt = {
          x1: Math.max(2, blankStart),
          y1: fieldY1,
          x2: Math.min(pageW - 2, blankEnd),
          y2: fieldY2,
        };

        // Ensure target bottom-row span [blankStart, blankEnd] is completely clear of printed tokens on this row
        const rowCheckTop = Math.max(2, targetBaselineY - nearbyFontPt);
        const rowCheckBottom = Math.min(pageH - 2, targetBaselineY + baselineOffsetFromBottomPt);
        const hasPrintedTokenOverlap = nonUnderscoreTokens.some((t) => {
          const tokenH = Math.max(0.5, t.yMax - t.yMin);
          const ovX = Math.min(blankEnd, t.xMax) - Math.max(blankStart, t.xMin);
          const ovY = Math.min(rowCheckBottom, t.yMax) - Math.max(rowCheckTop, t.yMin);
          return ovX >= 2 && ovY >= tokenH * 0.25;
        });
        if (hasPrintedTokenOverlap) continue;

        if (!canPlaceRect(fieldRect, 0.5)) continue;

        const actualWidthPt = fieldRect.x2 - fieldRect.x1;
        const bottomTextAlign: 'left' | 'center' | 'right' =
          actualWidthPt <= 60 ? 'center' : 'left';

        // Treat this stacked label box itself as an ignored multi-field container cell
        const ignoredBoxCells = new Set<TableCellCandidate>(multiFieldContainerCells);
        for (const c of cellCandidates) {
          if (
            Math.abs(c.x1 - rect.x1) <= 2 &&
            Math.abs(c.y1 - rect.y1) <= 2 &&
            Math.abs(c.x2 - rect.x2) <= 2 &&
            Math.abs(c.y2 - rect.y2) <= 2
          ) {
            ignoredBoxCells.add(c);
          }
        }
        const tableCtx = getTableContextForPoint(
          (fieldRect.x1 + fieldRect.x2) * 0.5,
          candPosPt - 3,
          cellCandidates,
          filledLabelCells,
          pageW,
          undefined,
          {
            ignoredCells: ignoredBoxCells,
            skipCellPrompt: true,
          }
        );
        const resolvedLabelText = tableCtx.cell
          ? composeFieldLabelParts([tableCtx.rowLabel, tableCtx.colHeader, lbl.text])
          : cleanLabelToBaseName(lbl.text);

        const sectionBanner = findNearestSectionBannerAbove(
          (fieldRect.x1 + fieldRect.x2) * 0.5,
          fieldRect.y1,
          labels,
          enclosedRects,
          structuralHLines,
          pageW,
          medianFontPt,
          pageH
        );

        reserveRect(fieldRect);
        placedTextFieldCores.push({
          x1: fieldRect.x1,
          y1: Math.max(2, candPosPt - nearbyFontPt),
          x2: fieldRect.x2,
          y2: candPosPt,
        });
        const annot: PdfAnnotation = {
          id: `form-rec-${createdAtBase}-${pageNumber}-btm-${seqId++}`,
          type: 'form-textfield',
          pageNumber,
          x: fieldRect.x1 / pageW,
          y: fieldRect.y1 / pageH,
          width: actualWidthPt / pageW,
          height: (fieldRect.y2 - fieldRect.y1) / pageH,
          fieldName: '',
          text: '',
          style: {
            ...toolStyles.textFieldStyle,
            fontSize: Math.round(nearbyFontPt),
            textAlign: bottomTextAlign,
          },
          formField: {
            mappingName: '',
            mappingNameAutoSync: true,
            multiline: false,
            shrinkToFit: true,
            scrollLongText: false,
            tooltip: resolvedLabelText || undefined,
          },
          createdAt: createdAtBase + seqId,
        };
        created.push(annot);
        pendingNamingEntries.push({
          annotations: [annot],
          fallbackPrefix: 'TextField',
          rawBaseName: resolvedLabelText || '',
          baseName: toFriendlyFieldName(resolvedLabelText, 'TextField', 64),
          rect: fieldRect,
          labelXMin: lbl.xMin,
          sectionBanner,
          tablePrefix:
            tableCtx.cell && (tableCtx.rowLabel || tableCtx.colHeader)
              ? composeFieldLabelParts([tableCtx.rowLabel, tableCtx.colHeader])
              : undefined,
          tableColKey: tableCtx.cell
            ? `${Math.round(tableCtx.cell.x1 / 4)}_${Math.round(tableCtx.cell.x2 / 4)}`
            : undefined,
        });
        break;
      }
    }
  }

  // =========================================================================
  // POST-PASS BATCH COLLISION RESOLUTION & FINAL UNIQUE NAME ALLOCATION
  // =========================================================================
  // Sort pending entries in reading order so deterministic allocation applies top-to-bottom, left-to-right.
  pendingNamingEntries.sort((a, b) => {
    const dy = a.rect.y1 - b.rect.y1;
    if (Math.abs(dy) > 8) return dy;
    return a.rect.x1 - b.rect.x1;
  });

  // 1. Compute Tier 1 (table / section banner), Tier 2 (vertical entity anchor), and Tier 3 (signature zone role)
  for (const entry of pendingNamingEntries) {
    const baseLower = entry.baseName.toLowerCase();

    // Tier 1: table row/col context (if not already embedded) or valid in-scope section banner
    if (entry.tablePrefix) {
      const compactTable = toFriendlyFieldName(entry.tablePrefix, '', 36).replace(/_+$/, '');
      if (compactTable && !baseLower.includes(compactTable.toLowerCase())) {
        entry.tier1Name = `${compactTable}_${entry.baseName}`;
      }
    }
    if (!entry.tier1Name) {
      const resolvedBanner =
        entry.sectionBanner !== undefined
          ? entry.sectionBanner
          : findNearestSectionBannerAbove(
              (entry.rect.x1 + entry.rect.x2) * 0.5,
              entry.rect.y1,
              labels,
              enclosedRects,
              structuralHLines,
              pageW,
              medianFontPt,
              pageH
            );
      if (resolvedBanner) {
        const compactBanner = toFriendlyFieldName(resolvedBanner, '', 28).replace(/_+$/, '');
        if (compactBanner && !baseLower.startsWith(compactBanner.toLowerCase())) {
          entry.tier1Name = `${compactBanner}_${entry.baseName}`;
        }
      }
    }

    // Tier 2: vertical entity anchor for generic contact/detail fields (e.g. Business_Address, Testing_Company_Address)
    const entityAnchor = findVerticalEntityAnchor(
      entry.baseName,
      entry.rect,
      labels,
      structuralHLines,
      enclosedRects,
      entry.labelXMin
    );
    if (entityAnchor && !baseLower.startsWith(entityAnchor.toLowerCase())) {
      entry.tier2Name = `${entityAnchor}_${entry.baseName}`;
    }

    // Tier 3: signature / certification zone role (e.g. Signature_Date, Signer_Name, Signer_Title)
    const sigRole = inferSignatureZoneRole(
      entry.baseName,
      entry.rect,
      labels,
      pendingNamingEntries,
      medianFontPt,
      pageH,
      Boolean(entry.tier2Name)
    );
    if (sigRole) {
      entry.tier3Name = sigRole.roleName;
      entry.forceSignatureDate = sigRole.isSameRowSignatureDate;
    }

    // Always apply Signature_Date when bare Date sits beside a Signature field on the same row
    entry.currentName =
      entry.forceSignatureDate && entry.tier3Name ? entry.tier3Name : entry.baseName;
  }

  // 2. Group entries by current base name and resolve collisions together across all members of each group
  const collisionGroups = new Map<string, typeof pendingNamingEntries>();
  for (const entry of pendingNamingEntries) {
    const key = (entry.currentName || entry.baseName).toLowerCase();
    const list = collisionGroups.get(key) || [];
    list.push(entry);
    collisionGroups.set(key, list);
  }

  for (const [groupKey, group] of collisionGroups) {
    const collidesWithEarlierPage = usedFieldNames.has(groupKey);
    if (group.length <= 1 && !collidesWithEarlierPage) continue;

    // Count tier candidate occurrences within this collision group to distinguish discriminating anchors
    const tier1Counts = new Map<string, number>();
    const tier2Counts = new Map<string, number>();
    const tier3Counts = new Map<string, number>();
    for (const e of group) {
      if (e.tier1Name) {
        const k = e.tier1Name.toLowerCase();
        tier1Counts.set(k, (tier1Counts.get(k) || 0) + 1);
      }
      if (e.tier2Name) {
        const k = e.tier2Name.toLowerCase();
        tier2Counts.set(k, (tier2Counts.get(k) || 0) + 1);
      }
      if (e.tier3Name) {
        const k = e.tier3Name.toLowerCase();
        tier3Counts.set(k, (tier3Counts.get(k) || 0) + 1);
      }
    }

    const pickDiscriminatingAnchor = (e: (typeof group)[number]): string | undefined => {
      if (e.tier1Name) {
        const k = e.tier1Name.toLowerCase();
        if (k !== groupKey && (tier1Counts.get(k) || 0) === 1 && !usedFieldNames.has(k)) {
          return e.tier1Name;
        }
      }
      if (e.tier2Name) {
        const k = e.tier2Name.toLowerCase();
        if (k !== groupKey && (tier2Counts.get(k) || 0) === 1 && !usedFieldNames.has(k)) {
          return e.tier2Name;
        }
      }
      if (e.tier3Name) {
        const k = e.tier3Name.toLowerCase();
        if (k !== groupKey && (tier3Counts.get(k) || 0) === 1 && !usedFieldNames.has(k)) {
          return e.tier3Name;
        }
      }
      return undefined;
    };

    const anchored: Array<{ entry: (typeof group)[number]; candidate: string }> = [];
    const unanchored: Array<(typeof group)[number]> = [];
    for (const e of group) {
      const cand = pickDiscriminatingAnchor(e);
      if (cand) {
        anchored.push({ entry: e, candidate: cand });
      } else {
        unanchored.push(e);
      }
    }

    if (anchored.length > 0) {
      // Rename strongly anchored field(s) first so a single unanchored field keeps the clean base name
      for (const { entry, candidate } of anchored) {
        entry.currentName = candidate;
      }
      // If multiple unanchored fields still collide (or 1 unanchored collides with earlier pages), try secondary tiers
      if (unanchored.length > 1 || (unanchored.length === 1 && collidesWithEarlierPage)) {
        for (const e of unanchored) {
          const fallback = e.tier2Name || e.tier3Name || e.tier1Name;
          if (fallback && fallback.toLowerCase() !== groupKey) {
            e.currentName = fallback;
          }
        }
      }
    } else if (collidesWithEarlierPage) {
      // Single or multiple fields colliding with an earlier page when all share the same anchor
      for (const e of group) {
        const fallback = e.tier1Name || e.tier2Name || e.tier3Name;
        if (fallback && fallback.toLowerCase() !== groupKey) {
          e.currentName = fallback;
        }
      }
    }
  }

  // 3. Final uniqueness allocation (_2 / _3 fallback only if a collision still remains)
  for (const entry of pendingNamingEntries) {
    const { fieldName, mappingName } = allocateUniqueName(
      entry.currentName || entry.baseName,
      entry.fallbackPrefix,
      usedFieldNames,
      usedMappingNames
    );
    for (const annot of entry.annotations) {
      annot.fieldName = fieldName;
      if (annot.formField) {
        annot.formField.mappingName = mappingName;
      }
    }
  }

  // 4. Post-pass: right-align stacked numeric / currency columns (ONLY when 2+ numeric/currency fields share a column)
  const NUMERIC_CURRENCY_LABEL_RE =
    /\b(amount|total|subtotal|tax|price|rate|cost|balance|fee|payment|credit|debit)\b/i;

  const hasDollarPrefixLeft = (rect: RectPt): boolean => {
    const midY = (rect.y1 + rect.y2) * 0.5;
    const tolY = Math.max(9, (rect.y2 - rect.y1) * 0.65);
    for (const t of nonUnderscoreTokens) {
      const txt = t.text.trim();
      if (!txt || !/\$\s*$/.test(txt)) continue;
      const tMidY = (t.yMin + t.yMax) * 0.5;
      if (Math.abs(tMidY - midY) > tolY) continue;
      const gap = rect.x1 - t.xMax;
      if (gap >= -6 && gap <= 24) return true;
    }
    return false;
  };

  const numericTextEntries = pendingNamingEntries.filter((entry) => {
    const annot = entry.annotations[0];
    if (!annot || annot.type !== 'form-textfield') return false;
    if (hasDollarPrefixLeft(entry.rect)) return true;
    const combinedLabel = [
      entry.rawBaseName,
      entry.tablePrefix,
      entry.baseName,
      annot.fieldName,
      annot.formField?.tooltip,
    ]
      .filter(Boolean)
      .join(' ')
      .replace(/_/g, ' ');
    return NUMERIC_CURRENCY_LABEL_RE.test(combinedLabel);
  });

  if (numericTextEntries.length >= 2) {
    for (const a of numericTextEntries) {
      const sharesColumn = numericTextEntries.some(
        (b) =>
          b !== a &&
          Math.abs(a.rect.y1 - b.rect.y1) > 4 &&
          (Math.abs(a.rect.x2 - b.rect.x2) <= 10 ||
            (a.tableColKey !== undefined && a.tableColKey === b.tableColKey))
      );
      if (sharesColumn) {
        const annot = a.annotations[0];
        if (annot && annot.style) {
          annot.style.textAlign = 'right';
        }
      }
    }
  }

  // Sort created fields cleanly in reading order (top-to-bottom, left-to-right)
  created.sort((a, b) => {
    const dy = (a.y - b.y) * pageH;
    if (Math.abs(dy) > 8) return dy;
    return a.x - b.x;
  });

  return created;
}

export interface FixFormFieldPatch {
  annotId: string;
  nextY: number;
  nextHeight: number;
  nextFontSize: number;
  nextTextAlign: 'left' | 'center' | 'right';
  nextShrinkToFit: boolean;
  nextScrollLongText: boolean;
  changedFlags: {
    baselineSnapped: boolean;
    fontAdjusted: boolean;
    heightAdjusted: boolean;
    alignmentAdjusted: boolean;
  };
}

export interface FixExistingFormFieldsParams {
  page: PDFPageProxy;
  pageNumber: number;
  existingPageAnnotations: PdfAnnotation[];
  ocrBlocks?: OcrResultBlock[];
  rasterLines?: VectorLineSnapTarget[];
  snapOffsetSettings?: SnapOffsetSettings;
}

export interface FixExistingFormFieldsResult {
  patches: FixFormFieldPatch[];
  summaryCounts: {
    totalFixed: number;
    baselineSnapped: number;
    fontAdjusted: number;
    heightAdjusted: number;
    alignmentAdjusted: number;
  };
}

/**
 * In-place "Fix Form" engine for Form Fill mode.
 * Non-destructively adjusts vertical baseline alignment, vertical box height, font size,
 * text alignment, shrinkToFit, and scrollLongText on eligible single-line form-textfield
 * annotations only — never adding/deleting fields or touching typed text, names, or scripts.
 */
export async function fixExistingFormFieldsOnPage(
  params: FixExistingFormFieldsParams
): Promise<FixExistingFormFieldsResult> {
  const { page, existingPageAnnotations, ocrBlocks, rasterLines } = params;
  const emptyResult: FixExistingFormFieldsResult = {
    patches: [],
    summaryCounts: {
      totalFixed: 0,
      baselineSnapped: 0,
      fontAdjusted: 0,
      heightAdjusted: 0,
      alignmentAdjusted: 0,
    },
  };

  const vp = page.getViewport({ scale: 1 });
  const pageW = vp.width;
  const pageH = vp.height;
  if (pageW <= 0 || pageH <= 0) return emptyResult;

  // Strict v1 scope: single-line form-textfield only (pre-filter before PDF geometry extraction)
  const preEligible = existingPageAnnotations.filter((a) => {
    if (a.type !== 'form-textfield') return false;
    const ff = a.formField;
    if (
      ff?.multiline ||
      ff?.comb ||
      ff?.password ||
      ff?.readOnly ||
      ff?.hidden ||
      ff?.noView
    ) {
      return false;
    }
    if ((a.rotation ?? 0) !== 0) return false;
    if ((a.style?.fontSize ?? 0) >= 16) return false;
    return true;
  });

  if (preEligible.length === 0) return emptyResult;

  const twOffsets =
    (params.snapOffsetSettings ?? DEFAULT_SNAP_OFFSET_SETTINGS).typewriter ||
    DEFAULT_SNAP_OFFSET_SETTINGS.typewriter;

  const snapTargets = await extractPageSnapTargets(page);
  const { tokens, inlineUnderlineSegments } = await extractPrintedTokensAndInlineMarks(
    page,
    vp.transform,
    pageW,
    pageH,
    ocrBlocks
  );
  const labels = buildPrintedLabels(tokens);
  const nonUnderscoreTokens = tokens.filter((t) => !t.isUnderscoreRun);
  const medianFontPt = computeMedianFontSize(labels, 11);

  const structuralLines = deduplicateVectorLineSnapTargets([
    ...snapTargets.vectorLines,
    ...(rasterLines || []),
  ]);
  const dedupedUnderscoreLines = deduplicateVectorLineSnapTargets([
    ...snapTargets.vectorLines.filter(
      (l) => l.orientation === 'h' && l.origin === 'line-equiv-text'
    ),
    ...inlineUnderlineSegments,
  ]);

  const structuralHLines = structuralLines.filter(
    (l) =>
      l.orientation === 'h' &&
      (l.origin === 'vector' || l.origin === 'raster-line' || l.source === 'vector') &&
      l.origin !== 'text-grid' &&
      l.origin !== 'line-equiv-text' &&
      l.origin !== 'print-margin' &&
      l.origin !== 'annotation'
  );
  const structuralVLines = structuralLines.filter(
    (l) =>
      l.orientation === 'v' &&
      (l.origin === 'vector' || l.origin === 'raster-line' || l.source === 'vector') &&
      l.origin !== 'text-grid' &&
      l.origin !== 'line-equiv-text' &&
      l.origin !== 'print-margin' &&
      l.origin !== 'annotation'
  );
  const underscoreLines = dedupedUnderscoreLines.filter(
    (l) => l.orientation === 'h' && l.origin === 'line-equiv-text'
  );

  // Extract atomic drawn table cells (same filter as Stage 3)
  const enclosedRects = extractAtomicEnclosedRects(structuralHLines, structuralVLines, pageW, pageH);
  const cellCandidates: RectPt[] = [];
  for (const r of enclosedRects) {
    const w = r.x2 - r.x1;
    const h = r.y2 - r.y1;
    if (w < 22 || h < 8.5) continue;
    if (w <= 24.5 && h <= 24.5 && w / h >= 0.72 && w / h <= 1.38) continue;
    if (w > pageW * 0.92 && h > pageH * 0.5) continue;
    const enclosesSmallerRect = enclosedRects.some(
      (inner) =>
        inner !== r &&
        inner.x1 >= r.x1 - 2 &&
        inner.x2 <= r.x2 + 2 &&
        inner.y1 >= r.y1 - 2 &&
        inner.y2 <= r.y2 + 2 &&
        rectArea(inner) < rectArea(r) * 0.85 &&
        inner.x2 - inner.x1 >= 18 &&
        inner.y2 - inner.y1 >= 8.0
    );
    if (enclosesSmallerRect) continue;
    cellCandidates.push(r);
  }

  // Filter out comb-like fields subdivided by evenly spaced vertical vector ticks
  const isCombLikeField = (a: PdfAnnotation): boolean => {
    const maxLen = a.formField?.maxLength;
    if (!maxLen || maxLen < 2) return false;
    const fx1 = a.x * pageW;
    const fy1 = a.y * pageH;
    const fx2 = (a.x + a.width) * pageW;
    const fy2 = (a.y + a.height) * pageH;
    const fw = fx2 - fx1;
    const fh = fy2 - fy1;
    const step = fw / maxLen;
    if (step < 4) return false;
    const tickTol = Math.max(2.0, step * 0.18);
    let matchedTicks = 0;
    for (let k = 1; k < maxLen; k++) {
      const expectedX = fx1 + k * step;
      const hasTick = structuralVLines.some(
        (v) =>
          Math.abs(v.posPt - expectedX) <= tickTol &&
          v.endPt >= fy1 + fh * 0.2 &&
          v.startPt <= fy2 - fh * 0.2
      );
      if (hasTick) matchedTicks++;
    }
    const reqTicks = maxLen === 2 ? 1 : Math.max(2, Math.floor((maxLen - 1) * 0.6));
    return matchedTicks >= reqTicks;
  };

  const eligibleFields = preEligible
    .filter((a) => !isCombLikeField(a))
    .sort((a, b) => {
      const dy = (a.y - b.y) * pageH;
      if (Math.abs(dy) > 4) return dy;
      return a.x - b.x;
    });

  if (eligibleFields.length === 0) return emptyResult;

  // All existing form fields on the page (for anti-overlap clamping & next-row label detection)
  const allPageFormFields = existingPageAnnotations
    .filter((a) => isFormFieldType(a.type))
    .map((a) => ({
      annot: a,
      rect: {
        x1: a.x * pageW,
        y1: a.y * pageH,
        x2: (a.x + a.width) * pageW,
        y2: (a.y + a.height) * pageH,
      } as RectPt,
    }));

  const finalRectByAnnotId = new Map<string, RectPt>();
  for (const item of allPageFormFields) {
    finalRectByAnnotId.set(item.annot.id, { ...item.rect });
  }

  // Combined writing-line candidates (underscores + native structural horizontal lines)
  const writingLines: Array<VectorLineSnapTarget & { isUnderscore: boolean }> = [
    ...underscoreLines.map((l) => ({ ...l, isUnderscore: true })),
    ...structuralHLines.map((l) => ({ ...l, isUnderscore: false })),
  ];

  // Baseline helpers matching Stage 2 writing-line math
  const resolveWritingLineTargetBaselineY = (
    candLine: {
      origin?: VectorLineSnapTarget['origin'];
      baselineYPt?: number;
      posPt: number;
      thicknessPt?: number;
    },
    fontSizePt: number,
    fontFamily?: string,
    fontWeight?: string,
    fontStyle?: string,
    resolvedAdjBaselineY?: number | null
  ): number => {
    if (candLine.origin === 'line-equiv-text' && candLine.baselineYPt !== undefined) {
      return candLine.baselineYPt - (fontSizePt * twOffsets.underscoreOffsetPct) / 100;
    }
    if (resolvedAdjBaselineY !== null && resolvedAdjBaselineY !== undefined) {
      return resolvedAdjBaselineY - (fontSizePt * twOffsets.vectorOffsetPct) / 100;
    }
    const thickness = candLine.thicknessPt || 1;
    const topEdgeY = candLine.posPt - thickness / 2;
    const autoVectorOffsetPt = getFontDescentPt(fontSizePt, fontFamily, fontWeight, fontStyle) / 3;
    return topEdgeY - autoVectorOffsetPt - (fontSizePt * twOffsets.vectorOffsetPct) / 100;
  };

  const resolveVectorLineLabelBaselineY = (
    lineStartPt: number,
    lineEndPt: number,
    candLine: {
      origin?: VectorLineSnapTarget['origin'];
      posPt: number;
      thicknessPt?: number;
    }
  ): number | null => {
    if (candLine.origin === 'line-equiv-text' || candLine.origin === 'print-margin') {
      return null;
    }
    const thickness = candLine.thicknessPt || 1;
    const topEdgeY = candLine.posPt - thickness / 2;

    let bestLeftColon: { baselineY: number; gap: number } | null = null;
    let bestLeftAny: { baselineY: number; gap: number } | null = null;
    let bestRightAny: { baselineY: number; gap: number } | null = null;

    for (const lbl of labels) {
      if (lbl.fontSize < 5 || lbl.fontSize > 24) continue;
      const delta = topEdgeY - lbl.baselineY;
      const maxDelta = Math.min(4.5, Math.max(2.5, lbl.fontSize * 0.42));
      if (delta < -0.5 || delta > maxDelta) continue;

      if (lbl.xMax <= lineStartPt + 2 && lineStartPt - lbl.xMax <= 20) {
        const gap = Math.max(0, lineStartPt - lbl.xMax);
        const endsWithColon = lbl.text.trimEnd().endsWith(':');
        if (endsWithColon && (!bestLeftColon || gap < bestLeftColon.gap)) {
          bestLeftColon = { baselineY: lbl.baselineY, gap };
        }
        if (!bestLeftAny || gap < bestLeftAny.gap) {
          bestLeftAny = { baselineY: lbl.baselineY, gap };
        }
      }
      if (lbl.xMin >= lineEndPt - 2 && lbl.xMin - lineEndPt <= 18) {
        const gap = Math.max(0, lbl.xMin - lineEndPt);
        if (!bestRightAny || gap < bestRightAny.gap) {
          bestRightAny = { baselineY: lbl.baselineY, gap };
        }
      }
    }

    const chosenLeft = bestLeftColon ?? bestLeftAny;
    let matchedBaselineY: number | null = null;
    if (
      chosenLeft &&
      bestRightAny &&
      Math.abs(chosenLeft.baselineY - bestRightAny.baselineY) <= 1.5
    ) {
      matchedBaselineY = (chosenLeft.baselineY + bestRightAny.baselineY) / 2;
    } else if (chosenLeft) {
      matchedBaselineY = chosenLeft.baselineY;
    } else if (bestRightAny) {
      matchedBaselineY = bestRightAny.baselineY;
    }

    if (matchedBaselineY !== null) {
      return Math.min(matchedBaselineY, topEdgeY - 0.5);
    }

    return resolveAdjacentLabelBaselineForVectorLine(
      {
        orientation: 'h',
        posPt: candLine.posPt,
        startPt: lineStartPt,
        endPt: lineEndPt,
        source: 'vector',
        origin: candLine.origin ?? 'vector',
        thicknessPt: candLine.thicknessPt,
      },
      snapTargets.textLines
    );
  };

  const isRowSpanUnobstructed = (fromX: number, toX: number, refY: number): boolean => {
    const spanL = fromX + 2;
    const spanR = toX - 2;
    if (spanR <= spanL) return true;
    for (const v of structuralVLines) {
      if (v.posPt <= spanL || v.posPt >= spanR) continue;
      if (v.startPt <= refY + 3 && v.endPt >= refY - 9) return false;
    }
    return true;
  };

  const isCaptionOrBannerLabel = (lbl: PrintedLabel): boolean => {
    const txt = lbl.text.trim();
    if (!txt) return true;
    if (isSectionBannerLabel(lbl, medianFontPt, pageH)) return true;
    if (/^\([^)]+\)$/.test(txt) && lbl.fontSize < medianFontPt * 0.9) return true;
    if (lbl.fontSize < medianFontPt * 0.72) return true;
    return false;
  };

  // Precompute stacked numeric/currency columns for Step A right-alignment
  const NUMERIC_CURRENCY_LABEL_RE =
    /\b(amount|total|subtotal|tax|price|rate|cost|balance|fee|payment|credit|debit)\b/i;

  const hasDollarPrefixLeft = (rect: RectPt): boolean => {
    const midY = (rect.y1 + rect.y2) * 0.5;
    const tolY = Math.max(9, (rect.y2 - rect.y1) * 0.65);
    for (const t of nonUnderscoreTokens) {
      const txt = t.text.trim();
      if (!txt || !/\$\s*$/.test(txt)) continue;
      const tMidY = (t.yMin + t.yMax) * 0.5;
      if (Math.abs(tMidY - midY) > tolY) continue;
      const gap = rect.x1 - t.xMax;
      if (gap >= -6 && gap <= 24) return true;
    }
    return false;
  };

  const findNearbyNumericLabel = (rect: RectPt): boolean => {
    const midY = (rect.y1 + rect.y2) * 0.5;
    const tolY = Math.max(9, (rect.y2 - rect.y1) * 0.7);
    for (const lbl of labels) {
      const lblMidY = (lbl.yMin + lbl.yMax) * 0.5;
      // Same-row left label
      if (
        Math.abs(lblMidY - midY) <= tolY &&
        rect.x1 - lbl.xMax >= -6 &&
        rect.x1 - lbl.xMax <= 140 &&
        NUMERIC_CURRENCY_LABEL_RE.test(lbl.text)
      ) {
        return true;
      }
      // Column header above within same X span
      const ovX = Math.min(rect.x2, lbl.xMax) - Math.max(rect.x1, lbl.xMin);
      if (
        ovX > 6 &&
        lbl.yMax <= rect.y1 + 2 &&
        rect.y1 - lbl.yMax <= 90 &&
        NUMERIC_CURRENCY_LABEL_RE.test(lbl.text)
      ) {
        return true;
      }
    }
    return false;
  };

  const numericCandidateRects: Array<{ id: string; rect: RectPt }> = [];
  for (const a of eligibleFields) {
    const rect: RectPt = {
      x1: a.x * pageW,
      y1: a.y * pageH,
      x2: (a.x + a.width) * pageW,
      y2: (a.y + a.height) * pageH,
    };
    const metaLabel = [a.fieldName, a.formField?.tooltip, a.formField?.mappingName]
      .filter(Boolean)
      .join(' ')
      .replace(/_/g, ' ');
    const isNumeric =
      a.formField?.formatRule?.kind === 'number' ||
      hasDollarPrefixLeft(rect) ||
      NUMERIC_CURRENCY_LABEL_RE.test(metaLabel) ||
      findNearbyNumericLabel(rect);
    if (isNumeric) {
      numericCandidateRects.push({ id: a.id, rect });
    }
  }

  const rightAlignedColumnIds = new Set<string>();
  if (numericCandidateRects.length >= 2) {
    for (const a of numericCandidateRects) {
      const sharesColumn = numericCandidateRects.some(
        (b) =>
          b.id !== a.id &&
          Math.abs(a.rect.y1 - b.rect.y1) > 4 &&
          Math.abs(a.rect.x2 - b.rect.x2) <= 10
      );
      if (sharesColumn) {
        rightAlignedColumnIds.add(a.id);
      }
    }
  }

  // Helper to locate a single-field enclosing drawn table cell (excluding large multi-field section frames)
  const findEnclosingTableCell = (annotId: string, rect: RectPt): RectPt | null => {
    const fw = rect.x2 - rect.x1;
    const fh = rect.y2 - rect.y1;
    const cx = (rect.x1 + rect.x2) * 0.5;
    const cy = (rect.y1 + rect.y2) * 0.5;
    let best: RectPt | null = null;
    let bestArea = Infinity;

    for (const cell of cellCandidates) {
      const cellW = cell.x2 - cell.x1;
      const cellH = cell.y2 - cell.y1;
      if (cellH > Math.max(40, fh * 2.5)) continue;
      if (cx < cell.x1 - 2 || cx > cell.x2 + 2 || cy < cell.y1 - 2 || cy > cell.y2 + 2) continue;
      const ovX = Math.min(rect.x2, cell.x2) - Math.max(rect.x1, cell.x1);
      const ovY = Math.min(rect.y2, cell.y2) - Math.max(rect.y1, cell.y1);
      if (ovX < Math.min(fw, cellW) * 0.65 || ovY < Math.min(fh, cellH) * 0.55) continue;

      // Reject container boxes that hold multiple vertically stacked form fields
      const hasStackedPeer = allPageFormFields.some((other) => {
        if (other.annot.id === annotId) return false;
        const oCx = (other.rect.x1 + other.rect.x2) * 0.5;
        const oCy = (other.rect.y1 + other.rect.y2) * 0.5;
        return (
          oCx >= cell.x1 &&
          oCx <= cell.x2 &&
          oCy >= cell.y1 &&
          oCy <= cell.y2 &&
          Math.abs(oCy - cy) > 4
        );
      });
      if (hasStackedPeer) continue;

      const area = cellW * cellH;
      if (area < bestArea) {
        bestArea = area;
        best = cell;
      }
    }
    return best;
  };

  interface PendingFixCandidate {
    annot: PdfAnnotation;
    fx1: number;
    fy1: number;
    fx2: number;
    fy2: number;
    fh: number;
    borderW: number;
    curBaselineY: number;
    targetBaselineY: number;
    didSnapBaseline: boolean;
    resolvedFontPt: number;
    existingAlign: AnnotationStyle['textAlign'];
    nextTextAlign: 'left' | 'center' | 'right';
    nextY1: number;
    nextY2: number;
  }

  const pendingCandidates: PendingFixCandidate[] = [];

  for (const annot of eligibleFields) {
    const fx1 = annot.x * pageW;
    const fy1 = annot.y * pageH;
    const fx2 = (annot.x + annot.width) * pageW;
    const fy2 = (annot.y + annot.height) * pageH;
    const fw = fx2 - fx1;
    const fh = fy2 - fy1;
    if (fw < 4 || fh < 4) continue;

    const origRect: RectPt = { x1: fx1, y1: fy1, x2: fx2, y2: fy2 };
    const borderW = getEffectiveFieldBorderWidthPt(annot.style);
    const curBaselineY = fy2 - getSingleLineBaselineOffsetFromBottomPt(fh, borderW);
    const enclosingCell = findEnclosingTableCell(annot.id, origRect);

    // Step B — Font Size (NEVER look underneath for font size)
    const resolveFontSizePt = (rowRefY: number): number => {
      // Priority 1: Same-row left label ending in ':' (ignoring banners)
      let bestColonLeft: { fontSize: number; gap: number } | null = null;
      for (const lbl of labels) {
        if (Math.abs(lbl.baselineY - rowRefY) > Math.max(9, lbl.fontSize * 0.9)) continue;
        const gap = fx1 - lbl.xMax;
        if (gap < -6 || gap > 130) continue;
        if (gap > 6 && !isRowSpanUnobstructed(lbl.xMax, fx1, rowRefY)) continue;
        if (!/:\s*$/.test(lbl.text.trim())) continue;
        if (isSectionBannerLabel(lbl, medianFontPt, pageH)) continue;
        const g = Math.max(0, gap);
        if (!bestColonLeft || g < bestColonLeft.gap) {
          bestColonLeft = { fontSize: lbl.fontSize, gap: g };
        }
      }
      if (bestColonLeft) return bestColonLeft.fontSize;

      // Priority 2: Same-row left or right non-caption label (ignoring captions < medianFontPt * 0.72 and banners)
      let bestSameRowLabel: { fontSize: number; gap: number } | null = null;
      for (const lbl of labels) {
        if (isCaptionOrBannerLabel(lbl)) continue;
        const leftGap = fx1 - lbl.xMax;
        if (
          Math.abs(lbl.baselineY - rowRefY) <= Math.max(9, lbl.fontSize * 0.9) &&
          leftGap >= -6 &&
          leftGap <= 130 &&
          (leftGap <= 6 || isRowSpanUnobstructed(lbl.xMax, fx1, rowRefY))
        ) {
          const g = Math.max(0, leftGap);
          if (!bestSameRowLabel || g < bestSameRowLabel.gap) {
            bestSameRowLabel = { fontSize: lbl.fontSize, gap: g };
          }
        }
        const lblMidY = (lbl.yMin + lbl.yMax) * 0.5;
        const rightGap = lbl.xMin - fx2;
        if (
          Math.abs(lblMidY - (rowRefY - 4)) <= 10 &&
          rightGap >= -4 &&
          rightGap <= 32 &&
          (rightGap <= 6 || isRowSpanUnobstructed(fx2, lbl.xMin, rowRefY))
        ) {
          const g = Math.max(0, rightGap) + 4;
          if (!bestSameRowLabel || g < bestSameRowLabel.gap) {
            bestSameRowLabel = { fontSize: lbl.fontSize, gap: g };
          }
        }
      }
      if (bestSameRowLabel) return bestSameRowLabel.fontSize;

      // Priority 3: Page medianFontPt
      return medianFontPt;
    };

    let resolvedFontPt = Math.round(Math.max(8, Math.min(13, resolveFontSizePt(curBaselineY))));

    // Step C — Minor Vertical Baseline Snap (including tall single-line boxes sitting on/around a writing line)
    const effectiveBorderStyle = annot.style?.formBorderStyle ?? annot.formField?.borderStyle;
    const hasOwnFourSidedBorder =
      Boolean(annot.style?.strokeColor && annot.style.strokeColor !== 'transparent') &&
      (annot.style?.strokeWidth ?? 0) > 0 &&
      effectiveBorderStyle !== 'underline';

    let matchedLine: (VectorLineSnapTarget & { isUnderscore: boolean }) | null = null;
    let matchedAdjLabelBaselineY: number | null = null;
    let matchedTargetBaselineY: number | null = null;
    let hasUnderlyingLineWithin4Pt = false;
    let bestBottomDist = Infinity;
    let bestBaselineDist = Infinity;

    for (const line of writingLines) {
      const ovX = Math.min(fx2, line.endPt) - Math.max(fx1, line.startPt);
      if (ovX < fw * 0.5) continue;

      const nearBottomEdge = line.posPt >= fy2 - 4 && line.posPt <= fy2 + 5;
      const inTallLowerHalf = fh >= 14 && line.posPt >= fy1 + fh * 0.5 && line.posPt <= fy2 + 5;

      if (Math.abs(line.posPt - fy2) <= 4 || Math.abs(line.posPt - curBaselineY) <= 4) {
        hasUnderlyingLineWithin4Pt = true;
      }

      const adjLabelBaselineY = line.isUnderscore
        ? null
        : resolveVectorLineLabelBaselineY(
            Math.max(line.startPt, fx1),
            Math.min(line.endPt, fx2),
            line
          );
      const candBaselineY = resolveWritingLineTargetBaselineY(
        line,
        resolvedFontPt,
        annot.style?.fontFamily,
        annot.style?.fontWeight,
        annot.style?.fontStyle,
        adjLabelBaselineY
      );
      const baselineDist = Math.abs(curBaselineY - candBaselineY);
      const isCandidate = baselineDist <= 6 || nearBottomEdge || inTallLowerHalf;
      if (!isCandidate) continue;

      const bottomDist = Math.abs(line.posPt - fy2);
      if (
        bottomDist < bestBottomDist - 1e-6 ||
        (Math.abs(bottomDist - bestBottomDist) <= 1e-6 && baselineDist < bestBaselineDist)
      ) {
        bestBottomDist = bottomDist;
        bestBaselineDist = baselineDist;
        matchedLine = line;
        matchedAdjLabelBaselineY = adjLabelBaselineY;
        matchedTargetBaselineY = candBaselineY;
      }
    }

    const skipBaselineShift =
      Boolean(enclosingCell) || (hasOwnFourSidedBorder && !hasUnderlyingLineWithin4Pt);

    let targetBaselineY = curBaselineY;
    let didSnapBaseline = false;
    if (!skipBaselineShift && matchedLine && matchedTargetBaselineY !== null) {
      // Re-resolve font size anchored at the matched writing line row so tall boxes match their row's printed label
      resolvedFontPt = Math.round(Math.max(8, Math.min(13, resolveFontSizePt(matchedLine.posPt))));
      targetBaselineY = resolveWritingLineTargetBaselineY(
        matchedLine,
        resolvedFontPt,
        annot.style?.fontFamily,
        annot.style?.fontWeight,
        annot.style?.fontStyle,
        matchedAdjLabelBaselineY
      );
      didSnapBaseline = Math.abs(targetBaselineY - curBaselineY) > 0.25;
    }

    // Step A — Alignment (textAlign)
    const existingAlign = annot.style?.textAlign ?? annot.textAlign;
    const resolveFieldTextAlign = (): 'left' | 'center' | 'right' => {
      if (existingAlign === 'right' || rightAlignedColumnIds.has(annot.id)) {
        return 'right';
      }
      if (fw <= 60) {
        return 'center';
      }

      const rowRefY = matchedLine ? matchedLine.posPt : targetBaselineY;

      // Sandwiched inline between printed text on both left and right on the same row
      let nearestLeft: { text: string; gap: number } | null = null;
      for (const lbl of labels) {
        if (Math.abs(lbl.baselineY - rowRefY) > Math.max(9, lbl.fontSize * 0.9)) continue;
        const gap = fx1 - lbl.xMax;
        if (gap < -6 || gap > 28) continue;
        if (gap > 4 && !isRowSpanUnobstructed(lbl.xMax, fx1, rowRefY)) continue;
        const g = Math.max(0, gap);
        if (!nearestLeft || g < nearestLeft.gap) {
          nearestLeft = { text: lbl.text.trim(), gap: g };
        }
      }
      let nearestRight: { text: string; gap: number } | null = null;
      for (const lbl of labels) {
        const lblMidY = (lbl.yMin + lbl.yMax) * 0.5;
        if (Math.abs(lblMidY - (rowRefY - 4)) > 10) continue;
        const gap = lbl.xMin - fx2;
        if (gap < -4 || gap > 24) continue;
        if (gap > 4 && !isRowSpanUnobstructed(fx2, lbl.xMin, rowRefY)) continue;
        const g = Math.max(0, gap);
        if (!nearestRight || g < nearestRight.gap) {
          nearestRight = { text: lbl.text.trim(), gap: g };
        }
      }
      if (nearestLeft && nearestRight && !/:\s*$/.test(nearestRight.text)) {
        const leftEndsWithColon = /:\s*$/.test(nearestLeft.text);
        if (!leftEndsWithColon || isUnitOnlyLabel(nearestRight.text)) {
          return 'center';
        }
      }

      // Field width <= 288 pt with a short centered caption directly underneath
      if (fw <= 288) {
        const captionRefY = matchedLine ? matchedLine.posPt : Math.max(targetBaselineY, fy2);
        const belowLabels = labels.filter((lbl) => {
          const vertGap = lbl.yMin - captionRefY;
          if (vertGap < -1 || vertGap > 14) return false;
          const ovX = Math.min(fx2, lbl.xMax) - Math.max(fx1, lbl.xMin);
          if (ovX <= 4) return false;
          const txt = lbl.text.trim();
          if (!txt || /:\s*$/.test(txt)) return false;
          const isNextRowWritingLineLabel = writingLines.some(
            (lc) =>
              Math.abs(lc.posPt - lbl.baselineY) <= 6 &&
              lc.startPt - lbl.xMax >= -6 &&
              lc.startPt - lbl.xMax <= 20
          );
          if (isNextRowWritingLineLabel) return false;
          const isNextRowFieldLabel = allPageFormFields.some(
            (other) =>
              other.annot.id !== annot.id &&
              Math.abs(other.rect.y2 - lbl.baselineY) <= 8 &&
              other.rect.x1 - lbl.xMax >= -6 &&
              other.rect.x1 - lbl.xMax <= 20
          );
          return !isNextRowFieldLabel;
        });

        if (belowLabels.length > 0) {
          const minVertGap = Math.min(...belowLabels.map((l) => l.yMin - captionRefY));
          const topCaptionRow = belowLabels.filter((l) => l.yMin - captionRefY <= minVertGap + 4);
          if (topCaptionRow.length === 1) {
            const cap = topCaptionRow[0];
            const capText = cap.text.trim();
            const words = capText.split(/\s+/).filter(Boolean);
            const isParenthesized = /^\([^)]+\)$/.test(capText);
            const isShortCaption =
              capText.length <= 45 &&
              (words.length <= 4 || (isParenthesized && words.length <= 6));
            if (isShortCaption) {
              const fieldMidX = (fx1 + fx2) * 0.5;
              const capMidX = (cap.xMin + cap.xMax) * 0.5;
              const leftMargin = cap.xMin - fx1;
              const rightMargin = fx2 - cap.xMax;
              const minSidePad = Math.max(4, fw * 0.05);
              if (
                Math.abs(capMidX - fieldMidX) <= fw * 0.2 &&
                leftMargin >= minSidePad &&
                rightMargin >= minSidePad
              ) {
                return 'center';
              }
            }
          }
        }
      }

      return 'left';
    };

    const nextTextAlign = resolveFieldTextAlign();

    // Step D — Vertical Box Height Only (anchored around targetBaselineY so nextY2 drops ~2-2.5 pt
    // below the writing line for descenders and text baseline lands directly on the writing line)
    const calibratedHeightPt = computeBoxHeightPtForAutoMaxFont(resolvedFontPt, borderW);
    const baselineOffsetFromBottomPt = getSingleLineBaselineOffsetFromBottomPt(
      calibratedHeightPt,
      borderW
    );

    let nextY2 = Math.min(pageH - 2, targetBaselineY + baselineOffsetFromBottomPt);
    let nextY1 = Math.max(2, nextY2 - calibratedHeightPt);
    if (nextY1 < 2) {
      nextY1 = 2;
      nextY2 = Math.min(pageH - 2, nextY1 + calibratedHeightPt);
    }

    // Cell clamp: keep strictly inside enclosing drawn table cell
    if (enclosingCell) {
      const cellH = enclosingCell.y2 - enclosingCell.y1;
      if (cellH < calibratedHeightPt) {
        nextY1 = enclosingCell.y1;
        nextY2 = enclosingCell.y2;
      } else {
        if (nextY1 < enclosingCell.y1) {
          const shift = enclosingCell.y1 - nextY1;
          nextY1 += shift;
          nextY2 = Math.min(enclosingCell.y2, nextY2 + shift);
        }
        if (nextY2 > enclosingCell.y2) {
          const shift = nextY2 - enclosingCell.y2;
          nextY2 -= shift;
          nextY1 = Math.max(enclosingCell.y1, nextY1 - shift);
        }
      }
    }

    // Record calibrated target rect before Pass 2 anti-overlap clamping so stacked tall boxes
    // do not prematurely clip each other against unshrunk original box heights.
    finalRectByAnnotId.set(annot.id, { x1: fx1, y1: nextY1, x2: fx2, y2: nextY2 });
    pendingCandidates.push({
      annot,
      fx1,
      fy1,
      fx2,
      fy2,
      fh,
      borderW,
      curBaselineY,
      targetBaselineY,
      didSnapBaseline,
      resolvedFontPt,
      existingAlign,
      nextTextAlign,
      nextY1,
      nextY2,
    });
  }

  // Pass 2: Anti-overlap clamp against all horizontally overlapping form fields (>= 0.5 pt gap, min height 8 pt)
  const patches: FixFormFieldPatch[] = [];
  const summaryCounts = {
    totalFixed: 0,
    baselineSnapped: 0,
    fontAdjusted: 0,
    heightAdjusted: 0,
    alignmentAdjusted: 0,
  };

  for (const cand of pendingCandidates) {
    const {
      annot,
      fx1,
      fy1,
      fx2,
      fy2,
      fh,
      borderW,
      curBaselineY,
      targetBaselineY,
      didSnapBaseline,
      resolvedFontPt,
      existingAlign,
      nextTextAlign,
    } = cand;
    let nextY1 = cand.nextY1;
    let nextY2 = cand.nextY2;

    const curMidY = (fy1 + fy2) * 0.5;
    let minAllowedY1 = 2;
    let maxAllowedY2 = pageH - 2;
    for (const other of allPageFormFields) {
      if (other.annot.id === annot.id) continue;
      const otherRect = finalRectByAnnotId.get(other.annot.id) ?? other.rect;
      const ovX = Math.min(fx2, otherRect.x2) - Math.max(fx1, otherRect.x1);
      if (ovX <= 2) continue;
      const otherMidY = (otherRect.y1 + otherRect.y2) * 0.5;
      if (otherMidY < curMidY && otherRect.y2 <= Math.max(fy2, nextY2) + 1) {
        minAllowedY1 = Math.max(minAllowedY1, otherRect.y2 + 0.5);
      } else if (otherMidY > curMidY && otherRect.y1 >= Math.min(fy1, nextY1) - 1) {
        maxAllowedY2 = Math.min(maxAllowedY2, otherRect.y1 - 0.5);
      }
    }

    if (nextY1 < minAllowedY1) nextY1 = minAllowedY1;
    if (nextY2 > maxAllowedY2) nextY2 = maxAllowedY2;

    if (nextY2 - nextY1 < 8) {
      if (maxAllowedY2 - minAllowedY1 >= 8) {
        // Preserve 8 pt minimum height anchored as close to targetBaselineY as neighbor bounds allow
        const minOffset = getSingleLineBaselineOffsetFromBottomPt(8, borderW);
        let anchoredY2 = Math.min(
          maxAllowedY2,
          Math.max(minAllowedY1 + 8, targetBaselineY + minOffset)
        );
        let anchoredY1 = anchoredY2 - 8;
        if (anchoredY1 < minAllowedY1) {
          anchoredY1 = minAllowedY1;
          anchoredY2 = Math.min(maxAllowedY2, anchoredY1 + 8);
        }
        nextY1 = anchoredY1;
        nextY2 = anchoredY2;
      } else {
        // Not enough vertical room between adjacent fields — preserve original vertical bounds
        nextY1 = fy1;
        nextY2 = fy2;
      }
    }

    const nextH = nextY2 - nextY1;
    finalRectByAnnotId.set(annot.id, { x1: fx1, y1: nextY1, x2: fx2, y2: nextY2 });

    const yDeltaPt = Math.abs(nextY1 - fy1);
    const hDeltaPt = Math.abs(nextH - fh);
    const nextBaselineY = nextY2 - getSingleLineBaselineOffsetFromBottomPt(nextH, borderW);

    const baselineSnapped = didSnapBaseline && Math.abs(nextBaselineY - curBaselineY) > 0.25;
    const heightAdjusted = hDeltaPt > 0.25;
    const fontAdjusted =
      (annot.style?.fontSize ?? 0) !== resolvedFontPt ||
      annot.formField?.shrinkToFit !== true ||
      annot.formField?.scrollLongText !== false;
    const alignmentAdjusted = (existingAlign ?? 'left') !== nextTextAlign;

    const hasMaterialChange =
      yDeltaPt > 0.25 || heightAdjusted || fontAdjusted || alignmentAdjusted;
    if (!hasMaterialChange) continue;

    patches.push({
      annotId: annot.id,
      nextY: nextY1 / pageH,
      nextHeight: nextH / pageH,
      nextFontSize: resolvedFontPt,
      nextTextAlign,
      nextShrinkToFit: true,
      nextScrollLongText: false,
      changedFlags: {
        baselineSnapped,
        fontAdjusted,
        heightAdjusted,
        alignmentAdjusted,
      },
    });

    summaryCounts.totalFixed++;
    if (baselineSnapped) summaryCounts.baselineSnapped++;
    if (fontAdjusted) summaryCounts.fontAdjusted++;
    if (heightAdjusted) summaryCounts.heightAdjusted++;
    if (alignmentAdjusted) summaryCounts.alignmentAdjusted++;
  }

  return { patches, summaryCounts };
}

