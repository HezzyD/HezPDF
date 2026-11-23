import * as pdfjsLib from 'pdfjs-dist';
import type { PDFPageProxy } from 'pdfjs-dist';
import {
  AngleSnapStep,
  AnnotationStyle,
  AnnotationType,
  DebugTextItemInfo,
  DebugVectorLineInfo,
  PageDebugSnapshot,
  PageSnapTargets,
  PdfAnnotation,
  SnapGuideLine,
  SnapOffsetSettings,
  SnapProximitySettings,
  TextChunkSnapTarget,
  ToolId,
  ToolSnapSettings,
  ToolSnapSettingsMap,
  VectorLineSnapTarget,
} from '../types/pdf';
import { expandTabsInString, measureSingleLineWithTabs } from './richText';
import {
  computeTypewriterFitScale,
  getTypewriterBaselineOffsetPt,
  getTypewriterBorderPt,
  normalizeTypewriterRotationDeg,
} from './typewriterLayout';

export { getTypewriterBaselineOffsetPt };

export const SCREEN_SNAP_THRESHOLD_PX = 10;

export const DEFAULT_SNAP_OFFSET_SETTINGS: SnapOffsetSettings = {
  typewriter: { underscoreOffsetPct: 0, vectorOffsetPct: 0 },
  signature: { underscoreOffsetPct: 0, vectorOffsetPct: 0 },
};

export const SIGNATURE_REF_TEXT_HEIGHT_PT = 15; // 12pt * 1.25 standard line height

export const DEFAULT_SNAP_PROXIMITY: SnapProximitySettings = {
  textLineRadiusPx: 10,
  textEdgeRadiusPx: 5.5,
  lineSnapRadiusPx: 10,
  textBandReachPt: 36,
  lineExtensionReachPt: 22,
};

export const DEFAULT_TOOL_SNAP: ToolSnapSettings = {
  snapBaseline: false,
  snapBelowText: true,
  snapTopOfText: true,
  lineSnapEnabled: true,
  snapUnderscoreLines: true,
  angleSnapEnabled: true,
  angleStep: 45,
  circleSnapEnabled: false,
  smartAlignEnabled: false,
};

export const INITIAL_TOOL_SNAP_SETTINGS: ToolSnapSettingsMap = {
  'area-highlight': {
    snapBaseline: true,
    snapBelowText: true,
    snapTopOfText: true,
    lineSnapEnabled: true,
    snapUnderscoreLines: true,
    angleSnapEnabled: false,
    angleStep: 45,
  },
  line: {
    snapBaseline: true,
    snapBelowText: true,
    snapTopOfText: true,
    lineSnapEnabled: true,
    snapUnderscoreLines: true,
    angleSnapEnabled: true,
    angleStep: 45,
  },
  arrow: {
    snapBaseline: true,
    snapBelowText: true,
    snapTopOfText: true,
    lineSnapEnabled: true,
    snapUnderscoreLines: true,
    angleSnapEnabled: true,
    angleStep: 45,
  },
  distance: {
    snapBaseline: true,
    snapBelowText: true,
    snapTopOfText: true,
    lineSnapEnabled: true,
    snapUnderscoreLines: true,
    angleSnapEnabled: true,
    angleStep: 45,
  },
  rect: {
    snapBaseline: false,
    snapBelowText: true,
    snapTopOfText: true,
    lineSnapEnabled: true,
    snapUnderscoreLines: true,
    angleSnapEnabled: false,
    angleStep: 45,
    circleSnapEnabled: false,
  },
  oval: {
    snapBaseline: false,
    snapBelowText: true,
    snapTopOfText: true,
    lineSnapEnabled: true,
    snapUnderscoreLines: true,
    angleSnapEnabled: false,
    angleStep: 45,
    circleSnapEnabled: false,
  },
  cloud: {
    snapBaseline: false,
    snapBelowText: true,
    snapTopOfText: true,
    lineSnapEnabled: true,
    snapUnderscoreLines: true,
    angleSnapEnabled: false,
    angleStep: 45,
  },
  textbox: {
    snapBaseline: false,
    snapBelowText: true,
    snapTopOfText: true,
    lineSnapEnabled: true,
    snapUnderscoreLines: true,
    angleSnapEnabled: false,
    angleStep: 45,
  },
  callout: {
    snapBaseline: false,
    snapBelowText: true,
    snapTopOfText: true,
    lineSnapEnabled: true,
    snapUnderscoreLines: true,
    angleSnapEnabled: false,
    angleStep: 45,
  },
  typewriter: {
    snapBaseline: true,
    snapBelowText: true,
    snapTopOfText: true,
    lineSnapEnabled: true,
    snapUnderscoreLines: true,
    angleSnapEnabled: false,
    angleStep: 45,
    smartAlignEnabled: true,
  },
  'form-textfield': {
    snapBaseline: false,
    snapBelowText: true,
    snapTopOfText: true,
    lineSnapEnabled: true,
    snapUnderscoreLines: true,
    angleSnapEnabled: false,
    angleStep: 45,
  },
  checkmark: {
    snapBaseline: false,
    snapBelowText: true,
    snapTopOfText: true,
    lineSnapEnabled: true,
    snapUnderscoreLines: true,
    angleSnapEnabled: false,
    angleStep: 45,
  },
  stamp: {
    snapBaseline: true,
    snapBelowText: true,
    snapTopOfText: true,
    lineSnapEnabled: true,
    snapUnderscoreLines: true,
    angleSnapEnabled: false,
    angleStep: 45,
    smartAlignEnabled: true,
  },
};

export function isSnapEligibleTool(tool: ToolId | AnnotationType): boolean {
  // Plain text highlighter is excluded from Smart Snapping settings & behavior
  return (
    tool !== 'highlight' &&
    tool !== 'hand' &&
    tool !== 'text-select' &&
    tool !== 'snapshot'
  );
}

export function isAngleSnapTool(tool: ToolId | AnnotationType): boolean {
  return tool === 'line' || tool === 'arrow' || tool === 'distance';
}

export function allowsWritingLineTarget(_tool: ToolId | AnnotationType): boolean {
  return true;
}

/**
 * Returns the exact outward half-stroke clearance in PDF User Space (points)
 * for tools whose SVG stroke is centered on the shape boundary.
 * Ignores selection glows, outlines, and UI handles. Borderless and border-box
 * HTML annotations (area-highlight, typewriter, textbox, callout, etc.) return 0.
 */
export function getToolBorderOffsetPt(
  tool: ToolId | AnnotationType,
  strokeWidthPt: number,
  _scale = 1
): number {
  if (
    tool === 'line' ||
    tool === 'arrow' ||
    tool === 'distance' ||
    tool === 'oval' ||
    tool === 'cloud' ||
    tool === 'ink' ||
    tool === 'callout'
  ) {
    return Math.max(0, strokeWidthPt) / 2;
  }
  return 0;
}

/**
 * Returns the inward half-border center inset (in PDF points) for CSS border-box
 * textbox annotations with a visible border, and 0 for borderless or SVG-stroke-centered
 * shapes (rect, oval, cloud, etc.).
 */
export function getBorderBoxCenterInsetPt(
  tool: ToolId | AnnotationType,
  style?: Partial<AnnotationStyle>,
  scale = 1
): number {
  if (tool !== 'textbox') return 0;
  const strokeColor = style?.strokeColor;
  const borderOp = style?.borderOpacity ?? 1;
  const strokeWidth = style?.strokeWidth ?? 0;
  if (!strokeColor || strokeColor === 'transparent' || borderOp <= 0 || strokeWidth <= 0) {
    return 0;
  }
  const effBwPt = Math.max(1 / Math.max(0.1, scale), strokeWidth);
  return effBwPt / 2;
}

export function resolveEffectiveSnapConfig(params: {
  tool: ToolId | AnnotationType;
  settingsMap: ToolSnapSettingsMap;
  globalSnapEnabled: boolean;
  ctrlPressed: boolean;
  shiftPressed: boolean;
}): {
  snapBaseline: boolean;
  snapBelowText: boolean;
  snapTopOfText: boolean;
  lineSnap: boolean;
  snapUnderscoreLines: boolean;
  angleSnap: boolean;
  angleStep: AngleSnapStep;
  circleSnap: boolean;
  smartAlign: boolean;
  autoFitToggle: boolean;
} {
  const { tool, settingsMap, globalSnapEnabled, ctrlPressed, shiftPressed } = params;
  const isStampTool = tool === 'stamp' || tool === 'signature' || tool === 'image-stamp';
  const mapKey: ToolId = isStampTool ? 'stamp' : (tool as ToolId);
  const raw = settingsMap[mapKey] || DEFAULT_TOOL_SNAP;
  const canBaseline = allowsWritingLineTarget(tool);

  // Shift toggles 1:1 for Oval and Rectangle; Ctrl never toggles 1:1
  const baseCircle = Boolean(raw.circleSnapEnabled);
  const circleSnap =
    tool === 'oval' || tool === 'rect' ? (shiftPressed ? !baseCircle : baseCircle) : false;

  const autoFitToggle = isStampTool ? shiftPressed : false;

  if (!globalSnapEnabled || !isSnapEligibleTool(tool)) {
    return {
      snapBaseline: false,
      snapBelowText: false,
      snapTopOfText: false,
      lineSnap: false,
      snapUnderscoreLines: false,
      angleSnap: false,
      angleStep: raw.angleStep,
      circleSnap,
      smartAlign: false,
      autoFitToggle,
    };
  }

  const baseBaseline = canBaseline && raw.snapBaseline;
  const baseBelow = raw.snapBelowText;
  const baseTop = raw.snapTopOfText;
  const baseLine = raw.lineSnapEnabled;
  const baseUnderscore = raw.snapUnderscoreLines !== false;
  const rawSmartAlign = raw.smartAlignEnabled !== false;

  // Signature / Stamp tool:
  // - Holding Ctrl turns off snapping during signature placement
  // - Smart Alignment requires Writing Line (snapBaseline) to be ON
  // - Holding Shift toggles Auto-Fit (Shrink/Expand), NOT Smart Alignment
  if (isStampTool) {
    const snapBaseline = ctrlPressed ? false : baseBaseline;
    const snapBelowText = ctrlPressed ? false : baseBelow;
    const snapTopOfText = ctrlPressed ? false : baseTop;
    const lineSnap = ctrlPressed ? false : baseLine;
    const smartAlign = ctrlPressed ? false : snapBaseline && rawSmartAlign;

    return {
      snapBaseline,
      snapBelowText,
      snapTopOfText,
      lineSnap,
      snapUnderscoreLines: lineSnap,
      angleSnap: false,
      angleStep: raw.angleStep,
      circleSnap,
      smartAlign,
      autoFitToggle,
    };
  }

  // Typewriter tool:
  // - Holding Shift toggles Smart Alignment (when Writing Line is ON)
  // - Holding Ctrl toggles 'normal' snapping features (Below Text, Top of Text, Vertical Line Snap),
  //   while leaving Writing Line snapping ON (and Smart Alignment matching its setting)
  if (tool === 'typewriter') {
    const anyNormalOn = baseBelow || baseTop || baseLine;
    const snapBelowText = ctrlPressed ? !anyNormalOn : baseBelow;
    const snapTopOfText = ctrlPressed ? !anyNormalOn : baseTop;
    const lineSnap = ctrlPressed ? !anyNormalOn : baseLine;
    const snapBaseline = ctrlPressed ? true : baseBaseline;
    const smartAlign = !snapBaseline
      ? false
      : ctrlPressed
      ? rawSmartAlign
      : shiftPressed
      ? !rawSmartAlign
      : rawSmartAlign;

    return {
      snapBaseline,
      snapBelowText,
      snapTopOfText,
      lineSnap,
      snapUnderscoreLines: lineSnap,
      angleSnap: false,
      angleStep: raw.angleStep,
      circleSnap,
      smartAlign,
      autoFitToggle: false,
    };
  }

  const anyPageSnapOn = baseBaseline || baseBelow || baseTop || baseLine || baseUnderscore;

  // Holding Ctrl inverts page/text/line snapping (any enabled -> all off; all off -> enabled)
  const snapBaseline = ctrlPressed ? (anyPageSnapOn ? false : canBaseline) : baseBaseline;
  const snapBelowText = ctrlPressed ? !anyPageSnapOn : baseBelow;
  const snapTopOfText = ctrlPressed ? !anyPageSnapOn : baseTop;
  const lineSnap = ctrlPressed ? !anyPageSnapOn : baseLine;
  const snapUnderscoreLines = ctrlPressed ? !anyPageSnapOn : baseUnderscore;

  return {
    snapBaseline,
    snapBelowText,
    snapTopOfText,
    lineSnap,
    snapUnderscoreLines,
    angleSnap: isAngleSnapTool(tool)
      ? shiftPressed
        ? !raw.angleSnapEnabled
        : raw.angleSnapEnabled
      : false,
    angleStep: raw.angleStep,
    circleSnap,
    smartAlign: false,
    autoFitToggle: false,
  };
}

function applyMatrix(
  m: number[],
  x: number,
  y: number
): { x: number; y: number } {
  return {
    x: m[0] * x + m[2] * y + m[4],
    y: m[1] * x + m[3] * y + m[5],
  };
}

let snapMeasureCtx: CanvasRenderingContext2D | null = null;
function getSnapMeasureCtx(): CanvasRenderingContext2D | null {
  if (!snapMeasureCtx && typeof document !== 'undefined') {
    snapMeasureCtx = document.createElement('canvas').getContext('2d');
  }
  return snapMeasureCtx;
}

interface PdfTextStyleInfo {
  ascent?: number;
  descent?: number;
  fontFamily?: string;
}

function resolveCombinedFontHint(fontName?: string, styleInfo?: PdfTextStyleInfo): string {
  return `${fontName || ''} ${styleInfo?.fontFamily || ''}`.trim();
}

function isBoldFontWeightHint(fontName?: string, fontFamilyHint?: string): boolean {
  const combined = `${fontName || ''} ${fontFamilyHint || ''}`;
  return /(bold|black|heavy|semibold|demibold|extrabold|ultrabold|700|800|900)/i.test(combined);
}

function isItalicFontStyleHint(fontName?: string, fontFamilyHint?: string): boolean {
  const combined = `${fontName || ''} ${fontFamilyHint || ''}`;
  return /(italic|oblique)/i.test(combined);
}

function getCssGenericFamily(fontFamilyHint?: string): string {
  const lowerFamily = (fontFamilyHint || '').toLowerCase();
  if (
    lowerFamily.includes('mono') ||
    lowerFamily.includes('courier') ||
    lowerFamily.includes('consolas') ||
    lowerFamily.includes('menlo')
  ) {
    return 'monospace';
  }
  if (
    (lowerFamily.includes('serif') && !lowerFamily.includes('sans')) ||
    lowerFamily.includes('times') ||
    lowerFamily.includes('georgia') ||
    lowerFamily.includes('garamond') ||
    lowerFamily.includes('palatino')
  ) {
    return 'serif';
  }
  return 'sans-serif';
}

function buildCanvasFontString(
  sizePx: number,
  fontFamilyHint?: string,
  fontName?: string,
  isBoldOverride?: boolean
): string {
  const bold = isBoldOverride ?? isBoldFontWeightHint(fontName, fontFamilyHint);
  const italic = isItalicFontStyleHint(fontName, fontFamilyHint);
  const cssFamily = getCssGenericFamily(resolveCombinedFontHint(fontName, { fontFamily: fontFamilyHint }));
  return `${italic ? 'italic ' : ''}${bold ? 'bold ' : ''}${sizePx}px ${cssFamily}`;
}

/**
 * Computes exact distance in points from text baseline down to the bottom of the font box
 * for Typewriter vector line 1/3 descent placement and Adjust Snap previews.
 */
export function getFontDescentPt(
  fontSizePt: number,
  fontFamily = 'Helvetica, Arial, sans-serif',
  fontWeight?: string,
  fontStyle?: string
): number {
  const size = Number.isFinite(fontSizePt) && fontSizePt > 0 ? fontSizePt : 12;
  const ctx = getSnapMeasureCtx();
  if (ctx) {
    const fStyle = fontStyle === 'italic' ? 'italic' : 'normal';
    const fWeight = fontWeight === 'bold' ? 'bold' : 'normal';
    ctx.font = `${fStyle} ${fWeight} 100px ${fontFamily || 'Helvetica, Arial, sans-serif'}`;
    const m = ctx.measureText('Hgjpqy');
    if (
      typeof m.fontBoundingBoxDescent === 'number' &&
      Number.isFinite(m.fontBoundingBoxDescent) &&
      m.fontBoundingBoxDescent > 0
    ) {
      return size * (m.fontBoundingBoxDescent / 100);
    }
    const g = ctx.measureText('gjpqy');
    if (
      typeof g.actualBoundingBoxDescent === 'number' &&
      Number.isFinite(g.actualBoundingBoxDescent) &&
      g.actualBoundingBoxDescent > 0
    ) {
      return size * (g.actualBoundingBoxDescent / 100);
    }
  }
  return size * 0.22;
}

/**
 * Validates raw PDF.js text matrix and viewport-transformed matrix against degenerate scales,
 * NaN/Infinity values, and corrupt/far off-page transforms.
 */
function isValidPdfTextTransform(
  rawTransform: unknown,
  tx: number[],
  pageW: number,
  pageH: number
): boolean {
  if (!Array.isArray(rawTransform) || rawTransform.length < 6) return false;
  for (let i = 0; i < 6; i++) {
    if (typeof rawTransform[i] !== 'number' || !Number.isFinite(rawTransform[i])) {
      return false;
    }
    if (typeof tx[i] !== 'number' || !Number.isFinite(tx[i])) {
      return false;
    }
  }
  const scaleX = Math.hypot(tx[0], tx[1]);
  const scaleY = Math.hypot(tx[2], tx[3]);
  if (scaleY <= 0.1 || scaleY > 2000 || scaleX > 2000) return false;
  if (
    tx[4] < -pageW ||
    tx[4] > pageW * 2 ||
    tx[5] < -pageH ||
    tx[5] > pageH * 2
  ) {
    return false;
  }
  return true;
}

/**
 * Measures proportional actual cap-height / x-height above baseline (no forced floor).
 * Uses PDF.js style ascent & Canvas actualBoundingBoxAscent normalized across serif/sans/mono & bold weight.
 */
function measureCapHeightRatio(
  text: string,
  fontName?: string,
  styleInfo?: PdfTextStyleInfo,
  isBold?: boolean
): number {
  const trimmed = text.trim();
  const hasTallGlyph = /[A-Z0-9bdfhklt!@#$%^&*()[\]{}|\\/?<>+=~"']/.test(trimmed);
  const styleAscent =
    typeof styleInfo?.ascent === 'number' &&
    Number.isFinite(styleInfo.ascent) &&
    styleInfo.ascent > 0.2 &&
    styleInfo.ascent <= 1.2
      ? styleInfo.ascent
      : null;
  const fallback = hasTallGlyph ? (styleAscent ? Math.min(styleAscent, 0.78) : 0.715) : 0.53;
  const ctx = getSnapMeasureCtx();
  if (!ctx || !trimmed) return fallback;

  ctx.font = buildCanvasFontString(100, styleInfo?.fontFamily, fontName, isBold);
  const metrics = ctx.measureText(trimmed);
  if (
    typeof metrics.actualBoundingBoxAscent === 'number' &&
    Number.isFinite(metrics.actualBoundingBoxAscent) &&
    metrics.actualBoundingBoxAscent > 0
  ) {
    const ratio = metrics.actualBoundingBoxAscent / 100;
    if (styleAscent !== null && hasTallGlyph) {
      return Math.max(0.2, Math.min(1.05, ratio * 0.7 + styleAscent * 0.3));
    }
    return Math.max(0.15, Math.min(1.05, ratio));
  }
  return fallback;
}

/**
 * Measures proportional rendered descender floor ("gjpqy") without hardcoded arbitrary floors.
 */
function measureDescenderRatio(
  fontName?: string,
  styleInfo?: PdfTextStyleInfo,
  isBold?: boolean
): number {
  const styleDescent =
    typeof styleInfo?.descent === 'number' &&
    Number.isFinite(styleInfo.descent) &&
    Math.abs(styleInfo.descent) > 0.05 &&
    Math.abs(styleInfo.descent) <= 0.6
      ? Math.abs(styleInfo.descent)
      : null;

  const ctx = getSnapMeasureCtx();
  if (!ctx) return styleDescent ?? 0.21;

  ctx.font = buildCanvasFontString(100, styleInfo?.fontFamily, fontName, isBold);
  const metrics = ctx.measureText('gjpqy');
  if (
    typeof metrics.actualBoundingBoxDescent === 'number' &&
    Number.isFinite(metrics.actualBoundingBoxDescent) &&
    metrics.actualBoundingBoxDescent > 0
  ) {
    const ratio = metrics.actualBoundingBoxDescent / 100;
    if (styleDescent !== null) {
      return Math.max(0.05, Math.min(0.45, ratio * 0.75 + styleDescent * 0.25));
    }
    return Math.max(0.05, Math.min(0.45, ratio));
  }
  return styleDescent ?? 0.21;
}

const UNDERSCORE_CHAR_RE = /[_\uFF3F]/;
const DASH_CHAR_RE = /[-\u2012\u2013\u2014\u2015\u2212\u2500\u2501\u2550]/;
const DOT_CHAR_RE = /[.\u00B7\u2022\u2026]/;
const EMBEDDED_LINE_RUN_RE =
  /([_\uFF3F](?:[ ]*[_\uFF3F]){1,}|[\u2014\u2500\u2501\u2550]{2,}|[-\u2012\u2013\u2015\u2212]{3,}|\.(?:[ ]*\.){3,})/g;

export interface SegmentedTextPiece {
  text: string;
  classification: 'prose' | 'line-equivalent';
  xMin: number;
  xMax: number;
}

/**
 * Classifies PDF.js text items consisting predominantly of repeating line characters
 * (underscores _, hyphens/en-dashes/em-dashes -/–/—, box-drawing rules ─, or dots . with whitespace)
 * so they are routed to the Line/Gridline Snapping Engine instead of prose text snapping.
 */
export function isLineEquivalentTextItem(str: string): boolean {
  const trimmed = str.trim();
  if (!trimmed) return false;
  const nonSpace = trimmed.replace(/\s+/g, '');
  if (nonSpace.length < 2) return false;

  let underscoreOrDash = 0;
  let dotCount = 0;
  for (const ch of nonSpace) {
    if (UNDERSCORE_CHAR_RE.test(ch) || DASH_CHAR_RE.test(ch)) {
      underscoreOrDash++;
    } else if (DOT_CHAR_RE.test(ch)) {
      dotCount++;
    }
  }
  const lineCharCount = underscoreOrDash + dotCount;
  if (lineCharCount === nonSpace.length) {
    return underscoreOrDash >= 2 || dotCount >= 3;
  }
  return lineCharCount >= 3 && lineCharCount / nonSpace.length >= 0.85;
}

function mapSubstringSpanX(
  str: string,
  startIdx: number,
  endIdx: number,
  rawXMin: number,
  rawXMax: number,
  ctx: CanvasRenderingContext2D | null,
  fontSpec: string
): { xMin: number; xMax: number } {
  const spanW = rawXMax - rawXMin;
  const len = str.length;
  if (len === 0 || spanW <= 0) {
    return { xMin: rawXMin, xMax: rawXMax };
  }
  if (ctx) {
    ctx.font = fontSpec;
    const totalW = ctx.measureText(str).width;
    if (totalW > 0) {
      const startW = startIdx > 0 ? ctx.measureText(str.slice(0, startIdx)).width : 0;
      const endW = endIdx < len ? ctx.measureText(str.slice(0, endIdx)).width : totalW;
      const xMin = rawXMin + (startW / totalW) * spanW;
      const xMax = Math.max(xMin, rawXMin + (endW / totalW) * spanW);
      return { xMin, xMax };
    }
  }
  const xMin = rawXMin + (startIdx / len) * spanW;
  const xMax = Math.max(xMin, rawXMin + (endIdx / len) * spanW);
  return { xMin, xMax };
}

/**
 * Segments a PDF.js text item into independent Prose and Line-Equivalent spans.
 */
export function segmentPdfTextItem(
  str: string,
  rawXMin: number,
  rawXMax: number,
  fontFamilyHint?: string,
  fontName?: string
): SegmentedTextPiece[] {
  if (!str || !str.trim()) return [];
  const ctx = getSnapMeasureCtx();
  const fontSpec = buildCanvasFontString(100, fontFamilyHint, fontName);

  if (isLineEquivalentTextItem(str)) {
    const lead = str.length - str.trimStart().length;
    const trail = str.length - str.trimEnd().length;
    const endIdx = Math.max(lead + 1, str.length - trail);
    const { xMin, xMax } = mapSubstringSpanX(str, lead, endIdx, rawXMin, rawXMax, ctx, fontSpec);
    return [
      {
        text: str.trim(),
        classification: 'line-equivalent',
        xMin,
        xMax,
      },
    ];
  }

  EMBEDDED_LINE_RUN_RE.lastIndex = 0;
  const pieces: SegmentedTextPiece[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;

  const pushProseSlice = (startIdx: number, endIdx: number) => {
    if (endIdx <= startIdx) return;
    const sub = str.slice(startIdx, endIdx);
    const trimmed = sub.trim();
    if (!trimmed) return;
    const lead = sub.length - sub.trimStart().length;
    const trail = sub.length - sub.trimEnd().length;
    const s = startIdx + lead;
    const e = Math.max(s + 1, endIdx - trail);
    const { xMin, xMax } = mapSubstringSpanX(str, s, e, rawXMin, rawXMax, ctx, fontSpec);
    pieces.push({
      text: trimmed,
      classification: 'prose',
      xMin,
      xMax,
    });
  };

  while ((match = EMBEDDED_LINE_RUN_RE.exec(str)) !== null) {
    const mStart = match.index;
    const mText = match[0];
    const mEnd = mStart + mText.length;
    if (mStart > cursor) {
      pushProseSlice(cursor, mStart);
    }
    const { xMin, xMax } = mapSubstringSpanX(str, mStart, mEnd, rawXMin, rawXMax, ctx, fontSpec);
    pieces.push({
      text: mText.trim(),
      classification: 'line-equivalent',
      xMin,
      xMax,
    });
    cursor = mEnd;
  }

  if (pieces.length === 0) {
    pushProseSlice(0, str.length);
  } else if (cursor < str.length) {
    pushProseSlice(cursor, str.length);
  }

  return pieces;
}

/**
 * Classifies a line's orientation across 360° relative to horizontal:
 * - Vertical Line Ranges (thickness offset DISABLED): 45° <= θ <= 135° and 225° <= θ <= 315°
 * - Horizontal Line Ranges (thickness offset APPLIED): -45° < θ < 45° and 135° < θ < 225°
 */
export function isVerticalLineAngle(dx: number, dy: number): boolean {
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return false;
  const rawDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
  const deg = ((rawDeg % 360) + 360) % 360;
  return (deg >= 45 && deg <= 135) || (deg >= 225 && deg <= 315);
}

/**
 * Computes proportional vertical stroke center Y, top edge Y, and stroke thickness (in PDF pt)
 * for a line-equivalent text item (_, –, —, -, .) anchored downward from its baseline without artificial floors.
 */
function measureLineEquivalentMetrics(
  str: string,
  baselineY: number,
  fontSize: number,
  fontName?: string,
  styleInfo?: PdfTextStyleInfo,
  isBold?: boolean
): { posPt: number; topPt: number; thicknessPt: number } {
  const nonSpace = str.replace(/\s+/g, '');
  let uCount = 0;
  let dCount = 0;
  let dotCount = 0;
  let sampleChar = '_';
  for (const ch of nonSpace) {
    if (UNDERSCORE_CHAR_RE.test(ch)) {
      uCount++;
      if (uCount === 1) sampleChar = ch;
    } else if (DASH_CHAR_RE.test(ch)) {
      dCount++;
      if (dCount === 1 && uCount === 0) sampleChar = ch;
    } else if (DOT_CHAR_RE.test(ch)) {
      dotCount++;
      if (dotCount === 1 && uCount === 0 && dCount === 0) sampleChar = ch;
    }
  }

  const isUnderscore = uCount >= dCount && uCount >= dotCount;
  const isDash = !isUnderscore && dCount >= dotCount;
  const bold = isBold ?? isBoldFontWeightHint(fontName, styleInfo?.fontFamily);
  const weightThickMult = bold ? 1.35 : 1.0;

  const ctx = getSnapMeasureCtx();
  if (isUnderscore) {
    const cssFam = getCssGenericFamily(resolveCombinedFontHint(fontName, styleInfo));
    let topRatio = cssFam === 'serif' ? 0.08 : cssFam === 'monospace' ? 0.095 : 0.085;
    let thicknessRatio = 0.068 * weightThickMult;

    if (ctx && sampleChar) {
      ctx.font = buildCanvasFontString(100, styleInfo?.fontFamily, fontName, bold);
      const m = ctx.measureText(sampleChar);
      if (
        typeof m.actualBoundingBoxAscent === 'number' &&
        typeof m.actualBoundingBoxDescent === 'number' &&
        Number.isFinite(m.actualBoundingBoxAscent) &&
        Number.isFinite(m.actualBoundingBoxDescent) &&
        (m.actualBoundingBoxAscent !== 0 || m.actualBoundingBoxDescent !== 0)
      ) {
        // Canvas actualBoundingBoxAscent is upward (+ above baseline, - below baseline);
        // topOffsetDown is + when the underscore top lies below baselineY.
        const measuredTopDown = -m.actualBoundingBoxAscent / 100;
        const measuredBottomDown = m.actualBoundingBoxDescent / 100;
        const rawThick = measuredBottomDown - measuredTopDown;
        if (measuredBottomDown > 0 && rawThick > 0.01) {
          topRatio = Math.max(-0.05, Math.min(0.24, measuredTopDown));
          thicknessRatio = Math.max(0.02, Math.min(0.2, rawThick));
        }
      }
    }

    const thicknessPt = Math.max(0.05, thicknessRatio * fontSize);
    const topPt = baselineY + topRatio * fontSize;
    return {
      topPt,
      thicknessPt,
      posPt: topPt + thicknessPt / 2,
    };
  }

  const fallbackCenterRatio = isDash ? -0.27 : -0.05;
  const fallbackThick = Math.max(0.05, fontSize * 0.07 * weightThickMult);

  if (ctx && sampleChar) {
    ctx.font = buildCanvasFontString(100, styleInfo?.fontFamily, fontName, bold);
    const m = ctx.measureText(sampleChar);
    if (
      typeof m.actualBoundingBoxAscent === 'number' &&
      typeof m.actualBoundingBoxDescent === 'number' &&
      Number.isFinite(m.actualBoundingBoxAscent) &&
      Number.isFinite(m.actualBoundingBoxDescent) &&
      (m.actualBoundingBoxAscent !== 0 || m.actualBoundingBoxDescent !== 0)
    ) {
      const centerRatio = (m.actualBoundingBoxDescent - m.actualBoundingBoxAscent) / 200;
      const thickRatio = (m.actualBoundingBoxAscent + m.actualBoundingBoxDescent) / 100;
      if (thickRatio > 0.01) {
        const measuredThick = Math.max(0.05, thickRatio * fontSize);
        const posPt = baselineY + centerRatio * fontSize;
        return {
          posPt,
          thicknessPt: measuredThick,
          topPt: posPt - measuredThick / 2,
        };
      }
    }
  }

  const posPt = baselineY + fallbackCenterRatio * fontSize;
  return {
    posPt,
    thicknessPt: fallbackThick,
    topPt: posPt - fallbackThick / 2,
  };
}

function estimateFallbackTextWidthPt(
  str: string,
  fontSize: number,
  fontName?: string,
  styleInfo?: PdfTextStyleInfo,
  isBold?: boolean
): number {
  const ctx = getSnapMeasureCtx();
  if (ctx) {
    ctx.font = buildCanvasFontString(100, styleInfo?.fontFamily, fontName, isBold);
    const w100 = ctx.measureText(str).width;
    if (Number.isFinite(w100) && w100 > 0) {
      return (w100 / 100) * fontSize;
    }
  }
  return Math.max(0.25, str.length * fontSize * 0.52);
}

/**
 * Extracts zoom-invariant snap targets in PDF User Space (Points at scale=1):
 * 1) Text-Line metrics (Writing Line, Below Text, actual cap-height Top of Text) & Text-Chunk start/end edges.
 *    Note: Repeating underscore/dash/dot text items are reclassified as Line-Equivalent Elements and routed to vectorLines.
 * 2) Horizontal and vertical vector lines from PDF path operators (constructPath / moveTo / lineTo / rectangle)
 *    plus column/row grid lines derived from adjacent aligned text blocks.
 */
export async function extractPageSnapTargets(page: PDFPageProxy): Promise<PageSnapTargets> {
  const baseVp = page.getViewport({ scale: 1 });
  const pageW = baseVp.width;
  const pageH = baseVp.height;

  const textLines: PageSnapTargets['textLines'] = [];
  const textChunks: TextChunkSnapTarget[] = [];
  const vectorLines: VectorLineSnapTarget[] = [];

  // 1. Extract text line metrics & natural chunk edges from PDF.js text content
  const rawTextRuns: Array<{
    xMin: number;
    xMax: number;
    baselineY: number;
    descenderY: number;
    ascenderY: number;
    fontSize: number;
  }> = [];
  const lineEquivRuns: Array<{
    posPt: number;
    startPt: number;
    endPt: number;
    fontSize: number;
    baselineYPt: number;
    thicknessPt: number;
  }> = [];

  try {
    const textContent = await page.getTextContent();
    const styles = (textContent.styles || {}) as Record<string, PdfTextStyleInfo>;

    for (const item of textContent.items) {
      if (!('str' in item) || !item.str || !item.str.trim()) continue;
      const tx = pdfjsLib.Util.transform(baseVp.transform, item.transform);
      if (!isValidPdfTextTransform(item.transform, tx, pageW, pageH)) continue;

      const fontSize = Math.hypot(tx[2], tx[3]);
      const baselineY = tx[5];
      const styleInfo = item.fontName ? styles[item.fontName] : undefined;
      const isBold = isBoldFontWeightHint(item.fontName, styleInfo?.fontFamily);
      const rawItemWidth =
        typeof item.width === 'number' && Number.isFinite(item.width) && item.width > 0
          ? item.width
          : estimateFallbackTextWidthPt(item.str, fontSize, item.fontName, styleInfo, isBold);
      const xScale = Math.hypot(item.transform[0], item.transform[1]);
      const fallbackRatio = xScale > 0 ? Math.hypot(tx[0], tx[1]) / xScale : 1;
      const runW = rawItemWidth * (Number.isFinite(fallbackRatio) && fallbackRatio > 0 ? fallbackRatio : 1);
      const x1 = tx[4];
      const x2 = tx[4] + runW;
      const rawXMin = Math.max(0, Math.min(x1, x2));
      const rawXMax = Math.min(pageW, Math.max(x1, x2));
      if (rawXMax - rawXMin <= 0.1) continue;

      const segments = segmentPdfTextItem(
        item.str,
        rawXMin,
        rawXMax,
        styleInfo?.fontFamily,
        item.fontName
      );
      const descentRatio = measureDescenderRatio(item.fontName, styleInfo, isBold);

      for (const seg of segments) {
        if (seg.classification === 'line-equivalent') {
          const metrics = measureLineEquivalentMetrics(
            seg.text,
            baselineY,
            fontSize,
            item.fontName,
            styleInfo,
            isBold
          );
          if (metrics.posPt >= 0 && metrics.posPt <= pageH && seg.xMax - seg.xMin >= 1) {
            lineEquivRuns.push({
              posPt: metrics.posPt,
              startPt: seg.xMin,
              endPt: seg.xMax,
              fontSize,
              baselineYPt: baselineY,
              thicknessPt: metrics.thicknessPt,
            });
          }
          continue;
        }

        const topRatio = measureCapHeightRatio(seg.text, item.fontName, styleInfo, isBold);
        const ascenderY = baselineY - topRatio * fontSize;
        const descenderY = baselineY + descentRatio * fontSize;

        rawTextRuns.push({
          xMin: seg.xMin,
          xMax: seg.xMax,
          baselineY,
          descenderY,
          ascenderY,
          fontSize,
        });

        textChunks.push({
          xMinPt: seg.xMin,
          xMaxPt: seg.xMax,
          topYPt: ascenderY,
          bottomYPt: descenderY,
        });
      }
    }

    // Merge contiguous line-equivalent segments on the same Y and route directly into vectorLines
    lineEquivRuns.sort((a, b) => a.posPt - b.posPt || a.startPt - b.startPt);
    const mergedLineEquivs: typeof lineEquivRuns = [];
    for (const seg of lineEquivRuns) {
      const prev = mergedLineEquivs.find(
        (m) =>
          Math.abs(m.posPt - seg.posPt) <= Math.max(0.75, seg.fontSize * 0.12) &&
          seg.startPt <= m.endPt + Math.max(1.5, seg.fontSize * 0.45) &&
          seg.endPt >= m.startPt - Math.max(1.5, seg.fontSize * 0.45)
      );
      if (prev) {
        prev.startPt = Math.min(prev.startPt, seg.startPt);
        prev.endPt = Math.max(prev.endPt, seg.endPt);
        prev.thicknessPt = Math.max(prev.thicknessPt, seg.thicknessPt);
        prev.fontSize = Math.max(prev.fontSize, seg.fontSize);
      } else {
        mergedLineEquivs.push({ ...seg });
      }
    }
    for (const m of mergedLineEquivs) {
      if (m.endPt - m.startPt >= Math.max(2, m.fontSize * 0.4)) {
        vectorLines.push({
          orientation: 'h',
          posPt: m.posPt,
          startPt: m.startPt,
          endPt: m.endPt,
          source: 'vector',
          origin: 'line-equiv-text',
          thicknessPt: m.thicknessPt,
          baselineYPt: m.baselineYPt,
          fontSizePt: m.fontSize,
        });
      }
    }

    // Group adjacent runs sharing the same visual baseline into unified line spans
    rawTextRuns.sort((a, b) => a.baselineY - b.baselineY || a.xMin - b.xMin);
    for (const run of rawTextRuns) {
      const existing = textLines.find(
        (tl) =>
          Math.abs(tl.baselineYPt - run.baselineY) <= Math.max(0.75, run.fontSize * 0.18) &&
          run.xMin <= tl.xMaxPt + Math.max(12, run.fontSize * 3) &&
          run.xMax >= tl.xMinPt - Math.max(12, run.fontSize * 3)
      );
      if (existing) {
        existing.xMinPt = Math.min(existing.xMinPt, run.xMin);
        existing.xMaxPt = Math.max(existing.xMaxPt, run.xMax);
        existing.descenderYPt = Math.max(existing.descenderYPt, run.descenderY);
        existing.ascenderYPt = Math.min(existing.ascenderYPt, run.ascenderY);
        existing.fontSizePt = Math.max(existing.fontSizePt, run.fontSize);
      } else {
        textLines.push({
          xMinPt: run.xMin,
          xMaxPt: run.xMax,
          baselineYPt: run.baselineY,
          descenderYPt: run.descenderY,
          ascenderYPt: run.ascenderY,
          fontSizePt: run.fontSize,
        });
      }
    }
  } catch {
    // Graceful fallback if text extraction fails
  }

  // 2. Extract horizontal and vertical vector lines from PDF.js operator list
  try {
    const opList = await page.getOperatorList();
    const { OPS } = pdfjsLib;
    const ctmStack: number[][] = [];
    const lineWidthStack: number[] = [];
    let ctm: number[] = [1, 0, 0, 1, 0, 0];
    let currentLineWidth = 1;
    let curX = 0;
    let curY = 0;
    let startX = 0;
    let startY = 0;
    let pendingSegments: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];

    const addAxisSegment = (
      x1: number,
      y1: number,
      x2: number,
      y2: number,
      src: 'vector' | 'text-grid' = 'vector',
      explicitThickness?: number
    ) => {
      if (!Number.isFinite(x1 + y1 + x2 + y2)) return;
      const dx = Math.abs(x2 - x1);
      const dy = Math.abs(y2 - y1);
      if (dy <= 0.75 && dx >= 8) {
        const posPt = (y1 + y2) / 2;
        const thicknessPt = explicitThickness !== undefined ? explicitThickness : Math.max(0.5, Math.abs(y2 - y1));
        const s = Math.max(0, Math.min(x1, x2));
        const e = Math.min(pageW, Math.max(x1, x2));
        if (posPt >= 2 && posPt <= pageH - 2 && e - s >= 8) {
          vectorLines.push({
            orientation: 'h',
            posPt,
            startPt: s,
            endPt: e,
            source: src,
            origin: src,
            thicknessPt,
          });
        }
      } else if (dx <= 0.75 && dy >= 8) {
        const posPt = (x1 + x2) / 2;
        const s = Math.max(0, Math.min(y1, y2));
        const e = Math.min(pageH, Math.max(y1, y2));
        if (posPt >= 2 && posPt <= pageW - 2 && e - s >= 8) {
          vectorLines.push({
            orientation: 'v',
            posPt,
            startPt: s,
            endPt: e,
            source: src,
            origin: src,
            thicknessPt: explicitThickness,
          });
        }
      }
    };

    const flushSubpathSegments = (
      segs: Array<{ x1: number; y1: number; x2: number; y2: number }>,
      paintOp: number,
      strokeThickPt: number
    ) => {
      if (segs.length === 0) return;
      const isStroke =
        paintOp === OPS.stroke ||
        paintOp === OPS.closeStroke ||
        paintOp === OPS.fillStroke ||
        paintOp === OPS.eoFillStroke ||
        paintOp === OPS.closeFillStroke ||
        paintOp === OPS.closeEOFillStroke;
      const isFillOnly =
        paintOp === OPS.fill || paintOp === OPS.eoFill;

      if (isStroke) {
        for (const sg of segs) {
          addAxisSegment(sg.x1, sg.y1, sg.x2, sg.y2, 'vector', strokeThickPt);
        }
      } else if (isFillOnly) {
        // Many PDFs render thin rules & form underlines as narrow filled rectangles
        const xs = segs.flatMap((s) => [s.x1, s.x2]);
        const ys = segs.flatMap((s) => [s.y1, s.y2]);
        const minX = Math.min(...xs);
        const maxX = Math.max(...xs);
        const minY = Math.min(...ys);
        const maxY = Math.max(...ys);
        const w = maxX - minX;
        const h = maxY - minY;
        const isPageBg = w > pageW * 0.94 && h > pageH * 0.94;
        if (!isPageBg) {
          if (h > 0 && h <= 4 && w >= 12) {
            const cy = (minY + maxY) / 2;
            addAxisSegment(minX, cy, maxX, cy, 'vector', h);
          } else if (w > 0 && w <= 4 && h >= 12) {
            const cx = (minX + maxX) / 2;
            addAxisSegment(cx, minY, cx, maxY, 'vector', w);
          }
        }
      }
    };

    for (let i = 0; i < opList.fnArray.length; i++) {
      const fn = opList.fnArray[i];
      const args = opList.argsArray[i];

      if (fn === OPS.save) {
        ctmStack.push([...ctm]);
        lineWidthStack.push(currentLineWidth);
      } else if (fn === OPS.restore) {
        ctm = ctmStack.pop() || [1, 0, 0, 1, 0, 0];
        currentLineWidth = lineWidthStack.pop() ?? 1;
      } else if (fn === OPS.setLineWidth && Array.isArray(args) && args.length >= 1) {
        const lw = Number(args[0]);
        if (Number.isFinite(lw) && lw > 0) {
          currentLineWidth = lw;
        }
      } else if (fn === OPS.transform && Array.isArray(args) && args.length >= 6) {
        ctm = pdfjsLib.Util.transform(ctm, args as number[]);
      } else if (fn === OPS.constructPath && Array.isArray(args) && args.length >= 2) {
        const paintOp = Number(args[0]);
        const rawData = Array.isArray(args[1]) ? args[1][0] : args[1];
        if (!rawData || typeof rawData.length !== 'number') continue;

        const combined = pdfjsLib.Util.transform(baseVp.transform, ctm);
        const segs: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
        let sx = 0;
        let sy = 0;
        let lx = 0;
        let ly = 0;
        let idx = 0;

        while (idx < rawData.length) {
          const subOp = rawData[idx++];
          if (subOp === 0) {
            // DrawOPS.moveTo
            const p = applyMatrix(combined, rawData[idx++], rawData[idx++]);
            sx = p.x;
            sy = p.y;
            lx = p.x;
            ly = p.y;
          } else if (subOp === 1) {
            // DrawOPS.lineTo
            const p = applyMatrix(combined, rawData[idx++], rawData[idx++]);
            segs.push({ x1: lx, y1: ly, x2: p.x, y2: p.y });
            lx = p.x;
            ly = p.y;
          } else if (subOp === 2) {
            // DrawOPS.curveTo (6 coords)
            idx += 4;
            const p = applyMatrix(combined, rawData[idx++], rawData[idx++]);
            lx = p.x;
            ly = p.y;
          } else if (subOp === 3) {
            // DrawOPS.quadraticCurveTo (4 coords)
            idx += 2;
            const p = applyMatrix(combined, rawData[idx++], rawData[idx++]);
            lx = p.x;
            ly = p.y;
          } else if (subOp === 4) {
            // DrawOPS.closePath
            if (Math.hypot(lx - sx, ly - sy) > 0.5) {
              segs.push({ x1: lx, y1: ly, x2: sx, y2: sy });
            }
            lx = sx;
            ly = sy;
          } else {
            break;
          }
        }
        const strokeThickPt = Math.max(0.5, currentLineWidth * Math.hypot(combined[2], combined[3]));
        flushSubpathSegments(segs, paintOp, strokeThickPt);
      } else if (fn === OPS.moveTo && Array.isArray(args) && args.length >= 2) {
        const combined = pdfjsLib.Util.transform(baseVp.transform, ctm);
        const p = applyMatrix(combined, args[0], args[1]);
        curX = p.x;
        curY = p.y;
        startX = p.x;
        startY = p.y;
      } else if (fn === OPS.lineTo && Array.isArray(args) && args.length >= 2) {
        const combined = pdfjsLib.Util.transform(baseVp.transform, ctm);
        const p = applyMatrix(combined, args[0], args[1]);
        pendingSegments.push({ x1: curX, y1: curY, x2: p.x, y2: p.y });
        curX = p.x;
        curY = p.y;
      } else if (fn === OPS.closePath) {
        pendingSegments.push({ x1: curX, y1: curY, x2: startX, y2: startY });
        curX = startX;
        curY = startY;
      } else if (fn === OPS.rectangle && Array.isArray(args) && args.length >= 4) {
        const combined = pdfjsLib.Util.transform(baseVp.transform, ctm);
        const [rx, ry, rw, rh] = args as number[];
        const p1 = applyMatrix(combined, rx, ry);
        const p2 = applyMatrix(combined, rx + rw, ry);
        const p3 = applyMatrix(combined, rx + rw, ry + rh);
        const p4 = applyMatrix(combined, rx, ry + rh);
        pendingSegments.push(
          { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y },
          { x1: p2.x, y1: p2.y, x2: p3.x, y2: p3.y },
          { x1: p3.x, y1: p3.y, x2: p4.x, y2: p4.y },
          { x1: p4.x, y1: p4.y, x2: p1.x, y2: p1.y }
        );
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
        const combined = pdfjsLib.Util.transform(baseVp.transform, ctm);
        const strokeThickPt = Math.max(0.5, currentLineWidth * Math.hypot(combined[2], combined[3]));
        flushSubpathSegments(pendingSegments, fn, strokeThickPt);
        pendingSegments = [];
      }
    }
  } catch {
    // Graceful fallback if operator parsing encounters exotic stream
  }

  // 3. Derive column grid boundaries from vertically aligned adjacent text blocks
  if (rawTextRuns.length >= 3) {
    const colBuckets: Array<{ xSum: number; count: number; minY: number; maxY: number }> = [];
    for (const run of rawTextRuns) {
      const bucket = colBuckets.find((b) => Math.abs(b.xSum / b.count - run.xMin) <= 2);
      if (bucket) {
        bucket.xSum += run.xMin;
        bucket.count += 1;
        bucket.minY = Math.min(bucket.minY, run.ascenderY);
        bucket.maxY = Math.max(bucket.maxY, run.descenderY);
      } else {
        colBuckets.push({
          xSum: run.xMin,
          count: 1,
          minY: run.ascenderY,
          maxY: run.descenderY,
        });
      }
    }
    for (const b of colBuckets) {
      if (b.count >= 3 && b.maxY - b.minY >= 24) {
        const xPt = b.xSum / b.count;
        const hasNearVector = vectorLines.some(
          (vl) => vl.orientation === 'v' && Math.abs(vl.posPt - xPt) <= 2.5
        );
        if (!hasNearVector) {
          vectorLines.push({
            orientation: 'v',
            posPt: xPt,
            startPt: b.minY,
            endPt: b.maxY,
            source: 'text-grid',
            origin: 'text-grid',
          });
        }
      }
    }
  }

  // Deduplicate identical/collinear/overlapping vector segments
  const deduped = deduplicateVectorLineSnapTargets(vectorLines);

  return { textLines, textChunks, vectorLines: deduped };
}

/**
 * Merges collinear/touching line segments and suppresses shorter overlapping sub-segments
 * along the same span so a single line never creates multiple snap centers.
 */
export function deduplicateVectorLineSnapTargets(
  lines: VectorLineSnapTarget[]
): VectorLineSnapTarget[] {
  if (lines.length <= 1) return lines.map((l) => ({ ...l }));

  const originPriority = (vl: VectorLineSnapTarget): number => {
    if (vl.origin === 'line-equiv-text') return 3;
    if (vl.origin === 'raster-line') return 1;
    if (vl.origin === 'text-grid') return 0;
    return 2; // native 'vector' / 'annotation'
  };

  // Sort longer & higher-priority lines first so native vector/longer spans absorb shorter duplicates
  const sorted = [...lines]
    .map((l) => ({ ...l }))
    .sort((a, b) => {
      const pDiff = originPriority(b) - originPriority(a);
      if (pDiff !== 0) return pDiff;
      return b.endPt - b.startPt - (a.endPt - a.startPt);
    });

  const keep: VectorLineSnapTarget[] = [];
  for (const vl of sorted) {
    const vlLen = Math.max(0, vl.endPt - vl.startPt);
    const parent = keep.find((d) => {
      if (d.orientation !== vl.orientation) return false;
      const hasRaster = d.origin === 'raster-line' || vl.origin === 'raster-line';
      const mergePosTol = hasRaster ? 1.8 : 0.8;
      const subPosTol = hasRaster ? 2.6 : 1.0;
      const posDiff = Math.abs(d.posPt - vl.posPt);
      if (posDiff > subPosTol) return false;
      const overlap = Math.min(d.endPt, vl.endPt) - Math.max(d.startPt, vl.startPt);
      if (vlLen > 0 && overlap / vlLen >= 0.55) return true;
      return (
        posDiff <= mergePosTol &&
        vl.startPt <= d.endPt + 2.0 &&
        vl.endPt >= d.startPt - 2.0
      );
    });

    if (parent) {
      const parentHasRaster = parent.origin === 'raster-line';
      const vlHasRaster = vl.origin === 'raster-line';
      const mergePosTol = parentHasRaster || vlHasRaster ? 1.8 : 0.8;
      if (Math.abs(parent.posPt - vl.posPt) <= mergePosTol) {
        parent.startPt = Math.min(parent.startPt, vl.startPt);
        parent.endPt = Math.max(parent.endPt, vl.endPt);
      }
      if (parent.origin === 'text-grid' && vl.origin && vl.origin !== 'text-grid') {
        parent.origin = vl.origin;
      }
      if (parent.baselineYPt === undefined && vl.baselineYPt !== undefined) {
        parent.baselineYPt = vl.baselineYPt;
      }
      if (parent.fontSizePt === undefined && vl.fontSizePt !== undefined) {
        parent.fontSizePt = vl.fontSizePt;
      }
    } else {
      keep.push(vl);
    }
  }

  return keep;
}

/**
 * Collects raw PDF.js text items (with classification) and extracted vector/line-equivalent targets
 * on a single page for the Debug Inspector tool.
 */
export async function extractPageDebugData(
  page: PDFPageProxy,
  extraRasterLines: VectorLineSnapTarget[] = []
): Promise<PageDebugSnapshot> {
  const baseVp = page.getViewport({ scale: 1 });
  const pageW = baseVp.width;
  const pageH = baseVp.height;
  const textItems: DebugTextItemInfo[] = [];

  try {
    const textContent = await page.getTextContent();
    const styles = (textContent.styles || {}) as Record<string, PdfTextStyleInfo>;

    let itemIndex = 0;
    for (const item of textContent.items) {
      if (!('str' in item) || !item.str || !item.str.trim()) continue;
      const tx = pdfjsLib.Util.transform(baseVp.transform, item.transform);
      if (!isValidPdfTextTransform(item.transform, tx, pageW, pageH)) continue;

      const fontSize = Math.hypot(tx[2], tx[3]);
      const baselineY = tx[5];
      const styleInfo = item.fontName ? styles[item.fontName] : undefined;
      const isBold = isBoldFontWeightHint(item.fontName, styleInfo?.fontFamily);
      const rawItemWidth =
        typeof item.width === 'number' && Number.isFinite(item.width) && item.width > 0
          ? item.width
          : estimateFallbackTextWidthPt(item.str, fontSize, item.fontName, styleInfo, isBold);
      const xScale = Math.hypot(item.transform[0], item.transform[1]);
      const fallbackRatio = xScale > 0 ? Math.hypot(tx[0], tx[1]) / xScale : 1;
      const runW = rawItemWidth * (Number.isFinite(fallbackRatio) && fallbackRatio > 0 ? fallbackRatio : 1);
      const x1 = tx[4];
      const x2 = tx[4] + runW;
      const rawXMin = Math.max(0, Math.min(x1, x2));
      const rawXMax = Math.min(pageW, Math.max(x1, x2));
      if (rawXMax - rawXMin <= 0.1) continue;

      const segments = segmentPdfTextItem(
        item.str,
        rawXMin,
        rawXMax,
        styleInfo?.fontFamily,
        item.fontName
      );
      const descentRatio = measureDescenderRatio(item.fontName, styleInfo, isBold);

      for (const seg of segments) {
        const isLineEquiv = seg.classification === 'line-equivalent';
        let yMinPt: number;
        let yMaxPt: number;
        if (isLineEquiv) {
          const metrics = measureLineEquivalentMetrics(
            seg.text,
            baselineY,
            fontSize,
            item.fontName,
            styleInfo,
            isBold
          );
          yMinPt = metrics.topPt;
          yMaxPt = metrics.topPt + metrics.thicknessPt;
        } else {
          const topRatio = measureCapHeightRatio(seg.text, item.fontName, styleInfo, isBold);
          yMinPt = baselineY - topRatio * fontSize;
          yMaxPt = baselineY + descentRatio * fontSize;
        }

        textItems.push({
          index: itemIndex++,
          str: seg.text,
          xMinPt: seg.xMin,
          yMinPt,
          xMaxPt: seg.xMax,
          yMaxPt,
          baselineYPt: baselineY,
          fontSizePt: fontSize,
          fontName: styleInfo?.fontFamily || item.fontName || 'unknown',
          classification: seg.classification,
        });
      }
    }
  } catch {
    // ignore debug text errors
  }

  const snapTargets = await extractPageSnapTargets(page);
  const combinedLines = deduplicateVectorLineSnapTargets([
    ...snapTargets.vectorLines,
    ...extraRasterLines,
  ]);
  const vectorLines: DebugVectorLineInfo[] = combinedLines.map((vl, idx) => ({
    index: idx,
    orientation: vl.orientation,
    posPt: vl.posPt,
    startPt: vl.startPt,
    endPt: vl.endPt,
    lengthPt: Math.max(0, vl.endPt - vl.startPt),
    origin: vl.origin || vl.source,
  }));

  return {
    pageNumber: page.pageNumber,
    pageWidthPt: pageW,
    pageHeightPt: pageH,
    textItems,
    vectorLines,
  };
}

interface AxisSnapCandidate {
  snappedPt: number;
  guidePosPt: number;
  distPt: number;
  priority: number; // smaller distance + slight preference for overlapping segment
  targetKind?: 'line' | 'baseline' | 'below' | 'top';
}

function findBestHorizontalTarget(params: {
  candidateYPt: number;
  refXMinPt: number;
  refXMaxPt: number;
  targets: PageSnapTargets;
  textThresholdPt: number;
  lineThresholdPt: number;
  textBandReachPt: number;
  lineExtensionReachPt: number;
  useBaseline: boolean;
  useBelowText: boolean;
  useTopOfText: boolean;
  useLineSnap: boolean;
  useUnderscoreLines?: boolean;
  thicknessOffsetPt: number;
  baselineExtraRatio?: number;
}): AxisSnapCandidate | null {
  const {
    candidateYPt,
    refXMinPt,
    refXMaxPt,
    targets,
    textThresholdPt,
    lineThresholdPt,
    textBandReachPt,
    lineExtensionReachPt,
    useBaseline,
    useBelowText,
    useTopOfText,
    useLineSnap,
    useUnderscoreLines = true,
    thicknessOffsetPt,
    baselineExtraRatio = 0.02,
  } = params;

  let best: AxisSnapCandidate | null = null;

  if (useLineSnap || useUnderscoreLines) {
    for (const vl of targets.vectorLines) {
      if (vl.orientation !== 'h') continue;
      if (vl.origin === 'line-equiv-text') {
        if (!useUnderscoreLines) continue;
      } else {
        if (!useLineSnap) continue;
      }
      // Snapping to an existing vector/table line centers directly on the line (offset = 0)
      const dist = Math.abs(candidateYPt - vl.posPt);
      if (dist > lineThresholdPt) continue;

      const overlaps =
        refXMaxPt >= vl.startPt - lineExtensionReachPt &&
        refXMinPt <= vl.endPt + lineExtensionReachPt;
      const score = dist + (overlaps ? 0 : 1.5);
      if (!best || score < best.priority) {
        best = {
          snappedPt: vl.posPt,
          guidePosPt: vl.posPt,
          distPt: dist,
          priority: score,
        };
      }
    }
  }

  if (useBaseline || useBelowText || useTopOfText) {
    for (const tl of targets.textLines) {
      // Only snap to text lines whose horizontal region is within configured band reach
      const overlaps =
        refXMaxPt >= tl.xMinPt - textBandReachPt && refXMinPt <= tl.xMaxPt + textBandReachPt;
      if (!overlaps) continue;

      const textBoxHeightPt = Math.max(2, tl.descenderYPt - tl.ascenderYPt);

      const considerCandidate = (
        baseY: number,
        offsetY: number,
        targetKind: 'baseline' | 'below' | 'top'
      ) => {
        const dist = Math.abs(candidateYPt - offsetY);
        if (dist > textThresholdPt) return;
        const score = dist + 0.15; // slight tie-breaker in favor of exact vector line if coincident
        if (!best || score < best.priority) {
          best = {
            snappedPt: offsetY,
            guidePosPt: baseY,
            distPt: dist,
            priority: score,
            targetKind,
          };
        }
      };

      if (useBaseline) {
        // Writing Line: stroke half-width + configurable ratio outward (0 for stamps, 2% for lines/text)
        considerCandidate(
          tl.baselineYPt,
          tl.baselineYPt + thicknessOffsetPt + baselineExtraRatio * textBoxHeightPt,
          'baseline'
        );
      }
      if (useBelowText) {
        // Below Text: stroke half-width + 1% of text bounding box height outward (downward, away from text)
        considerCandidate(
          tl.descenderYPt,
          tl.descenderYPt + thicknessOffsetPt + 0.01 * textBoxHeightPt,
          'below'
        );
      }
      if (useTopOfText) {
        // Top of Text: stroke half-width + 1% of text bounding box height outward (upward, away from text)
        considerCandidate(
          tl.ascenderYPt,
          tl.ascenderYPt - thicknessOffsetPt - 0.01 * textBoxHeightPt,
          'top'
        );
      }
    }
  }

  return best;
}

function findBestVerticalTarget(params: {
  candidateXPt: number;
  refYMinPt: number;
  refYMaxPt: number;
  targets: PageSnapTargets;
  lineThresholdPt: number;
  textEdgeThresholdPt: number;
  lineExtensionReachPt: number;
  useLineSnap: boolean;
  useUnderscoreLines?: boolean;
  useTextEdges: boolean;
  thicknessOffsetPt: number;
}): AxisSnapCandidate | null {
  const {
    candidateXPt,
    refYMinPt,
    refYMaxPt,
    targets,
    lineThresholdPt,
    textEdgeThresholdPt,
    lineExtensionReachPt,
    useLineSnap,
    useUnderscoreLines = true,
    useTextEdges,
    thicknessOffsetPt,
  } = params;

  let best: AxisSnapCandidate | null = null;
  if (useLineSnap || useUnderscoreLines) {
    for (const vl of targets.vectorLines) {
      if (vl.origin === 'line-equiv-text') {
        if (!useUnderscoreLines) continue;
      } else {
        if (!useLineSnap) continue;
      }
      if (vl.orientation === 'v') {
        // Snapping to an existing form/table vertical line centers directly on the line (offset = 0)
        const dist = Math.abs(candidateXPt - vl.posPt);
        if (dist > lineThresholdPt) continue;

        const overlaps =
          refYMaxPt >= vl.startPt - lineExtensionReachPt &&
          refYMinPt <= vl.endPt + lineExtensionReachPt;
        const score = dist + (overlaps ? 0 : 1.5);
        if (!best || score < best.priority) {
          best = {
            snappedPt: vl.posPt,
            guidePosPt: vl.posPt,
            distPt: dist,
            priority: score,
          };
        }
      } else if (
        vl.orientation === 'h' &&
        refYMaxPt >= vl.posPt - lineExtensionReachPt &&
        refYMinPt <= vl.posPt + lineExtensionReachPt
      ) {
        // Also align X to endpoints of horizontal lines (e.g. underscore blanks or form rules)
        for (const endX of [vl.startPt, vl.endPt]) {
          const dist = Math.abs(candidateXPt - endX);
          if (dist > lineThresholdPt) continue;
          const score = dist + 0.35;
          if (!best || score < best.priority) {
            best = {
              snappedPt: endX,
              guidePosPt: endX,
              distPt: dist,
              priority: score,
            };
          }
        }
      }
    }
  }

  if (useTextEdges && targets.textChunks && targets.textChunks.length > 0) {
    for (const chunk of targets.textChunks) {
      if (refYMaxPt < chunk.topYPt - 80 || refYMinPt > chunk.bottomYPt + 80) continue;
      const sameBand = refYMaxPt >= chunk.topYPt - 18 && refYMinPt <= chunk.bottomYPt + 18;
      const bandPenalty = sameBand ? 0.1 : 1.1;

      const leftSnapPt = chunk.xMinPt - thicknessOffsetPt;
      const dLeft = Math.abs(candidateXPt - leftSnapPt);
      if (dLeft <= textEdgeThresholdPt) {
        const score = dLeft + bandPenalty;
        if (!best || score < best.priority) {
          best = {
            snappedPt: leftSnapPt,
            guidePosPt: chunk.xMinPt,
            distPt: dLeft,
            priority: score,
          };
        }
      }

      const rightSnapPt = chunk.xMaxPt + thicknessOffsetPt;
      const dRight = Math.abs(candidateXPt - rightSnapPt);
      if (dRight <= textEdgeThresholdPt) {
        const score = dRight + bandPenalty;
        if (!best || score < best.priority) {
          best = {
            snappedPt: rightSnapPt,
            guidePosPt: chunk.xMaxPt,
            distPt: dRight,
            priority: score,
          };
        }
      }
    }
  }
  return best;
}

/**
 * Snaps a single point (used for start-point hover preview, pointerDown start points, placements, or resize handles).
 */
export function solvePointSnap(params: {
  rawXPt: number;
  rawYPt: number;
  pageWidthPt: number;
  pageHeightPt: number;
  scale: number;
  targets: PageSnapTargets;
  useBaseline: boolean;
  useBelowText: boolean;
  useTopOfText: boolean;
  useLineSnap: boolean;
  useUnderscoreLines?: boolean;
  thicknessOffsetPt: number;
  proximity?: SnapProximitySettings;
  snapX?: boolean;
  snapY?: boolean;
  emitPointGuide?: boolean;
}): { xPt: number; yPt: number; guides: SnapGuideLine[]; snapped: boolean } {
  const {
    rawXPt,
    rawYPt,
    pageWidthPt,
    pageHeightPt,
    scale,
    targets,
    useBaseline,
    useBelowText,
    useTopOfText,
    useLineSnap,
    useUnderscoreLines = true,
    thicknessOffsetPt,
    proximity = DEFAULT_SNAP_PROXIMITY,
    snapX = true,
    snapY = true,
    emitPointGuide = false,
  } = params;

  const invScale = 1 / Math.max(0.1, scale);
  const textThresholdPt = proximity.textLineRadiusPx * invScale;
  const lineThresholdPt = proximity.lineSnapRadiusPx * invScale;
  const textEdgeThresholdPt = proximity.textEdgeRadiusPx * invScale;
  const useTextEdges = useBaseline || useBelowText || useTopOfText;
  const guides: SnapGuideLine[] = [];

  const vMatch = snapX
    ? findBestVerticalTarget({
        candidateXPt: rawXPt,
        refYMinPt: rawYPt,
        refYMaxPt: rawYPt,
        targets,
        lineThresholdPt,
        textEdgeThresholdPt,
        lineExtensionReachPt: proximity.lineExtensionReachPt,
        useLineSnap,
        useUnderscoreLines,
        useTextEdges,
        thicknessOffsetPt,
      })
    : null;

  const hMatch = snapY
    ? findBestHorizontalTarget({
        candidateYPt: rawYPt,
        refXMinPt: rawXPt,
        refXMaxPt: rawXPt,
        targets,
        textThresholdPt,
        lineThresholdPt,
        textBandReachPt: proximity.textBandReachPt,
        lineExtensionReachPt: proximity.lineExtensionReachPt,
        useBaseline,
        useBelowText,
        useTopOfText,
        useLineSnap,
        useUnderscoreLines,
        thicknessOffsetPt,
      })
    : null;

  const xPt = vMatch ? vMatch.snappedPt : rawXPt;
  const yPt = hMatch ? hMatch.snappedPt : rawYPt;

  if (vMatch) {
    guides.push({
      kind: 'v',
      x1Pt: vMatch.guidePosPt,
      y1Pt: 0,
      x2Pt: vMatch.guidePosPt,
      y2Pt: pageHeightPt,
    });
  }
  if (hMatch) {
    guides.push({
      kind: 'h',
      x1Pt: 0,
      y1Pt: hMatch.guidePosPt,
      x2Pt: pageWidthPt,
      y2Pt: hMatch.guidePosPt,
    });
  }

  const snapped = Boolean(vMatch || hMatch);
  if (emitPointGuide && snapped) {
    guides.push({
      kind: 'point',
      x1Pt: xPt,
      y1Pt: yPt,
      x2Pt: xPt,
      y2Pt: yPt,
    });
  }

  return { xPt, yPt, guides, snapped };
}

/**
 * Snaps a line / arrow / distance drawing endpoint with:
 * - Always-on angle snapping (45° or 22.5°, zero tolerance gating) when angleSnap=true
 * - Zoom-invariant tolerance snapping to page text & line targets
 */
export function solveLineEndpointSnap(params: {
  anchorXPt: number;
  anchorYPt: number;
  rawXPt: number;
  rawYPt: number;
  pageWidthPt: number;
  pageHeightPt: number;
  scale: number;
  targets: PageSnapTargets;
  useBaseline: boolean;
  useBelowText: boolean;
  useTopOfText: boolean;
  useLineSnap: boolean;
  useUnderscoreLines?: boolean;
  angleSnap: boolean;
  angleStep: AngleSnapStep;
  thicknessOffsetPt: number;
  proximity?: SnapProximitySettings;
}): { xPt: number; yPt: number; guides: SnapGuideLine[] } {
  const {
    anchorXPt,
    anchorYPt,
    rawXPt,
    rawYPt,
    pageWidthPt,
    pageHeightPt,
    scale,
    targets,
    useBaseline,
    useBelowText,
    useTopOfText,
    useLineSnap,
    useUnderscoreLines = true,
    angleSnap,
    angleStep,
    thicknessOffsetPt,
    proximity = DEFAULT_SNAP_PROXIMITY,
  } = params;

  const invScale = 1 / Math.max(0.1, scale);
  const textThresholdPt = proximity.textLineRadiusPx * invScale;
  const lineThresholdPt = proximity.lineSnapRadiusPx * invScale;
  const textEdgeThresholdPt = proximity.textEdgeRadiusPx * invScale;
  const dx = rawXPt - anchorXPt;
  const dy = rawYPt - anchorYPt;
  const dist = Math.hypot(dx, dy);

  if (dist < 0.5) {
    return { xPt: rawXPt, yPt: rawYPt, guides: [] };
  }

  if (!angleSnap) {
    const effectiveThicknessOffsetPt = isVerticalLineAngle(dx, dy) ? 0 : thicknessOffsetPt;
    return solvePointSnap({
      rawXPt,
      rawYPt,
      pageWidthPt,
      pageHeightPt,
      scale,
      targets,
      useBaseline,
      useBelowText,
      useTopOfText,
      useLineSnap,
      useUnderscoreLines,
      thicknessOffsetPt: effectiveThicknessOffsetPt,
      proximity,
    });
  }

  // Always snap angle to nearest multiple of angleStep (45° or 22.5°)
  const stepRad = (angleStep * Math.PI) / 180;
  const rawAngle = Math.atan2(dy, dx);
  const snappedAngle = Math.round(rawAngle / stepRad) * stepRad;
  const ux = Math.cos(snappedAngle);
  const uy = Math.sin(snappedAngle);
  const projLen = Math.max(0, dx * ux + dy * uy);

  let x2 = anchorXPt + ux * projLen;
  let y2 = anchorYPt + uy * projLen;
  const guides: SnapGuideLine[] = [];

  const isHorizontal = Math.abs(uy) < 1e-5;
  const isVertical = Math.abs(ux) < 1e-5;
  const useTextEdges = useBaseline || useBelowText || useTopOfText;
  const effectiveThicknessOffsetPt = isVerticalLineAngle(ux, uy) ? 0 : thicknessOffsetPt;

  if (isHorizontal) {
    const vMatch = findBestVerticalTarget({
      candidateXPt: x2,
      refYMinPt: anchorYPt,
      refYMaxPt: anchorYPt,
      targets,
      lineThresholdPt,
      textEdgeThresholdPt,
      lineExtensionReachPt: proximity.lineExtensionReachPt,
      useLineSnap,
      useUnderscoreLines,
      useTextEdges,
      thicknessOffsetPt: effectiveThicknessOffsetPt,
    });
    if (vMatch) {
      x2 = vMatch.snappedPt;
      guides.push({
        kind: 'v',
        x1Pt: vMatch.guidePosPt,
        y1Pt: 0,
        x2Pt: vMatch.guidePosPt,
        y2Pt: pageHeightPt,
      });
    }
  } else if (isVertical) {
    const hMatch = findBestHorizontalTarget({
      candidateYPt: y2,
      refXMinPt: anchorXPt,
      refXMaxPt: anchorXPt,
      targets,
      textThresholdPt,
      lineThresholdPt,
      textBandReachPt: proximity.textBandReachPt,
      lineExtensionReachPt: proximity.lineExtensionReachPt,
      useBaseline,
      useBelowText,
      useTopOfText,
      useLineSnap,
      useUnderscoreLines,
      thicknessOffsetPt: effectiveThicknessOffsetPt,
    });
    if (hMatch) {
      y2 = hMatch.snappedPt;
      guides.push({
        kind: 'h',
        x1Pt: 0,
        y1Pt: hMatch.guidePosPt,
        x2Pt: pageWidthPt,
        y2Pt: hMatch.guidePosPt,
      });
    }
  } else {
    // Diagonal locked angle: check if ray intersection with a nearby vertical or horizontal target is within threshold
    const vMatch = findBestVerticalTarget({
      candidateXPt: x2,
      refYMinPt: Math.min(anchorYPt, y2),
      refYMaxPt: Math.max(anchorYPt, y2),
      targets,
      lineThresholdPt,
      textEdgeThresholdPt,
      lineExtensionReachPt: proximity.lineExtensionReachPt,
      useLineSnap,
      useUnderscoreLines,
      useTextEdges,
      thicknessOffsetPt: effectiveThicknessOffsetPt,
    });
    const hMatch = findBestHorizontalTarget({
      candidateYPt: y2,
      refXMinPt: Math.min(anchorXPt, x2),
      refXMaxPt: Math.max(anchorXPt, x2),
      targets,
      textThresholdPt,
      lineThresholdPt,
      textBandReachPt: proximity.textBandReachPt,
      lineExtensionReachPt: proximity.lineExtensionReachPt,
      useBaseline,
      useBelowText,
      useTopOfText,
      useLineSnap,
      useUnderscoreLines,
      thicknessOffsetPt: effectiveThicknessOffsetPt,
    });

    if (vMatch && (!hMatch || vMatch.priority <= hMatch.priority)) {
      const t = (vMatch.snappedPt - anchorXPt) / ux;
      if (t > 0) {
        x2 = vMatch.snappedPt;
        y2 = anchorYPt + uy * t;
        guides.push({
          kind: 'v',
          x1Pt: vMatch.guidePosPt,
          y1Pt: 0,
          x2Pt: vMatch.guidePosPt,
          y2Pt: pageHeightPt,
        });
      }
    } else if (hMatch) {
      const t = (hMatch.snappedPt - anchorYPt) / uy;
      if (t > 0) {
        x2 = anchorXPt + ux * t;
        y2 = hMatch.snappedPt;
        guides.push({
          kind: 'h',
          x1Pt: 0,
          y1Pt: hMatch.guidePosPt,
          x2Pt: pageWidthPt,
          y2Pt: hMatch.guidePosPt,
        });
      }
    }
  }

  // Clamp inside page bounds while keeping direction
  x2 = Math.max(0, Math.min(pageWidthPt, x2));
  y2 = Math.max(0, Math.min(pageHeightPt, y2));

  const degRaw = Math.round((snappedAngle * 180) / Math.PI);
  const degDisplay = ((degRaw % 360) + 360) % 360;
  const ext = 36 / Math.max(0.25, scale);
  guides.push({
    kind: 'angle',
    x1Pt: anchorXPt - ux * ext * 0.35,
    y1Pt: anchorYPt - uy * ext * 0.35,
    x2Pt: x2 + ux * ext,
    y2Pt: y2 + uy * ext,
    label: `${degDisplay}°`,
  });

  return { xPt: x2, yPt: y2, guides };
}

/**
 * Snaps both left/right and top/bottom edges when moving a bounding box annotation.
 */
export function solveBoxMoveSnap(params: {
  xPt: number;
  yPt: number;
  wPt: number;
  hPt: number;
  pageWidthPt: number;
  pageHeightPt: number;
  scale: number;
  targets: PageSnapTargets;
  useBaseline: boolean;
  useBelowText: boolean;
  useTopOfText: boolean;
  useLineSnap: boolean;
  useUnderscoreLines?: boolean;
  thicknessOffsetPt: number;
  borderInsetPt?: number;
  proximity?: SnapProximitySettings;
}): { xPt: number; yPt: number; guides: SnapGuideLine[] } {
  const {
    xPt,
    yPt,
    wPt,
    hPt,
    pageWidthPt,
    pageHeightPt,
    scale,
    targets,
    useBaseline,
    useBelowText,
    useTopOfText,
    useLineSnap,
    useUnderscoreLines = true,
    thicknessOffsetPt,
    borderInsetPt = 0,
    proximity = DEFAULT_SNAP_PROXIMITY,
  } = params;

  const invScale = 1 / Math.max(0.1, scale);
  const textThresholdPt = proximity.textLineRadiusPx * invScale;
  const lineThresholdPt = proximity.lineSnapRadiusPx * invScale;
  const textEdgeThresholdPt = proximity.textEdgeRadiusPx * invScale;
  const useTextEdges = useBaseline || useBelowText || useTopOfText;
  const guides: SnapGuideLine[] = [];

  const safeInsetX = Math.min(Math.max(0, borderInsetPt), wPt / 4);
  const safeInsetY = Math.min(Math.max(0, borderInsetPt), hPt / 4);

  // Check Left & Right border-center edges against vertical targets (Line Snap + Text-Chunk Edges)
  const leftV = findBestVerticalTarget({
    candidateXPt: xPt + safeInsetX,
    refYMinPt: yPt + safeInsetY,
    refYMaxPt: yPt + hPt - safeInsetY,
    targets,
    lineThresholdPt,
    textEdgeThresholdPt,
    lineExtensionReachPt: proximity.lineExtensionReachPt,
    useLineSnap,
    useUnderscoreLines,
    useTextEdges,
    thicknessOffsetPt,
  });
  const rightV = findBestVerticalTarget({
    candidateXPt: xPt + wPt - safeInsetX,
    refYMinPt: yPt + safeInsetY,
    refYMaxPt: yPt + hPt - safeInsetY,
    targets,
    lineThresholdPt,
    textEdgeThresholdPt,
    lineExtensionReachPt: proximity.lineExtensionReachPt,
    useLineSnap,
    useUnderscoreLines,
    useTextEdges,
    thicknessOffsetPt,
  });

  let nextX = xPt;
  if (leftV && (!rightV || leftV.distPt <= rightV.distPt)) {
    nextX = leftV.snappedPt - safeInsetX;
    guides.push({
      kind: 'v',
      x1Pt: leftV.guidePosPt,
      y1Pt: 0,
      x2Pt: leftV.guidePosPt,
      y2Pt: pageHeightPt,
    });
  } else if (rightV) {
    nextX = rightV.snappedPt - wPt + safeInsetX;
    guides.push({
      kind: 'v',
      x1Pt: rightV.guidePosPt,
      y1Pt: 0,
      x2Pt: rightV.guidePosPt,
      y2Pt: pageHeightPt,
    });
  }

  // Check Top & Bottom border-center edges against horizontal targets (Line Snap + Writing Line + Below Text + Top of Text)
  const topH = findBestHorizontalTarget({
    candidateYPt: yPt + safeInsetY,
    refXMinPt: nextX + safeInsetX,
    refXMaxPt: nextX + wPt - safeInsetX,
    targets,
    textThresholdPt,
    lineThresholdPt,
    textBandReachPt: proximity.textBandReachPt,
    lineExtensionReachPt: proximity.lineExtensionReachPt,
    useBaseline,
    useBelowText,
    useTopOfText,
    useLineSnap,
    useUnderscoreLines,
    thicknessOffsetPt,
  });
  const bottomH = findBestHorizontalTarget({
    candidateYPt: yPt + hPt - safeInsetY,
    refXMinPt: nextX + safeInsetX,
    refXMaxPt: nextX + wPt - safeInsetX,
    targets,
    textThresholdPt,
    lineThresholdPt,
    textBandReachPt: proximity.textBandReachPt,
    lineExtensionReachPt: proximity.lineExtensionReachPt,
    useBaseline,
    useBelowText,
    useTopOfText,
    useLineSnap,
    useUnderscoreLines,
    thicknessOffsetPt,
  });

  let nextY = yPt;
  if (topH && (!bottomH || topH.distPt <= bottomH.distPt)) {
    nextY = topH.snappedPt - safeInsetY;
    guides.push({
      kind: 'h',
      x1Pt: 0,
      y1Pt: topH.guidePosPt,
      x2Pt: pageWidthPt,
      y2Pt: topH.guidePosPt,
    });
  } else if (bottomH) {
    nextY = bottomH.snappedPt - hPt + safeInsetY;
    guides.push({
      kind: 'h',
      x1Pt: 0,
      y1Pt: bottomH.guidePosPt,
      x2Pt: pageWidthPt,
      y2Pt: bottomH.guidePosPt,
    });
  }

  nextX = Math.max(0, Math.min(pageWidthPt - wPt, nextX));
  nextY = Math.max(0, Math.min(pageHeightPt - hPt, nextY));

  return { xPt: nextX, yPt: nextY, guides };
}

/**
 * Proportional vertical breathing padding (default 1% of single-line text height) applied above
 * horizontal baseline rules for Typewriter / Saved Text boxes. Supports negative percentages to
 * tighten or encroach onto the baseline rule. Excluded strictly for Signatures and Stamps.
 */
export const DEFAULT_TYPEWRITER_BASELINE_PAD_PCT = 1;

export function getTypewriterBaselineRulePaddingPt(
  fontSizePt: number,
  lineHeight = 1,
  baselinePaddingPct = DEFAULT_TYPEWRITER_BASELINE_PAD_PCT
): number {
  const totalTextHeightPt = Math.max(4, fontSizePt) * Math.max(0.8, lineHeight || 1);
  const pct = Number.isFinite(baselinePaddingPct)
    ? Math.max(-100, Math.min(200, baselinePaddingPct))
    : DEFAULT_TYPEWRITER_BASELINE_PAD_PCT;
  return (totalTextHeightPt * pct) / 100;
}



/**
 * Snaps left/right/center alignment and writing line (baseline + proportional rule padding)
 * when moving an existing Typewriter annotation, unified with initial cursor placement preview.
 */
export function solveTextAnnotationMoveSnap(params: {
  xPt: number;
  yPt: number;
  wPt: number;
  hPt: number;
  fontSizePt: number;
  fontFamily?: string;
  fontWeight?: string;
  fontStyle?: string;
  lineHeight?: number;
  spaceBefore?: number;
  baselinePaddingPct?: number;
  textAlign?: 'left' | 'center' | 'right' | 'justify';
  pageWidthPt: number;
  pageHeightPt: number;
  scale: number;
  targets: PageSnapTargets;
  useBaseline: boolean;
  useBelowText: boolean;
  useTopOfText: boolean;
  useLineSnap: boolean;
  smartAlign?: boolean;
  thicknessOffsetPt: number;
  proximity?: SnapProximitySettings;
  snapOffsetSettings?: SnapOffsetSettings;
}): { xPt: number; yPt: number; guides: SnapGuideLine[] } {
  const {
    xPt,
    yPt,
    wPt,
    hPt,
    fontSizePt,
    fontFamily,
    fontWeight,
    fontStyle,
    lineHeight = 1,
    spaceBefore = 0,
    textAlign = 'left',
    pageWidthPt,
    pageHeightPt,
    scale,
    targets,
    useBaseline,
    useBelowText,
    useTopOfText,
    useLineSnap,
    smartAlign = true,
    thicknessOffsetPt,
    proximity = DEFAULT_SNAP_PROXIMITY,
    snapOffsetSettings = DEFAULT_SNAP_OFFSET_SETTINGS,
  } = params;

  const invScale = 1 / Math.max(0.1, scale);
  const textThresholdPt = proximity.textLineRadiusPx * invScale;
  const lineThresholdPt = proximity.lineSnapRadiusPx * invScale;
  const textEdgeThresholdPt = proximity.textEdgeRadiusPx * invScale;
  const lineExtensionReachPt = proximity.lineExtensionReachPt;
  const useTextEdges = useBaseline || useBelowText || useTopOfText;
  const baselineOffsetPt = getTypewriterBaselineOffsetPt(fontSizePt, lineHeight) + spaceBefore;
  const singleLineHeightPt = Math.max(4, fontSizePt) * Math.max(0.8, lineHeight || 1);
  const twOffsets = snapOffsetSettings.typewriter || DEFAULT_SNAP_OFFSET_SETTINGS.typewriter;
  const autoVectorOffsetPt = getFontDescentPt(fontSizePt, fontFamily, fontWeight, fontStyle) / 3;
  const guides: SnapGuideLine[] = [];

  const resolveLineTargets = (vl: VectorLineSnapTarget) => {
    const isUnderscoreLine = vl.origin === 'line-equiv-text' && vl.baselineYPt !== undefined;
    if (isUnderscoreLine) {
      const expectedBaselineY =
        vl.baselineYPt! - (singleLineHeightPt * twOffsets.underscoreOffsetPct) / 100;
      return {
        expectedBaselineY,
        visualGuideY: vl.baselineYPt!,
      };
    }
    const thickness = vl.thicknessPt || (vl.origin === 'line-equiv-text' ? 1.5 : 1);
    const topEdgeY = vl.posPt - thickness / 2;
    const expectedBaselineY =
      topEdgeY - autoVectorOffsetPt - (singleLineHeightPt * twOffsets.vectorOffsetPct) / 100;
    return {
      expectedBaselineY,
      visualGuideY: topEdgeY,
    };
  };

  const candidateBaselineYPt = yPt + baselineOffsetPt;

  // 1. Check horizontal target lines first (exact same coordinate & offset math as placement preview)
  let targetLine: VectorLineSnapTarget | null = null;
  if (useLineSnap || (smartAlign && useBaseline)) {
    let bestScore = Infinity;
    for (const vl of targets.vectorLines) {
      if (vl.orientation !== 'h') continue;
      const { expectedBaselineY } = resolveLineTargets(vl);
      const dy = Math.abs(candidateBaselineYPt - expectedBaselineY);
      if (dy > lineThresholdPt) continue;
      if (
        xPt + wPt < vl.startPt - lineExtensionReachPt ||
        xPt > vl.endPt + lineExtensionReachPt
      ) {
        continue;
      }
      const inside = xPt + wPt >= vl.startPt - 2 && xPt <= vl.endPt + 2;
      const distOut = Math.max(0, vl.startPt - (xPt + wPt), xPt - vl.endPt);
      const score = dy + (inside ? 0 : 2 + distOut * 0.25);
      if (score < bestScore) {
        bestScore = score;
        targetLine = vl;
      }
    }
  }

  let nextX = xPt;
  let nextY = yPt;
  let smartSnappedX = false;

  if (targetLine) {
    const { expectedBaselineY, visualGuideY } = resolveLineTargets(targetLine);
    nextY = expectedBaselineY - baselineOffsetPt;
    guides.push({
      kind: 'target-line',
      x1Pt: targetLine.startPt,
      y1Pt: visualGuideY,
      x2Pt: targetLine.endPt,
      y2Pt: visualGuideY,
    });

    if (smartAlign && useBaseline) {
      const lineStartPt = targetLine.startPt;
      const lineEndPt = targetLine.endPt;
      const lineLenPt = Math.max(4, lineEndPt - lineStartPt);
      const lineMidPt = (lineStartPt + lineEndPt) / 2;
      const tabOffsetPt = (fontSizePt / 12) * 18;
      const tabXPt = lineStartPt + tabOffsetPt;
      const centerZoneStartPt = lineStartPt + lineLenPt * 0.25;
      const minCenterClearancePt = Math.max(6, fontSizePt * 0.5);
      const tabValid = tabXPt <= centerZoneStartPt - minCenterClearancePt;

      let bestAnchorSnap: {
        dist: number;
        newX: number;
        guideX: number;
        label: string;
      } | null = null;

      const considerStop = (currAnchorX: number, stopX: number, newX: number, label: string) => {
        const dist = Math.abs(currAnchorX - stopX);
        if (dist <= lineThresholdPt && (!bestAnchorSnap || dist < bestAnchorSnap.dist)) {
          bestAnchorSnap = { dist, newX, guideX: stopX, label };
        }
      };

      if (textAlign === 'center') {
        considerStop(xPt + wPt / 2, lineMidPt, lineMidPt - wPt / 2, 'Center');
      } else if (textAlign === 'right') {
        considerStop(xPt + wPt, lineEndPt, lineEndPt - wPt, 'Right');
      } else {
        considerStop(xPt, lineStartPt, lineStartPt, 'Left');
        if (tabValid) {
          considerStop(xPt, tabXPt, tabXPt, 'Tab');
        }
      }

      if (bestAnchorSnap) {
        const chosen: { dist: number; newX: number; guideX: number; label: string } = bestAnchorSnap;
        nextX = chosen.newX;
        smartSnappedX = true;
        guides.push({
          kind: 'v',
          x1Pt: chosen.guideX,
          y1Pt: Math.max(0, visualGuideY - fontSizePt * 1.5),
          x2Pt: chosen.guideX,
          y2Pt: Math.min(pageHeightPt, visualGuideY + fontSizePt * 0.7),
        });
        guides.push({
          kind: 'point',
          x1Pt: chosen.guideX,
          y1Pt: visualGuideY,
          x2Pt: chosen.guideX,
          y2Pt: visualGuideY,
          label: chosen.label,
          labelYPt: Math.max(visualGuideY, nextY + hPt),
          labelPlacement: 'below',
          labelAlign: chosen.label === 'Center' ? 'middle' : chosen.label === 'Right' ? 'end' : 'start',
        });
      }
    }
  }

  // 2. Check Left / Center / Right edges against vertical targets (unless already Smart-Aligned horizontally)
  if (!smartSnappedX) {
    const leftV = findBestVerticalTarget({
      candidateXPt: xPt,
      refYMinPt: nextY,
      refYMaxPt: nextY + hPt,
      targets,
      lineThresholdPt,
      textEdgeThresholdPt,
      lineExtensionReachPt,
      useLineSnap,
      useUnderscoreLines: useLineSnap,
      useTextEdges,
      thicknessOffsetPt,
    });
    const centerV =
      textAlign === 'center'
        ? findBestVerticalTarget({
            candidateXPt: xPt + wPt / 2,
            refYMinPt: nextY,
            refYMaxPt: nextY + hPt,
            targets,
            lineThresholdPt,
            textEdgeThresholdPt,
            lineExtensionReachPt,
            useLineSnap,
            useUnderscoreLines: useLineSnap,
            useTextEdges,
            thicknessOffsetPt,
          })
        : null;
    const rightV = findBestVerticalTarget({
      candidateXPt: xPt + wPt,
      refYMinPt: nextY,
      refYMaxPt: nextY + hPt,
      targets,
      lineThresholdPt,
      textEdgeThresholdPt,
      lineExtensionReachPt,
      useLineSnap,
      useUnderscoreLines: useLineSnap,
      useTextEdges,
      thicknessOffsetPt,
    });

    const vCandidates = [
      leftV ? { match: leftV, x: leftV.snappedPt } : null,
      centerV ? { match: centerV, x: centerV.snappedPt - wPt / 2 } : null,
      rightV ? { match: rightV, x: rightV.snappedPt - wPt } : null,
    ].filter(Boolean) as Array<{ match: NonNullable<typeof leftV>; x: number }>;

    if (vCandidates.length > 0) {
      vCandidates.sort((a, b) => a.match.distPt - b.match.distPt);
      const best = vCandidates[0];
      nextX = best.x;
      guides.push({
        kind: 'v',
        x1Pt: best.match.guidePosPt,
        y1Pt: 0,
        x2Pt: best.match.guidePosPt,
        y2Pt: pageHeightPt,
      });
    }
  }

  // 3. Fallback to prose text baseline / below / top when no horizontal vector rule line matched
  if (!targetLine) {
    const hMatch = findBestHorizontalTarget({
      candidateYPt: candidateBaselineYPt,
      refXMinPt: nextX,
      refXMaxPt: nextX + wPt,
      targets,
      textThresholdPt,
      lineThresholdPt,
      textBandReachPt: proximity.textBandReachPt,
      lineExtensionReachPt,
      useBaseline,
      useBelowText,
      useTopOfText,
      useLineSnap: false,
      useUnderscoreLines: false,
      thicknessOffsetPt,
      baselineExtraRatio: 0,
    });

    if (hMatch) {
      nextY = hMatch.snappedPt - baselineOffsetPt;
      guides.push({
        kind: 'h',
        x1Pt: 0,
        y1Pt: hMatch.guidePosPt,
        x2Pt: pageWidthPt,
        y2Pt: hMatch.guidePosPt,
      });
    }
  }

  nextX = Math.max(0, Math.min(pageWidthPt - wPt, nextX));
  nextY = Math.max(0, Math.min(pageHeightPt - hPt, nextY));

  return { xPt: nextX, yPt: nextY, guides };
}

export function measureTypewriterTextWidthPt(
  text: string,
  fontSizePt: number,
  fontFamily = 'Helvetica, Arial, sans-serif',
  options?: {
    fontWeight?: string;
    fontStyle?: string;
    charScaleX?: number;
    letterSpacing?: number;
    wordSpacing?: number;
  }
): number {
  const rawLines = (text || '').split('\n');
  const charScale = (options?.charScaleX ?? 100) / 100;
  const extraChar = Math.max(0, options?.letterSpacing ?? 0);
  const extraWord = Math.max(0, options?.wordSpacing ?? 0);
  const ctx = getSnapMeasureCtx();
  if (!ctx) {
    const expandedLines = expandTabsInString(text || '', 4).split('\n');
    const longest = expandedLines.reduce((m, l) => Math.max(m, l.length), 0);
    return Math.max(8, longest * fontSizePt * 0.56 * charScale);
  }
  const fStyle = options?.fontStyle === 'italic' ? 'italic' : 'normal';
  const fWeight = options?.fontWeight === 'bold' ? 'bold' : 'normal';
  ctx.font = `${fStyle} ${fWeight} ${fontSizePt}px ${fontFamily || 'Helvetica, Arial, sans-serif'}`;
  const tabStopWidth = Math.max(1, (ctx.measureText(' ').width + extraWord + extraChar) * 4 * charScale);
  let maxW = 0;
  for (const line of rawLines) {
    const w = measureSingleLineWithTabs(line, tabStopWidth, (chunk) => {
      const baseW = ctx.measureText(chunk).width;
      const spaceCount = (chunk.match(/ /g) || []).length;
      return (baseW + Math.max(0, chunk.length - 1) * extraChar + spaceCount * extraWord) * charScale;
    });
    if (w > maxW) maxW = w;
  }
  return maxW;
}

const SAMPLE_TRUNCATION_SEQUENCE = ['Sample', 'Sampl', 'Smpl', 'Spl', 'Sp'] as const;

/**
 * Dynamically drops characters from the right while strictly preserving
 * capital 'S' and lowercase 'p' as bookends: Sample -> Sampl -> Smpl -> Spl -> Sp.
 */
export function truncateSampleWord(
  maxWidthPt: number,
  fontSizePt: number,
  fontFamily?: string,
  options?: {
    fontWeight?: string;
    fontStyle?: string;
    charScaleX?: number;
    letterSpacing?: number;
    wordSpacing?: number;
  }
): string {
  const usablePt = Math.max(0, maxWidthPt - 2);
  for (const candidate of SAMPLE_TRUNCATION_SEQUENCE) {
    if (measureTypewriterTextWidthPt(candidate, fontSizePt, fontFamily, options) <= usablePt) {
      return candidate;
    }
  }
  return 'Sp';
}

export interface SmartTypewriterSnapResult {
  anchorXPt: number;
  baselineYPt: number;
  boxLeftPt: number;
  boxTopPt: number;
  boxWidthPt: number;
  textAlign: 'left' | 'center' | 'right';
  placeholderText: string;
  zone: 'default' | 'left' | 'tab' | 'center' | 'right';
  snapped: boolean;
  guides: SnapGuideLine[];
}

/**
 * Solves Smart Typewriter placement and live "Sample" (or selected Saved Text) preview geometry:
 * - Default: Writing Line + Left-Edge baseline snapping
 * - When a horizontal target line is captured:
 *   * Text-derived underscore line: snaps Typewriter baseline directly to underscore baseline (0 auto offset)
 *   * Native vector line: aligns baseline 1/3 of font bottom-to-baseline descent above vector line top edge
 *   * Adjusted by global user snap offset percentages (positve = upward, negative = downward)
 */
export function solveSmartTypewriterSnap(params: {
  rawXPt: number;
  rawYPt: number;
  pageWidthPt: number;
  pageHeightPt: number;
  scale: number;
  fontSizePt: number;
  fontFamily?: string;
  fontWeight?: string;
  fontStyle?: string;
  lineHeight?: number;
  spaceBefore?: number;
  spaceAfter?: number;
  baselinePaddingPct?: number;
  charScaleX?: number;
  letterSpacing?: number;
  wordSpacing?: number;
  customPlaceholderText?: string;
  strokeWidth?: number;
  targets: PageSnapTargets;
  useBaseline: boolean;
  useBelowText: boolean;
  useTopOfText: boolean;
  useLineSnap: boolean;
  smartAlign: boolean;
  proximity?: SnapProximitySettings;
  snapOffsetSettings?: SnapOffsetSettings;
}): SmartTypewriterSnapResult {
  const {
    rawXPt,
    rawYPt,
    pageWidthPt,
    pageHeightPt,
    scale,
    fontSizePt,
    fontFamily,
    fontWeight,
    fontStyle,
    lineHeight = 1,
    spaceBefore = 0,
    spaceAfter = 0,
    charScaleX,
    letterSpacing,
    wordSpacing,
    customPlaceholderText,
    strokeWidth = 1,
    targets,
    useBaseline,
    useBelowText,
    useTopOfText,
    useLineSnap,
    smartAlign,
    proximity = DEFAULT_SNAP_PROXIMITY,
    snapOffsetSettings = DEFAULT_SNAP_OFFSET_SETTINGS,
  } = params;

  const invScale = 1 / Math.max(0.1, scale);
  const lineThresholdPt = proximity.lineSnapRadiusPx * invScale;
  const lineExtensionReachPt = proximity.lineExtensionReachPt;
  const baselineOffsetPt = getTypewriterBaselineOffsetPt(fontSizePt, lineHeight) + spaceBefore;
  const singleLineHeightPt = Math.max(4, fontSizePt) * Math.max(0.8, lineHeight || 1);
  const twOffsets = snapOffsetSettings.typewriter || DEFAULT_SNAP_OFFSET_SETTINGS.typewriter;
  const autoVectorOffsetPt = getFontDescentPt(fontSizePt, fontFamily, fontWeight, fontStyle) / 3;
  const thicknessOffsetPt = getToolBorderOffsetPt('typewriter', strokeWidth, scale);
  const hasCustomText = Boolean(customPlaceholderText && customPlaceholderText.length > 0);
  const resolvedPlaceholder = (maxW: number) =>
    hasCustomText
      ? customPlaceholderText!
      : truncateSampleWord(maxW, fontSizePt, fontFamily, {
          fontWeight,
          fontStyle,
          charScaleX,
          letterSpacing,
          wordSpacing,
        });

  const resolveLineTargets = (vl: VectorLineSnapTarget) => {
    const isUnderscoreLine = vl.origin === 'line-equiv-text' && vl.baselineYPt !== undefined;
    if (isUnderscoreLine) {
      const expectedBaselineY =
        vl.baselineYPt! - (singleLineHeightPt * twOffsets.underscoreOffsetPct) / 100;
      return {
        expectedBaselineY,
        visualGuideY: vl.baselineYPt!,
      };
    }
    const thickness = vl.thicknessPt || (vl.origin === 'line-equiv-text' ? 1.5 : 1);
    const topEdgeY = vl.posPt - thickness / 2;
    const expectedBaselineY =
      topEdgeY - autoVectorOffsetPt - (singleLineHeightPt * twOffsets.vectorOffsetPct) / 100;
    return {
      expectedBaselineY,
      visualGuideY: topEdgeY,
    };
  };

  // 1. Check if a horizontal target line is captured (vector line or reclassified fill-in line)
  let targetLine: VectorLineSnapTarget | null = null;
  if (useLineSnap || (smartAlign && useBaseline)) {
    let bestScore = Infinity;
    for (const vl of targets.vectorLines) {
      if (vl.orientation !== 'h') continue;
      const { expectedBaselineY, visualGuideY } = resolveLineTargets(vl);
      const dy = Math.min(Math.abs(rawYPt - visualGuideY), Math.abs(rawYPt - expectedBaselineY));
      if (dy > lineThresholdPt) continue;
      if (
        rawXPt < vl.startPt - lineExtensionReachPt ||
        rawXPt > vl.endPt + lineExtensionReachPt
      ) {
        continue;
      }
      const inside = rawXPt >= vl.startPt - 2 && rawXPt <= vl.endPt + 2;
      const distOut = Math.max(0, vl.startPt - rawXPt, rawXPt - vl.endPt);
      const score = dy + (inside ? 0 : 2 + distOut * 0.25);
      if (score < bestScore) {
        bestScore = score;
        targetLine = vl;
      }
    }
  }

  let anchorXPt = rawXPt;
  let baselineYPt = rawYPt;
  let textAlign: 'left' | 'center' | 'right' = 'left';
  let zone: SmartTypewriterSnapResult['zone'] = 'default';
  let placeholderText = hasCustomText ? customPlaceholderText! : 'Sample';
  let snapped = false;
  const guides: SnapGuideLine[] = [];

  if (targetLine) {
    snapped = true;
    const { expectedBaselineY, visualGuideY } = resolveLineTargets(targetLine);
    baselineYPt = expectedBaselineY;
    const lineStartPt = targetLine.startPt;
    const lineEndPt = targetLine.endPt;
    const lineLenPt = Math.max(4, lineEndPt - lineStartPt);

    guides.push({
      kind: 'target-line',
      x1Pt: lineStartPt,
      y1Pt: visualGuideY,
      x2Pt: lineEndPt,
      y2Pt: visualGuideY,
    });

    if (smartAlign && useBaseline) {
      const relX = Math.max(0, Math.min(1, (rawXPt - lineStartPt) / lineLenPt));

      if (relX <= 0.25) {
        // Left 25% -> Left-Justified (with font-scaled 18pt quarter-inch tab stop)
        textAlign = 'left';
        const tabOffsetPt = (fontSizePt / 12) * 18;
        const tabXPt = lineStartPt + tabOffsetPt;
        const centerZoneStartPt = lineStartPt + lineLenPt * 0.25;
        const minCenterClearancePt = Math.max(6, fontSizePt * 0.5);
        const tabAllowed =
          tabXPt <= centerZoneStartPt - minCenterClearancePt &&
          rawXPt >= tabXPt &&
          rawXPt <= centerZoneStartPt - 2;

        if (tabAllowed) {
          zone = 'tab';
          anchorXPt = tabXPt;
          const availPt = Math.max(4, lineEndPt - tabXPt);
          placeholderText = resolvedPlaceholder(availPt);
        } else {
          zone = 'left';
          anchorXPt = lineStartPt;
          placeholderText = resolvedPlaceholder(lineLenPt);
        }

        guides.push({
          kind: 'v',
          x1Pt: anchorXPt,
          y1Pt: Math.max(0, visualGuideY - fontSizePt * 1.4),
          x2Pt: anchorXPt,
          y2Pt: Math.min(pageHeightPt, visualGuideY + fontSizePt * 0.6),
        });
        guides.push({
          kind: 'point',
          x1Pt: anchorXPt,
          y1Pt: visualGuideY,
          x2Pt: anchorXPt,
          y2Pt: visualGuideY,
          label: zone === 'tab' ? 'Tab' : 'Left',
          labelPlacement: 'below',
          labelAlign: 'start',
        });
      } else if (relX < 0.75) {
        // Middle 50% -> Center-Justified at target line midpoint
        textAlign = 'center';
        zone = 'center';
        anchorXPt = (lineStartPt + lineEndPt) / 2;
        placeholderText = resolvedPlaceholder(lineLenPt);

        guides.push({
          kind: 'v',
          x1Pt: anchorXPt,
          y1Pt: Math.max(0, visualGuideY - fontSizePt * 1.5),
          x2Pt: anchorXPt,
          y2Pt: Math.min(pageHeightPt, visualGuideY + fontSizePt * 0.7),
        });
        guides.push({
          kind: 'point',
          x1Pt: anchorXPt,
          y1Pt: visualGuideY,
          x2Pt: anchorXPt,
          y2Pt: visualGuideY,
          label: 'Center',
          labelPlacement: 'below',
          labelAlign: 'middle',
        });
      } else {
        // Right 25% -> Right-Justified at right side of line
        textAlign = 'right';
        zone = 'right';
        anchorXPt = lineEndPt;
        placeholderText = resolvedPlaceholder(lineLenPt);

        guides.push({
          kind: 'v',
          x1Pt: anchorXPt,
          y1Pt: Math.max(0, visualGuideY - fontSizePt * 1.4),
          x2Pt: anchorXPt,
          y2Pt: Math.min(pageHeightPt, visualGuideY + fontSizePt * 0.6),
        });
        guides.push({
          kind: 'point',
          x1Pt: anchorXPt,
          y1Pt: visualGuideY,
          x2Pt: anchorXPt,
          y2Pt: visualGuideY,
          label: 'Right',
          labelPlacement: 'below',
          labelAlign: 'end',
        });
      }
    } else {
      // Smart Alignment disabled / Shift-inverted: left-justified normal line snap
      textAlign = 'left';
      zone = 'default';
      const vRes = solvePointSnap({
        rawXPt,
        rawYPt: visualGuideY,
        pageWidthPt,
        pageHeightPt,
        scale,
        targets,
        useBaseline: false,
        useBelowText: false,
        useTopOfText: false,
        useLineSnap,
        useUnderscoreLines: useLineSnap,
        thicknessOffsetPt: 0,
        proximity,
        snapX: true,
        snapY: false,
      });
      anchorXPt = vRes.xPt;
      placeholderText = resolvedPlaceholder(Math.max(4, lineEndPt - anchorXPt));
      guides.push(...vRes.guides);
      guides.push({
        kind: 'point',
        x1Pt: anchorXPt,
        y1Pt: visualGuideY,
        x2Pt: anchorXPt,
        y2Pt: visualGuideY,
      });
    }
  } else {
    // 2. Default normal snapping: Writing Line & Left-Edge primary default
    const textEdgeThresholdPt = proximity.textEdgeRadiusPx * invScale;
    const textThresholdPt = proximity.textLineRadiusPx * invScale;
    const useTextEdges = useBaseline || useBelowText || useTopOfText;

    const vMatch = findBestVerticalTarget({
      candidateXPt: rawXPt,
      refYMinPt: rawYPt,
      refYMaxPt: rawYPt,
      targets,
      lineThresholdPt,
      textEdgeThresholdPt,
      lineExtensionReachPt,
      useLineSnap,
      useUnderscoreLines: useLineSnap,
      useTextEdges,
      thicknessOffsetPt: 0,
    });

    const hMatch = findBestHorizontalTarget({
      candidateYPt: rawYPt,
      refXMinPt: rawXPt,
      refXMaxPt: rawXPt,
      targets,
      textThresholdPt,
      lineThresholdPt,
      textBandReachPt: proximity.textBandReachPt,
      lineExtensionReachPt,
      useBaseline,
      useBelowText,
      useTopOfText,
      useLineSnap,
      useUnderscoreLines: useLineSnap,
      thicknessOffsetPt,
      baselineExtraRatio: 0,
    });

    if (vMatch) {
      anchorXPt = vMatch.snappedPt;
      snapped = true;
      guides.push({
        kind: 'v',
        x1Pt: vMatch.guidePosPt,
        y1Pt: 0,
        x2Pt: vMatch.guidePosPt,
        y2Pt: pageHeightPt,
      });
    }
    if (hMatch) {
      // Only the typewriter's baseline writing line acts as the vertical snapping aimer during placement
      baselineYPt = hMatch.snappedPt;
      snapped = true;
      guides.push({
        kind: 'h',
        x1Pt: 0,
        y1Pt: hMatch.guidePosPt,
        x2Pt: pageWidthPt,
        y2Pt: hMatch.guidePosPt,
      });
    }
    if (snapped) {
      guides.push({
        kind: 'point',
        x1Pt: anchorXPt,
        y1Pt: baselineYPt,
        x2Pt: anchorXPt,
        y2Pt: baselineYPt,
      });
    }
  }

  const boxTopPt = Math.max(
    0,
    Math.min(pageHeightPt - singleLineHeightPt, baselineYPt - baselineOffsetPt)
  );
  const measuredPreviewW = measureTypewriterTextWidthPt(
    placeholderText,
    fontSizePt,
    fontFamily,
    {
      fontWeight,
      fontStyle,
      charScaleX,
      letterSpacing,
      wordSpacing,
    }
  );
  const sampleW = Math.max(
    hasCustomText ? 8 : 16,
    Math.ceil(measuredPreviewW) + 5
  );
  let boxLeftPt = anchorXPt;
  let boxWidthPt = sampleW;

  if (textAlign === 'left') {
    boxLeftPt = Math.max(0, Math.min(pageWidthPt - 8, anchorXPt));
    boxWidthPt = Math.min(pageWidthPt - boxLeftPt, sampleW);
  } else if (textAlign === 'center') {
    const maxSymW = Math.max(8, Math.min(anchorXPt, pageWidthPt - anchorXPt) * 2);
    boxWidthPt = Math.min(maxSymW, sampleW);
    boxLeftPt = Math.max(0, anchorXPt - boxWidthPt / 2);
  } else {
    boxWidthPt = Math.min(Math.max(8, anchorXPt), sampleW);
    boxLeftPt = Math.max(0, anchorXPt - boxWidthPt);
  }

  const previewLineCount = Math.max(1, (placeholderText || '').split('\n').length);
  const previewBottomPt = boxTopPt + previewLineCount * (singleLineHeightPt + spaceBefore + spaceAfter);
  for (const g of guides) {
    if (g.kind === 'point' && g.labelPlacement === 'below') {
      g.labelYPt = Math.max(g.y1Pt, previewBottomPt);
    }
  }

  return {
    anchorXPt,
    baselineYPt,
    boxLeftPt,
    boxTopPt,
    boxWidthPt,
    textAlign,
    placeholderText,
    zone,
    snapped,
    guides,
  };
}

export interface SmartStampSnapResult {
  anchorXPt: number;
  writingLineYPt: number;
  boxLeftPt: number;
  boxTopPt: number;
  boxWidthPt: number;
  boxHeightPt: number;
  align: 'left' | 'center' | 'right';
  zone: 'default' | 'left' | 'tab' | 'center' | 'right';
  snapLabel?: string;
  snapped: boolean;
  guides: SnapGuideLine[];
}

/**
 * Computes maximum safe proportional scale factor `kMax` for a signature/stamp anchored at
 * `(anchorXPt, writingLineYPt)` so it stays within page bounds, within snapped line endpoints,
 * and avoids colliding with text/lines above, to the left, or to the right of the writing line.
 */
function computeSignatureMaxSafeScale(params: {
  anchorXPt: number;
  writingLineYPt: number;
  align: 'left' | 'center' | 'right';
  baseWidthPt: number;
  baseHeightPt: number;
  writingLineOffsetY: number;
  centerOffsetX: number;
  pageWidthPt: number;
  pageHeightPt: number;
  targetLine: VectorLineSnapTarget | null;
  targets: PageSnapTargets;
}): number {
  const {
    anchorXPt,
    writingLineYPt,
    align,
    baseWidthPt,
    baseHeightPt,
    writingLineOffsetY,
    centerOffsetX,
    pageWidthPt,
    pageHeightPt,
    targetLine,
    targets,
  } = params;

  const w0 = Math.max(8, baseWidthPt);
  const h0 = Math.max(6, baseHeightPt);
  const wy = Math.max(0.05, Math.min(1.2, writingLineOffsetY));
  const cx = Math.max(0.05, Math.min(0.95, centerOffsetX));

  const hAbove0 = Math.max(1, wy * h0);
  const hBelow0 = Math.max(0, (1 - wy) * h0);

  // Horizontal extension per unit k from anchorXPt
  const lExt = align === 'left' ? 0 : align === 'center' ? cx * w0 : w0;
  const rExt = align === 'right' ? 0 : align === 'center' ? (1 - cx) * w0 : w0;

  let kMax = 4.0; // sensible upper bound for Auto-Expand
  const marginPt = 1.5;

  // 1. Page boundaries
  kMax = Math.min(kMax, Math.max(0.05, (writingLineYPt - marginPt) / hAbove0));
  if (hBelow0 > 0.5) {
    kMax = Math.min(kMax, Math.max(0.05, (pageHeightPt - marginPt - writingLineYPt) / hBelow0));
  }
  if (lExt > 0.1) {
    kMax = Math.min(kMax, Math.max(0.05, (anchorXPt - marginPt) / lExt));
  }
  if (rExt > 0.1) {
    kMax = Math.min(kMax, Math.max(0.05, (pageWidthPt - marginPt - anchorXPt) / rExt));
  }

  // 2. Snapped writing-line endpoints (startPt / endPt)
  if (targetLine) {
    if (lExt > 0.1) {
      kMax = Math.min(kMax, Math.max(0.05, (anchorXPt - targetLine.startPt) / lExt));
    }
    if (rExt > 0.1) {
      kMax = Math.min(kMax, Math.max(0.05, (targetLine.endPt - anchorXPt) / rExt));
    }
  }

  // 3. Nearby text chunks & vector/table lines above, left, and right of the writing line
  const evalObstacle = (ox1: number, oy1: number, ox2: number, oy2: number) => {
    // Ignore obstacles strictly below the writing line (e.g. "Signature" caption text underneath)
    if (oy1 >= writingLineYPt - 1.5) return;
    if (oy2 <= 0) return;

    // Horizontal scale threshold k_x at which [left(k), right(k)] starts overlapping [ox1, ox2]
    let kxEnter = 0;
    if (ox2 <= anchorXPt) {
      if (lExt <= 0.1) return; // box doesn't expand leftward past anchorXPt
      kxEnter = Math.max(0, (anchorXPt - ox2 - marginPt) / lExt);
    } else if (ox1 >= anchorXPt) {
      if (rExt <= 0.1) return; // box doesn't expand rightward past anchorXPt
      kxEnter = Math.max(0, (ox1 - anchorXPt - marginPt) / rExt);
    } else {
      kxEnter = 0; // obstacle already spans across anchorXPt horizontally
    }

    // Vertical scale threshold k_y at which [top(k), writingLineYPt] reaches obstacle bottom oy2
    const kyEnter = oy2 >= writingLineYPt - 1.5
      ? 0
      : Math.max(0, (writingLineYPt - oy2 - marginPt) / hAbove0);

    const kHit = Math.max(kxEnter, kyEnter);
    if (kHit < kMax) {
      kMax = Math.max(0.05, kHit);
    }
  };

  for (const chunk of targets.textChunks) {
    evalObstacle(chunk.xMinPt, chunk.topYPt, chunk.xMaxPt, chunk.bottomYPt);
  }

  for (const vl of targets.vectorLines) {
    // Exclude the snapped target horizontal line itself (and any overlapping line right at writingLineYPt)
    if (
      vl.orientation === 'h' &&
      Math.abs(vl.posPt - writingLineYPt) <= Math.max(2, (vl.thicknessPt || 1.5) + 1)
    ) {
      continue;
    }
    const halfT = (vl.thicknessPt || (vl.origin === 'line-equiv-text' ? 1.5 : 1)) / 2;
    if (vl.orientation === 'h') {
      evalObstacle(vl.startPt, vl.posPt - halfT, vl.endPt, vl.posPt + halfT);
    } else {
      evalObstacle(vl.posPt - halfT, vl.startPt, vl.posPt + halfT, vl.endPt);
    }
  }

  // Keep a readable minimum floor so signatures never collapse to 0px
  const minWidthScale = Math.min(1, 18 / w0);
  return Math.max(minWidthScale, kMax);
}

interface DetectedGridCell {
  leftX: number;
  rightX: number;
  topY: number;
  bottomY: number;
  centerX: number;
  centerY: number;
  width: number;
  height: number;
  wallCount: 3 | 4;
}

const MAX_GRID_CELL_DIM_PT = 216; // 3 inches (72pt * 3)
const MAX_GRID_CELL_AREA_PT2 = 0.25 * 612 * 792; // 25% of 8.5x11 page (121,176 pt^2)
const MIN_GRID_CELL_W_PT = 10;
const MIN_GRID_CELL_H_PT = 8;

/**
 * 4-way ray-cast + 3-wall fallback grid cell detection for spreadsheet/Excel-style tables
 * made of independent vector line segments. Enforces strict dimension and area limits
 * to ignore large page containers and keep detection sub-millisecond.
 */
function detectGridCellCenter(
  rawXPt: number,
  rawYPt: number,
  vectorLines: VectorLineSnapTarget[]
): DetectedGridCell | null {
  if (!vectorLines || vectorLines.length === 0) return null;

  const spanTol = 2.5;
  let topWall: VectorLineSnapTarget | null = null;
  let topDist = Infinity;
  let bottomWall: VectorLineSnapTarget | null = null;
  let bottomDist = Infinity;
  let leftWall: VectorLineSnapTarget | null = null;
  let leftDist = Infinity;
  let rightWall: VectorLineSnapTarget | null = null;
  let rightDist = Infinity;

  for (let i = 0; i < vectorLines.length; i++) {
    const vl = vectorLines[i];
    if (vl.origin === 'line-equiv-text') continue;

    if (vl.orientation === 'h') {
      if (rawXPt < vl.startPt - spanTol || rawXPt > vl.endPt + spanTol) continue;
      if (vl.posPt <= rawYPt) {
        const d = rawYPt - vl.posPt;
        if (d <= MAX_GRID_CELL_DIM_PT && d >= 1 && d < topDist) {
          topDist = d;
          topWall = vl;
        }
      } else {
        const d = vl.posPt - rawYPt;
        if (d <= MAX_GRID_CELL_DIM_PT && d >= 1 && d < bottomDist) {
          bottomDist = d;
          bottomWall = vl;
        }
      }
    } else {
      if (rawYPt < vl.startPt - spanTol || rawYPt > vl.endPt + spanTol) continue;
      if (vl.posPt <= rawXPt) {
        const d = rawXPt - vl.posPt;
        if (d <= MAX_GRID_CELL_DIM_PT && d >= 1 && d < leftDist) {
          leftDist = d;
          leftWall = vl;
        }
      } else {
        const d = vl.posPt - rawXPt;
        if (d <= MAX_GRID_CELL_DIM_PT && d >= 1 && d < rightDist) {
          rightDist = d;
          rightWall = vl;
        }
      }
    }
  }

  let wallCount =
    (topWall ? 1 : 0) + (bottomWall ? 1 : 0) + (leftWall ? 1 : 0) + (rightWall ? 1 : 0);
  if (wallCount < 3) return null;

  let leftX = leftWall?.posPt;
  let rightX = rightWall?.posPt;
  let topY = topWall?.posPt;
  let bottomY = bottomWall?.posPt;

  if (wallCount === 3) {
    if (leftX === undefined && topWall && bottomWall && rightX !== undefined) {
      const candLeft = Math.max(topWall.startPt, bottomWall.startPt);
      if (candLeft < rawXPt && Math.abs(topWall.startPt - bottomWall.startPt) <= 14) {
        leftX = candLeft;
      }
    } else if (rightX === undefined && topWall && bottomWall && leftX !== undefined) {
      const candRight = Math.min(topWall.endPt, bottomWall.endPt);
      if (candRight > rawXPt && Math.abs(topWall.endPt - bottomWall.endPt) <= 14) {
        rightX = candRight;
      }
    } else if (topY === undefined && leftWall && rightWall && bottomY !== undefined) {
      const candTop = Math.max(leftWall.startPt, rightWall.startPt);
      if (candTop < rawYPt && Math.abs(leftWall.startPt - rightWall.startPt) <= 14) {
        topY = candTop;
      }
    } else if (bottomY === undefined && leftWall && rightWall && topY !== undefined) {
      const candBottom = Math.min(leftWall.endPt, rightWall.endPt);
      if (candBottom > rawYPt && Math.abs(leftWall.endPt - rightWall.endPt) <= 14) {
        bottomY = candBottom;
      }
    }
  }

  if (
    leftX === undefined ||
    rightX === undefined ||
    topY === undefined ||
    bottomY === undefined
  ) {
    return null;
  }

  const width = rightX - leftX;
  const height = bottomY - topY;
  if (width < MIN_GRID_CELL_W_PT || height < MIN_GRID_CELL_H_PT) return null;
  if (width > MAX_GRID_CELL_DIM_PT || height > MAX_GRID_CELL_DIM_PT) return null;
  if (width * height > MAX_GRID_CELL_AREA_PT2) return null;

  // Verify the opposing walls actually overlap horizontally/vertically (not unrelated distant strokes)
  if (topWall && bottomWall) {
    const overlapX =
      Math.min(topWall.endPt, bottomWall.endPt) - Math.max(topWall.startPt, bottomWall.startPt);
    if (overlapX < MIN_GRID_CELL_W_PT * 0.5) return null;
  }
  if (leftWall && rightWall) {
    const overlapY =
      Math.min(leftWall.endPt, rightWall.endPt) - Math.max(leftWall.startPt, rightWall.startPt);
    if (overlapY < MIN_GRID_CELL_H_PT * 0.5) return null;
  }

  return {
    leftX,
    rightX,
    topY,
    bottomY,
    centerX: (leftX + rightX) / 2,
    centerY: (topY + bottomY) / 2,
    width,
    height,
    wallCount: wallCount as 3 | 4,
  };
}

/**
 * Solves Smart Signature / Stamp placement and live hover preview geometry:
 * - Aligns using calibrated `(centerOffsetX, writingLineOffsetY)` against target lines & text baselines.
 * - Supports Typewriter-style 3-zone Smart Alignment (`Left`, `Tab`, `Center`, `Right`).
 * - Supports 4-way ray-cast + 3-wall fallback Excel/table grid-cell center snapping.
 * - Applies per-signature `autoShrink` (default ON) & `autoExpand` (default OFF) constrained by
 *   writing-line endpoints and nearby text/lines above, left, and right.
 */
export function solveSmartStampSnap(params: {
  rawXPt: number;
  rawYPt: number;
  pageWidthPt: number;
  pageHeightPt: number;
  scale: number;
  baseWidthPt: number;
  baseHeightPt: number;
  writingLineOffsetY?: number;
  centerOffsetX?: number;
  autoShrink?: boolean;
  autoExpand?: boolean;
  targets: PageSnapTargets;
  useBaseline: boolean;
  useBelowText: boolean;
  useTopOfText: boolean;
  useLineSnap: boolean;
  smartAlign: boolean;
  proximity?: SnapProximitySettings;
  snapOffsetSettings?: SnapOffsetSettings;
}): SmartStampSnapResult {
  const {
    rawXPt,
    rawYPt,
    pageWidthPt,
    pageHeightPt,
    scale,
    baseWidthPt,
    baseHeightPt,
    writingLineOffsetY = 0.85,
    centerOffsetX = 0.5,
    autoShrink = false,
    autoExpand = false,
    targets,
    useBaseline,
    useBelowText,
    useTopOfText,
    useLineSnap,
    smartAlign,
    proximity = DEFAULT_SNAP_PROXIMITY,
    snapOffsetSettings = DEFAULT_SNAP_OFFSET_SETTINGS,
  } = params;

  const w0 = Math.max(8, baseWidthPt);
  const h0 = Math.max(4, baseHeightPt);
  const wy = Math.max(0.05, Math.min(1.2, writingLineOffsetY));
  const cx = Math.max(0.05, Math.min(0.95, centerOffsetX));

  const invScale = 1 / Math.max(0.1, scale);
  const lineThresholdPt = proximity.lineSnapRadiusPx * invScale;
  const lineExtensionReachPt = proximity.lineExtensionReachPt;
  const sigOffsets = snapOffsetSettings.signature || DEFAULT_SNAP_OFFSET_SETTINGS.signature;

  // 0. Grid-Cell / Box-Center Detection (4-way ray-cast + 3-wall fallback for spreadsheet tables)
  if (useLineSnap) {
    const gridCell = detectGridCellCenter(rawXPt, rawYPt, targets.vectorLines);
    if (gridCell) {
      const marginPt = 2;
      const availW = Math.max(8, gridCell.width - marginPt * 2);
      const availH = Math.max(6, gridCell.height - marginPt * 2);
      const fitK = Math.min(availW / w0, availH / h0);
      let appliedScale = 1.0;
      if (autoShrink && autoExpand) {
        appliedScale = fitK;
      } else if (autoShrink) {
        appliedScale = Math.min(1.0, fitK);
      } else if (autoExpand) {
        appliedScale = Math.max(1.0, fitK);
      }
      const minFitScale = Math.min(1, Math.max(10 / w0, 6 / h0));
      const maxFitScale = Math.min((pageWidthPt - 4) / w0, (pageHeightPt - 4) / h0);
      const clampedFit = Math.max(minFitScale, Math.min(maxFitScale, appliedScale));
      const boxWidthPt = w0 * clampedFit;
      const boxHeightPt = h0 * clampedFit;
      const boxLeftPt = Math.max(
        0,
        Math.min(pageWidthPt - boxWidthPt, gridCell.centerX - boxWidthPt / 2)
      );
      const boxTopPt = Math.max(
        0,
        Math.min(pageHeightPt - boxHeightPt, gridCell.centerY - boxHeightPt / 2)
      );
      const guides: SnapGuideLine[] = [
        {
          kind: 'target-line',
          x1Pt: gridCell.leftX,
          y1Pt: gridCell.topY,
          x2Pt: gridCell.rightX,
          y2Pt: gridCell.topY,
        },
        {
          kind: 'target-line',
          x1Pt: gridCell.leftX,
          y1Pt: gridCell.bottomY,
          x2Pt: gridCell.rightX,
          y2Pt: gridCell.bottomY,
        },
        {
          kind: 'h',
          x1Pt: gridCell.leftX,
          y1Pt: gridCell.centerY,
          x2Pt: gridCell.rightX,
          y2Pt: gridCell.centerY,
        },
        {
          kind: 'v',
          x1Pt: gridCell.centerX,
          y1Pt: gridCell.topY,
          x2Pt: gridCell.centerX,
          y2Pt: gridCell.bottomY,
        },
        {
          kind: 'point',
          x1Pt: gridCell.centerX,
          y1Pt: gridCell.centerY,
          x2Pt: gridCell.centerX,
          y2Pt: gridCell.centerY,
          label: gridCell.wallCount === 3 ? 'Cell Center (3-Wall)' : 'Cell Center',
        },
      ];
      return {
        anchorXPt: gridCell.centerX,
        writingLineYPt: boxTopPt + wy * boxHeightPt,
        boxLeftPt,
        boxTopPt,
        boxWidthPt,
        boxHeightPt,
        align: 'center',
        zone: 'center',
        snapLabel: gridCell.wallCount === 3 ? 'Cell Center (3-Wall)' : 'Cell Center',
        snapped: true,
        guides,
      };
    }
  }

  const resolveStampLineTargets = (vl: VectorLineSnapTarget) => {
    const isUnderscoreLine = vl.origin === 'line-equiv-text' && vl.baselineYPt !== undefined;
    if (isUnderscoreLine) {
      const expectedWritingY =
        vl.baselineYPt! - (SIGNATURE_REF_TEXT_HEIGHT_PT * sigOffsets.underscoreOffsetPct) / 100;
      return { expectedWritingY, visualGuideY: vl.baselineYPt! };
    }
    const thickness = vl.thicknessPt || (vl.origin === 'line-equiv-text' ? 1.5 : 1);
    const topEdgeY = vl.posPt - thickness / 2;
    const expectedWritingY =
      topEdgeY - (SIGNATURE_REF_TEXT_HEIGHT_PT * sigOffsets.vectorOffsetPct) / 100;
    return { expectedWritingY, visualGuideY: topEdgeY };
  };

  // 1. Check horizontal target line capture (vector line or fill-in underscore line)
  let targetLine: VectorLineSnapTarget | null = null;
  if (useLineSnap || (smartAlign && useBaseline)) {
    let bestScore = Infinity;
    for (const vl of targets.vectorLines) {
      if (vl.orientation !== 'h') continue;
      const { expectedWritingY, visualGuideY } = resolveStampLineTargets(vl);
      const dy = Math.min(Math.abs(rawYPt - visualGuideY), Math.abs(rawYPt - expectedWritingY));
      if (dy > lineThresholdPt) continue;
      if (
        rawXPt < vl.startPt - lineExtensionReachPt ||
        rawXPt > vl.endPt + lineExtensionReachPt
      ) {
        continue;
      }
      const inside = rawXPt >= vl.startPt - 2 && rawXPt <= vl.endPt + 2;
      const distOut = Math.max(0, vl.startPt - rawXPt, rawXPt - vl.endPt);
      const score = dy + (inside ? 0 : 2 + distOut * 0.25);
      if (score < bestScore) {
        bestScore = score;
        targetLine = vl;
      }
    }
  }

  let anchorXPt = rawXPt;
  let writingLineYPt = rawYPt;
  let pointGuideYPt = rawYPt;
  let align: 'left' | 'center' | 'right' = 'center';
  let zone: SmartStampSnapResult['zone'] = 'default';
  let snapLabel: string | undefined;
  let snapped = false;
  const guides: SnapGuideLine[] = [];

  if (targetLine) {
    snapped = true;
    const { expectedWritingY, visualGuideY } = resolveStampLineTargets(targetLine);
    writingLineYPt = expectedWritingY;
    pointGuideYPt = visualGuideY;
    const lineStartPt = targetLine.startPt;
    const lineEndPt = targetLine.endPt;
    const lineLenPt = Math.max(4, lineEndPt - lineStartPt);

    guides.push({
      kind: 'target-line',
      x1Pt: lineStartPt,
      y1Pt: visualGuideY,
      x2Pt: lineEndPt,
      y2Pt: visualGuideY,
    });

    if (smartAlign) {
      const relX = Math.max(0, Math.min(1, (rawXPt - lineStartPt) / lineLenPt));

      if (relX <= 0.25) {
        align = 'left';
        const tabXPt = lineStartPt + 18;
        const centerZoneStartPt = lineStartPt + lineLenPt * 0.25;
        const tabAllowed =
          tabXPt <= centerZoneStartPt - 6 &&
          rawXPt >= tabXPt &&
          rawXPt <= centerZoneStartPt - 2;

        if (tabAllowed) {
          zone = 'tab';
          anchorXPt = tabXPt;
          snapLabel = 'Tab Indent';
        } else {
          zone = 'left';
          anchorXPt = lineStartPt;
          snapLabel = 'Left Edge';
        }
      } else if (relX < 0.75) {
        align = 'center';
        zone = 'center';
        anchorXPt = (lineStartPt + lineEndPt) / 2;
        snapLabel = 'Center';
      } else {
        align = 'right';
        zone = 'right';
        anchorXPt = lineEndPt;
        snapLabel = 'Right Edge';
      }
    } else {
      align = 'left';
      zone = 'default';
      const vRes = solvePointSnap({
        rawXPt,
        rawYPt: visualGuideY,
        pageWidthPt,
        pageHeightPt,
        scale,
        targets,
        useBaseline: false,
        useBelowText: false,
        useTopOfText: false,
        useLineSnap: true,
        useUnderscoreLines: true,
        thicknessOffsetPt: 0,
        proximity,
        snapX: true,
        snapY: false,
      });
      anchorXPt = vRes.xPt;
      snapLabel = 'Writing Line';
      guides.push(...vRes.guides);
    }
  } else {
    // 2. Text / Edge snapping when not over a horizontal rule line
    const textEdgeThresholdPt = proximity.textEdgeRadiusPx * invScale;
    const textThresholdPt = proximity.textLineRadiusPx * invScale;
    const useTextEdges = useBaseline || useBelowText || useTopOfText;

    const vMatch = findBestVerticalTarget({
      candidateXPt: rawXPt,
      refYMinPt: rawYPt - h0 * wy,
      refYMaxPt: rawYPt + h0 * (1 - wy),
      targets,
      lineThresholdPt,
      textEdgeThresholdPt,
      lineExtensionReachPt,
      useLineSnap,
      useUnderscoreLines: useLineSnap,
      useTextEdges,
      thicknessOffsetPt: 0,
    });

    const hMatch = findBestHorizontalTarget({
      candidateYPt: rawYPt,
      refXMinPt: rawXPt - w0 * cx,
      refXMaxPt: rawXPt + w0 * (1 - cx),
      targets,
      textThresholdPt,
      lineThresholdPt,
      textBandReachPt: proximity.textBandReachPt,
      lineExtensionReachPt,
      useBaseline,
      useBelowText,
      useTopOfText,
      useLineSnap,
      useUnderscoreLines: useLineSnap,
      thicknessOffsetPt: 0,
      baselineExtraRatio: 0,
    });

    if (vMatch) {
      anchorXPt = vMatch.snappedPt;
      align = 'left';
      snapped = true;
      snapLabel = 'Aligned Edge';
      guides.push({
        kind: 'v',
        x1Pt: vMatch.guidePosPt,
        y1Pt: 0,
        x2Pt: vMatch.guidePosPt,
        y2Pt: pageHeightPt,
      });
    }
    if (hMatch) {
      writingLineYPt = hMatch.snappedPt;
      pointGuideYPt = hMatch.snappedPt;
      snapped = true;
      snapLabel =
        hMatch.targetKind === 'baseline'
          ? 'Writing Line'
          : hMatch.targetKind === 'below'
          ? 'Below Text'
          : hMatch.targetKind === 'top'
          ? 'Top of Text'
          : 'Line Snap';
      guides.push({
        kind: 'h',
        x1Pt: 0,
        y1Pt: hMatch.guidePosPt,
        x2Pt: pageWidthPt,
        y2Pt: hMatch.guidePosPt,
      });
    }
  }

  // 3. Apply Auto Shrink / Auto Expand relative to anchor & surrounding constraints (works with or without snapping)
  let fitFactor = 1.0;
  if (autoShrink || autoExpand) {
    const kMax = computeSignatureMaxSafeScale({
      anchorXPt,
      writingLineYPt,
      align,
      baseWidthPt: w0,
      baseHeightPt: h0,
      writingLineOffsetY: wy,
      centerOffsetX: cx,
      pageWidthPt,
      pageHeightPt,
      targetLine,
      targets,
    });
    if (autoShrink && autoExpand) {
      fitFactor = kMax;
    } else if (autoShrink) {
      fitFactor = Math.min(1.0, kMax);
    } else if (autoExpand) {
      fitFactor = Math.max(1.0, kMax);
    }
  }

  const minFitScale = Math.min(1, Math.max(12 / w0, 6 / h0));
  const maxFitScale = Math.min((pageWidthPt - 4) / w0, (pageHeightPt - 4) / h0);
  const clampedFit = Math.max(minFitScale, Math.min(maxFitScale, fitFactor));
  const boxWidthPt = w0 * clampedFit;
  const boxHeightPt = h0 * clampedFit;

  let boxLeftPt = anchorXPt - cx * boxWidthPt;
  if (align === 'left') {
    boxLeftPt = anchorXPt;
  } else if (align === 'right') {
    boxLeftPt = anchorXPt - boxWidthPt;
  }
  boxLeftPt = Math.max(0, Math.min(pageWidthPt - boxWidthPt, boxLeftPt));
  const boxTopPt = Math.max(
    0,
    Math.min(pageHeightPt - boxHeightPt, writingLineYPt - wy * boxHeightPt)
  );

  if (snapped) {
    if (targetLine && smartAlign) {
      guides.push({
        kind: 'v',
        x1Pt: anchorXPt,
        y1Pt: Math.max(0, boxTopPt - 10),
        x2Pt: anchorXPt,
        y2Pt: Math.min(pageHeightPt, boxTopPt + boxHeightPt + 8),
      });
    }
    guides.push({
      kind: 'point',
      x1Pt: anchorXPt,
      y1Pt: pointGuideYPt,
      x2Pt: anchorXPt,
      y2Pt: pointGuideYPt,
      label: snapLabel,
    });
  }

  return {
    anchorXPt,
    writingLineYPt,
    boxLeftPt,
    boxTopPt,
    boxWidthPt,
    boxHeightPt,
    align,
    zone,
    snapLabel,
    snapped,
    guides,
  };
}

/**
 * Snaps left edge, calibrated horizontal center, right edge, and calibrated writing-line Y
 * when moving an existing placed signature or stamp annotation.
 */
export function solveStampMoveSnap(params: {
  xPt: number;
  yPt: number;
  wPt: number;
  hPt: number;
  writingLineOffsetY?: number;
  centerOffsetX?: number;
  pageWidthPt: number;
  pageHeightPt: number;
  scale: number;
  targets: PageSnapTargets;
  useBaseline: boolean;
  useBelowText: boolean;
  useTopOfText: boolean;
  useLineSnap: boolean;
  proximity?: SnapProximitySettings;
  snapOffsetSettings?: SnapOffsetSettings;
}): { xPt: number; yPt: number; guides: SnapGuideLine[] } {
  const {
    xPt,
    yPt,
    wPt,
    hPt,
    writingLineOffsetY = 0.85,
    centerOffsetX = 0.5,
    pageWidthPt,
    pageHeightPt,
    scale,
    targets,
    useBaseline,
    useBelowText,
    useTopOfText,
    useLineSnap,
    proximity = DEFAULT_SNAP_PROXIMITY,
    snapOffsetSettings = DEFAULT_SNAP_OFFSET_SETTINGS,
  } = params;

  const wy = Math.max(0.05, Math.min(1.2, writingLineOffsetY));
  const cx = Math.max(0.05, Math.min(0.95, centerOffsetX));
  const invScale = 1 / Math.max(0.1, scale);
  const textThresholdPt = proximity.textLineRadiusPx * invScale;
  const lineThresholdPt = proximity.lineSnapRadiusPx * invScale;
  const textEdgeThresholdPt = proximity.textEdgeRadiusPx * invScale;
  const lineExtensionReachPt = proximity.lineExtensionReachPt;
  const useTextEdges = useBaseline || useBelowText || useTopOfText;
  const sigOffsets = snapOffsetSettings.signature || DEFAULT_SNAP_OFFSET_SETTINGS.signature;
  const guides: SnapGuideLine[] = [];

  const resolveStampLineTargets = (vl: VectorLineSnapTarget) => {
    const isUnderscoreLine = vl.origin === 'line-equiv-text' && vl.baselineYPt !== undefined;
    if (isUnderscoreLine) {
      const expectedWritingY =
        vl.baselineYPt! - (SIGNATURE_REF_TEXT_HEIGHT_PT * sigOffsets.underscoreOffsetPct) / 100;
      return { expectedWritingY, visualGuideY: vl.baselineYPt! };
    }
    const thickness = vl.thicknessPt || (vl.origin === 'line-equiv-text' ? 1.5 : 1);
    const topEdgeY = vl.posPt - thickness / 2;
    const expectedWritingY =
      topEdgeY - (SIGNATURE_REF_TEXT_HEIGHT_PT * sigOffsets.vectorOffsetPct) / 100;
    return { expectedWritingY, visualGuideY: topEdgeY };
  };

  // Horizontal candidates: Left edge, Calibrated Center, Right edge
  const leftV = findBestVerticalTarget({
    candidateXPt: xPt,
    refYMinPt: yPt,
    refYMaxPt: yPt + hPt,
    targets,
    lineThresholdPt,
    textEdgeThresholdPt,
    lineExtensionReachPt,
    useLineSnap,
    useUnderscoreLines: useLineSnap,
    useTextEdges,
    thicknessOffsetPt: 0,
  });
  const centerV = findBestVerticalTarget({
    candidateXPt: xPt + cx * wPt,
    refYMinPt: yPt,
    refYMaxPt: yPt + hPt,
    targets,
    lineThresholdPt,
    textEdgeThresholdPt,
    lineExtensionReachPt,
    useLineSnap,
    useUnderscoreLines: useLineSnap,
    useTextEdges,
    thicknessOffsetPt: 0,
  });
  const rightV = findBestVerticalTarget({
    candidateXPt: xPt + wPt,
    refYMinPt: yPt,
    refYMaxPt: yPt + hPt,
    targets,
    lineThresholdPt,
    textEdgeThresholdPt,
    lineExtensionReachPt,
    useLineSnap,
    useUnderscoreLines: useLineSnap,
    useTextEdges,
    thicknessOffsetPt: 0,
  });

  let nextX = xPt;
  const vCandidates = [
    leftV ? { match: leftV, x: leftV.snappedPt } : null,
    centerV ? { match: centerV, x: centerV.snappedPt - cx * wPt } : null,
    rightV ? { match: rightV, x: rightV.snappedPt - wPt } : null,
  ].filter(Boolean) as Array<{ match: NonNullable<typeof leftV>; x: number }>;

  if (vCandidates.length > 0) {
    vCandidates.sort((a, b) => a.match.distPt - b.match.distPt);
    const best = vCandidates[0];
    nextX = best.x;
    guides.push({
      kind: 'v',
      x1Pt: best.match.guidePosPt,
      y1Pt: 0,
      x2Pt: best.match.guidePosPt,
      y2Pt: pageHeightPt,
    });
  }

  // Also check midpoint of any nearby horizontal target line for center alignment
  const candidateLineY = yPt + wy * hPt;
  let targetLine: VectorLineSnapTarget | null = null;
  if (useLineSnap) {
    let bestScore = Infinity;
    for (const vl of targets.vectorLines) {
      if (vl.orientation !== 'h') continue;
      const { expectedWritingY } = resolveStampLineTargets(vl);
      const dy = Math.abs(candidateLineY - expectedWritingY);
      if (dy > lineThresholdPt) continue;
      if (
        nextX + wPt < vl.startPt - lineExtensionReachPt ||
        nextX > vl.endPt + lineExtensionReachPt
      ) {
        continue;
      }
      const inside = nextX + wPt >= vl.startPt - 2 && nextX <= vl.endPt + 2;
      const distOut = Math.max(0, vl.startPt - nextX, nextX - vl.endPt);
      const score = dy + (inside ? 0 : 2 + distOut * 0.25);
      if (score < bestScore) {
        bestScore = score;
        targetLine = vl;
      }
    }
  }

  let nextY = yPt;
  if (targetLine) {
    const { expectedWritingY, visualGuideY } = resolveStampLineTargets(targetLine);
    nextY = expectedWritingY - wy * hPt;
    guides.push({
      kind: 'target-line',
      x1Pt: targetLine.startPt,
      y1Pt: visualGuideY,
      x2Pt: targetLine.endPt,
      y2Pt: visualGuideY,
    });
    // Also snap to target line start, center, or end if close and no vertical line already matched
    if (vCandidates.length === 0) {
      const lineMid = (targetLine.startPt + targetLine.endPt) / 2;
      const sigCenter = nextX + cx * wPt;
      if (Math.abs(sigCenter - lineMid) <= lineThresholdPt) {
        nextX = lineMid - cx * wPt;
        guides.push({ kind: 'v', x1Pt: lineMid, y1Pt: 0, x2Pt: lineMid, y2Pt: pageHeightPt });
      } else if (Math.abs(nextX - targetLine.startPt) <= lineThresholdPt) {
        nextX = targetLine.startPt;
        guides.push({
          kind: 'v',
          x1Pt: targetLine.startPt,
          y1Pt: 0,
          x2Pt: targetLine.startPt,
          y2Pt: pageHeightPt,
        });
      } else if (Math.abs(nextX + wPt - targetLine.endPt) <= lineThresholdPt) {
        nextX = targetLine.endPt - wPt;
        guides.push({
          kind: 'v',
          x1Pt: targetLine.endPt,
          y1Pt: 0,
          x2Pt: targetLine.endPt,
          y2Pt: pageHeightPt,
        });
      }
    }
  } else {
    const hMatch = findBestHorizontalTarget({
      candidateYPt: candidateLineY,
      refXMinPt: nextX,
      refXMaxPt: nextX + wPt,
      targets,
      textThresholdPt,
      lineThresholdPt,
      textBandReachPt: proximity.textBandReachPt,
      lineExtensionReachPt,
      useBaseline,
      useBelowText,
      useTopOfText,
      useLineSnap: false,
      useUnderscoreLines: false,
      thicknessOffsetPt: 0,
      baselineExtraRatio: 0,
    });
    if (hMatch) {
      nextY = hMatch.snappedPt - wy * hPt;
      guides.push({
        kind: 'h',
        x1Pt: 0,
        y1Pt: hMatch.guidePosPt,
        x2Pt: pageWidthPt,
        y2Pt: hMatch.guidePosPt,
      });
    }
  }

  nextX = Math.max(0, Math.min(pageWidthPt - wPt, nextX));
  nextY = Math.max(0, Math.min(pageHeightPt - hPt, nextY));

  return { xPt: nextX, yPt: nextY, guides };
}

/**
 * Augments PDF page snap targets with user-created annotations on the page
 * (bounding boxes, edges, and custom writing lines/baselines for text annotations).
 */
export function augmentSnapTargetsWithAnnotations(
  baseTargets: PageSnapTargets,
  annotations: PdfAnnotation[],
  pageNumber: number,
  pageWidthPt: number,
  pageHeightPt: number,
  excludeAnnotationIds?: string[]
): PageSnapTargets {
  if (!annotations || annotations.length === 0 || pageWidthPt <= 0 || pageHeightPt <= 0) {
    return baseTargets;
  }

  const textLines = [...baseTargets.textLines];
  const textChunks = [...baseTargets.textChunks];
  const vectorLines = [...baseTargets.vectorLines];
  const excludeSet = excludeAnnotationIds ? new Set(excludeAnnotationIds) : new Set<string>();

  for (const annot of annotations) {
    if (annot.pageNumber !== pageNumber) continue;
    if (excludeSet.has(annot.id)) continue;
    const xPt = annot.x * pageWidthPt;
    const yPt = annot.y * pageHeightPt;
    const wPt = annot.width * pageWidthPt;
    const hPt = annot.height * pageHeightPt;
    if (wPt <= 0 || hPt <= 0) continue;

    const hasVisibleBorder = Boolean(
      annot.style?.strokeColor &&
        annot.style.strokeColor !== 'transparent' &&
        (annot.style.borderOpacity ?? 1) > 0 &&
        (annot.style.strokeWidth ?? 0) > 0
    );
    const borderInsetPt =
      annot.type === 'textbox'
        ? getBorderBoxCenterInsetPt('textbox', annot.style, 1)
        : annot.type === 'callout' && hasVisibleBorder
        ? getToolBorderOffsetPt('callout', annot.style.strokeWidth ?? 1, 1)
        : 0;
    const safeInsetX = Math.min(borderInsetPt, wPt / 4);
    const safeInsetY = Math.min(borderInsetPt, hPt / 4);
    const vX = xPt + safeInsetX;
    const vY = yPt + safeInsetY;
    const vW = Math.max(1, wPt - 2 * safeInsetX);
    const vH = Math.max(1, hPt - 2 * safeInsetY);

    const isTextAnnot =
      annot.type === 'typewriter' ||
      (annot.type === 'textbox' && Boolean((annot.text || '').trim())) ||
      annot.type === 'callout' ||
      annot.type === 'form-textfield' ||
      Boolean(annot.text);

    if (isTextAnnot) {
      const twRot =
        annot.type === 'typewriter' ? normalizeTypewriterRotationDeg(annot.rotation) : 0;
      const twLocalW = twRot === 90 || twRot === 270 ? hPt : wPt;
      const twLocalH = twRot === 90 || twRot === 270 ? wPt : hPt;
      const twFitScale =
        annot.type === 'typewriter' ? computeTypewriterFitScale(annot, twLocalW, twLocalH) : 1;
      const fontSizePt = (annot.style?.fontSize || 12) * twFitScale;
      const twBorderPt =
        annot.type === 'typewriter' ? getTypewriterBorderPt(annot.style) : 0;
      const baselineOffsetPt =
        twBorderPt +
        getTypewriterBaselineOffsetPt(fontSizePt, annot.style?.lineHeight) +
        (annot.style?.spaceBefore ?? 0) * twFitScale;
      const baselineYPt = yPt + baselineOffsetPt;
      const ascenderYPt = annot.type === 'textbox' ? vY : yPt;
      const descenderYPt = annot.type === 'textbox' ? vY + vH : yPt + hPt;

      let effLeftPt = annot.type === 'textbox' ? vX : xPt;
      let effRightPt = annot.type === 'textbox' ? vX + vW : xPt + wPt;

      // For placed typewriter boxes, align left and right snap edges to actual rendered text bounds
      if (annot.type === 'typewriter' && (annot.text || '').length > 0) {
        const align = annot.style?.textAlign || annot.textAlign || 'left';
        const padLeftPt =
          twBorderPt +
          (align === 'center' || align === 'right' ? 0 : 2) +
          (annot.style?.textIndentLevel ?? 0) * 14 * twFitScale;
        const measuredW = measureTypewriterTextWidthPt(
          annot.text || '',
          fontSizePt,
          annot.style?.fontFamily,
          {
            fontWeight: annot.style?.fontWeight,
            fontStyle: annot.style?.fontStyle,
            charScaleX: annot.style?.charScaleX,
            letterSpacing:
              annot.style?.letterSpacing !== undefined
                ? annot.style.letterSpacing * twFitScale
                : undefined,
            wordSpacing:
              annot.style?.wordSpacing !== undefined
                ? annot.style.wordSpacing * twFitScale
                : undefined,
          }
        );
        const clampedTextW = Math.min(Math.max(4, measuredW), Math.max(4, wPt - padLeftPt));
        if (align === 'center') {
          const midPt = xPt + wPt / 2;
          effLeftPt = Math.max(xPt, midPt - clampedTextW / 2);
          effRightPt = Math.min(xPt + wPt, midPt + clampedTextW / 2);
        } else if (align === 'right') {
          effRightPt = xPt + wPt;
          effLeftPt = Math.max(xPt, effRightPt - clampedTextW);
        } else {
          effLeftPt = Math.min(xPt + wPt, xPt + padLeftPt);
          effRightPt = Math.min(xPt + wPt, effLeftPt + clampedTextW);
        }
      }

      textLines.push({
        xMinPt: effLeftPt,
        xMaxPt: effRightPt,
        baselineYPt,
        descenderYPt,
        ascenderYPt,
        fontSizePt,
      });

      textChunks.push({
        xMinPt: effLeftPt,
        xMaxPt: effRightPt,
        topYPt: ascenderYPt,
        bottomYPt: descenderYPt,
      });
    }

    // Register bounding box edges as vector lines (skip outer grab-handle edges for borderless typewriter)
    if (annot.type !== 'typewriter' || hasVisibleBorder) {
      vectorLines.push(
        {
          orientation: 'h',
          posPt: vY,
          startPt: vX,
          endPt: vX + vW,
          source: 'vector',
          origin: 'annotation',
        },
        {
          orientation: 'h',
          posPt: vY + vH,
          startPt: vX,
          endPt: vX + vW,
          source: 'vector',
          origin: 'annotation',
        },
        {
          orientation: 'v',
          posPt: vX,
          startPt: vY,
          endPt: vY + vH,
          source: 'vector',
          origin: 'annotation',
        },
        {
          orientation: 'v',
          posPt: vX + vW,
          startPt: vY,
          endPt: vY + vH,
          source: 'vector',
          origin: 'annotation',
        }
      );
    }

    // Line / arrow / distance endpoints
    if (
      (annot.type === 'line' || annot.type === 'arrow' || annot.type === 'distance') &&
      annot.x2 !== undefined &&
      annot.y2 !== undefined
    ) {
      const x2Pt = annot.x2 * pageWidthPt;
      const y2Pt = annot.y2 * pageHeightPt;
      const dx = Math.abs(x2Pt - xPt);
      const dy = Math.abs(y2Pt - yPt);
      if (dy <= 0.75 && dx >= 4) {
        vectorLines.push({
          orientation: 'h',
          posPt: (yPt + y2Pt) / 2,
          startPt: Math.min(xPt, x2Pt),
          endPt: Math.max(xPt, x2Pt),
          source: 'vector',
          origin: 'annotation',
        });
      } else if (dx <= 0.75 && dy >= 4) {
        vectorLines.push({
          orientation: 'v',
          posPt: (xPt + x2Pt) / 2,
          startPt: Math.min(yPt, y2Pt),
          endPt: Math.max(yPt, y2Pt),
          source: 'vector',
          origin: 'annotation',
        });
      }
    }
  }

  return { textLines, textChunks, vectorLines };
}

