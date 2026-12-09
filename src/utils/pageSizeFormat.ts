import type { PageDimension } from '../types/pdf';

export const PDF_POINTS_PER_INCH = 72;
export const PAGE_SIZE_TOLERANCE_IN = 0.15;
export const PAGE_SIZE_PILL_PREFS_STORAGE_KEY = 'hezpdf.pageSizePillPrefs';

export type PageSizeOrientationMode =
  | 'letter-legal-landscape'
  | 'landscape-only'
  | 'always'
  | 'off';

export type PageSizePillPosition = 'left' | 'center' | 'right';

export interface PageSizePillPrefs {
  showMeasurements: boolean;
  showCommonNames: boolean;
  orientationMode: PageSizeOrientationMode;
  position: PageSizePillPosition;
  showFirstAndLast: boolean;
}

export const DEFAULT_PAGE_SIZE_PILL_PREFS: PageSizePillPrefs = {
  showMeasurements: true,
  showCommonNames: false,
  orientationMode: 'letter-legal-landscape',
  position: 'left',
  showFirstAndLast: true,
};

export interface PageSizeInches {
  widthIn: number;
  heightIn: number;
}

interface CommonPaperSpec {
  id: string;
  name: string;
  landscapeName?: string;
  shortIn: number;
  longIn: number;
  isLetterOrLegal?: boolean;
}

const MM_PER_INCH = 25.4;

const COMMON_PAPER_SPECS: readonly CommonPaperSpec[] = [
  { id: 'letter', name: 'Letter', shortIn: 8.5, longIn: 11, isLetterOrLegal: true },
  { id: 'legal', name: 'Legal', shortIn: 8.5, longIn: 14, isLetterOrLegal: true },
  { id: 'tabloid-ledger', name: 'Tabloid', landscapeName: 'Ledger', shortIn: 11, longIn: 17 },
  { id: 'half-letter', name: 'Half Letter', shortIn: 5.5, longIn: 8.5 },
  { id: 'arch-a', name: 'ARCH A', shortIn: 9, longIn: 12 },
  { id: 'arch-b', name: 'ARCH B', shortIn: 12, longIn: 18 },
  { id: 'arch-c', name: 'ARCH C', shortIn: 18, longIn: 24 },
  { id: 'arch-d', name: 'ARCH D', shortIn: 24, longIn: 36 },
  { id: 'arch-e', name: 'ARCH E', shortIn: 36, longIn: 48 },
  { id: 'ansi-c', name: 'ANSI C', shortIn: 17, longIn: 22 },
  { id: 'ansi-d', name: 'ANSI D', shortIn: 22, longIn: 34 },
  { id: 'ansi-e', name: 'ANSI E', shortIn: 34, longIn: 44 },
  { id: 'a5', name: 'A5', shortIn: 148 / MM_PER_INCH, longIn: 210 / MM_PER_INCH },
  { id: 'a4', name: 'A4', shortIn: 210 / MM_PER_INCH, longIn: 297 / MM_PER_INCH },
  { id: 'a3', name: 'A3', shortIn: 297 / MM_PER_INCH, longIn: 420 / MM_PER_INCH },
  { id: 'a2', name: 'A2', shortIn: 420 / MM_PER_INCH, longIn: 594 / MM_PER_INCH },
  { id: 'a1', name: 'A1', shortIn: 594 / MM_PER_INCH, longIn: 841 / MM_PER_INCH },
  { id: 'a0', name: 'A0', shortIn: 841 / MM_PER_INCH, longIn: 1189 / MM_PER_INCH },
];

/**
 * Converts PDF points to inches, optionally applying a raw page rotation in degrees
 * (swapping width/height on 90° / 270°).
 */
export function pdfPointsToInches(
  widthPt: number,
  heightPt: number,
  rawRotationDeg?: number
): PageSizeInches {
  const normRot =
    rawRotationDeg !== undefined ? (((rawRotationDeg % 360) + 360) % 360) : 0;
  const swaps = normRot === 90 || normRot === 270;
  const visualW = swaps ? heightPt : widthPt;
  const visualH = swaps ? widthPt : heightPt;
  return {
    widthIn: visualW / PDF_POINTS_PER_INCH,
    heightIn: visualH / PDF_POINTS_PER_INCH,
  };
}

/**
 * Converts a HezPDF `PageDimension` (whose `width` and `height` are already
 * post-rotation visual dimensions in PDF points at scale 1) into inches.
 */
export function pageDimensionToInches(
  dim: Pick<PageDimension, 'width' | 'height'> | undefined | null
): PageSizeInches | null {
  if (!dim || !Number.isFinite(dim.width) || !Number.isFinite(dim.height)) {
    return null;
  }
  if (dim.width <= 0 || dim.height <= 0) {
    return null;
  }
  return {
    widthIn: dim.width / PDF_POINTS_PER_INCH,
    heightIn: dim.height / PDF_POINTS_PER_INCH,
  };
}

/**
 * Two pages are considered equal in size if both width and height are within ±0.15".
 */
export function arePageSizesEqual(
  a: PageSizeInches,
  b: PageSizeInches,
  toleranceIn: number = PAGE_SIZE_TOLERANCE_IN
): boolean {
  return (
    Math.abs(a.widthIn - b.widthIn) <= toleranceIn &&
    Math.abs(a.heightIn - b.heightIn) <= toleranceIn
  );
}

export function doPageSizesDiffer(
  a: PageSizeInches,
  b: PageSizeInches,
  toleranceIn: number = PAGE_SIZE_TOLERANCE_IN
): boolean {
  return !arePageSizesEqual(a, b, toleranceIn);
}

/**
 * Formats an inch measurement with up to 2 decimal places, stripping unnecessary trailing zeros.
 * Examples: 8.5 -> "8.5", 11.001 -> "11", 8.2677 -> "8.27".
 */
export function formatInchesNumber(inches: number): string {
  const rounded = Math.round(inches * 100) / 100;
  return rounded.toFixed(2).replace(/\.?0+$/, '');
}

export function formatPageMeasurements(size: PageSizeInches): string {
  return `${formatInchesNumber(size.widthIn)}" × ${formatInchesNumber(size.heightIn)}"`;
}

export interface MatchedPaperSpec {
  id: string;
  name: string;
  isLetterOrLegal: boolean;
}

/**
 * Matches a page size (portrait or landscape) to a known common paper size within ±0.15" tolerance.
 */
export function matchCommonPaperSize(
  size: PageSizeInches,
  toleranceIn: number = PAGE_SIZE_TOLERANCE_IN
): MatchedPaperSpec | null {
  const shortIn = Math.min(size.widthIn, size.heightIn);
  const longIn = Math.max(size.widthIn, size.heightIn);
  const isLandscape = size.widthIn > size.heightIn;

  let bestSpec: CommonPaperSpec | null = null;
  let bestDelta = Infinity;

  for (const spec of COMMON_PAPER_SPECS) {
    const dShort = Math.abs(shortIn - spec.shortIn);
    const dLong = Math.abs(longIn - spec.longIn);
    if (dShort <= toleranceIn && dLong <= toleranceIn) {
      const score = dShort + dLong;
      if (score < bestDelta) {
        bestDelta = score;
        bestSpec = spec;
      }
    }
  }

  if (!bestSpec) return null;

  return {
    id: bestSpec.id,
    name: isLandscape && bestSpec.landscapeName ? bestSpec.landscapeName : bestSpec.name,
    isLetterOrLegal: Boolean(bestSpec.isLetterOrLegal),
  };
}

export function getCommonPaperName(
  size: PageSizeInches,
  toleranceIn: number = PAGE_SIZE_TOLERANCE_IN
): string | null {
  return matchCommonPaperSize(size, toleranceIn)?.name ?? null;
}

/**
 * Formats the final display label for a page size pill according to user preferences.
 */
export function formatPageSizeLabel(
  size: PageSizeInches,
  prefs: PageSizePillPrefs
): string {
  const matched = matchCommonPaperSize(size);
  const measurements = formatPageMeasurements(size);

  let base: string;
  if (prefs.showCommonNames && prefs.showMeasurements) {
    base = matched ? `${matched.name} · ${measurements}` : measurements;
  } else if (prefs.showCommonNames) {
    base = matched ? matched.name : measurements;
  } else {
    base = measurements;
  }

  const isLandscape = size.widthIn > size.heightIn;
  let orientationSuffix = '';

  switch (prefs.orientationMode) {
    case 'letter-legal-landscape':
      if (isLandscape && matched?.isLetterOrLegal) {
        orientationSuffix = 'Landscape';
      }
      break;
    case 'landscape-only':
      if (isLandscape) {
        orientationSuffix = 'Landscape';
      }
      break;
    case 'always':
      orientationSuffix = isLandscape ? 'Landscape' : 'Portrait';
      break;
    case 'off':
    default:
      break;
  }

  return orientationSuffix ? `${base} ${orientationSuffix}` : base;
}

const VALID_ORIENTATION_MODES: ReadonlySet<PageSizeOrientationMode> = new Set([
  'letter-legal-landscape',
  'landscape-only',
  'always',
  'off',
]);

const VALID_POSITIONS: ReadonlySet<PageSizePillPosition> = new Set([
  'left',
  'center',
  'right',
]);

export function sanitizePageSizePillPrefs(raw: unknown): PageSizePillPrefs {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_PAGE_SIZE_PILL_PREFS };
  }
  const obj = raw as Record<string, unknown>;
  let showMeasurements =
    typeof obj.showMeasurements === 'boolean'
      ? obj.showMeasurements
      : DEFAULT_PAGE_SIZE_PILL_PREFS.showMeasurements;
  const showCommonNames =
    typeof obj.showCommonNames === 'boolean'
      ? obj.showCommonNames
      : DEFAULT_PAGE_SIZE_PILL_PREFS.showCommonNames;

  if (!showMeasurements && !showCommonNames) {
    showMeasurements = true;
  }

  const orientationMode =
    typeof obj.orientationMode === 'string' &&
    VALID_ORIENTATION_MODES.has(obj.orientationMode as PageSizeOrientationMode)
      ? (obj.orientationMode as PageSizeOrientationMode)
      : DEFAULT_PAGE_SIZE_PILL_PREFS.orientationMode;

  const position =
    typeof obj.position === 'string' &&
    VALID_POSITIONS.has(obj.position as PageSizePillPosition)
      ? (obj.position as PageSizePillPosition)
      : DEFAULT_PAGE_SIZE_PILL_PREFS.position;

  const showFirstAndLast =
    typeof obj.showFirstAndLast === 'boolean'
      ? obj.showFirstAndLast
      : DEFAULT_PAGE_SIZE_PILL_PREFS.showFirstAndLast;

  return {
    showMeasurements,
    showCommonNames,
    orientationMode,
    position,
    showFirstAndLast,
  };
}

/**
 * Merges a partial preference update while guaranteeing that `showMeasurements`
 * and `showCommonNames` can never both be `false` simultaneously.
 */
export function mergePageSizePillPrefs(
  prev: PageSizePillPrefs,
  patch: Partial<PageSizePillPrefs>
): PageSizePillPrefs {
  const next: PageSizePillPrefs = {
    ...prev,
    ...patch,
  };

  if (!next.showMeasurements && !next.showCommonNames) {
    if (patch.showMeasurements === false && patch.showCommonNames === undefined) {
      next.showCommonNames = true;
    } else if (patch.showCommonNames === false && patch.showMeasurements === undefined) {
      next.showMeasurements = true;
    } else {
      next.showMeasurements = true;
    }
  }

  return sanitizePageSizePillPrefs(next);
}

export function loadPageSizePillPrefs(): PageSizePillPrefs {
  if (typeof window === 'undefined') {
    return { ...DEFAULT_PAGE_SIZE_PILL_PREFS };
  }
  try {
    const raw = window.localStorage.getItem(PAGE_SIZE_PILL_PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PAGE_SIZE_PILL_PREFS };
    return sanitizePageSizePillPrefs(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_PAGE_SIZE_PILL_PREFS };
  }
}

export function savePageSizePillPrefs(prefs: PageSizePillPrefs): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      PAGE_SIZE_PILL_PREFS_STORAGE_KEY,
      JSON.stringify(sanitizePageSizePillPrefs(prefs))
    );
  } catch {
    // Ignore storage quota / private mode errors
  }
}
