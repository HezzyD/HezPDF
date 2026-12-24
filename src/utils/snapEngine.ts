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
  PrintMarginEdge,
  PrintMarginSidesIn,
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
import { normalizeToStandardPdfFontFamily } from './styleCapabilities';
import {
  computeTypewriterFitScale,
  getTypewriterBaselineOffsetPt,
  getTypewriterBorderPt,
  getTypewriterPaddingPt,
  getTypewriterTopTrimPt,
  normalizeTypewriterRotationDeg,
} from './typewriterLayout';
import type { UniversalTextItem } from './pageDataHub';

export { getTypewriterBaselineOffsetPt };

export const SCREEN_SNAP_THRESHOLD_PX = 10;

export const DEFAULT_SNAP_OFFSET_SETTINGS: SnapOffsetSettings = {
  typewriter: { underscoreOffsetPct: 0, vectorOffsetPct: 0 },
  signature: { underscoreOffsetPct: 0, vectorOffsetPct: 0 },
  typewriterTabIndentIn: 0.25,
};

export function resolveTypewriterTabIndentPt(
  snapOffsetSettings?: SnapOffsetSettings
): number {
  const rawIn = snapOffsetSettings?.typewriterTabIndentIn;
  const inches =
    typeof rawIn === 'number' && Number.isFinite(rawIn)
      ? Math.max(0, Math.min(4, rawIn))
      : DEFAULT_SNAP_OFFSET_SETTINGS.typewriterTabIndentIn;
  return inches * 72;
}

export const SIGNATURE_REF_TEXT_HEIGHT_PT = 15; // 12pt * 1.25 standard line height

export const DEFAULT_SNAP_PROXIMITY: SnapProximitySettings = {
  textLineRadiusPx: 10,
  textEdgeRadiusPx: 5.5,
  lineSnapRadiusPx: 10,
  textBandReachPt: 36,
  lineExtensionReachPt: 22,
  snapToPrintMargins: true,
};

export const MAX_LINE_SNAP_PAPER_PT = 18; // 0.25 in
export const MAX_TEXT_LINE_SNAP_PAPER_PT = 18; // 0.25 in
export const MAX_TEXT_EDGE_SNAP_PAPER_PT = 12; // ~0.17 in

export interface VisibleBoundsPt {
  xMinPt: number;
  yMinPt: number;
  xMaxPt: number;
  yMaxPt: number;
}

export function resolveEffectiveSnapThresholdPt(
  radiusPx: number,
  scale: number,
  maxPaperPt: number
): number {
  return Math.min(radiusPx / Math.max(0.1, scale), maxPaperPt);
}

export function isTargetWithinVisibleBounds(
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  bounds?: VisibleBoundsPt,
  marginPt = 24
): boolean {
  if (!bounds) return true;
  return (
    maxX >= bounds.xMinPt - marginPt &&
    minX <= bounds.xMaxPt + marginPt &&
    maxY >= bounds.yMinPt - marginPt &&
    minY <= bounds.yMaxPt + marginPt
  );
}

export const DEFAULT_TOOL_SNAP: ToolSnapSettings = {
  snapBaseline: false,
  snapBelowText: true,
  snapTopOfText: true,
  lineSnapEnabled: true,
  snapHorizontalLines: false,
  snapCellCenter: false,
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
  'area-select': {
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
    circleSnapEnabled: false,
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
    snapHorizontalLines: false,
    snapCellCenter: true,
    snapUnderscoreLines: true,
    angleSnapEnabled: false,
    angleStep: 45,
    smartAlignEnabled: true,
  },
  'form-textfield': {
    snapBaseline: true,
    snapBelowText: true,
    snapTopOfText: true,
    lineSnapEnabled: true,
    snapHorizontalLines: false,
    snapCellCenter: true,
    snapUnderscoreLines: true,
    angleSnapEnabled: false,
    angleStep: 45,
    circleSnapEnabled: false,
    smartAlignEnabled: true,
  },
  'form-checkbox': {
    snapBaseline: false,
    snapBelowText: true,
    snapTopOfText: true,
    lineSnapEnabled: true,
    snapHorizontalLines: true,
    snapCellCenter: true,
    snapUnderscoreLines: true,
    angleSnapEnabled: false,
    angleStep: 45,
    circleSnapEnabled: true,
    autoShrink: true,
    autoExpand: false,
    borderlessOversizePct: 20,
  },
  'form-radio': {
    snapBaseline: false,
    snapBelowText: true,
    snapTopOfText: true,
    lineSnapEnabled: true,
    snapHorizontalLines: true,
    snapCellCenter: true,
    snapUnderscoreLines: true,
    angleSnapEnabled: false,
    angleStep: 45,
    circleSnapEnabled: true,
    autoShrink: true,
    autoExpand: false,
    borderlessOversizePct: 20,
  },
  'form-dropdown': {
    snapBaseline: true,
    snapBelowText: true,
    snapTopOfText: true,
    lineSnapEnabled: true,
    snapHorizontalLines: false,
    snapCellCenter: true,
    snapUnderscoreLines: true,
    angleSnapEnabled: false,
    angleStep: 45,
    circleSnapEnabled: false,
    smartAlignEnabled: true,
  },
  'form-listbox': {
    snapBaseline: false,
    snapBelowText: true,
    snapTopOfText: true,
    lineSnapEnabled: true,
    snapUnderscoreLines: true,
    angleSnapEnabled: false,
    angleStep: 45,
    circleSnapEnabled: false,
  },
  'form-button': {
    snapBaseline: false,
    snapBelowText: true,
    snapTopOfText: true,
    lineSnapEnabled: true,
    snapUnderscoreLines: true,
    angleSnapEnabled: false,
    angleStep: 45,
    circleSnapEnabled: false,
  },
  checkmark: {
    snapBaseline: false,
    snapBelowText: true,
    snapTopOfText: true,
    lineSnapEnabled: true,
    snapHorizontalLines: true,
    snapCellCenter: true,
    snapUnderscoreLines: true,
    angleSnapEnabled: false,
    angleStep: 45,
  },
  signature: {
    snapBaseline: true,
    snapBelowText: true,
    snapTopOfText: true,
    lineSnapEnabled: true,
    snapHorizontalLines: false,
    snapCellCenter: true,
    snapUnderscoreLines: true,
    angleSnapEnabled: false,
    angleStep: 45,
    smartAlignEnabled: true,
  },
  stamp: {
    snapBaseline: false,
    snapBelowText: true,
    snapTopOfText: true,
    lineSnapEnabled: true,
    snapHorizontalLines: true,
    snapCellCenter: true,
    snapUnderscoreLines: true,
    angleSnapEnabled: false,
    angleStep: 45,
    smartAlignEnabled: false,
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
  const isFourSidedFormBorder =
    (tool === 'form-textfield' ||
      tool === 'form-checkbox' ||
      tool === 'form-radio' ||
      tool === 'form-dropdown' ||
      tool === 'form-listbox' ||
      tool === 'form-button') &&
    style?.formBorderStyle !== 'underline';
  if (tool !== 'textbox' && !isFourSidedFormBorder) return 0;
  const strokeColor = style?.strokeColor;
  const borderOp = style?.borderOpacity ?? 1;
  const strokeWidth = style?.strokeWidth ?? 0;
  if (
    !strokeColor ||
    strokeColor === 'transparent' ||
    strokeColor === 'none' ||
    borderOp <= 0 ||
    strokeWidth <= 0
  ) {
    return 0;
  }
  const effBwPt =
    tool === 'textbox'
      ? Math.max(0.25, strokeWidth)
      : Math.max(1 / Math.max(0.1, scale), strokeWidth);
  return effBwPt / 2;
}

/**
 * Returns half the annotation's visible border/stroke width (`(strokeWidth || 0) / 2`) in PDF points
 * for outer-stroke print-margin bumping so the outer edge of the stroke sits flush against the
 * print margin rather than centering on it.
 */
export function getPrintMarginHalfStrokePt(
  tool: ToolId | AnnotationType,
  style?: Partial<AnnotationStyle>,
  fallbackStrokeWidthPt?: number
): number {
  if (
    tool === 'snapshot' ||
    tool === 'area-highlight' ||
    tool === 'area-select' ||
    tool === 'highlight' ||
    tool === 'checkmark' ||
    tool === 'hand' ||
    tool === 'text-select' ||
    tool === 'annot-select' ||
    tool === 'signature' ||
    tool === 'image-stamp' ||
    tool === 'stamp'
  ) {
    return 0;
  }
  const strokeColor = style?.strokeColor;
  const borderOp = style?.borderOpacity ?? 1;
  if (!strokeColor || strokeColor === 'transparent' || strokeColor === 'none' || borderOp <= 0) {
    return 0;
  }
  const rawSw = style?.strokeWidth ?? fallbackStrokeWidthPt ?? 0;
  if (!Number.isFinite(rawSw) || rawSw <= 0) return 0;
  return rawSw / 2;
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
  snapHorizontalLines: boolean;
  snapCellCenter: boolean;
  snapUnderscoreLines: boolean;
  angleSnap: boolean;
  angleStep: AngleSnapStep;
  circleSnap: boolean;
  smartAlign: boolean;
  autoFitToggle: boolean;
  autoShrink: boolean;
  autoExpand: boolean;
  borderlessOversizePct: number;
} {
  const { tool, settingsMap, globalSnapEnabled, ctrlPressed, shiftPressed } = params;
  const mapKey: ToolId =
    tool === 'signature' ? 'signature' : tool === 'image-stamp' ? 'stamp' : (tool as ToolId);
  const raw = settingsMap[mapKey] || DEFAULT_TOOL_SNAP;
  const canBaseline = allowsWritingLineTarget(tool);
  const isCheckboxOrRadio = tool === 'form-checkbox' || tool === 'form-radio';
  const resolvedAutoShrink = isCheckboxOrRadio ? raw.autoShrink !== false : false;
  const resolvedAutoExpand = isCheckboxOrRadio ? Boolean(raw.autoExpand) : false;
  const rawOversize = Number(raw.borderlessOversizePct);
  const resolvedOversizePct = Number.isFinite(rawOversize)
    ? Math.max(0, Math.min(40, Math.round(rawOversize)))
    : 20;

  // Shift toggles 1:1 for Oval, Rectangle, Textbox, Checkbox, and Radio; Ctrl never toggles 1:1
  const baseCircle = Boolean(raw.circleSnapEnabled);
  const circleSnap =
    tool === 'oval' ||
    tool === 'rect' ||
    tool === 'textbox' ||
    tool === 'form-checkbox' ||
    tool === 'form-radio'
      ? shiftPressed
        ? !baseCircle
        : baseCircle
      : false;

  if (!globalSnapEnabled || !isSnapEligibleTool(tool)) {
    return {
      snapBaseline: false,
      snapBelowText: false,
      snapTopOfText: false,
      lineSnap: false,
      snapHorizontalLines: false,
      snapCellCenter: false,
      snapUnderscoreLines: false,
      angleSnap: false,
      angleStep: raw.angleStep,
      circleSnap,
      smartAlign: false,
      autoFitToggle: false,
      autoShrink: resolvedAutoShrink,
      autoExpand: resolvedAutoExpand,
      borderlessOversizePct: resolvedOversizePct,
    };
  }

  const baseBaseline = canBaseline && raw.snapBaseline;
  const baseBelow = raw.snapBelowText;
  const baseTop = raw.snapTopOfText;
  const baseLine = raw.lineSnapEnabled;
  const baseUnderscore = raw.snapUnderscoreLines !== false;
  const rawSmartAlign = raw.smartAlignEnabled !== false;

  // Typewriter, Signature, Form-TextField & Form-Dropdown modifier matrix:
  // - Main group: Below Text, Top of Text, Vertical Lines, Horizontal Lines, Cell Center
  // - Shift target: Smart Alignment (coupled to Writing Line)
  if (
    tool === 'typewriter' ||
    tool === 'signature' ||
    tool === 'form-textfield' ||
    tool === 'form-dropdown'
  ) {
    const baseVertLine = baseLine;
    const baseHorzLine = Boolean(raw.snapHorizontalLines);
    const baseCellCenter = raw.snapCellCenter !== false;
    const baseSmartAlign = baseBaseline && rawSmartAlign;
    const anyMainOn = baseBelow || baseTop || baseVertLine || baseHorzLine || baseCellCenter;
    const allOff = !anyMainOn && !baseBaseline && !baseSmartAlign;

    let snapBelowText = baseBelow;
    let snapTopOfText = baseTop;
    let lineSnap = baseVertLine;
    let snapHorizontalLines = baseHorzLine;
    let snapCellCenter = baseCellCenter;
    let snapBaseline = baseBaseline;
    let smartAlign = baseSmartAlign;

    if (ctrlPressed && shiftPressed) {
      const target = allOff;
      snapBelowText = target;
      snapTopOfText = target;
      lineSnap = target;
      snapHorizontalLines = target;
      snapCellCenter = target;
      snapBaseline = target;
      smartAlign = target;
    } else if (ctrlPressed) {
      if (anyMainOn) {
        snapBelowText = false;
        snapTopOfText = false;
        lineSnap = false;
        snapHorizontalLines = false;
        snapCellCenter = false;
        snapBaseline = baseBaseline;
        smartAlign = baseSmartAlign;
      } else {
        snapBelowText = true;
        snapTopOfText = true;
        lineSnap = true;
        snapHorizontalLines = true;
        snapCellCenter = true;
        snapBaseline = true;
        smartAlign = baseSmartAlign;
      }
    } else if (shiftPressed) {
      if (baseSmartAlign) {
        smartAlign = false;
        snapBaseline = baseBaseline;
      } else {
        snapBaseline = true;
        smartAlign = true;
      }
    }

    return {
      snapBaseline,
      snapBelowText,
      snapTopOfText,
      lineSnap,
      snapHorizontalLines,
      snapCellCenter,
      snapUnderscoreLines: lineSnap,
      angleSnap: false,
      angleStep: raw.angleStep,
      circleSnap,
      smartAlign,
      autoFitToggle: false,
      autoShrink: resolvedAutoShrink,
      autoExpand: resolvedAutoExpand,
      borderlessOversizePct: resolvedOversizePct,
    };
  }

  // Stamp / Image-Stamp / Checkmark modifier matrix:
  // - Main group: Below Text, Top of Text, Vertical Lines, Horizontal Lines, Writing Line, Smart Alignment
  // - Shift target: Cell Center
  if (tool === 'stamp' || tool === 'image-stamp' || tool === 'checkmark') {
    const baseVertLine = baseLine;
    const baseHorzLine = raw.snapHorizontalLines !== false;
    const baseSmartAlign = baseBaseline && rawSmartAlign;
    const baseCellCenter = raw.snapCellCenter !== false;
    const anyMainOn =
      baseBelow || baseTop || baseVertLine || baseHorzLine || baseBaseline || baseSmartAlign;
    const allOff = !anyMainOn && !baseCellCenter;

    let snapBelowText = baseBelow;
    let snapTopOfText = baseTop;
    let lineSnap = baseVertLine;
    let snapHorizontalLines = baseHorzLine;
    let snapBaseline = baseBaseline;
    let smartAlign = baseSmartAlign;
    let snapCellCenter = baseCellCenter;

    if (ctrlPressed && shiftPressed) {
      const target = allOff;
      snapBelowText = target;
      snapTopOfText = target;
      lineSnap = target;
      snapHorizontalLines = target;
      snapBaseline = target;
      smartAlign = target;
      snapCellCenter = target;
    } else if (ctrlPressed) {
      if (anyMainOn) {
        snapBelowText = false;
        snapTopOfText = false;
        lineSnap = false;
        snapHorizontalLines = false;
        snapBaseline = false;
        smartAlign = false;
      } else {
        snapBelowText = true;
        snapTopOfText = true;
        lineSnap = true;
        snapHorizontalLines = true;
        snapBaseline = true;
        smartAlign = false;
      }
      snapCellCenter = baseCellCenter;
    } else if (shiftPressed) {
      snapCellCenter = !baseCellCenter;
    }

    return {
      snapBaseline,
      snapBelowText,
      snapTopOfText,
      lineSnap,
      snapHorizontalLines,
      snapCellCenter,
      snapUnderscoreLines: lineSnap,
      angleSnap: false,
      angleStep: raw.angleStep,
      circleSnap,
      smartAlign,
      autoFitToggle: false,
      autoShrink: resolvedAutoShrink,
      autoExpand: resolvedAutoExpand,
      borderlessOversizePct: resolvedOversizePct,
    };
  }

  const baseHorz = isCheckboxOrRadio ? raw.snapHorizontalLines !== false : false;
  const baseCell = isCheckboxOrRadio ? raw.snapCellCenter !== false : false;
  const anyPageSnapOn =
    baseBaseline || baseBelow || baseTop || baseLine || baseUnderscore || baseHorz || baseCell;

  // Holding Ctrl inverts page/text/line snapping (any enabled -> all off; all off -> enabled)
  const snapBaseline = ctrlPressed ? (anyPageSnapOn ? false : canBaseline) : baseBaseline;
  const snapBelowText = ctrlPressed ? !anyPageSnapOn : baseBelow;
  const snapTopOfText = ctrlPressed ? !anyPageSnapOn : baseTop;
  const lineSnap = ctrlPressed ? !anyPageSnapOn : baseLine;
  const snapUnderscoreLines = ctrlPressed ? !anyPageSnapOn : baseUnderscore;
  const snapHorizontalLines = isCheckboxOrRadio
    ? ctrlPressed
      ? !anyPageSnapOn
      : baseHorz
    : lineSnap;
  const snapCellCenter = isCheckboxOrRadio
    ? ctrlPressed
      ? !anyPageSnapOn
      : baseCell
    : false;

  return {
    snapBaseline,
    snapBelowText,
    snapTopOfText,
    lineSnap,
    snapHorizontalLines,
    snapCellCenter,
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
    autoShrink: resolvedAutoShrink,
    autoExpand: resolvedAutoExpand,
    borderlessOversizePct: resolvedOversizePct,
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
 * Pure-data snap target builder shared between native PDFium desktop extraction
 * and browser PDF.js extraction:
 * - Step 1: Prose text lines, textChunks, and underscore/dash/dot line-equiv-text extraction
 * - Step 3: text-grid column derivation from vertically aligned rawTextRuns
 * - Step 4: deduplicateVectorLineSnapTargets(vectorLines) + >= 8pt vector speckle filter
 */
export function buildPageSnapTargetsFromData(params: {
  pageW: number;
  pageH: number;
  textItems: UniversalTextItem[];
  textStyles?: Record<string, { ascent?: number; descent?: number; fontFamily?: string }>;
  vectorLines: VectorLineSnapTarget[];
}): PageSnapTargets {
  const { pageW, pageH, textItems, textStyles } = params;
  const textLines: PageSnapTargets['textLines'] = [];
  const textChunks: TextChunkSnapTarget[] = [];
  const vectorLines: VectorLineSnapTarget[] = [];

  // 1. Extract text line metrics & natural chunk edges from UniversalTextItem[]
  const rawTextRuns: Array<{
    xMin: number;
    xMax: number;
    baselineY: number;
    descenderY: number;
    ascenderY: number;
    fontSize: number;
    isSingleUnderscore?: boolean;
    singleUnderscorePosPt?: number;
    singleUnderscoreThicknessPt?: number;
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
    const styles = (textStyles || {}) as Record<string, PdfTextStyleInfo>;

    for (const item of textItems) {
      if (!item || !item.str || !item.str.trim()) continue;
      const x = item.x;
      const baselineY = item.y;
      const fontSize =
        typeof item.fontSizePt === 'number' && Number.isFinite(item.fontSizePt) && item.fontSizePt > 0
          ? item.fontSizePt
          : item.height;
      const angleDeg = typeof item.angleDeg === 'number' ? item.angleDeg : 0;
      if (
        !Number.isFinite(x) ||
        !Number.isFinite(baselineY) ||
        !Number.isFinite(fontSize) ||
        !Number.isFinite(angleDeg) ||
        fontSize <= 0.1 ||
        fontSize > 2000
      ) {
        continue;
      }
      if (x < -pageW || x > pageW * 2 || baselineY < -pageH || baselineY > pageH * 2) {
        continue;
      }

      const styleFromMap = item.fontName ? styles[item.fontName] : undefined;
      const styleInfo: PdfTextStyleInfo | undefined =
        styleFromMap || item.fontFamily
          ? {
              ascent: styleFromMap?.ascent,
              descent: styleFromMap?.descent,
              fontFamily: styleFromMap?.fontFamily || item.fontFamily,
            }
          : undefined;
      const isBold =
        typeof item.isBold === 'boolean'
          ? item.isBold
          : isBoldFontWeightHint(item.fontName, styleInfo?.fontFamily);

      const hasExplicitWidth =
        (typeof item.rawWidth === 'number' && Number.isFinite(item.rawWidth) && item.rawWidth > 0) ||
        (item.rawWidth === undefined &&
          typeof item.width === 'number' &&
          Number.isFinite(item.width) &&
          item.width > 0);
      const runW =
        hasExplicitWidth &&
        typeof item.width === 'number' &&
        Number.isFinite(item.width) &&
        item.width > 0
          ? item.width
          : typeof item.rawWidth === 'number' &&
            Number.isFinite(item.rawWidth) &&
            item.rawWidth > 0
          ? item.rawWidth
          : estimateFallbackTextWidthPt(item.str, fontSize, item.fontName, styleInfo, isBold);

      const x1 = x;
      const x2 = x + runW;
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
        const isSingleUnderscore = /^[_＿]$/.test(seg.text.trim());
        const singleUnderscoreMetrics = isSingleUnderscore
          ? measureLineEquivalentMetrics(
              seg.text,
              baselineY,
              fontSize,
              item.fontName,
              styleInfo,
              isBold
            )
          : undefined;

        rawTextRuns.push({
          xMin: seg.xMin,
          xMax: seg.xMax,
          baselineY,
          descenderY,
          ascenderY,
          fontSize,
          isSingleUnderscore,
          singleUnderscorePosPt: singleUnderscoreMetrics?.posPt,
          singleUnderscoreThicknessPt: singleUnderscoreMetrics?.thicknessPt,
        });

        textChunks.push({
          xMinPt: seg.xMin,
          xMaxPt: seg.xMax,
          topYPt: ascenderY,
          bottomYPt: descenderY,
        });
      }
    }

    // Absorb single-underscore ("_") prose runs sitting on the same baseline and touching/overlapping
    // an existing line-equivalent run (or another single-underscore run) so split leading underscores
    // expand the underline span instead of polluting prose textLines / textChunks.
    const singleUnderscoreIndices: number[] = [];
    for (let i = 0; i < rawTextRuns.length; i++) {
      if (rawTextRuns[i].isSingleUnderscore) {
        singleUnderscoreIndices.push(i);
      }
    }
    if (singleUnderscoreIndices.length > 0) {
      const absorbedRunIndices = new Set<number>();

      // Pass 1: Fixed-point absorb into existing lineEquivRuns
      let absorbedAny = true;
      while (absorbedAny) {
        absorbedAny = false;
        for (const idx of singleUnderscoreIndices) {
          if (absorbedRunIndices.has(idx)) continue;
          const run = rawTextRuns[idx];
          const yTol = Math.max(0.75, run.fontSize * 0.12);
          const xTol = Math.max(2.0, run.fontSize * 0.45);
          let matchedLe: (typeof lineEquivRuns)[number] | undefined;
          for (let k = 0; k < lineEquivRuns.length; k++) {
            const le = lineEquivRuns[k];
            if (
              Math.abs(run.baselineY - le.baselineYPt) <= yTol &&
              run.xMin <= le.endPt + xTol &&
              run.xMax >= le.startPt - xTol
            ) {
              matchedLe = le;
              break;
            }
          }
          if (matchedLe) {
            matchedLe.startPt = Math.min(matchedLe.startPt, run.xMin);
            matchedLe.endPt = Math.max(matchedLe.endPt, run.xMax);
            matchedLe.fontSize = Math.max(matchedLe.fontSize, run.fontSize);
            if (run.singleUnderscoreThicknessPt !== undefined) {
              matchedLe.thicknessPt = Math.max(
                matchedLe.thicknessPt,
                run.singleUnderscoreThicknessPt
              );
            }
            absorbedRunIndices.add(idx);
            absorbedAny = true;
          }
        }
      }

      // Pass 2: Promote pairs/chains of touching single-underscore runs on the same baseline
      const remainingIndices = singleUnderscoreIndices
        .filter((idx) => !absorbedRunIndices.has(idx))
        .sort(
          (a, b) =>
            rawTextRuns[a].baselineY - rawTextRuns[b].baselineY ||
            rawTextRuns[a].xMin - rawTextRuns[b].xMin
        );
      const clusters: number[][] = [];
      for (const idx of remainingIndices) {
        const run = rawTextRuns[idx];
        let joinedCluster: number[] | undefined;
        for (let c = clusters.length - 1; c >= 0; c--) {
          const cluster = clusters[c];
          const last = rawTextRuns[cluster[cluster.length - 1]];
          const maxFont = Math.max(run.fontSize, last.fontSize);
          const yTol = Math.max(0.75, maxFont * 0.12);
          const xTol = Math.max(2.0, maxFont * 0.45);
          if (Math.abs(run.baselineY - last.baselineY) > yTol) continue;
          let cMinX = Infinity;
          let cMaxX = -Infinity;
          for (const mIdx of cluster) {
            if (rawTextRuns[mIdx].xMin < cMinX) cMinX = rawTextRuns[mIdx].xMin;
            if (rawTextRuns[mIdx].xMax > cMaxX) cMaxX = rawTextRuns[mIdx].xMax;
          }
          if (run.xMin <= cMaxX + xTol && run.xMax >= cMinX - xTol) {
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
        let fontSize = 0;
        let baselineSum = 0;
        let posPtSum = 0;
        let thicknessPt = 1;
        for (const idx of cluster) {
          const r = rawTextRuns[idx];
          startPt = Math.min(startPt, r.xMin);
          endPt = Math.max(endPt, r.xMax);
          fontSize = Math.max(fontSize, r.fontSize);
          baselineSum += r.baselineY;
          posPtSum += r.singleUnderscorePosPt ?? r.baselineY + r.fontSize * 0.12;
          thicknessPt = Math.max(thicknessPt, r.singleUnderscoreThicknessPt ?? 1);
          absorbedRunIndices.add(idx);
        }
        const avgPosPt = posPtSum / cluster.length;
        const avgBaselineY = baselineSum / cluster.length;
        if (avgPosPt >= 0 && avgPosPt <= pageH && endPt - startPt >= 1) {
          lineEquivRuns.push({
            posPt: avgPosPt,
            startPt,
            endPt,
            fontSize,
            baselineYPt: avgBaselineY,
            thicknessPt,
          });
        }
      }

      if (absorbedRunIndices.size > 0) {
        let writeIdx = 0;
        for (let readIdx = 0; readIdx < rawTextRuns.length; readIdx++) {
          if (absorbedRunIndices.has(readIdx)) continue;
          if (writeIdx !== readIdx) {
            rawTextRuns[writeIdx] = rawTextRuns[readIdx];
            textChunks[writeIdx] = textChunks[readIdx];
          }
          writeIdx++;
        }
        rawTextRuns.length = writeIdx;
        textChunks.length = writeIdx;
      }
    }

    // Merge contiguous line-equivalent segments on the same Y and route directly into vectorLines
    lineEquivRuns.sort((a, b) => a.posPt - b.posPt || a.startPt - b.startPt);
    const mergedLineEquivs: typeof lineEquivRuns = [];
    for (const seg of lineEquivRuns) {
      const maxTol = Math.max(0.75, seg.fontSize * 0.12);
      const xGapTol = Math.max(1.5, seg.fontSize * 0.45);
      let prev: (typeof lineEquivRuns)[number] | undefined;
      for (let k = mergedLineEquivs.length - 1; k >= 0; k--) {
        const m = mergedLineEquivs[k];
        if (seg.posPt - m.posPt > maxTol) break;
        if (seg.startPt <= m.endPt + xGapTol && seg.endPt >= m.startPt - xGapTol) {
          prev = m;
          break;
        }
      }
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
      const maxTol = Math.max(0.75, run.fontSize * 0.18);
      const xReachTol = Math.max(12, run.fontSize * 3);
      let existing: PageSnapTargets['textLines'][number] | undefined;
      for (let k = textLines.length - 1; k >= 0; k--) {
        const tl = textLines[k];
        if (run.baselineY - tl.baselineYPt > maxTol) break;
        if (run.xMin <= tl.xMaxPt + xReachTol && run.xMax >= tl.xMinPt - xReachTol) {
          existing = tl;
          break;
        }
      }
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

  // Append caller-supplied vector lines (from PDFium or PDF.js operator list)
  if (Array.isArray(params.vectorLines)) {
    for (let i = 0; i < params.vectorLines.length; i++) {
      vectorLines.push({ ...params.vectorLines[i] });
    }
  }

  // 3. Derive column grid boundaries from vertically aligned adjacent text blocks
  if (rawTextRuns.length >= 3) {
    type ColBucket = { xSum: number; count: number; minY: number; maxY: number };
    const colBucketMap = new Map<number, ColBucket>();
    for (const run of rawTextRuns) {
      const key = Math.round(run.xMin / 2);
      let bucket: ColBucket | undefined;
      for (let k = key - 1; k <= key + 1; k++) {
        const candidate = colBucketMap.get(k);
        if (candidate && Math.abs(candidate.xSum / candidate.count - run.xMin) <= 2) {
          bucket = candidate;
          break;
        }
      }
      if (bucket) {
        bucket.xSum += run.xMin;
        bucket.count += 1;
        bucket.minY = Math.min(bucket.minY, run.ascenderY);
        bucket.maxY = Math.max(bucket.maxY, run.descenderY);
      } else {
        colBucketMap.set(key, {
          xSum: run.xMin,
          count: 1,
          minY: run.ascenderY,
          maxY: run.descenderY,
        });
      }
    }

    // Pre-bucket vertical vector line X positions for O(1) near-vector checks
    const vertPosBuckets = new Map<number, number[]>();
    for (let i = 0; i < vectorLines.length; i++) {
      const vl = vectorLines[i];
      if (vl.orientation !== 'v') continue;
      const vb = Math.floor(vl.posPt / 2.5);
      let arr = vertPosBuckets.get(vb);
      if (!arr) {
        arr = [];
        vertPosBuckets.set(vb, arr);
      }
      arr.push(vl.posPt);
    }

    for (const b of colBucketMap.values()) {
      if (b.count >= 3 && b.maxY - b.minY >= 24) {
        const xPt = b.xSum / b.count;
        const vb = Math.floor(xPt / 2.5);
        let hasNearVector = false;
        for (let k = vb - 1; k <= vb + 1 && !hasNearVector; k++) {
          const positions = vertPosBuckets.get(k);
          if (!positions) continue;
          for (let j = 0; j < positions.length; j++) {
            if (Math.abs(positions[j] - xPt) <= 2.5) {
              hasNearVector = true;
              break;
            }
          }
        }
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

  // 4. Deduplicate identical/collinear/overlapping vector segments and drop isolated <8pt vector speckles
  const deduped = deduplicateVectorLineSnapTargets(vectorLines).filter(
    (vl) => vl.origin !== 'vector' || vl.endPt - vl.startPt >= 8
  );

  return { textLines, textChunks, vectorLines: deduped };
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

  const textItems: UniversalTextItem[] = [];
  let textStyles: Record<string, PdfTextStyleInfo> | undefined;
  const rawVectorLines: VectorLineSnapTarget[] = [];

  try {
    const textContent = await page.getTextContent();
    const styles = (textContent.styles || {}) as Record<string, PdfTextStyleInfo>;
    textStyles = styles;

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
      const angleDegRaw = (Math.atan2(tx[1], tx[0]) * 180) / Math.PI;
      const angleDeg = Number.isFinite(angleDegRaw) ? angleDegRaw : 0;

      textItems.push({
        str: item.str,
        strLower: item.str.toLowerCase(),
        x: tx[4],
        y: baselineY,
        width: runW,
        height: fontSize,
        fontSizePt: fontSize,
        angleDeg,
        fontName: item.fontName || '',
        hasEOL: Boolean('hasEOL' in item && item.hasEOL),
        transform: item.transform,
        rawWidth: runW,
        isBold,
      });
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
    let pendingSubpaths: Array<Array<{ x1: number; y1: number; x2: number; y2: number }>> = [];
    let activePendingSubpath: Array<{ x1: number; y1: number; x2: number; y2: number }> | null = null;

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
      if (dy <= 1.0 && dx >= Math.max(6, dy * 6)) {
        const posPt = (y1 + y2) / 2;
        const thicknessPt =
          explicitThickness !== undefined ? explicitThickness : Math.max(0.5, Math.abs(y2 - y1));
        const s = Math.max(0, Math.min(x1, x2));
        const e = Math.min(pageW, Math.max(x1, x2));
        if (posPt >= 2 && posPt <= pageH - 2 && e - s >= 6) {
          rawVectorLines.push({
            orientation: 'h',
            posPt,
            startPt: s,
            endPt: e,
            source: src,
            origin: src,
            thicknessPt,
          });
        }
      } else if (dx <= 1.0 && dy >= Math.max(6, dx * 6)) {
        const posPt = (x1 + x2) / 2;
        const thicknessPt =
          explicitThickness !== undefined ? explicitThickness : Math.max(0.5, Math.abs(x2 - x1));
        const s = Math.max(0, Math.min(y1, y2));
        const e = Math.min(pageH, Math.max(y1, y2));
        if (posPt >= 2 && posPt <= pageW - 2 && e - s >= 6) {
          rawVectorLines.push({
            orientation: 'v',
            posPt,
            startPt: s,
            endPt: e,
            source: src,
            origin: src,
            thicknessPt,
          });
        }
      }
    };

    const flushSubpathSegments = (
      subpaths: Array<Array<{ x1: number; y1: number; x2: number; y2: number }>>,
      paintOp: number,
      strokeThickHPt: number,
      strokeThickVPt: number
    ) => {
      if (subpaths.length === 0) return;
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
        for (const segs of subpaths) {
          for (const sg of segs) {
            const dx = Math.abs(sg.x2 - sg.x1);
            const dy = Math.abs(sg.y2 - sg.y1);
            const thick = dx >= dy ? strokeThickHPt : strokeThickVPt;
            addAxisSegment(sg.x1, sg.y1, sg.x2, sg.y2, 'vector', thick);
          }
        }
      } else if (isFillOnly) {
        // Many PDFs render thin rules & form underlines as narrow filled rectangles,
        // often batched across multiple subpaths in a single fill call.
        for (const segs of subpaths) {
          if (segs.length === 0) continue;
          let minX = Infinity;
          let maxX = -Infinity;
          let minY = Infinity;
          let maxY = -Infinity;
          for (const s of segs) {
            if (s.x1 < minX) minX = s.x1;
            if (s.x1 > maxX) maxX = s.x1;
            if (s.x2 < minX) minX = s.x2;
            if (s.x2 > maxX) maxX = s.x2;
            if (s.y1 < minY) minY = s.y1;
            if (s.y1 > maxY) maxY = s.y1;
            if (s.y2 < minY) minY = s.y2;
            if (s.y2 > maxY) maxY = s.y2;
          }
          const w = maxX - minX;
          const h = maxY - minY;
          const isPageBg = w > pageW * 0.94 && h > pageH * 0.94;
          if (!isPageBg) {
            if (h > 0 && h <= 4 && w >= 6) {
              const cy = (minY + maxY) / 2;
              addAxisSegment(minX, cy, maxX, cy, 'vector', h);
            } else if (w > 0 && w <= 4 && h >= 6) {
              const cx = (minX + maxX) / 2;
              addAxisSegment(cx, minY, cx, maxY, 'vector', w);
            }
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
      } else if (fn === OPS.paintFormXObjectBegin) {
        ctmStack.push([...ctm]);
        lineWidthStack.push(currentLineWidth);
        if (Array.isArray(args) && Array.isArray(args[0]) && args[0].length >= 6) {
          ctm = pdfjsLib.Util.transform(ctm, args[0] as number[]);
        }
      } else if (fn === OPS.paintFormXObjectEnd) {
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
        const subpaths: Array<Array<{ x1: number; y1: number; x2: number; y2: number }>> = [];
        let currentSubpath: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
        let sx = 0;
        let sy = 0;
        let lx = 0;
        let ly = 0;
        let idx = 0;

        while (idx < rawData.length) {
          const subOp = rawData[idx++];
          if (subOp === 0) {
            // DrawOPS.moveTo — start a fresh subpath
            if (currentSubpath.length > 0) {
              subpaths.push(currentSubpath);
              currentSubpath = [];
            }
            const p = applyMatrix(combined, rawData[idx++], rawData[idx++]);
            sx = p.x;
            sy = p.y;
            lx = p.x;
            ly = p.y;
          } else if (subOp === 1) {
            // DrawOPS.lineTo
            const p = applyMatrix(combined, rawData[idx++], rawData[idx++]);
            currentSubpath.push({ x1: lx, y1: ly, x2: p.x, y2: p.y });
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
            if (Math.hypot(lx - sx, ly - sy) > 0.01) {
              currentSubpath.push({ x1: lx, y1: ly, x2: sx, y2: sy });
            }
            lx = sx;
            ly = sy;
          } else {
            break;
          }
        }
        if (currentSubpath.length > 0) {
          subpaths.push(currentSubpath);
        }
        const strokeThickHPt = Math.max(
          0.5,
          currentLineWidth * Math.hypot(combined[2], combined[3])
        );
        const strokeThickVPt = Math.max(
          0.5,
          currentLineWidth * Math.hypot(combined[0], combined[1])
        );
        flushSubpathSegments(subpaths, paintOp, strokeThickHPt, strokeThickVPt);
      } else if (fn === OPS.moveTo && Array.isArray(args) && args.length >= 2) {
        const combined = pdfjsLib.Util.transform(baseVp.transform, ctm);
        const p = applyMatrix(combined, args[0], args[1]);
        curX = p.x;
        curY = p.y;
        startX = p.x;
        startY = p.y;
        activePendingSubpath = [];
        pendingSubpaths.push(activePendingSubpath);
      } else if (fn === OPS.lineTo && Array.isArray(args) && args.length >= 2) {
        const combined = pdfjsLib.Util.transform(baseVp.transform, ctm);
        const p = applyMatrix(combined, args[0], args[1]);
        if (!activePendingSubpath) {
          activePendingSubpath = [];
          pendingSubpaths.push(activePendingSubpath);
        }
        activePendingSubpath.push({ x1: curX, y1: curY, x2: p.x, y2: p.y });
        curX = p.x;
        curY = p.y;
      } else if (fn === OPS.closePath) {
        if (Math.hypot(curX - startX, curY - startY) > 0.01) {
          if (!activePendingSubpath) {
            activePendingSubpath = [];
            pendingSubpaths.push(activePendingSubpath);
          }
          activePendingSubpath.push({ x1: curX, y1: curY, x2: startX, y2: startY });
        }
        curX = startX;
        curY = startY;
      } else if (fn === OPS.rectangle && Array.isArray(args) && args.length >= 4) {
        const combined = pdfjsLib.Util.transform(baseVp.transform, ctm);
        const [rx, ry, rw, rh] = args as number[];
        const p1 = applyMatrix(combined, rx, ry);
        const p2 = applyMatrix(combined, rx + rw, ry);
        const p3 = applyMatrix(combined, rx + rw, ry + rh);
        const p4 = applyMatrix(combined, rx, ry + rh);
        pendingSubpaths.push([
          { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y },
          { x1: p2.x, y1: p2.y, x2: p3.x, y2: p3.y },
          { x1: p3.x, y1: p3.y, x2: p4.x, y2: p4.y },
          { x1: p4.x, y1: p4.y, x2: p1.x, y2: p1.y },
        ]);
        activePendingSubpath = null;
        curX = p1.x;
        curY = p1.y;
        startX = p1.x;
        startY = p1.y;
      } else if (fn === OPS.endPath) {
        pendingSubpaths = [];
        activePendingSubpath = null;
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
        if (
          (fn === OPS.closeStroke || fn === OPS.closeFillStroke || fn === OPS.closeEOFillStroke) &&
          activePendingSubpath &&
          Math.hypot(curX - startX, curY - startY) > 0.01
        ) {
          activePendingSubpath.push({ x1: curX, y1: curY, x2: startX, y2: startY });
          curX = startX;
          curY = startY;
        }
        const combined = pdfjsLib.Util.transform(baseVp.transform, ctm);
        const strokeThickHPt = Math.max(
          0.5,
          currentLineWidth * Math.hypot(combined[2], combined[3])
        );
        const strokeThickVPt = Math.max(
          0.5,
          currentLineWidth * Math.hypot(combined[0], combined[1])
        );
        flushSubpathSegments(pendingSubpaths, fn, strokeThickHPt, strokeThickVPt);
        pendingSubpaths = [];
        activePendingSubpath = null;
      }
    }
  } catch {
    // Graceful fallback if operator parsing encounters exotic stream
  }

  return buildPageSnapTargetsFromData({
    pageW,
    pageH,
    textItems,
    textStyles,
    vectorLines: rawVectorLines,
  });
}

/**
 * Merges collinear/touching line segments and suppresses shorter overlapping sub-segments
 * along the same span so a single line never creates multiple snap centers.
 * Uses spatial bucketing along posPt so dense CAD sheets (10,000+ segments) run in milliseconds.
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

  const dedupeOrientation = (group: VectorLineSnapTarget[]): VectorLineSnapTarget[] => {
    if (group.length <= 1) return group;

    const isNativeVector = (vl: VectorLineSnapTarget): boolean =>
      vl.source === 'vector' && (vl.origin === undefined || vl.origin === 'vector');
    const isStrokedVector = (vl: VectorLineSnapTarget): boolean =>
      isNativeVector(vl) && (vl.thicknessPt ?? 0) > 0;
    const isUnstrokedFillEdge = (vl: VectorLineSnapTarget): boolean =>
      isNativeVector(vl) && (vl.thicknessPt ?? 0) <= 0;

    // Suppress unstroked shaded-cell fill edges shadowed by a parallel stroked native vector border
    // without modifying the stroked border's position or thickness. Borderless fill edges are kept.
    const suppressShadowedFillEdges = (list: VectorLineSnapTarget[]): VectorLineSnapTarget[] => {
      if (list.length <= 1) return list;
      const strokedBorders: VectorLineSnapTarget[] = [];
      let maxSearchDist = 2.5;
      let hasUnstrokedFill = false;

      for (let i = 0; i < list.length; i++) {
        const vl = list[i];
        if (isStrokedVector(vl)) {
          strokedBorders.push(vl);
          const tol = Math.max(2.5, (vl.thicknessPt ?? 0) / 2 + 1.5);
          if (tol > maxSearchDist) maxSearchDist = tol;
        } else if (isUnstrokedFillEdge(vl)) {
          hasUnstrokedFill = true;
        }
      }
      if (!hasUnstrokedFill || strokedBorders.length === 0) return list;

      strokedBorders.sort((a, b) => a.posPt - b.posPt);

      const out: VectorLineSnapTarget[] = [];
      for (let i = 0; i < list.length; i++) {
        const vl = list[i];
        if (!isUnstrokedFillEdge(vl)) {
          out.push(vl);
          continue;
        }
        const fillLen = Math.max(0, vl.endPt - vl.startPt);
        if (fillLen <= 0) {
          out.push(vl);
          continue;
        }

        const minPos = vl.posPt - maxSearchDist;
        const maxPos = vl.posPt + maxSearchDist;
        let lo = 0;
        let hi = strokedBorders.length;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (strokedBorders[mid].posPt < minPos) {
            lo = mid + 1;
          } else {
            hi = mid;
          }
        }

        let shadowed = false;
        for (let j = lo; j < strokedBorders.length; j++) {
          const border = strokedBorders[j];
          if (border.posPt > maxPos) break;
          const tol = Math.max(2.5, (border.thicknessPt ?? 0) / 2 + 1.5);
          if (Math.abs(border.posPt - vl.posPt) > tol) continue;
          const overlap = Math.min(vl.endPt, border.endPt) - Math.max(vl.startPt, border.startPt);
          if (overlap > 0 && overlap / fillLen >= 0.75) {
            shadowed = true;
            break;
          }
        }

        if (!shadowed) {
          out.push(vl);
        }
      }
      return out;
    };

    const filteredGroup = suppressShadowedFillEdges(group);
    if (filteredGroup.length <= 1) return filteredGroup;

    // Sort longer & higher-priority (and stroked over unstroked) lines first so native vector/longer spans absorb shorter duplicates
    filteredGroup.sort((a, b) => {
      const pDiff = originPriority(b) - originPriority(a);
      if (pDiff !== 0) return pDiff;
      const strokeDiff = ((b.thicknessPt ?? 0) > 0 ? 1 : 0) - ((a.thicknessPt ?? 0) > 0 ? 1 : 0);
      if (strokeDiff !== 0) return strokeDiff;
      return b.endPt - b.startPt - (a.endPt - a.startPt);
    });

    let keep: VectorLineSnapTarget[] = [];
    const posBuckets = new Map<number, number[]>();

    for (let i = 0; i < filteredGroup.length; i++) {
      const vl = filteredGroup[i];
      const vlLen = Math.max(0, vl.endPt - vl.startPt);
      const bucket = Math.floor(vl.posPt / 3.0);
      let bestParentIdx = -1;

      for (let bk = bucket - 1; bk <= bucket + 1; bk++) {
        const indices = posBuckets.get(bk);
        if (!indices) continue;
        for (let k = 0; k < indices.length; k++) {
          const idx = indices[k];
          if (bestParentIdx !== -1 && idx >= bestParentIdx) continue;
          const d = keep[idx];
          if (
            isNativeVector(d) &&
            isNativeVector(vl) &&
            ((d.thicknessPt ?? 0) > 0) !== ((vl.thicknessPt ?? 0) > 0)
          ) {
            continue;
          }
          const hasRaster = d.origin === 'raster-line' || vl.origin === 'raster-line';
          const mergePosTol = hasRaster ? 1.8 : 0.8;
          const subPosTol = hasRaster ? 2.6 : 1.0;
          const posDiff = Math.abs(d.posPt - vl.posPt);
          if (posDiff > subPosTol) continue;
          const overlap = Math.min(d.endPt, vl.endPt) - Math.max(d.startPt, vl.startPt);
          if (
            (vlLen > 0 && overlap / vlLen >= 0.55) ||
            (posDiff <= mergePosTol && vl.startPt <= d.endPt + 2.0 && vl.endPt >= d.startPt - 2.0)
          ) {
            bestParentIdx = idx;
          }
        }
      }

      if (bestParentIdx !== -1) {
        const parent = keep[bestParentIdx];
        const parentHasRaster = parent.origin === 'raster-line';
        const vlHasRaster = vl.origin === 'raster-line';
        const mergePosTol = parentHasRaster || vlHasRaster ? 1.8 : 0.8;
        if (Math.abs(parent.posPt - vl.posPt) <= mergePosTol) {
          parent.startPt = Math.min(parent.startPt, vl.startPt);
          parent.endPt = Math.max(parent.endPt, vl.endPt);
        }
        if (originPriority(vl) > originPriority(parent)) {
          parent.origin = vl.origin;
          parent.source = vl.source;
        }
        if (vl.thicknessPt !== undefined) {
          parent.thicknessPt =
            parent.thicknessPt !== undefined
              ? Math.max(parent.thicknessPt, vl.thicknessPt)
              : vl.thicknessPt;
        }
        if (parent.baselineYPt === undefined && vl.baselineYPt !== undefined) {
          parent.baselineYPt = vl.baselineYPt;
        }
        if (parent.fontSizePt === undefined && vl.fontSizePt !== undefined) {
          parent.fontSizePt = vl.fontSizePt;
        }
      } else {
        const newIdx = keep.length;
        keep.push(vl);
        let arr = posBuckets.get(bucket);
        if (!arr) {
          arr = [];
          posBuckets.set(bucket, arr);
        }
        arr.push(newIdx);
      }
    }

    // Iterative fixed-point collinear stitching sorted by posPt so chained segments
    // stitch completely without an O(N^2) full scan.
    const stitchCollinear = (list: VectorLineSnapTarget[]) => {
      let mergedAny = true;
      while (mergedAny && list.length > 1) {
        mergedAny = false;
        list.sort((a, b) => a.posPt - b.posPt || a.startPt - b.startPt);
        const removed = new Uint8Array(list.length);

        for (let i = 0; i < list.length; i++) {
          if (removed[i]) continue;
          const cur = list[i];
          const origCurPos = cur.posPt;
          for (let j = i + 1; j < list.length; j++) {
            if (removed[j]) continue;
            const other = list[j];
            if (other.posPt - cur.posPt > 1.85 && other.posPt - origCurPos > 1.85) break;
            if (
              isNativeVector(cur) &&
              isNativeVector(other) &&
              ((cur.thicknessPt ?? 0) > 0) !== ((other.thicknessPt ?? 0) > 0)
            ) {
              continue;
            }
            const hasRaster = cur.origin === 'raster-line' || other.origin === 'raster-line';
            const mergePosTol = hasRaster ? 1.8 : 0.8;
            if (Math.abs(cur.posPt - other.posPt) > mergePosTol) continue;
            if (other.startPt > cur.endPt + 2.0 || other.endPt < cur.startPt - 2.0) continue;

            const prioA = originPriority(cur);
            const prioB = originPriority(other);
            const lenA = Math.max(0, cur.endPt - cur.startPt);
            const lenB = Math.max(0, other.endPt - other.startPt);
            if (prioB > prioA || (prioB === prioA && lenB > lenA)) {
              cur.posPt = other.posPt;
              cur.origin = other.origin;
              cur.source = other.source;
            }
            cur.startPt = Math.min(cur.startPt, other.startPt);
            cur.endPt = Math.max(cur.endPt, other.endPt);
            if (other.thicknessPt !== undefined) {
              cur.thicknessPt =
                cur.thicknessPt !== undefined
                  ? Math.max(cur.thicknessPt, other.thicknessPt)
                  : other.thicknessPt;
            }
            if (cur.baselineYPt === undefined && other.baselineYPt !== undefined) {
              cur.baselineYPt = other.baselineYPt;
            }
            if (cur.fontSizePt === undefined && other.fontSizePt !== undefined) {
              cur.fontSizePt = other.fontSizePt;
            }

            removed[j] = 1;
            mergedAny = true;
          }
        }

        if (mergedAny) {
          let writeIdx = 0;
          for (let i = 0; i < list.length; i++) {
            if (!removed[i]) {
              list[writeIdx++] = list[i];
            }
          }
          list.length = writeIdx;
        }
      }
    };

    stitchCollinear(keep);
    keep = suppressShadowedFillEdges(keep);

    // Collapse parallel twin edges produced by thick filled-rectangle or double-stroked CAD lines
    // into a single centered snap target using true outer visual bounds, guarding against collapsing
    // mismatched stroke/fill pairs (e.g., a stroked border paired with an unstroked cell fill edge).
    if (keep.length > 1) {
      keep.sort((a, b) => a.posPt - b.posPt || a.startPt - b.startPt);
      const twinCandidates: Array<{ i: number; j: number; posDiff: number }> = [];

      for (let i = 0; i < keep.length; i++) {
        const a = keep[i];
        if (!isNativeVector(a)) continue;
        const lenA = Math.max(0, a.endPt - a.startPt);
        if (lenA <= 0) continue;
        const thickA = Math.max(0, a.thicknessPt ?? 0);
        const aStroked = thickA > 0;

        for (let j = i + 1; j < keep.length; j++) {
          const b = keep[j];
          const posDiff = b.posPt - a.posPt;
          if (posDiff > 3.5) break;
          if (!isNativeVector(b)) continue;
          const lenB = Math.max(0, b.endPt - b.startPt);
          if (lenB <= 0) continue;

          const thickB = Math.max(0, b.thicknessPt ?? 0);
          const bStroked = thickB > 0;
          if (aStroked !== bStroked) continue;
          if (aStroked) {
            const maxThick = Math.max(thickA, thickB);
            if (Math.abs(thickA - thickB) > Math.max(0.75, maxThick * 0.4)) continue;
          }

          const maxLen = Math.max(lenA, lenB);
          const overlap = Math.min(a.endPt, b.endPt) - Math.max(a.startPt, b.startPt);
          const endpointsMatch =
            Math.abs(a.startPt - b.startPt) <= 2.5 && Math.abs(a.endPt - b.endPt) <= 2.5;
          const highOverlap = overlap / maxLen >= 0.85;

          if (overlap > 0 && (endpointsMatch || highOverlap)) {
            twinCandidates.push({ i, j, posDiff });
          }
        }
      }

      if (twinCandidates.length > 0) {
        twinCandidates.sort((u, v) => u.posDiff - v.posDiff);
        const consumed = new Uint8Array(keep.length);
        const removed = new Uint8Array(keep.length);
        let collapsedAny = false;
        let collapsedStrokedAny = false;

        for (let k = 0; k < twinCandidates.length; k++) {
          const { i, j } = twinCandidates[k];
          if (consumed[i] || consumed[j]) continue;
          const a = keep[i];
          const b = keep[j];
          const halfA = Math.max(0, a.thicknessPt ?? 0) / 2;
          const halfB = Math.max(0, b.thicknessPt ?? 0) / 2;
          const minOuter = Math.min(a.posPt - halfA, b.posPt - halfB);
          const maxOuter = Math.max(a.posPt + halfA, b.posPt + halfB);
          if (halfA > 0 && halfB > 0) {
            collapsedStrokedAny = true;
          }
          a.posPt = (minOuter + maxOuter) / 2;
          a.startPt = Math.min(a.startPt, b.startPt);
          a.endPt = Math.max(a.endPt, b.endPt);
          a.thicknessPt = maxOuter - minOuter;
          if (a.baselineYPt === undefined && b.baselineYPt !== undefined) {
            a.baselineYPt = b.baselineYPt;
          }
          if (a.fontSizePt === undefined && b.fontSizePt !== undefined) {
            a.fontSizePt = b.fontSizePt;
          }
          consumed[i] = 1;
          consumed[j] = 1;
          removed[j] = 1;
          collapsedAny = true;
        }

        if (collapsedAny) {
          let writeIdx = 0;
          for (let i = 0; i < keep.length; i++) {
            if (!removed[i]) {
              keep[writeIdx++] = keep[i];
            }
          }
          keep.length = writeIdx;
          stitchCollinear(keep);
          if (collapsedStrokedAny) {
            keep = suppressShadowedFillEdges(keep);
          }
        }
      }
    }

    return keep;
  };

  const horiz: VectorLineSnapTarget[] = [];
  const vert: VectorLineSnapTarget[] = [];
  for (let i = 0; i < lines.length; i++) {
    const copy = { ...lines[i] };
    if (copy.orientation === 'h') {
      horiz.push(copy);
    } else {
      vert.push(copy);
    }
  }

  return [...dedupeOrientation(horiz), ...dedupeOrientation(vert)];
}

/**
 * Filters dense, repetitive parallel CAD hatch fill bands (runs of >= 5 closely & uniformly
 * spaced parallel overlapping lines) while preserving real walls, title-block borders,
 * dimension lines, and isolated short lines. Intended for Blueprint Mode only.
 */
export function filterCadHatchLines(
  lines: VectorLineSnapTarget[]
): VectorLineSnapTarget[] {
  if (lines.length < 5) return lines;

  interface IndexedLine {
    origIdx: number;
    line: VectorLineSnapTarget;
    len: number;
  }

  interface ActiveRun {
    members: IndexedLine[];
    gaps: number[];
    refGap: number;
    allMicroDense: boolean;
    lastPosPt: number;
    lastStartPt: number;
    lastEndPt: number;
    lastLen: number;
  }

  const excluded = new Uint8Array(lines.length);

  const computeMedian = (values: number[]): number => {
    const n = values.length;
    if (n === 0) return 0;
    const sorted = values.slice().sort((a, b) => a - b);
    const mid = n >> 1;
    return n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
  };

  const finalizeRun = (run: ActiveRun) => {
    if (run.members.length < 5) return;

    const lengths = run.members.map((m) => m.len);
    const medianLen = computeMedian(lengths);
    const maxHatchLen = medianLen > 0 ? medianLen * 2.2 : Infinity;

    const thicknesses: number[] = [];
    for (let i = 0; i < run.members.length; i++) {
      const t = run.members[i].line.thicknessPt;
      if (typeof t === 'number' && Number.isFinite(t) && t > 0) {
        thicknesses.push(t);
      }
    }
    const medianThick = thicknesses.length > 0 ? computeMedian(thicknesses) : 0;

    for (let i = 0; i < run.members.length; i++) {
      const m = run.members[i];
      // Preserve structural walls, borders, line-equivalent underlines, or much thicker/longer lines
      if (m.line.origin === 'line-equiv-text') continue;
      if (m.len > maxHatchLen) continue;
      if (
        medianThick > 0 &&
        typeof m.line.thicknessPt === 'number' &&
        m.line.thicknessPt >= medianThick * 1.8 &&
        m.line.thicknessPt >= 0.9
      ) {
        continue;
      }
      excluded[m.origIdx] = 1;
    }
  };

  const processGroup = (group: IndexedLine[]) => {
    if (group.length < 5) return;
    group.sort((a, b) => a.line.posPt - b.line.posPt || a.line.startPt - b.line.startPt);

    const activeRuns: ActiveRun[] = [];
    const MAX_ACTIVE_RUNS = 256;

    for (let i = 0; i < group.length; i++) {
      const cur = group[i];
      const curPos = cur.line.posPt;
      const curStart = cur.line.startPt;
      const curEnd = cur.line.endPt;
      const curLen = cur.len;

      // Retire runs that are > 10 pt behind curPos (can never match future lines)
      let writeIdx = 0;
      for (let r = 0; r < activeRuns.length; r++) {
        const run = activeRuns[r];
        if (curPos - run.lastPosPt > 10) {
          finalizeRun(run);
        } else {
          activeRuns[writeIdx++] = run;
        }
      }
      activeRuns.length = writeIdx;

      // Find best matching active run
      let bestRunIdx = -1;
      let bestScore = Infinity;

      for (let r = 0; r < activeRuns.length; r++) {
        const run = activeRuns[r];
        const gap = curPos - run.lastPosPt;
        if (gap <= 0.1 || gap > 10) continue;

        // Span overlap >= 50% of shorter line
        const overlap = Math.min(run.lastEndPt, curEnd) - Math.max(run.lastStartPt, curStart);
        const shorterLen = Math.min(run.lastLen, curLen);
        if (shorterLen <= 0 || overlap < shorterLen * 0.5) continue;

        // Avoid pulling dramatically longer structural walls/borders into a short hatch band
        const longerLen = Math.max(run.lastLen, curLen);
        if (longerLen > shorterLen * 2.2) continue;

        // Spacing consistency check
        let score: number;
        if (run.members.length === 1) {
          score = gap;
        } else {
          const gapDiff = Math.abs(gap - run.refGap);
          const fitsUniform = gapDiff <= 1.6;
          const fitsMicro = run.allMicroDense && gap <= 4.5;
          if (!fitsUniform && !fitsMicro) continue;
          // Prefer established runs with tighter gap consistency
          score = gapDiff - (run.members.length >= 2 ? 0.5 : 0);
        }

        if (score < bestScore) {
          bestScore = score;
          bestRunIdx = r;
        }
      }

      if (bestRunIdx !== -1) {
        const run = activeRuns[bestRunIdx];
        const gap = curPos - run.lastPosPt;
        run.members.push(cur);
        run.gaps.push(gap);
        if (gap > 4.5) {
          run.allMicroDense = false;
        }
        if (run.gaps.length === 1) {
          run.refGap = gap;
        } else if (run.gaps.length <= 15 || run.gaps.length % 8 === 0) {
          run.refGap = computeMedian(run.gaps);
        }
        run.lastPosPt = curPos;
        run.lastStartPt = curStart;
        run.lastEndPt = curEnd;
        run.lastLen = curLen;
      } else {
        if (activeRuns.length >= MAX_ACTIVE_RUNS) {
          finalizeRun(activeRuns.shift()!);
        }
        activeRuns.push({
          members: [cur],
          gaps: [],
          refGap: 0,
          allMicroDense: true,
          lastPosPt: curPos,
          lastStartPt: curStart,
          lastEndPt: curEnd,
          lastLen: curLen,
        });
      }
    }

    for (let r = 0; r < activeRuns.length; r++) {
      finalizeRun(activeRuns[r]);
    }
  };

  const horiz: IndexedLine[] = [];
  const vert: IndexedLine[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const len = Math.max(0, line.endPt - line.startPt);
    const entry: IndexedLine = { origIdx: i, line, len };
    if (line.orientation === 'h') {
      horiz.push(entry);
    } else {
      vert.push(entry);
    }
  }

  processGroup(horiz);
  processGroup(vert);

  let anyExcluded = false;
  for (let i = 0; i < excluded.length; i++) {
    if (excluded[i]) {
      anyExcluded = true;
      break;
    }
  }
  if (!anyExcluded) return lines;

  const filtered: VectorLineSnapTarget[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!excluded[i]) {
      filtered.push(lines[i]);
    }
  }
  return filtered;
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

    // Mirror buildPageSnapTargetsFromData: absorb single-underscore ("_") prose items adjacent
    // to a line-equivalent span (or touching another single-underscore on the same baseline).
    const debugSingleUnderscoreIndices: number[] = [];
    for (let i = 0; i < textItems.length; i++) {
      const ti = textItems[i];
      if (ti.classification === 'prose' && /^[_＿]$/.test(ti.str.trim())) {
        debugSingleUnderscoreIndices.push(i);
      }
    }
    if (debugSingleUnderscoreIndices.length > 0) {
      const removedDebugIndices = new Set<number>();

      let mergedAny = true;
      while (mergedAny) {
        mergedAny = false;
        for (const idx of debugSingleUnderscoreIndices) {
          if (removedDebugIndices.has(idx)) continue;
          const u = textItems[idx];
          const yTol = Math.max(0.75, u.fontSizePt * 0.12);
          const xTol = Math.max(2.0, u.fontSizePt * 0.45);
          let matchedLe: DebugTextItemInfo | undefined;
          for (let k = 0; k < textItems.length; k++) {
            if (removedDebugIndices.has(k)) continue;
            const le = textItems[k];
            if (le.classification !== 'line-equivalent') continue;
            if (
              Math.abs(u.baselineYPt - le.baselineYPt) <= yTol &&
              u.xMinPt <= le.xMaxPt + xTol &&
              u.xMaxPt >= le.xMinPt - xTol
            ) {
              matchedLe = le;
              break;
            }
          }
          if (matchedLe) {
            const isLeading = u.xMinPt < matchedLe.xMinPt;
            matchedLe.xMinPt = Math.min(matchedLe.xMinPt, u.xMinPt);
            matchedLe.xMaxPt = Math.max(matchedLe.xMaxPt, u.xMaxPt);
            matchedLe.str = isLeading
              ? `${u.str.trim()}${matchedLe.str}`
              : `${matchedLe.str}${u.str.trim()}`;
            removedDebugIndices.add(idx);
            mergedAny = true;
          }
        }
      }

      const remainingDebugIndices = debugSingleUnderscoreIndices
        .filter((idx) => !removedDebugIndices.has(idx))
        .sort(
          (a, b) =>
            textItems[a].baselineYPt - textItems[b].baselineYPt ||
            textItems[a].xMinPt - textItems[b].xMinPt
        );
      const debugClusters: number[][] = [];
      for (const idx of remainingDebugIndices) {
        const u = textItems[idx];
        let joinedCluster: number[] | undefined;
        for (let c = debugClusters.length - 1; c >= 0; c--) {
          const cluster = debugClusters[c];
          const last = textItems[cluster[cluster.length - 1]];
          const maxFont = Math.max(u.fontSizePt, last.fontSizePt);
          const yTol = Math.max(0.75, maxFont * 0.12);
          const xTol = Math.max(2.0, maxFont * 0.45);
          if (Math.abs(u.baselineYPt - last.baselineYPt) > yTol) continue;
          let cMinX = Infinity;
          let cMaxX = -Infinity;
          for (const mIdx of cluster) {
            if (textItems[mIdx].xMinPt < cMinX) cMinX = textItems[mIdx].xMinPt;
            if (textItems[mIdx].xMaxPt > cMaxX) cMaxX = textItems[mIdx].xMaxPt;
          }
          if (u.xMinPt <= cMaxX + xTol && u.xMaxPt >= cMinX - xTol) {
            joinedCluster = cluster;
            break;
          }
        }
        if (joinedCluster) {
          joinedCluster.push(idx);
        } else {
          debugClusters.push([idx]);
        }
      }
      for (const cluster of debugClusters) {
        if (cluster.length < 2) continue;
        cluster.sort((a, b) => textItems[a].xMinPt - textItems[b].xMinPt);
        const primary = textItems[cluster[0]];
        let combinedStr = '';
        let xMinPt = Infinity;
        let xMaxPt = -Infinity;
        let fontSizePt = 0;
        let baselineSum = 0;
        for (let cIdx = 0; cIdx < cluster.length; cIdx++) {
          const ti = textItems[cluster[cIdx]];
          combinedStr += ti.str.trim();
          xMinPt = Math.min(xMinPt, ti.xMinPt);
          xMaxPt = Math.max(xMaxPt, ti.xMaxPt);
          fontSizePt = Math.max(fontSizePt, ti.fontSizePt);
          baselineSum += ti.baselineYPt;
          if (cIdx > 0) {
            removedDebugIndices.add(cluster[cIdx]);
          }
        }
        const avgBaselineY = baselineSum / cluster.length;
        const metrics = measureLineEquivalentMetrics(
          combinedStr,
          avgBaselineY,
          fontSizePt,
          primary.fontName,
          { fontFamily: primary.fontName },
          false
        );
        primary.str = combinedStr;
        primary.xMinPt = xMinPt;
        primary.xMaxPt = xMaxPt;
        primary.yMinPt = metrics.topPt;
        primary.yMaxPt = metrics.topPt + metrics.thicknessPt;
        primary.baselineYPt = avgBaselineY;
        primary.fontSizePt = fontSizePt;
        primary.classification = 'line-equivalent';
      }

      if (removedDebugIndices.size > 0) {
        let writeIdx = 0;
        for (let readIdx = 0; readIdx < textItems.length; readIdx++) {
          if (removedDebugIndices.has(readIdx)) continue;
          const kept = textItems[readIdx];
          kept.index = writeIdx;
          textItems[writeIdx] = kept;
          writeIdx++;
        }
        textItems.length = writeIdx;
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
    thicknessPt: vl.thicknessPt,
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
  printMarginEdge?: PrintMarginEdge;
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
  printMarginInsetPt?: number;
  baselineExtraRatio?: number;
  visibleBoundsPt?: VisibleBoundsPt;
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
    printMarginInsetPt = 0,
    baselineExtraRatio = 0.02,
    visibleBoundsPt,
  } = params;

  let best: AxisSnapCandidate | null = null;
  const maxPerpReachPt = Math.max(lineExtensionReachPt * 4, 144);

  for (const vl of targets.vectorLines) {
    if (vl.orientation !== 'h') continue;
    const isPrintMargin = vl.origin === 'print-margin';
    if (!isPrintMargin) {
      if (!useLineSnap && !useUnderscoreLines) continue;
      if (vl.origin === 'line-equiv-text') {
        if (!useUnderscoreLines) continue;
      } else {
        if (!useLineSnap) continue;
      }
    }
    if (!isTargetWithinVisibleBounds(vl.startPt, vl.posPt, vl.endPt, vl.posPt, visibleBoundsPt)) {
      continue;
    }
    if (refXMaxPt < vl.startPt - maxPerpReachPt || refXMinPt > vl.endPt + maxPerpReachPt) {
      continue;
    }
    // Print margin lines inset inward by halfStroke so outer stroke sits flush; regular lines center on line
    const marginInset = isPrintMargin ? Math.max(0, printMarginInsetPt) : 0;
    const targetPosPt =
      isPrintMargin && vl.printMarginEdge === 'top'
        ? vl.posPt + marginInset
        : isPrintMargin && vl.printMarginEdge === 'bottom'
        ? vl.posPt - marginInset
        : vl.posPt;
    const dist = Math.abs(candidateYPt - targetPosPt);
    if (dist > lineThresholdPt) continue;

    const overlaps =
      refXMaxPt >= vl.startPt - lineExtensionReachPt &&
      refXMinPt <= vl.endPt + lineExtensionReachPt;
    const score = dist + (overlaps ? 0 : 1.5) + (isPrintMargin ? 0.05 : 0);
    if (!best || score < best.priority) {
      best = {
        snappedPt: targetPosPt,
        guidePosPt: vl.posPt,
        distPt: dist,
        priority: score,
        printMarginEdge: vl.printMarginEdge,
      };
    }
  }

  if (useBaseline || useBelowText || useTopOfText) {
    for (const tl of targets.textLines) {
      if (
        !isTargetWithinVisibleBounds(
          tl.xMinPt,
          tl.ascenderYPt,
          tl.xMaxPt,
          tl.descenderYPt,
          visibleBoundsPt
        )
      ) {
        continue;
      }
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
  printMarginInsetPt?: number;
  visibleBoundsPt?: VisibleBoundsPt;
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
    printMarginInsetPt = 0,
    visibleBoundsPt,
  } = params;

  interface VerticalLineCandidate extends AxisSnapCandidate {
    spanPt: number;
    isPrintMargin: boolean;
  }

  let best: AxisSnapCandidate | null = null;
  const verticalCandidates: VerticalLineCandidate[] = [];
  const maxPerpReachPt = Math.max(lineExtensionReachPt * 4, 144);
  for (const vl of targets.vectorLines) {
    const isPrintMargin = vl.origin === 'print-margin';
    if (!isPrintMargin) {
      if (!useLineSnap && !useUnderscoreLines) continue;
      if (vl.origin === 'line-equiv-text') {
        if (!useUnderscoreLines) continue;
      } else {
        if (!useLineSnap) continue;
      }
    }
    if (vl.orientation === 'v') {
      if (!isTargetWithinVisibleBounds(vl.posPt, vl.startPt, vl.posPt, vl.endPt, visibleBoundsPt)) {
        continue;
      }
      if (refYMaxPt < vl.startPt - maxPerpReachPt || refYMinPt > vl.endPt + maxPerpReachPt) {
        continue;
      }
      // Print margin lines inset inward by halfStroke so outer stroke sits flush; regular lines center on line
      const marginInset = isPrintMargin ? Math.max(0, printMarginInsetPt) : 0;
      const targetPosPt =
        isPrintMargin && vl.printMarginEdge === 'left'
          ? vl.posPt + marginInset
          : isPrintMargin && vl.printMarginEdge === 'right'
          ? vl.posPt - marginInset
          : vl.posPt;
      const dist = Math.abs(candidateXPt - targetPosPt);
      if (dist > lineThresholdPt) continue;

      const overlaps =
        refYMaxPt >= vl.startPt - lineExtensionReachPt &&
        refYMinPt <= vl.endPt + lineExtensionReachPt;
      const score = dist + (overlaps ? 0 : 1.5) + (isPrintMargin ? 0.05 : 0);
      verticalCandidates.push({
        snappedPt: targetPosPt,
        guidePosPt: vl.posPt,
        distPt: dist,
        priority: score,
        printMarginEdge: vl.printMarginEdge,
        spanPt: Math.max(0, vl.endPt - vl.startPt),
        isPrintMargin,
      });
    } else if (
      !isPrintMargin &&
      vl.orientation === 'h' &&
      refYMaxPt >= vl.posPt - lineExtensionReachPt &&
      refYMinPt <= vl.posPt + lineExtensionReachPt
    ) {
      if (!isTargetWithinVisibleBounds(vl.startPt, vl.posPt, vl.endPt, vl.posPt, visibleBoundsPt)) {
        continue;
      }
      // Also align X to freestanding endpoints of horizontal lines (e.g. underscore blanks or form rules),
      // skipping endpoints where a vertical vector line intersects/terminates so grid intersections snap
      // cleanly to the vertical centerline.
      for (const endX of [vl.startPt, vl.endPt]) {
        const dist = Math.abs(candidateXPt - endX);
        if (dist > lineThresholdPt) continue;

        let meetsVerticalLine = false;
        for (let vi = 0; vi < targets.vectorLines.length; vi++) {
          const v = targets.vectorLines[vi];
          if (v.orientation !== 'v' || v.origin === 'print-margin') continue;
          if (v.origin === 'line-equiv-text') {
            if (!useUnderscoreLines) continue;
          } else if (!useLineSnap) {
            continue;
          }
          const tol = Math.max(3.5, (v.thicknessPt ?? 0) + 1.5);
          if (
            Math.abs(v.posPt - endX) <= tol &&
            vl.posPt >= v.startPt - 4.0 &&
            vl.posPt <= v.endPt + 4.0
          ) {
            meetsVerticalLine = true;
            break;
          }
        }
        if (meetsVerticalLine) continue;

        const score = dist + 1.0;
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

  // Prefer longer continuous vertical spans (>= 72 pt) over nearby stepped fragments or short tick marks
  // when two nearly-coincident vertical candidates are within <= 2.0 pt of each other.
  for (let i = 0; i < verticalCandidates.length; i++) {
    const vc = verticalCandidates[i];
    let stabilityBonus = 0;
    if (!vc.isPrintMargin && vc.spanPt >= 72) {
      for (let j = 0; j < verticalCandidates.length; j++) {
        if (i === j) continue;
        const other = verticalCandidates[j];
        if (
          !other.isPrintMargin &&
          Math.abs(other.snappedPt - vc.snappedPt) <= 2.0 &&
          (other.spanPt < 72 || vc.spanPt >= other.spanPt * 2)
        ) {
          stabilityBonus = -0.25;
          break;
        }
      }
    }
    const score = vc.priority + stabilityBonus;
    if (!best || score < best.priority) {
      best = {
        snappedPt: vc.snappedPt,
        guidePosPt: vc.guidePosPt,
        distPt: vc.distPt,
        priority: score,
        printMarginEdge: vc.printMarginEdge,
      };
    }
  }

  if (useTextEdges && targets.textChunks && targets.textChunks.length > 0) {
    for (const chunk of targets.textChunks) {
      if (
        !isTargetWithinVisibleBounds(
          chunk.xMinPt,
          chunk.topYPt,
          chunk.xMaxPt,
          chunk.bottomYPt,
          visibleBoundsPt
        )
      ) {
        continue;
      }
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
  printMarginInsetPt?: number;
  proximity?: SnapProximitySettings;
  snapX?: boolean;
  snapY?: boolean;
  emitPointGuide?: boolean;
  visibleBoundsPt?: VisibleBoundsPt;
}): {
  xPt: number;
  yPt: number;
  guides: SnapGuideLine[];
  snapped: boolean;
  snappedX: boolean;
  snappedY: boolean;
} {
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
    printMarginInsetPt = 0,
    proximity = DEFAULT_SNAP_PROXIMITY,
    snapX = true,
    snapY = true,
    emitPointGuide = false,
    visibleBoundsPt,
  } = params;

  const textThresholdPt = resolveEffectiveSnapThresholdPt(
    proximity.textLineRadiusPx,
    scale,
    MAX_TEXT_LINE_SNAP_PAPER_PT
  );
  const lineThresholdPt = resolveEffectiveSnapThresholdPt(
    proximity.lineSnapRadiusPx,
    scale,
    MAX_LINE_SNAP_PAPER_PT
  );
  const textEdgeThresholdPt = resolveEffectiveSnapThresholdPt(
    proximity.textEdgeRadiusPx,
    scale,
    MAX_TEXT_EDGE_SNAP_PAPER_PT
  );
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
        printMarginInsetPt,
        visibleBoundsPt,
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
        printMarginInsetPt,
        visibleBoundsPt,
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
      ...(vMatch.printMarginEdge
        ? { isPrintMargin: true, printMarginEdge: vMatch.printMarginEdge }
        : {}),
    });
  }
  if (hMatch) {
    guides.push({
      kind: 'h',
      x1Pt: 0,
      y1Pt: hMatch.guidePosPt,
      x2Pt: pageWidthPt,
      y2Pt: hMatch.guidePosPt,
      ...(hMatch.printMarginEdge
        ? { isPrintMargin: true, printMarginEdge: hMatch.printMarginEdge }
        : {}),
    });
  }

  const snappedX = Boolean(vMatch);
  const snappedY = Boolean(hMatch);
  const snapped = snappedX || snappedY;
  if (emitPointGuide && snapped) {
    guides.push({
      kind: 'point',
      x1Pt: xPt,
      y1Pt: yPt,
      x2Pt: xPt,
      y2Pt: yPt,
    });
  }

  return { xPt, yPt, guides, snapped, snappedX, snappedY };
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
  printMarginInsetPt?: number;
  proximity?: SnapProximitySettings;
  visibleBoundsPt?: VisibleBoundsPt;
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
    printMarginInsetPt = 0,
    proximity = DEFAULT_SNAP_PROXIMITY,
    visibleBoundsPt,
  } = params;

  const textThresholdPt = resolveEffectiveSnapThresholdPt(
    proximity.textLineRadiusPx,
    scale,
    MAX_TEXT_LINE_SNAP_PAPER_PT
  );
  const lineThresholdPt = resolveEffectiveSnapThresholdPt(
    proximity.lineSnapRadiusPx,
    scale,
    MAX_LINE_SNAP_PAPER_PT
  );
  const textEdgeThresholdPt = resolveEffectiveSnapThresholdPt(
    proximity.textEdgeRadiusPx,
    scale,
    MAX_TEXT_EDGE_SNAP_PAPER_PT
  );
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
      printMarginInsetPt,
      proximity,
      visibleBoundsPt,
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
      printMarginInsetPt,
      visibleBoundsPt,
    });
    if (vMatch) {
      x2 = vMatch.snappedPt;
      guides.push({
        kind: 'v',
        x1Pt: vMatch.guidePosPt,
        y1Pt: 0,
        x2Pt: vMatch.guidePosPt,
        y2Pt: pageHeightPt,
        ...(vMatch.printMarginEdge
          ? { isPrintMargin: true, printMarginEdge: vMatch.printMarginEdge }
          : {}),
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
      printMarginInsetPt,
      visibleBoundsPt,
    });
    if (hMatch) {
      y2 = hMatch.snappedPt;
      guides.push({
        kind: 'h',
        x1Pt: 0,
        y1Pt: hMatch.guidePosPt,
        x2Pt: pageWidthPt,
        y2Pt: hMatch.guidePosPt,
        ...(hMatch.printMarginEdge
          ? { isPrintMargin: true, printMarginEdge: hMatch.printMarginEdge }
          : {}),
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
      printMarginInsetPt,
      visibleBoundsPt,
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
      printMarginInsetPt,
      visibleBoundsPt,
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
          ...(vMatch.printMarginEdge
            ? { isPrintMargin: true, printMarginEdge: vMatch.printMarginEdge }
            : {}),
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
          ...(hMatch.printMarginEdge
            ? { isPrintMargin: true, printMarginEdge: hMatch.printMarginEdge }
            : {}),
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
  printMarginInsetPt?: number;
  proximity?: SnapProximitySettings;
  visibleBoundsPt?: VisibleBoundsPt;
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
    printMarginInsetPt = 0,
    proximity = DEFAULT_SNAP_PROXIMITY,
    visibleBoundsPt,
  } = params;

  const textThresholdPt = resolveEffectiveSnapThresholdPt(
    proximity.textLineRadiusPx,
    scale,
    MAX_TEXT_LINE_SNAP_PAPER_PT
  );
  const lineThresholdPt = resolveEffectiveSnapThresholdPt(
    proximity.lineSnapRadiusPx,
    scale,
    MAX_LINE_SNAP_PAPER_PT
  );
  const textEdgeThresholdPt = resolveEffectiveSnapThresholdPt(
    proximity.textEdgeRadiusPx,
    scale,
    MAX_TEXT_EDGE_SNAP_PAPER_PT
  );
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
    printMarginInsetPt,
    visibleBoundsPt,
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
    printMarginInsetPt,
    visibleBoundsPt,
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
      ...(leftV.printMarginEdge
        ? { isPrintMargin: true, printMarginEdge: leftV.printMarginEdge }
        : {}),
    });
  } else if (rightV) {
    nextX = rightV.snappedPt - wPt + safeInsetX;
    guides.push({
      kind: 'v',
      x1Pt: rightV.guidePosPt,
      y1Pt: 0,
      x2Pt: rightV.guidePosPt,
      y2Pt: pageHeightPt,
      ...(rightV.printMarginEdge
        ? { isPrintMargin: true, printMarginEdge: rightV.printMarginEdge }
        : {}),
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
    printMarginInsetPt,
    visibleBoundsPt,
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
    printMarginInsetPt,
    visibleBoundsPt,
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
      ...(topH.printMarginEdge
        ? { isPrintMargin: true, printMarginEdge: topH.printMarginEdge }
        : {}),
    });
  } else if (bottomH) {
    nextY = bottomH.snappedPt - hPt + safeInsetY;
    guides.push({
      kind: 'h',
      x1Pt: 0,
      y1Pt: bottomH.guidePosPt,
      x2Pt: pageWidthPt,
      y2Pt: bottomH.guidePosPt,
      ...(bottomH.printMarginEdge
        ? { isPrintMargin: true, printMarginEdge: bottomH.printMarginEdge }
        : {}),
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
 * Resolves the printed baseline Y of an immediately adjacent same-row label for a native horizontal
 * vector writing line so text placed on that line aligns flush with its printed label.
 * Returns null if no adjacent label sits within the tight vertical guardrail.
 */
export function resolveAdjacentLabelBaselineForVectorLine(
  vl: VectorLineSnapTarget,
  textLines: PageSnapTargets['textLines']
): number | null {
  if (vl.orientation !== 'h' || vl.origin === 'line-equiv-text' || vl.origin === 'print-margin') {
    return null;
  }
  if (!textLines || textLines.length === 0) return null;

  const thickness = vl.thicknessPt || 1;
  const topEdgeY = vl.posPt - thickness / 2;

  let bestLeft: { baselineYPt: number; gap: number } | null = null;
  let bestRight: { baselineYPt: number; gap: number } | null = null;

  for (const tl of textLines) {
    if (tl.fontSizePt < 5 || tl.fontSizePt > 24) continue;
    const delta = topEdgeY - tl.baselineYPt;
    const maxDelta = Math.min(4.5, Math.max(2.5, tl.fontSizePt * 0.42));
    if (delta < -0.5 || delta > maxDelta) continue;

    if (tl.xMaxPt <= vl.startPt + 2 && vl.startPt - tl.xMaxPt <= 20) {
      const gap = Math.max(0, vl.startPt - tl.xMaxPt);
      if (!bestLeft || gap < bestLeft.gap) {
        bestLeft = { baselineYPt: tl.baselineYPt, gap };
      }
    }
    if (tl.xMinPt >= vl.endPt - 2 && tl.xMinPt - vl.endPt <= 18) {
      const gap = Math.max(0, tl.xMinPt - vl.endPt);
      if (!bestRight || gap < bestRight.gap) {
        bestRight = { baselineYPt: tl.baselineYPt, gap };
      }
    }
  }

  let matchedBaselineY: number | null = null;
  if (bestLeft && bestRight && Math.abs(bestLeft.baselineYPt - bestRight.baselineYPt) <= 1.5) {
    matchedBaselineY = (bestLeft.baselineYPt + bestRight.baselineYPt) / 2;
  } else if (bestLeft) {
    matchedBaselineY = bestLeft.baselineYPt;
  } else if (bestRight) {
    matchedBaselineY = bestRight.baselineYPt;
  } else {
    return null;
  }

  return Math.min(matchedBaselineY, topEdgeY - 0.5);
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
  baselineOffsetPtOverride?: number;
  textAlign?: 'left' | 'center' | 'right' | 'justify';
  borderPt?: number;
  padPt?: number;
  pageWidthPt: number;
  pageHeightPt: number;
  scale: number;
  targets: PageSnapTargets;
  useBaseline: boolean;
  useBelowText: boolean;
  useTopOfText: boolean;
  useLineSnap: boolean;
  useHorizontalLines?: boolean;
  useCellCenter?: boolean;
  smartAlign?: boolean;
  thicknessOffsetPt: number;
  proximity?: SnapProximitySettings;
  snapOffsetSettings?: SnapOffsetSettings;
  visibleBoundsPt?: VisibleBoundsPt;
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
    baselineOffsetPtOverride,
    textAlign = 'left',
    borderPt = 0,
    padPt = 0,
    pageWidthPt,
    pageHeightPt,
    scale,
    targets,
    useBaseline,
    useBelowText,
    useTopOfText,
    useLineSnap,
    useHorizontalLines = false,
    smartAlign = true,
    thicknessOffsetPt,
    proximity = DEFAULT_SNAP_PROXIMITY,
    snapOffsetSettings = DEFAULT_SNAP_OFFSET_SETTINGS,
    visibleBoundsPt,
  } = params;

  const textThresholdPt = resolveEffectiveSnapThresholdPt(
    proximity.textLineRadiusPx,
    scale,
    MAX_TEXT_LINE_SNAP_PAPER_PT
  );
  const lineThresholdPt = resolveEffectiveSnapThresholdPt(
    proximity.lineSnapRadiusPx,
    scale,
    MAX_LINE_SNAP_PAPER_PT
  );
  const textEdgeThresholdPt = resolveEffectiveSnapThresholdPt(
    proximity.textEdgeRadiusPx,
    scale,
    MAX_TEXT_EDGE_SNAP_PAPER_PT
  );
  const lineExtensionReachPt = proximity.lineExtensionReachPt;
  const useTextEdges = useBaseline || useBelowText || useTopOfText;
  const safeBorderPt = Math.max(0, borderPt);
  const safePadPt = Number.isFinite(padPt) ? padPt : 0;
  const baselineOffsetPt =
    baselineOffsetPtOverride !== undefined
      ? baselineOffsetPtOverride
      : safeBorderPt +
        safePadPt +
        getTypewriterBaselineOffsetPt(
          fontSizePt,
          lineHeight,
          fontFamily,
          fontWeight === 'bold' ? 'bold' : 'normal',
          fontStyle === 'italic' ? 'italic' : 'normal'
        ) -
        getTypewriterTopTrimPt(
          fontSizePt,
          lineHeight,
          fontFamily,
          fontWeight === 'bold' ? 'bold' : 'normal',
          fontStyle === 'italic' ? 'italic' : 'normal'
        ) +
        spaceBefore;
  const singleLineHeightPt = Math.max(4, fontSizePt) * Math.max(0.8, lineHeight || 1);
  const twOffsets = snapOffsetSettings.typewriter || DEFAULT_SNAP_OFFSET_SETTINGS.typewriter;
  const autoVectorOffsetPt = getFontDescentPt(fontSizePt, fontFamily, fontWeight, fontStyle) / 3;
  const guides: SnapGuideLine[] = [];

  const resolveLineTargets = (vl: VectorLineSnapTarget) => {
    const thickness = vl.thicknessPt || (vl.origin === 'line-equiv-text' ? 1.5 : 1);
    const topEdgeY = vl.posPt - thickness / 2;
    const isUnderscoreLine = vl.origin === 'line-equiv-text' && vl.baselineYPt !== undefined;
    if (isUnderscoreLine) {
      const expectedBaselineY =
        vl.baselineYPt! - (singleLineHeightPt * twOffsets.underscoreOffsetPct) / 100;
      return {
        expectedBaselineY,
        visualGuideY: vl.baselineYPt!,
        topEdgeY,
      };
    }
    const adjBaselineY = resolveAdjacentLabelBaselineForVectorLine(vl, targets.textLines);
    const expectedBaselineY =
      adjBaselineY !== null
        ? adjBaselineY - (singleLineHeightPt * twOffsets.vectorOffsetPct) / 100
        : topEdgeY - autoVectorOffsetPt - (singleLineHeightPt * twOffsets.vectorOffsetPct) / 100;
    return {
      expectedBaselineY,
      visualGuideY: topEdgeY,
      topEdgeY,
    };
  };

  const candidateBaselineYPt = yPt + baselineOffsetPt;

  // 1. Check horizontal target lines first (strictly separated into Writing Line vs visible Horizontal Line)
  let targetMatch: {
    vl: VectorLineSnapTarget;
    mode: 'writing-line' | 'horizontal-line';
    targetY: number;
    visualGuideY: number;
  } | null = null;
  if (useBaseline || useHorizontalLines) {
    let bestScore = Infinity;
    for (const vl of targets.vectorLines) {
      if (vl.orientation !== 'h' || vl.origin === 'print-margin') continue;
      if (!isTargetWithinVisibleBounds(vl.startPt, vl.posPt, vl.endPt, vl.posPt, visibleBoundsPt)) {
        continue;
      }
      if (
        xPt + wPt < vl.startPt - lineExtensionReachPt ||
        xPt > vl.endPt + lineExtensionReachPt
      ) {
        continue;
      }
      const inside = xPt + wPt >= vl.startPt - 2 && xPt <= vl.endPt + 2;
      const distOut = Math.max(0, vl.startPt - (xPt + wPt), xPt - vl.endPt);
      const rangePenalty = inside ? 0 : 2 + distOut * 0.25;
      const { expectedBaselineY, visualGuideY, topEdgeY } = resolveLineTargets(vl);

      if (useBaseline) {
        const dy = Math.abs(candidateBaselineYPt - expectedBaselineY);
        if (dy <= lineThresholdPt) {
          const score = dy + rangePenalty;
          if (score < bestScore) {
            bestScore = score;
            targetMatch = {
              vl,
              mode: 'writing-line',
              targetY: expectedBaselineY,
              visualGuideY,
            };
          }
        }
      }
      if (useHorizontalLines) {
        const dy = Math.abs(candidateBaselineYPt - topEdgeY);
        if (dy <= lineThresholdPt) {
          const score = dy + rangePenalty;
          // Prefer 'writing-line' on exact ties
          if (score < bestScore - 1e-4) {
            bestScore = score;
            targetMatch = {
              vl,
              mode: 'horizontal-line',
              targetY: topEdgeY,
              visualGuideY: topEdgeY,
            };
          }
        }
      }
    }
  }

  let nextX = xPt;
  let nextY = yPt;
  let smartSnappedX = false;

  if (targetMatch) {
    const targetLine = targetMatch.vl;
    const { targetY, visualGuideY } = targetMatch;
    nextY = targetY - baselineOffsetPt;
    guides.push({
      kind: 'target-line',
      x1Pt: targetLine.startPt,
      y1Pt: visualGuideY,
      x2Pt: targetLine.endPt,
      y2Pt: visualGuideY,
    });

    if (targetMatch.mode === 'writing-line' && smartAlign && useBaseline) {
      const lineStartPt = targetLine.startPt;
      const lineEndPt = targetLine.endPt;
      const lineMidPt = (lineStartPt + lineEndPt) / 2;
      const tabOffsetPt = resolveTypewriterTabIndentPt(snapOffsetSettings);
      const tabXPt = lineStartPt + tabOffsetPt;
      const minCenterClearancePt = Math.max(6, fontSizePt * 0.5);
      const tabValid = tabOffsetPt > 0 && tabXPt <= lineMidPt - minCenterClearancePt;
      const textEdgeInsetPt = safePadPt + safeBorderPt;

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
        considerStop(
          xPt + wPt - textEdgeInsetPt,
          lineEndPt,
          lineEndPt + textEdgeInsetPt - wPt,
          'Right'
        );
      } else {
        considerStop(
          xPt + textEdgeInsetPt,
          lineStartPt,
          lineStartPt - textEdgeInsetPt,
          'Left'
        );
        if (tabValid) {
          considerStop(
            xPt + textEdgeInsetPt,
            tabXPt,
            tabXPt - textEdgeInsetPt,
            'Tab'
          );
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
  const twMarginInsetPt = Math.max(0, borderPt) / 2;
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
      printMarginInsetPt: twMarginInsetPt,
      visibleBoundsPt,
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
            printMarginInsetPt: twMarginInsetPt,
            visibleBoundsPt,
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
      printMarginInsetPt: twMarginInsetPt,
      visibleBoundsPt,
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
        ...(best.match.printMarginEdge
          ? { isPrintMargin: true, printMarginEdge: best.match.printMarginEdge }
          : {}),
      });
    }
  }

  // 3. Fallback to prose text baseline / below / top when no horizontal vector rule line matched
  if (!targetMatch) {
    const rawHMatch = findBestHorizontalTarget({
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
      printMarginInsetPt: twMarginInsetPt,
      baselineExtraRatio: 0,
      visibleBoundsPt,
    });

    // Strictly isolated top print-margin bump: align the typewriter's top edge flush with topMarginPt
    const topMarginVl = targets.vectorLines.find(
      (vl) =>
        vl.orientation === 'h' &&
        vl.origin === 'print-margin' &&
        vl.printMarginEdge === 'top' &&
        isTargetWithinVisibleBounds(vl.startPt, vl.posPt, vl.endPt, vl.posPt, visibleBoundsPt)
    );
    const topMarginTargetTopPt = topMarginVl ? topMarginVl.posPt + twMarginInsetPt : 0;
    const topMarginDistPt = topMarginVl ? Math.abs(yPt - topMarginTargetTopPt) : Infinity;
    const topMarginCandidate: AxisSnapCandidate | null =
      topMarginVl && topMarginDistPt <= lineThresholdPt
        ? {
            snappedPt: topMarginTargetTopPt + baselineOffsetPt,
            guidePosPt: topMarginVl.posPt,
            distPt: topMarginDistPt,
            priority: topMarginDistPt + 0.05,
            printMarginEdge: 'top',
          }
        : null;

    const effectiveRawHMatch =
      rawHMatch && rawHMatch.printMarginEdge === 'top' ? null : rawHMatch;
    const hMatch =
      topMarginCandidate &&
      (!effectiveRawHMatch || topMarginCandidate.priority < effectiveRawHMatch.priority)
        ? topMarginCandidate
        : effectiveRawHMatch;

    if (hMatch) {
      nextY = hMatch.snappedPt - baselineOffsetPt;
      guides.push({
        kind: 'h',
        x1Pt: 0,
        y1Pt: hMatch.guidePosPt,
        x2Pt: pageWidthPt,
        y2Pt: hMatch.guidePosPt,
        ...(hMatch.printMarginEdge
          ? { isPrintMargin: true, printMarginEdge: hMatch.printMarginEdge }
          : {}),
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
  const fStyle = options?.fontStyle === 'italic' ? 'italic ' : '';
  const fWeight = options?.fontWeight === 'bold' ? 'bold ' : '';
  const resolvedFamily = normalizeToStandardPdfFontFamily(fontFamily);
  ctx.font = `${fStyle}${fWeight}${fontSizePt}px ${resolvedFamily}`;
  const tabStopWidth = Math.max(
    8,
    Math.max(2, ctx.measureText(' ').width) * 4 * charScale + extraWord * 4 + extraChar * 4
  );
  let maxW = 0;
  for (const line of rawLines) {
    const w = measureSingleLineWithTabs(line, tabStopWidth, (chunk) => {
      const baseW = ctx.measureText(chunk).width;
      const spaceCount = (chunk.match(/ /g) || []).length;
      return baseW * charScale + Math.max(0, chunk.length - 1) * extraChar + spaceCount * extraWord;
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
  targetLineStartPt?: number;
  targetLineEndPt?: number;
  gridCellRect?: { leftX: number; rightX: number; topY: number; bottomY: number };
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
  defaultTextAlign?: 'left' | 'center' | 'right';
  strokeWidth?: number;
  borderPt?: number;
  padSidePt?: number;
  targets: PageSnapTargets;
  useBaseline: boolean;
  useBelowText: boolean;
  useTopOfText: boolean;
  useLineSnap: boolean;
  useHorizontalLines?: boolean;
  useCellCenter?: boolean;
  smartAlign: boolean;
  proximity?: SnapProximitySettings;
  snapOffsetSettings?: SnapOffsetSettings;
  visibleBoundsPt?: VisibleBoundsPt;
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
    defaultTextAlign = 'left',
    strokeWidth = 1,
    borderPt = 0,
    padSidePt: padSidePtParam,
    targets,
    useBaseline,
    useBelowText,
    useTopOfText,
    useLineSnap,
    useHorizontalLines = false,
    useCellCenter = false,
    smartAlign,
    proximity = DEFAULT_SNAP_PROXIMITY,
    snapOffsetSettings = DEFAULT_SNAP_OFFSET_SETTINGS,
    visibleBoundsPt,
  } = params;

  const boxBorderPt = Math.max(0, borderPt);
  const padSidePt =
    padSidePtParam !== undefined && Number.isFinite(padSidePtParam)
      ? padSidePtParam
      : boxBorderPt > 0
      ? 2
      : 0;
  const padXPt = padSidePt * 2;

  const lineThresholdPt = resolveEffectiveSnapThresholdPt(
    proximity.lineSnapRadiusPx,
    scale,
    MAX_LINE_SNAP_PAPER_PT
  );
  const lineExtensionReachPt = proximity.lineExtensionReachPt;
  const baselineOffsetPt =
    boxBorderPt +
    padSidePt +
    getTypewriterBaselineOffsetPt(
      fontSizePt,
      lineHeight,
      fontFamily,
      fontWeight === 'bold' ? 'bold' : 'normal',
      fontStyle === 'italic' ? 'italic' : 'normal'
    ) -
    getTypewriterTopTrimPt(
      fontSizePt,
      lineHeight,
      fontFamily,
      fontWeight === 'bold' ? 'bold' : 'normal',
      fontStyle === 'italic' ? 'italic' : 'normal'
    ) +
    spaceBefore;
  const singleLineHeightPt = Math.max(4, fontSizePt) * Math.max(0.8, lineHeight || 1);
  const twOffsets = snapOffsetSettings.typewriter || DEFAULT_SNAP_OFFSET_SETTINGS.typewriter;
  const autoVectorOffsetPt = getFontDescentPt(fontSizePt, fontFamily, fontWeight, fontStyle) / 3;
  const thicknessOffsetPt = getToolBorderOffsetPt('typewriter', strokeWidth, scale);
  const hasCustomText = Boolean(customPlaceholderText && customPlaceholderText.length > 0);
  const baseTextAlign: 'left' | 'center' | 'right' =
    defaultTextAlign === 'center' || defaultTextAlign === 'right' ? defaultTextAlign : 'left';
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

  // 0. Grid-Cell / Box-Center Detection (4-way ray-cast + 3-wall fallback for spreadsheet tables)
  if (useCellCenter) {
    const gridCell = detectGridCellCenter(rawXPt, rawYPt, targets.vectorLines);
    if (gridCell) {
      const anchorXPt = gridCell.centerX;
      const placeholderText = resolvedPlaceholder(Math.max(8, gridCell.width - 2));
      const lineCount = Math.max(1, (placeholderText || '').split('\n').length);
      const lineStepPt = singleLineHeightPt + spaceBefore + spaceAfter;
      const baselineYPt =
        lineCount === 1
          ? gridCell.centerY + fontSizePt * 0.36
          : gridCell.centerY - ((lineCount - 1) * lineStepPt) / 2 + fontSizePt * 0.36;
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
      const minFloorW = hasCustomText ? 4 : 24;
      const sampleW = Math.max(
        minFloorW,
        measuredPreviewW + padXPt + boxBorderPt * 2
      );
      const maxSymW = Math.max(8, Math.min(anchorXPt, pageWidthPt - anchorXPt) * 2);
      const boxWidthPt = Math.min(maxSymW, sampleW);
      const boxLeftPt = Math.max(0, anchorXPt - boxWidthPt / 2);

      const cellGuides: SnapGuideLine[] = [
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
        anchorXPt,
        baselineYPt,
        boxLeftPt,
        boxTopPt,
        boxWidthPt,
        textAlign: 'center',
        placeholderText,
        zone: 'center',
        snapped: true,
        guides: cellGuides,
        gridCellRect: {
          leftX: gridCell.leftX,
          rightX: gridCell.rightX,
          topY: gridCell.topY,
          bottomY: gridCell.bottomY,
        },
      };
    }
  }

  const resolveLineTargets = (vl: VectorLineSnapTarget) => {
    const thickness = vl.thicknessPt || (vl.origin === 'line-equiv-text' ? 1.5 : 1);
    const topEdgeY = vl.posPt - thickness / 2;
    const isUnderscoreLine = vl.origin === 'line-equiv-text' && vl.baselineYPt !== undefined;
    if (isUnderscoreLine) {
      const expectedBaselineY =
        vl.baselineYPt! - (singleLineHeightPt * twOffsets.underscoreOffsetPct) / 100;
      return {
        expectedBaselineY,
        visualGuideY: vl.baselineYPt!,
        topEdgeY,
      };
    }
    const adjBaselineY = resolveAdjacentLabelBaselineForVectorLine(vl, targets.textLines);
    const expectedBaselineY =
      adjBaselineY !== null
        ? adjBaselineY - (singleLineHeightPt * twOffsets.vectorOffsetPct) / 100
        : topEdgeY - autoVectorOffsetPt - (singleLineHeightPt * twOffsets.vectorOffsetPct) / 100;
    return {
      expectedBaselineY,
      visualGuideY: topEdgeY,
      topEdgeY,
    };
  };

  // 1. Check if a horizontal target line is captured (Writing Line vs visible Horizontal Line)
  let targetMatch: {
    vl: VectorLineSnapTarget;
    mode: 'writing-line' | 'horizontal-line';
    targetY: number;
    visualGuideY: number;
  } | null = null;
  if (useBaseline || useHorizontalLines) {
    let bestScore = Infinity;
    for (const vl of targets.vectorLines) {
      if (vl.orientation !== 'h' || vl.origin === 'print-margin') continue;
      if (!isTargetWithinVisibleBounds(vl.startPt, vl.posPt, vl.endPt, vl.posPt, visibleBoundsPt)) {
        continue;
      }
      if (
        rawXPt < vl.startPt - lineExtensionReachPt ||
        rawXPt > vl.endPt + lineExtensionReachPt
      ) {
        continue;
      }
      const inside = rawXPt >= vl.startPt - 2 && rawXPt <= vl.endPt + 2;
      const distOut = Math.max(0, vl.startPt - rawXPt, rawXPt - vl.endPt);
      const rangePenalty = inside ? 0 : 2 + distOut * 0.25;
      const { expectedBaselineY, visualGuideY, topEdgeY } = resolveLineTargets(vl);

      if (useBaseline) {
        const dy = useHorizontalLines
          ? Math.abs(rawYPt - expectedBaselineY)
          : Math.min(Math.abs(rawYPt - visualGuideY), Math.abs(rawYPt - expectedBaselineY));
        if (dy <= lineThresholdPt) {
          const score = dy + rangePenalty;
          if (score < bestScore) {
            bestScore = score;
            targetMatch = {
              vl,
              mode: 'writing-line',
              targetY: expectedBaselineY,
              visualGuideY,
            };
          }
        }
      }
      if (useHorizontalLines) {
        const dy = Math.abs(rawYPt - topEdgeY);
        if (dy <= lineThresholdPt) {
          const score = dy + rangePenalty;
          // Prefer 'writing-line' on exact ties
          if (score < bestScore - 1e-4) {
            bestScore = score;
            targetMatch = {
              vl,
              mode: 'horizontal-line',
              targetY: topEdgeY,
              visualGuideY: topEdgeY,
            };
          }
        }
      }
    }
  }

  let anchorXPt = rawXPt;
  let baselineYPt = rawYPt;
  let textAlign: 'left' | 'center' | 'right' = baseTextAlign;
  let zone: SmartTypewriterSnapResult['zone'] = 'default';
  let placeholderText = hasCustomText ? customPlaceholderText! : 'Sample';
  let snapped = false;
  const guides: SnapGuideLine[] = [];

  const textEdgeInsetPt = padSidePt + boxBorderPt;
  const initialMeasuredW = measureTypewriterTextWidthPt(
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
  const minFloorW = hasCustomText ? 4 : 24;
  const initialSampleW = Math.max(
    minFloorW,
    initialMeasuredW + padXPt + boxBorderPt * 2
  );
  const unsnappedLeftBoxPt =
    baseTextAlign === 'center'
      ? rawXPt - initialSampleW / 2
      : baseTextAlign === 'right'
      ? rawXPt + textEdgeInsetPt - initialSampleW
      : rawXPt - textEdgeInsetPt;
  const unsnappedRightBoxPt = unsnappedLeftBoxPt + initialSampleW;
  const unsnappedRightTextPt =
    baseTextAlign === 'center'
      ? rawXPt + Math.ceil(initialMeasuredW) / 2
      : baseTextAlign === 'right'
      ? rawXPt
      : rawXPt + Math.ceil(initialMeasuredW);

  const rightMarginVl = targets.vectorLines.find(
    (vl) =>
      vl.orientation === 'v' &&
      vl.origin === 'print-margin' &&
      vl.printMarginEdge === 'right' &&
      isTargetWithinVisibleBounds(vl.posPt, vl.startPt, vl.posPt, vl.endPt, visibleBoundsPt)
  );
  const rightMarginDistPt = rightMarginVl
    ? Math.min(
        Math.abs(rawXPt - rightMarginVl.posPt),
        Math.abs(unsnappedRightTextPt - rightMarginVl.posPt),
        Math.abs(unsnappedRightBoxPt - rightMarginVl.posPt)
      )
    : Infinity;
  const rightMarginCandidate: AxisSnapCandidate | null =
    rightMarginVl && rightMarginDistPt <= lineThresholdPt
      ? {
          snappedPt: rightMarginVl.posPt,
          guidePosPt: rightMarginVl.posPt,
          distPt: rightMarginDistPt,
          priority: rightMarginDistPt + 0.05,
          printMarginEdge: 'right',
        }
      : null;

  if (targetMatch) {
    snapped = true;
    const targetLine = targetMatch.vl;
    const { targetY, visualGuideY } = targetMatch;
    baselineYPt = targetY;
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

    if (targetMatch.mode === 'writing-line' && smartAlign && useBaseline) {
      const lineMidPt = (lineStartPt + lineEndPt) / 2;
      const tabOffsetPt = resolveTypewriterTabIndentPt(snapOffsetSettings);
      const tabXPt = lineStartPt + tabOffsetPt;
      const minCenterClearancePt = Math.max(6, fontSizePt * 0.5);
      const tabValid = tabOffsetPt > 0 && tabXPt < lineMidPt - minCenterClearancePt;
      const leftZoneEndPt = tabValid
        ? Math.max(
            lineStartPt + lineLenPt * 0.25,
            Math.min(lineMidPt - minCenterClearancePt, tabXPt + 12)
          )
        : lineStartPt + lineLenPt * 0.25;
      const rightZoneStartPt = lineStartPt + lineLenPt * 0.75;

      if (rightMarginCandidate) {
        textAlign = 'right';
        zone = 'right';
        anchorXPt = rightMarginCandidate.snappedPt;
        placeholderText = resolvedPlaceholder(Math.max(4, anchorXPt - lineStartPt));

        guides.push({
          kind: 'v',
          x1Pt: rightMarginCandidate.guidePosPt,
          y1Pt: 0,
          x2Pt: rightMarginCandidate.guidePosPt,
          y2Pt: pageHeightPt,
          isPrintMargin: true,
          printMarginEdge: 'right',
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
      } else if (rawXPt <= leftZoneEndPt) {
        // Left zone -> Left-Justified (with persisted inch Tab stop)
        textAlign = 'left';
        const tabAllowed = tabValid && rawXPt >= tabXPt;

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
      } else if (rawXPt < rightZoneStartPt) {
        // Middle zone -> Center-Justified at target line midpoint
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
      // Horizontal line top-edge snap OR Smart Alignment disabled: normal snap
      textAlign = baseTextAlign;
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
        visibleBoundsPt,
      });
      const snappedRightMarginInVRes = vRes.guides.some(
        (g) => g.isPrintMargin && g.printMarginEdge === 'right'
      );
      if (
        snappedRightMarginInVRes ||
        (rightMarginCandidate &&
          (!vRes.snappedX || rightMarginCandidate.distPt <= Math.abs(rawXPt - vRes.xPt)))
      ) {
        anchorXPt = rightMarginCandidate ? rightMarginCandidate.snappedPt : vRes.xPt;
        textAlign = 'right';
        zone = 'right';
        placeholderText = resolvedPlaceholder(Math.max(4, anchorXPt - lineStartPt));
        if (snappedRightMarginInVRes) {
          guides.push(...vRes.guides);
        } else if (rightMarginCandidate) {
          guides.push({
            kind: 'v',
            x1Pt: rightMarginCandidate.guidePosPt,
            y1Pt: 0,
            x2Pt: rightMarginCandidate.guidePosPt,
            y2Pt: pageHeightPt,
            isPrintMargin: true,
            printMarginEdge: 'right',
          });
        }
      } else {
        anchorXPt = vRes.xPt;
        placeholderText = resolvedPlaceholder(
          textAlign === 'right'
            ? Math.max(4, anchorXPt - lineStartPt)
            : textAlign === 'center'
            ? lineLenPt
            : Math.max(4, lineEndPt - anchorXPt)
        );
        guides.push(...vRes.guides);
      }
      guides.push({
        kind: 'point',
        x1Pt: anchorXPt,
        y1Pt: visualGuideY,
        x2Pt: anchorXPt,
        y2Pt: visualGuideY,
        ...(textAlign === 'right' && zone === 'right'
          ? { label: 'Right', labelPlacement: 'below' as const, labelAlign: 'end' as const }
          : {}),
      });
    }
  } else {
    // 2. Default normal snapping: Prose text (Writing Line / Below / Top) & Vertical Lines
    const textEdgeThresholdPt = resolveEffectiveSnapThresholdPt(
      proximity.textEdgeRadiusPx,
      scale,
      MAX_TEXT_EDGE_SNAP_PAPER_PT
    );
    const textThresholdPt = resolveEffectiveSnapThresholdPt(
      proximity.textLineRadiusPx,
      scale,
      MAX_TEXT_LINE_SNAP_PAPER_PT
    );
    const useTextEdges = useBaseline || useBelowText || useTopOfText;

    const rawVMatch = findBestVerticalTarget({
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
      visibleBoundsPt,
    });

    const vMatch =
      rightMarginCandidate &&
      (!rawVMatch ||
        rawVMatch.printMarginEdge === 'right' ||
        rightMarginCandidate.priority <= rawVMatch.priority)
        ? rightMarginCandidate
        : rawVMatch;

    const rawHMatch = findBestHorizontalTarget({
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
      useLineSnap: false,
      useUnderscoreLines: false,
      thicknessOffsetPt,
      printMarginInsetPt: boxBorderPt / 2,
      baselineExtraRatio: 0,
      visibleBoundsPt,
    });

    // Strictly isolated top print-margin bump: allow the typewriter's visual top edge to bump flush with topMarginPt
    const topMarginVl = targets.vectorLines.find(
      (vl) =>
        vl.orientation === 'h' &&
        vl.origin === 'print-margin' &&
        vl.printMarginEdge === 'top' &&
        isTargetWithinVisibleBounds(vl.startPt, vl.posPt, vl.endPt, vl.posPt, visibleBoundsPt)
    );
    const rawBoxTopPt = rawYPt - baselineOffsetPt;
    const topMarginTargetTopPt = topMarginVl ? topMarginVl.posPt + boxBorderPt / 2 : 0;
    const topMarginDistPt = topMarginVl ? Math.abs(rawBoxTopPt - topMarginTargetTopPt) : Infinity;
    const topMarginCandidate: AxisSnapCandidate | null =
      topMarginVl && topMarginDistPt <= lineThresholdPt
        ? {
            snappedPt: topMarginTargetTopPt + baselineOffsetPt,
            guidePosPt: topMarginVl.posPt,
            distPt: topMarginDistPt,
            priority: topMarginDistPt + 0.05,
            printMarginEdge: 'top',
          }
        : null;

    const effectiveRawHMatch =
      rawHMatch && rawHMatch.printMarginEdge === 'top' ? null : rawHMatch;
    const hMatch =
      topMarginCandidate &&
      (!effectiveRawHMatch || topMarginCandidate.priority < effectiveRawHMatch.priority)
        ? topMarginCandidate
        : effectiveRawHMatch;

    if (vMatch) {
      anchorXPt = vMatch.snappedPt;
      snapped = true;
      if (vMatch.printMarginEdge === 'right') {
        textAlign = 'right';
        zone = 'right';
      }
      guides.push({
        kind: 'v',
        x1Pt: vMatch.guidePosPt,
        y1Pt: 0,
        x2Pt: vMatch.guidePosPt,
        y2Pt: pageHeightPt,
        ...(vMatch.printMarginEdge
          ? { isPrintMargin: true, printMarginEdge: vMatch.printMarginEdge }
          : {}),
      });
    }
    if (hMatch) {
      // Only the typewriter's baseline writing line acts as the vertical snapping aimer during placement
      // (except the isolated top print-margin line, where snappedPt aligns boxTopPt flush with topMarginPt)
      baselineYPt = hMatch.snappedPt;
      snapped = true;
      guides.push({
        kind: 'h',
        x1Pt: 0,
        y1Pt: hMatch.guidePosPt,
        x2Pt: pageWidthPt,
        y2Pt: hMatch.guidePosPt,
        ...(hMatch.printMarginEdge
          ? { isPrintMargin: true, printMarginEdge: hMatch.printMarginEdge }
          : {}),
      });
    }
    if (snapped) {
      guides.push({
        kind: 'point',
        x1Pt: anchorXPt,
        y1Pt: baselineYPt,
        x2Pt: anchorXPt,
        y2Pt: baselineYPt,
        ...(vMatch?.printMarginEdge === 'right'
          ? { label: 'Right', labelPlacement: 'below' as const, labelAlign: 'end' as const }
          : {}),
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
    minFloorW,
    measuredPreviewW + padXPt + boxBorderPt * 2
  );
  let boxLeftPt = anchorXPt;
  let boxWidthPt = sampleW;

  if (textAlign === 'left') {
    boxLeftPt = Math.max(0, Math.min(pageWidthPt - 8, anchorXPt - textEdgeInsetPt));
    boxWidthPt = Math.min(pageWidthPt - boxLeftPt, sampleW);
  } else if (textAlign === 'center') {
    const maxSymW = Math.max(8, Math.min(anchorXPt, pageWidthPt - anchorXPt) * 2);
    boxWidthPt = Math.min(maxSymW, sampleW);
    boxLeftPt = Math.max(0, anchorXPt - boxWidthPt / 2);
  } else {
    // Right-aligned: inner right text edge sits flush at anchorXPt
    const targetRightEdgePt = Math.min(pageWidthPt, anchorXPt + textEdgeInsetPt);
    boxWidthPt = Math.min(Math.max(8, targetRightEdgePt), sampleW);
    boxLeftPt = Math.max(0, targetRightEdgePt - boxWidthPt);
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
    ...(targetMatch
      ? {
          targetLineStartPt: targetMatch.vl.startPt,
          targetLineEndPt: targetMatch.vl.endPt,
        }
      : {}),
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
  resizeAnchorX?: number;
  resizeAnchorY?: number;
  gridCellRect?: { leftX: number; rightX: number; topY: number; bottomY: number };
  gridCellIsSmallSquare?: boolean;
  gridCellAutoFitted?: boolean;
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
    if (vl.origin === 'print-margin') continue;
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
const MIN_GRID_CELL_W_PT = 7.5;
const MIN_GRID_CELL_H_PT = 7.5;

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

  const spanTol = 4.0;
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
    if (
      vl.origin === 'line-equiv-text' ||
      vl.origin === 'text-grid' ||
      vl.origin === 'print-margin'
    ) {
      continue;
    }

    if (vl.orientation === 'h') {
      if (rawXPt < vl.startPt - spanTol || rawXPt > vl.endPt + spanTol) continue;
      if (vl.posPt <= rawYPt) {
        const d = rawYPt - vl.posPt;
        if (d <= MAX_GRID_CELL_DIM_PT && d >= 0.25 && d < topDist) {
          topDist = d;
          topWall = vl;
        }
      } else {
        const d = vl.posPt - rawYPt;
        if (d <= MAX_GRID_CELL_DIM_PT && d >= 0.25 && d < bottomDist) {
          bottomDist = d;
          bottomWall = vl;
        }
      }
    } else {
      if (rawYPt < vl.startPt - spanTol || rawYPt > vl.endPt + spanTol) continue;
      if (vl.posPt <= rawXPt) {
        const d = rawXPt - vl.posPt;
        if (d <= MAX_GRID_CELL_DIM_PT && d >= 0.25 && d < leftDist) {
          leftDist = d;
          leftWall = vl;
        }
      } else {
        const d = vl.posPt - rawXPt;
        if (d <= MAX_GRID_CELL_DIM_PT && d >= 0.25 && d < rightDist) {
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
  cellCenterOffsetX?: number;
  cellCenterOffsetY?: number;
  isTextStamp?: boolean;
  textStampFontSizePt?: number;
  snapWritingLine?: boolean;
  snapBorders?: boolean;
  borderSnapAlign?: 'center' | 'outer-edge';
  borderWidthPt?: number;
  autoShrink?: boolean;
  autoExpand?: boolean;
  constrainAutoExpandToSquareCell?: boolean;
  minFitBoxPt?: number;
  cellMarginPt?: number;
  targets: PageSnapTargets;
  useBaseline: boolean;
  useBelowText: boolean;
  useTopOfText: boolean;
  useLineSnap: boolean;
  useHorizontalLines?: boolean;
  useCellCenter?: boolean;
  smartAlign: boolean;
  proximity?: SnapProximitySettings;
  snapOffsetSettings?: SnapOffsetSettings;
  visibleBoundsPt?: VisibleBoundsPt;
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
    cellCenterOffsetX = 0.5,
    cellCenterOffsetY = 0.5,
    isTextStamp = false,
    textStampFontSizePt,
    snapWritingLine = true,
    snapBorders = false,
    borderSnapAlign = 'outer-edge',
    borderWidthPt = 0,
    autoShrink = false,
    autoExpand = false,
    constrainAutoExpandToSquareCell = false,
    minFitBoxPt = 10,
    cellMarginPt = 2,
    targets,
    useBaseline,
    useBelowText,
    useTopOfText,
    useLineSnap,
    useHorizontalLines = false,
    useCellCenter = false,
    smartAlign,
    proximity = DEFAULT_SNAP_PROXIMITY,
    snapOffsetSettings = DEFAULT_SNAP_OFFSET_SETTINGS,
    visibleBoundsPt,
  } = params;

  const w0 = Math.max(8, baseWidthPt);
  const h0 = Math.max(4, baseHeightPt);
  const wy = Math.max(0.05, Math.min(1.2, writingLineOffsetY));
  const cx = Math.max(0.05, Math.min(0.95, centerOffsetX));

  const lineThresholdPt = resolveEffectiveSnapThresholdPt(
    proximity.lineSnapRadiusPx,
    scale,
    MAX_LINE_SNAP_PAPER_PT
  );
  const lineExtensionReachPt = proximity.lineExtensionReachPt;
  const sigOffsets = snapOffsetSettings.signature || DEFAULT_SNAP_OFFSET_SETTINGS.signature;

  // 0. Grid-Cell / Box-Center Detection (4-way ray-cast + 3-wall fallback for spreadsheet tables)
  if (useCellCenter) {
    const gridCell = detectGridCellCenter(rawXPt, rawYPt, targets.vectorLines);
    if (gridCell) {
      const marginPt = Math.max(0, cellMarginPt);
      const availW = Math.max(6, gridCell.width - marginPt * 2);
      const availH = Math.max(6, gridCell.height - marginPt * 2);
      const fitK = Math.min(availW / w0, availH / h0);
      const cellAspect = gridCell.width / Math.max(1, gridCell.height);
      const cellMaxSide = Math.max(gridCell.width, gridCell.height);
      const isSmallSquareCell = cellAspect >= 0.65 && cellAspect <= 1.5 && cellMaxSide <= 36;
      const allowExpandHere =
        autoExpand && (!constrainAutoExpandToSquareCell || isSmallSquareCell);
      let appliedScale = 1.0;
      if (autoShrink && allowExpandHere) {
        appliedScale = fitK;
      } else if (autoShrink) {
        appliedScale = Math.min(1.0, fitK);
      } else if (allowExpandHere) {
        appliedScale = Math.max(1.0, fitK);
      }
      const minBox = Math.max(4, minFitBoxPt);
      const minFitScale = Math.min(1, Math.max(minBox / w0, Math.min(minBox, 6) / h0));
      const maxFitScale = Math.min((pageWidthPt - 4) / w0, (pageHeightPt - 4) / h0);
      const clampedFit = Math.max(minFitScale, Math.min(maxFitScale, appliedScale));
      const boxWidthPt = w0 * clampedFit;
      const boxHeightPt = h0 * clampedFit;
      const cellAnchorX = Math.max(-0.25, Math.min(1.25, cellCenterOffsetX ?? 0.5));
      const cellAnchorY = Math.max(-0.25, Math.min(1.25, cellCenterOffsetY ?? 0.5));
      const boxLeftPt = Math.max(
        0,
        Math.min(pageWidthPt - boxWidthPt, gridCell.centerX - cellAnchorX * boxWidthPt)
      );
      const boxTopPt = Math.max(
        0,
        Math.min(pageHeightPt - boxHeightPt, gridCell.centerY - cellAnchorY * boxHeightPt)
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
        resizeAnchorX: cellAnchorX,
        resizeAnchorY: cellAnchorY,
        gridCellRect: {
          leftX: gridCell.leftX,
          rightX: gridCell.rightX,
          topY: gridCell.topY,
          bottomY: gridCell.bottomY,
        },
        gridCellIsSmallSquare: isSmallSquareCell,
        gridCellAutoFitted:
          isSmallSquareCell &&
          ((autoShrink && fitK <= 1.05) || (allowExpandHere && fitK >= 0.95)),
      };
    }
  }

  const resolveStampLineTargets = (vl: VectorLineSnapTarget) => {
    const thickness = vl.thicknessPt || (vl.origin === 'line-equiv-text' ? 1.5 : 1);
    const topEdgeY = vl.posPt - thickness / 2;
    const isUnderscoreLine = vl.origin === 'line-equiv-text' && vl.baselineYPt !== undefined;
    if (isUnderscoreLine) {
      const expectedWritingY =
        vl.baselineYPt! - (SIGNATURE_REF_TEXT_HEIGHT_PT * sigOffsets.underscoreOffsetPct) / 100;
      return { expectedWritingY, visualGuideY: vl.baselineYPt!, topEdgeY };
    }
    const expectedWritingY =
      topEdgeY - (SIGNATURE_REF_TEXT_HEIGHT_PT * sigOffsets.vectorOffsetPct) / 100;
    return { expectedWritingY, visualGuideY: topEdgeY, topEdgeY };
  };

  // Text Stamp Closest-Aimer Branch (Writing Line & Top/Bottom/Left/Right Borders)
  if (isTextStamp) {
    const aimWritingLine = snapWritingLine !== false;
    const aimBorders = Boolean(snapBorders);
    const effBorderPt = borderWidthPt && borderWidthPt > 0 ? borderWidthPt : 0;
    const halfBorder = effBorderPt / 2;
    const alignMode: 'center' | 'outer-edge' =
      borderSnapAlign === 'center' ? 'center' : 'outer-edge';
    const borderInset = alignMode === 'center' ? halfBorder : 0;

    // Auto-compute internal font baseline from the stamp's rendered flex-centered uppercase text
    const stampFsPt = Math.max(6, textStampFontSizePt || 12);
    const autoTextWy = Math.max(0.2, Math.min(0.95, (h0 / 2 + stampFsPt * 0.36) / h0));
    const textStampCx = 0.5;

    const unsnappedLeft = rawXPt - textStampCx * w0;
    const unsnappedRight = unsnappedLeft + w0;
    const unsnappedTop = rawYPt - autoTextWy * h0;
    const unsnappedBottom = unsnappedTop + h0;

    const textThresholdPt = resolveEffectiveSnapThresholdPt(
      proximity.textLineRadiusPx,
      scale,
      MAX_TEXT_LINE_SNAP_PAPER_PT
    );
    const textEdgeThresholdPt = resolveEffectiveSnapThresholdPt(
      proximity.textEdgeRadiusPx,
      scale,
      MAX_TEXT_EDGE_SNAP_PAPER_PT
    );
    const textBandReachPt = proximity.textBandReachPt;

    interface TextStampYCandidate {
      distPt: number;
      score: number;
      aimer: 'writing-line-vector' | 'writing-line-text' | 'bottom-border' | 'top-border';
      boxTopPt: number;
      guideY: number;
      targetY: number;
      label: string;
      vl?: VectorLineSnapTarget;
    }

    let bestY: TextStampYCandidate | null = null;
    const considerY = (cand: TextStampYCandidate) => {
      if (!bestY || cand.score < bestY.score) {
        bestY = cand;
      }
    };

    // 1. Vertical (Y) Closest-Aimer Competition
    // 1a. Writing Line aimer (only if aimWritingLine && useBaseline)
    if (aimWritingLine && useBaseline) {
      for (const vl of targets.vectorLines) {
        if (vl.orientation !== 'h' || vl.origin === 'print-margin') continue;
        if (!isTargetWithinVisibleBounds(vl.startPt, vl.posPt, vl.endPt, vl.posPt, visibleBoundsPt)) {
          continue;
        }
        if (
          rawXPt < vl.startPt - lineExtensionReachPt ||
          rawXPt > vl.endPt + lineExtensionReachPt
        ) {
          continue;
        }
        const inside = rawXPt >= vl.startPt - 2 && rawXPt <= vl.endPt + 2;
        const { expectedWritingY, visualGuideY } = resolveStampLineTargets(vl);
        const dist =
          aimBorders && useHorizontalLines
            ? Math.abs(rawYPt - expectedWritingY)
            : Math.min(Math.abs(rawYPt - expectedWritingY), Math.abs(rawYPt - visualGuideY));
        if (dist <= lineThresholdPt) {
          considerY({
            distPt: dist,
            score: dist + (inside ? 0 : 0.001),
            aimer: 'writing-line-vector',
            boxTopPt: expectedWritingY - autoTextWy * h0,
            guideY: visualGuideY,
            targetY: expectedWritingY,
            label: 'Writing Line',
            vl,
          });
        }
      }
      for (const tl of targets.textLines) {
        if (
          !isTargetWithinVisibleBounds(
            tl.xMinPt,
            tl.ascenderYPt,
            tl.xMaxPt,
            tl.descenderYPt,
            visibleBoundsPt
          )
        ) {
          continue;
        }
        const overlaps =
          unsnappedRight >= tl.xMinPt - textBandReachPt &&
          unsnappedLeft <= tl.xMaxPt + textBandReachPt;
        if (!overlaps) continue;
        const dist = Math.abs(rawYPt - tl.baselineYPt);
        if (dist <= textThresholdPt) {
          considerY({
            distPt: dist,
            score: dist + 0.002,
            aimer: 'writing-line-text',
            boxTopPt: tl.baselineYPt - autoTextWy * h0,
            guideY: tl.baselineYPt,
            targetY: tl.baselineYPt,
            label: 'Writing Line',
          });
        }
      }
    }

    // 1b. Border aimers — Bottom Border & Top Border (only if aimBorders)
    if (aimBorders) {
      for (const vl of targets.vectorLines) {
        if (vl.orientation !== 'h') continue;
        const isPrintMargin = vl.origin === 'print-margin';
        if (!isPrintMargin && !useHorizontalLines) continue;
        if (
          !isTargetWithinVisibleBounds(vl.startPt, vl.posPt, vl.endPt, vl.posPt, visibleBoundsPt)
        ) {
          continue;
        }
        if (
          unsnappedRight < vl.startPt - lineExtensionReachPt ||
          unsnappedLeft > vl.endPt + lineExtensionReachPt
        ) {
          continue;
        }
        const inside = unsnappedRight >= vl.startPt - 2 && unsnappedLeft <= vl.endPt + 2;
        const tiePad = inside ? 0.0005 : 0.0015;
        const halfLine = isPrintMargin
          ? 0
          : (vl.thicknessPt || (vl.origin === 'line-equiv-text' ? 1.5 : 1)) / 2;

          // Bottom border
          if (alignMode === 'center') {
            const dist = Math.abs(unsnappedBottom - halfBorder - vl.posPt);
            if (dist <= lineThresholdPt) {
              considerY({
                distPt: dist,
                score: dist + tiePad,
                aimer: 'bottom-border',
                boxTopPt: vl.posPt - h0 + halfBorder,
                guideY: vl.posPt,
                targetY: vl.posPt,
                label: 'Bottom Border',
                vl,
              });
            }
          } else {
            const targetEdge = vl.posPt - halfLine;
            const dist = Math.abs(unsnappedBottom - targetEdge);
            if (dist <= lineThresholdPt) {
              considerY({
                distPt: dist,
                score: dist + tiePad,
                aimer: 'bottom-border',
                boxTopPt: targetEdge - h0,
                guideY: targetEdge,
                targetY: targetEdge,
                label: 'Bottom Border',
                vl,
              });
            }
          }

          // Top border
          if (alignMode === 'center') {
            const dist = Math.abs(unsnappedTop + halfBorder - vl.posPt);
            if (dist <= lineThresholdPt) {
              considerY({
                distPt: dist,
                score: dist + tiePad,
                aimer: 'top-border',
                boxTopPt: vl.posPt - halfBorder,
                guideY: vl.posPt,
                targetY: vl.posPt,
                label: 'Top Border',
                vl,
              });
            }
          } else {
            const targetEdge = vl.posPt + halfLine;
            const dist = Math.abs(unsnappedTop - targetEdge);
            if (dist <= lineThresholdPt) {
              considerY({
                distPt: dist,
                score: dist + tiePad,
                aimer: 'top-border',
                boxTopPt: targetEdge,
                guideY: targetEdge,
                targetY: targetEdge,
                label: 'Top Border',
                vl,
              });
            }
          }
        }

      if (useBelowText || useTopOfText) {
        for (const tl of targets.textLines) {
          if (
            !isTargetWithinVisibleBounds(
              tl.xMinPt,
              tl.ascenderYPt,
              tl.xMaxPt,
              tl.descenderYPt,
              visibleBoundsPt
            )
          ) {
            continue;
          }
          const overlaps =
            unsnappedRight >= tl.xMinPt - textBandReachPt &&
            unsnappedLeft <= tl.xMaxPt + textBandReachPt;
          if (!overlaps) continue;

          if (useBelowText) {
            const distTop = Math.abs(unsnappedTop + borderInset - tl.descenderYPt);
            if (distTop <= textThresholdPt) {
              considerY({
                distPt: distTop,
                score: distTop + 0.0025,
                aimer: 'top-border',
                boxTopPt: tl.descenderYPt - borderInset,
                guideY: tl.descenderYPt,
                targetY: tl.descenderYPt,
                label: 'Top Border',
              });
            }
            const distBot = Math.abs(unsnappedBottom - borderInset - tl.descenderYPt);
            if (distBot <= textThresholdPt) {
              considerY({
                distPt: distBot,
                score: distBot + 0.0025,
                aimer: 'bottom-border',
                boxTopPt: tl.descenderYPt - h0 + borderInset,
                guideY: tl.descenderYPt,
                targetY: tl.descenderYPt,
                label: 'Bottom Border',
              });
            }
          }

          if (useTopOfText) {
            const distBot = Math.abs(unsnappedBottom - borderInset - tl.ascenderYPt);
            if (distBot <= textThresholdPt) {
              considerY({
                distPt: distBot,
                score: distBot + 0.0025,
                aimer: 'bottom-border',
                boxTopPt: tl.ascenderYPt - h0 + borderInset,
                guideY: tl.ascenderYPt,
                targetY: tl.ascenderYPt,
                label: 'Bottom Border',
              });
            }
            const distTop = Math.abs(unsnappedTop + borderInset - tl.ascenderYPt);
            if (distTop <= textThresholdPt) {
              considerY({
                distPt: distTop,
                score: distTop + 0.0025,
                aimer: 'top-border',
                boxTopPt: tl.ascenderYPt - borderInset,
                guideY: tl.ascenderYPt,
                targetY: tl.ascenderYPt,
                label: 'Top Border',
              });
            }
          }
        }
      }
    }

    // 2. Horizontal (X) Closest-Aimer Competition
    const resolvedBestY = bestY as TextStampYCandidate | null;
    let align: 'left' | 'center' | 'right' = 'center';
    let zone: SmartStampSnapResult['zone'] = 'default';
    let smartAlignXAnchor: number | null = null;
    let smartAlignLabel: string | undefined;

    if (
      resolvedBestY &&
      resolvedBestY.aimer === 'writing-line-vector' &&
      resolvedBestY.vl &&
      smartAlign &&
      useBaseline
    ) {
      const vl = resolvedBestY.vl;
      const lineStartPt = vl.startPt;
      const lineEndPt = vl.endPt;
      const lineLenPt = Math.max(4, lineEndPt - lineStartPt);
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
          smartAlignXAnchor = tabXPt;
          smartAlignLabel = 'Tab';
        } else {
          zone = 'left';
          smartAlignXAnchor = lineStartPt;
          smartAlignLabel = 'Left';
        }
      } else if (relX < 0.75) {
        align = 'center';
        zone = 'center';
        smartAlignXAnchor = (lineStartPt + lineEndPt) / 2;
        smartAlignLabel = 'Center';
      } else {
        align = 'right';
        zone = 'right';
        smartAlignXAnchor = lineEndPt;
        smartAlignLabel = 'Right';
      }
    }

    interface TextStampXCandidate {
      distPt: number;
      score: number;
      aimer: 'left-border' | 'right-border' | 'anchor-x';
      boxLeftPt: number;
      guideX: number;
      targetX: number;
      label: string;
      printMarginEdge?: PrintMarginEdge;
    }

    let bestX: TextStampXCandidate | null = null;
    const considerX = (cand: TextStampXCandidate) => {
      if (!bestX || cand.score < bestX.score) {
        bestX = cand;
      }
    };

    if (smartAlignXAnchor === null) {
      const refYMin = resolvedBestY ? resolvedBestY.boxTopPt : unsnappedTop;
      const refYMax = refYMin + h0;
      const useTextEdges = useBaseline || useBelowText || useTopOfText;

      const maxPerpReachPt = Math.max(lineExtensionReachPt * 4, 144);
      for (const vl of targets.vectorLines) {
        const isPrintMargin = vl.origin === 'print-margin';
        if (!isPrintMargin && !useLineSnap) continue;
        if (vl.orientation === 'v') {
          if (
            !isTargetWithinVisibleBounds(vl.posPt, vl.startPt, vl.posPt, vl.endPt, visibleBoundsPt)
          ) {
            continue;
          }
          if (refYMax < vl.startPt - maxPerpReachPt || refYMin > vl.endPt + maxPerpReachPt) {
            continue;
          }
          const overlapsV =
            refYMax >= vl.startPt - lineExtensionReachPt &&
            refYMin <= vl.endPt + lineExtensionReachPt;
          const rangePen = overlapsV ? 0 : 1.5;
          const halfLine = isPrintMargin ? 0 : (vl.thicknessPt || 1) / 2;

          if (aimBorders) {
            const targetLeft = alignMode === 'center' ? vl.posPt : vl.posPt + halfLine;
            const distLeft = Math.abs(unsnappedLeft + borderInset - targetLeft);
            if (distLeft <= lineThresholdPt) {
              considerX({
                distPt: distLeft,
                score: distLeft + rangePen,
                aimer: 'left-border',
                boxLeftPt: targetLeft - borderInset,
                guideX: targetLeft,
                targetX: targetLeft,
                label: 'Left Border',
                printMarginEdge: vl.printMarginEdge,
              });
            }

            const targetRight = alignMode === 'center' ? vl.posPt : vl.posPt - halfLine;
            const distRight = Math.abs(unsnappedRight - borderInset - targetRight);
            if (distRight <= lineThresholdPt) {
              considerX({
                distPt: distRight,
                score: distRight + rangePen,
                aimer: 'right-border',
                boxLeftPt: targetRight - w0 + borderInset,
                guideX: targetRight,
                targetX: targetRight,
                label: 'Right Border',
                printMarginEdge: vl.printMarginEdge,
              });
            }
          }

          if (aimWritingLine) {
            const distAnchor = Math.abs(rawXPt - vl.posPt);
            if (distAnchor <= lineThresholdPt) {
              considerX({
                distPt: distAnchor,
                score: distAnchor + rangePen + 0.0005,
                aimer: 'anchor-x',
                boxLeftPt: vl.posPt - textStampCx * w0,
                guideX: vl.posPt,
                targetX: vl.posPt,
                label: 'Aligned Edge',
                printMarginEdge: vl.printMarginEdge,
              });
            }
          }
        } else if (
          !isPrintMargin &&
          vl.orientation === 'h' &&
          refYMax >= vl.posPt - lineExtensionReachPt &&
          refYMin <= vl.posPt + lineExtensionReachPt
        ) {
          if (
            !isTargetWithinVisibleBounds(vl.startPt, vl.posPt, vl.endPt, vl.posPt, visibleBoundsPt)
          ) {
              continue;
            }
            for (const endX of [vl.startPt, vl.endPt]) {
              if (aimBorders) {
                const distLeft = Math.abs(unsnappedLeft + borderInset - endX);
                if (distLeft <= lineThresholdPt) {
                  considerX({
                    distPt: distLeft,
                    score: distLeft + 0.35,
                    aimer: 'left-border',
                    boxLeftPt: endX - borderInset,
                    guideX: endX,
                    targetX: endX,
                    label: 'Left Border',
                  });
                }
                const distRight = Math.abs(unsnappedRight - borderInset - endX);
                if (distRight <= lineThresholdPt) {
                  considerX({
                    distPt: distRight,
                    score: distRight + 0.35,
                    aimer: 'right-border',
                    boxLeftPt: endX - w0 + borderInset,
                    guideX: endX,
                    targetX: endX,
                    label: 'Right Border',
                  });
                }
              }
              if (aimWritingLine) {
                const distAnchor = Math.abs(rawXPt - endX);
                if (distAnchor <= lineThresholdPt) {
                  considerX({
                    distPt: distAnchor,
                    score: distAnchor + 0.3505,
                    aimer: 'anchor-x',
                    boxLeftPt: endX - textStampCx * w0,
                    guideX: endX,
                    targetX: endX,
                    label: 'Aligned Edge',
                  });
                }
              }
            }
          }
        }

      if (useTextEdges && targets.textChunks && targets.textChunks.length > 0) {
        for (const chunk of targets.textChunks) {
          if (
            !isTargetWithinVisibleBounds(
              chunk.xMinPt,
              chunk.topYPt,
              chunk.xMaxPt,
              chunk.bottomYPt,
              visibleBoundsPt
            )
          ) {
            continue;
          }
          if (refYMax < chunk.topYPt - 80 || refYMin > chunk.bottomYPt + 80) continue;
          const sameBand = refYMax >= chunk.topYPt - 18 && refYMin <= chunk.bottomYPt + 18;
          const bandPenalty = sameBand ? 0.1 : 1.1;

          for (const edgeX of [chunk.xMinPt, chunk.xMaxPt]) {
            if (aimBorders) {
              const distLeft = Math.abs(unsnappedLeft + borderInset - edgeX);
              if (distLeft <= textEdgeThresholdPt) {
                considerX({
                  distPt: distLeft,
                  score: distLeft + bandPenalty,
                  aimer: 'left-border',
                  boxLeftPt: edgeX - borderInset,
                  guideX: edgeX,
                  targetX: edgeX,
                  label: 'Left Border',
                });
              }
              const distRight = Math.abs(unsnappedRight - borderInset - edgeX);
              if (distRight <= textEdgeThresholdPt) {
                considerX({
                  distPt: distRight,
                  score: distRight + bandPenalty,
                  aimer: 'right-border',
                  boxLeftPt: edgeX - w0 + borderInset,
                  guideX: edgeX,
                  targetX: edgeX,
                  label: 'Right Border',
                });
              }
            }
            if (aimWritingLine) {
              const distAnchor = Math.abs(rawXPt - edgeX);
              if (distAnchor <= textEdgeThresholdPt) {
                considerX({
                  distPt: distAnchor,
                  score: distAnchor + bandPenalty + 0.0005,
                  aimer: 'anchor-x',
                  boxLeftPt: edgeX - textStampCx * w0,
                  guideX: edgeX,
                  targetX: edgeX,
                  label: 'Aligned Edge',
                });
              }
            }
          }
        }
      }
    }

    const resolvedBestX = bestX as TextStampXCandidate | null;

    // Optional Auto Shrink / Auto Expand (base size unchanged when both are off)
    let boxWidthPt = w0;
    let boxHeightPt = h0;
    const allowNonCellExpand = autoExpand && !constrainAutoExpandToSquareCell;
    if (autoShrink || allowNonCellExpand) {
      const prelimTop = resolvedBestY ? resolvedBestY.boxTopPt : unsnappedTop;
      const prelimLeft =
        smartAlignXAnchor !== null
          ? align === 'left'
            ? smartAlignXAnchor
            : align === 'right'
            ? smartAlignXAnchor - w0
            : smartAlignXAnchor - textStampCx * w0
          : resolvedBestX
          ? resolvedBestX.boxLeftPt
          : unsnappedLeft;
      const kMax = computeSignatureMaxSafeScale({
        anchorXPt: smartAlignXAnchor ?? prelimLeft + textStampCx * w0,
        writingLineYPt: prelimTop + autoTextWy * h0,
        align,
        baseWidthPt: w0,
        baseHeightPt: h0,
        writingLineOffsetY: autoTextWy,
        centerOffsetX: textStampCx,
        pageWidthPt,
        pageHeightPt,
        targetLine: resolvedBestY?.vl ?? null,
        targets,
      });
      const fitFactor =
        autoShrink && allowNonCellExpand
          ? kMax
          : autoShrink
          ? Math.min(1.0, kMax)
          : Math.max(1.0, kMax);
      const minBox = Math.max(4, minFitBoxPt);
      const minFitScale = Math.min(1, Math.max(minBox / w0, Math.min(minBox, 6) / h0));
      const maxFitScale = Math.min((pageWidthPt - 4) / w0, (pageHeightPt - 4) / h0);
      const clampedFit = Math.max(minFitScale, Math.min(maxFitScale, fitFactor));
      boxWidthPt = w0 * clampedFit;
      boxHeightPt = h0 * clampedFit;
    }

    // Resolve final boxTopPt directly from winning Y aimer (never overwrite border aimer)
    let boxTopPt = rawYPt - autoTextWy * boxHeightPt;
    if (resolvedBestY) {
      if (resolvedBestY.aimer === 'bottom-border') {
        boxTopPt = resolvedBestY.targetY - boxHeightPt + borderInset;
      } else if (resolvedBestY.aimer === 'top-border') {
        boxTopPt = resolvedBestY.targetY - borderInset;
      } else {
        boxTopPt = resolvedBestY.targetY - autoTextWy * boxHeightPt;
      }
    }

    // Resolve final boxLeftPt directly from winning X aimer (never overwrite border aimer)
    let boxLeftPt = rawXPt - textStampCx * boxWidthPt;
    if (smartAlignXAnchor !== null) {
      if (align === 'left') {
        boxLeftPt = smartAlignXAnchor;
      } else if (align === 'right') {
        boxLeftPt = smartAlignXAnchor - boxWidthPt;
      } else {
        boxLeftPt = smartAlignXAnchor - textStampCx * boxWidthPt;
      }
    } else if (resolvedBestX) {
      if (resolvedBestX.aimer === 'left-border') {
        boxLeftPt = resolvedBestX.targetX - borderInset;
      } else if (resolvedBestX.aimer === 'right-border') {
        boxLeftPt = resolvedBestX.targetX - boxWidthPt + borderInset;
      } else {
        boxLeftPt = resolvedBestX.targetX - textStampCx * boxWidthPt;
      }
    }

    boxLeftPt = Math.max(0, Math.min(pageWidthPt - boxWidthPt, boxLeftPt));
    boxTopPt = Math.max(0, Math.min(pageHeightPt - boxHeightPt, boxTopPt));

    const writingLineYPt = boxTopPt + autoTextWy * boxHeightPt;
    const anchorXPt =
      smartAlignXAnchor !== null
        ? smartAlignXAnchor
        : resolvedBestX
        ? resolvedBestX.guideX
        : boxLeftPt + textStampCx * boxWidthPt;

    const snapped = Boolean(resolvedBestY || resolvedBestX || smartAlignXAnchor !== null);
    const guides: SnapGuideLine[] = [];

    if (resolvedBestY) {
      if (resolvedBestY.vl && resolvedBestY.vl.origin === 'print-margin') {
        guides.push({
          kind: 'h',
          x1Pt: 0,
          y1Pt: resolvedBestY.guideY,
          x2Pt: pageWidthPt,
          y2Pt: resolvedBestY.guideY,
          isPrintMargin: true,
          printMarginEdge: resolvedBestY.vl.printMarginEdge,
        });
      } else if (resolvedBestY.vl) {
        guides.push({
          kind: 'target-line',
          x1Pt: resolvedBestY.vl.startPt,
          y1Pt: resolvedBestY.guideY,
          x2Pt: resolvedBestY.vl.endPt,
          y2Pt: resolvedBestY.guideY,
        });
      } else {
        guides.push({
          kind: 'h',
          x1Pt: 0,
          y1Pt: resolvedBestY.guideY,
          x2Pt: pageWidthPt,
          y2Pt: resolvedBestY.guideY,
        });
      }
    }

    if (smartAlignXAnchor !== null) {
      guides.push({
        kind: 'v',
        x1Pt: smartAlignXAnchor,
        y1Pt: Math.max(0, boxTopPt - 10),
        x2Pt: smartAlignXAnchor,
        y2Pt: Math.min(pageHeightPt, boxTopPt + boxHeightPt + 8),
      });
    } else if (resolvedBestX) {
      guides.push({
        kind: 'v',
        x1Pt: resolvedBestX.guideX,
        y1Pt: 0,
        x2Pt: resolvedBestX.guideX,
        y2Pt: pageHeightPt,
        ...(resolvedBestX.printMarginEdge
          ? { isPrintMargin: true, printMarginEdge: resolvedBestX.printMarginEdge }
          : {}),
      });
    }

    const snapLabel =
      smartAlignLabel ||
      (resolvedBestY && resolvedBestX
        ? resolvedBestX.aimer === 'anchor-x'
          ? resolvedBestY.label
          : `${resolvedBestY.label} · ${resolvedBestX.label}`
        : resolvedBestY
        ? resolvedBestY.label
        : resolvedBestX?.label);

    if (snapped) {
      const pointX =
        smartAlignXAnchor !== null
          ? smartAlignXAnchor
          : resolvedBestX
          ? resolvedBestX.guideX
          : boxLeftPt + textStampCx * boxWidthPt;
      const pointY = resolvedBestY ? resolvedBestY.guideY : writingLineYPt;
      const isSmartAlignPoint = smartAlignXAnchor !== null;
      guides.push({
        kind: 'point',
        x1Pt: pointX,
        y1Pt: pointY,
        x2Pt: pointX,
        y2Pt: pointY,
        label: snapLabel,
        ...(isSmartAlignPoint
          ? {
              labelPlacement: 'below' as const,
              labelYPt: Math.max(pointY, boxTopPt + boxHeightPt),
              labelAlign:
                align === 'center' ? 'middle' : align === 'right' ? 'end' : 'start',
            }
          : {}),
      });
    }

    const resizeAnchorY = resolvedBestY
      ? resolvedBestY.aimer === 'top-border'
        ? borderInset / Math.max(1, boxHeightPt)
        : resolvedBestY.aimer === 'bottom-border'
        ? 1 - borderInset / Math.max(1, boxHeightPt)
        : autoTextWy
      : undefined;
    const resizeAnchorX =
      smartAlignXAnchor !== null
        ? align === 'left'
          ? 0
          : align === 'right'
          ? 1
          : 0.5
        : resolvedBestX
        ? resolvedBestX.aimer === 'left-border'
          ? borderInset / Math.max(1, boxWidthPt)
          : resolvedBestX.aimer === 'right-border'
          ? 1 - borderInset / Math.max(1, boxWidthPt)
          : 0.5
        : undefined;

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
      resizeAnchorX,
      resizeAnchorY,
    };
  }

  // 1. Check horizontal target line capture (Writing Line vs visible Horizontal Line)
  let targetMatch: {
    vl: VectorLineSnapTarget;
    mode: 'writing-line' | 'horizontal-line';
    targetY: number;
    visualGuideY: number;
  } | null = null;
  if (useBaseline || useHorizontalLines) {
    let bestScore = Infinity;
    for (const vl of targets.vectorLines) {
      if (vl.orientation !== 'h' || vl.origin === 'print-margin') continue;
      if (!isTargetWithinVisibleBounds(vl.startPt, vl.posPt, vl.endPt, vl.posPt, visibleBoundsPt)) {
        continue;
      }
      if (
        rawXPt < vl.startPt - lineExtensionReachPt ||
        rawXPt > vl.endPt + lineExtensionReachPt
      ) {
        continue;
      }
      const inside = rawXPt >= vl.startPt - 2 && rawXPt <= vl.endPt + 2;
      const distOut = Math.max(0, vl.startPt - rawXPt, rawXPt - vl.endPt);
      const rangePenalty = inside ? 0 : 2 + distOut * 0.25;
      const { expectedWritingY, visualGuideY, topEdgeY } = resolveStampLineTargets(vl);

      if (useBaseline) {
        const dy = useHorizontalLines
          ? Math.abs(rawYPt - expectedWritingY)
          : Math.min(Math.abs(rawYPt - visualGuideY), Math.abs(rawYPt - expectedWritingY));
        if (dy <= lineThresholdPt) {
          const score = dy + rangePenalty;
          if (score < bestScore) {
            bestScore = score;
            targetMatch = {
              vl,
              mode: 'writing-line',
              targetY: expectedWritingY,
              visualGuideY,
            };
          }
        }
      }
      if (useHorizontalLines) {
        const dy = Math.abs(rawYPt - topEdgeY);
        if (dy <= lineThresholdPt) {
          const score = dy + rangePenalty;
          // Prefer 'writing-line' on exact ties
          if (score < bestScore - 1e-4) {
            bestScore = score;
            targetMatch = {
              vl,
              mode: 'horizontal-line',
              targetY: topEdgeY,
              visualGuideY: topEdgeY,
            };
          }
        }
      }
    }
  }
  const targetLine: VectorLineSnapTarget | null = targetMatch ? targetMatch.vl : null;

  let anchorXPt = rawXPt;
  let writingLineYPt = rawYPt;
  let pointGuideYPt = rawYPt;
  let align: 'left' | 'center' | 'right' = 'center';
  let zone: SmartStampSnapResult['zone'] = 'default';
  let snapLabel: string | undefined;
  let snapped = false;
  let snappedX = false;
  let snappedY = false;
  const guides: SnapGuideLine[] = [];

  if (targetMatch) {
    snapped = true;
    snappedY = true;
    const vl = targetMatch.vl;
    const { targetY, visualGuideY } = targetMatch;
    writingLineYPt = targetY;
    pointGuideYPt = visualGuideY;
    const lineStartPt = vl.startPt;
    const lineEndPt = vl.endPt;
    const lineLenPt = Math.max(4, lineEndPt - lineStartPt);

    guides.push({
      kind: 'target-line',
      x1Pt: lineStartPt,
      y1Pt: visualGuideY,
      x2Pt: lineEndPt,
      y2Pt: visualGuideY,
    });

    if (targetMatch.mode === 'writing-line' && smartAlign && useBaseline) {
      snappedX = true;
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
          snapLabel = 'Tab';
        } else {
          zone = 'left';
          anchorXPt = lineStartPt;
          snapLabel = 'Left';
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
        snapLabel = 'Right';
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
        useLineSnap,
        useUnderscoreLines: useLineSnap,
        thicknessOffsetPt: 0,
        proximity,
        snapX: true,
        snapY: false,
        visibleBoundsPt,
      });
      anchorXPt = vRes.xPt;
      if (vRes.snapped) {
        snappedX = true;
      }
      snapLabel = targetMatch.mode === 'horizontal-line' ? 'Horizontal Line' : 'Writing Line';
      guides.push(...vRes.guides);
    }
  } else {
    // 2. Text / Edge snapping when not over a horizontal rule line
    const textEdgeThresholdPt = resolveEffectiveSnapThresholdPt(
      proximity.textEdgeRadiusPx,
      scale,
      MAX_TEXT_EDGE_SNAP_PAPER_PT
    );
    const textThresholdPt = resolveEffectiveSnapThresholdPt(
      proximity.textLineRadiusPx,
      scale,
      MAX_TEXT_LINE_SNAP_PAPER_PT
    );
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
      visibleBoundsPt,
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
      useLineSnap: false,
      useUnderscoreLines: false,
      thicknessOffsetPt: 0,
      baselineExtraRatio: 0,
      visibleBoundsPt,
    });

    if (vMatch) {
      anchorXPt = vMatch.snappedPt;
      align = 'left';
      snapped = true;
      snappedX = true;
      snapLabel = 'Aligned Edge';
      guides.push({
        kind: 'v',
        x1Pt: vMatch.guidePosPt,
        y1Pt: 0,
        x2Pt: vMatch.guidePosPt,
        y2Pt: pageHeightPt,
        ...(vMatch.printMarginEdge
          ? { isPrintMargin: true, printMarginEdge: vMatch.printMarginEdge }
          : {}),
      });
    }
    if (hMatch) {
      writingLineYPt = hMatch.snappedPt;
      pointGuideYPt = hMatch.snappedPt;
      snapped = true;
      snappedY = true;
      snapLabel =
        hMatch.targetKind === 'baseline'
          ? 'Writing Line'
          : hMatch.targetKind === 'below'
          ? 'Below Text'
          : hMatch.targetKind === 'top'
          ? 'Top of Text'
          : hMatch.printMarginEdge
          ? 'Print Margin'
          : 'Line Snap';
      guides.push({
        kind: 'h',
        x1Pt: 0,
        y1Pt: hMatch.guidePosPt,
        x2Pt: pageWidthPt,
        y2Pt: hMatch.guidePosPt,
        ...(hMatch.printMarginEdge
          ? { isPrintMargin: true, printMarginEdge: hMatch.printMarginEdge }
          : {}),
      });
    }
  }

  // 3. Apply Auto Shrink / Auto Expand relative to anchor & surrounding constraints (works with or without snapping)
  const allowNonCellExpand = autoExpand && !constrainAutoExpandToSquareCell;
  let fitFactor = 1.0;
  if (autoShrink || allowNonCellExpand) {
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
    if (autoShrink && allowNonCellExpand) {
      fitFactor = kMax;
    } else if (autoShrink) {
      fitFactor = Math.min(1.0, kMax);
    } else if (allowNonCellExpand) {
      fitFactor = Math.max(1.0, kMax);
    }
  }

  const minBox = Math.max(4, minFitBoxPt);
  const minFitScale = Math.min(1, Math.max(minBox / w0, Math.min(minBox, 6) / h0));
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

  const isSmartAlignSnap = Boolean(
    targetMatch && targetMatch.mode === 'writing-line' && smartAlign && useBaseline
  );

  if (snapped) {
    if (isSmartAlignSnap) {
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
      ...(isSmartAlignSnap
        ? {
            labelPlacement: 'below' as const,
            labelYPt: Math.max(pointGuideYPt, boxTopPt + boxHeightPt),
            labelAlign:
              align === 'center' ? 'middle' : align === 'right' ? 'end' : 'start',
          }
        : {}),
    });
  }

  const resizeAnchorY = snappedY ? wy : undefined;
  const resizeAnchorX = isSmartAlignSnap
    ? align === 'left'
      ? 0
      : align === 'right'
      ? 1
      : cx
    : snappedX
    ? align === 'left'
      ? 0
      : cx
    : undefined;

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
    resizeAnchorX,
    resizeAnchorY,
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
  useHorizontalLines?: boolean;
  useCellCenter?: boolean;
  proximity?: SnapProximitySettings;
  snapOffsetSettings?: SnapOffsetSettings;
  visibleBoundsPt?: VisibleBoundsPt;
}): {
  xPt: number;
  yPt: number;
  guides: SnapGuideLine[];
  resizeAnchorX?: number;
  resizeAnchorY?: number;
} {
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
    useHorizontalLines = false,
    proximity = DEFAULT_SNAP_PROXIMITY,
    snapOffsetSettings = DEFAULT_SNAP_OFFSET_SETTINGS,
    visibleBoundsPt,
  } = params;

  const wy = Math.max(0.05, Math.min(1.2, writingLineOffsetY));
  const cx = Math.max(0.05, Math.min(0.95, centerOffsetX));
  const textThresholdPt = resolveEffectiveSnapThresholdPt(
    proximity.textLineRadiusPx,
    scale,
    MAX_TEXT_LINE_SNAP_PAPER_PT
  );
  const lineThresholdPt = resolveEffectiveSnapThresholdPt(
    proximity.lineSnapRadiusPx,
    scale,
    MAX_LINE_SNAP_PAPER_PT
  );
  const textEdgeThresholdPt = resolveEffectiveSnapThresholdPt(
    proximity.textEdgeRadiusPx,
    scale,
    MAX_TEXT_EDGE_SNAP_PAPER_PT
  );
  const lineExtensionReachPt = proximity.lineExtensionReachPt;
  const useTextEdges = useBaseline || useBelowText || useTopOfText;
  const sigOffsets = snapOffsetSettings.signature || DEFAULT_SNAP_OFFSET_SETTINGS.signature;
  const guides: SnapGuideLine[] = [];

  const resolveStampLineTargets = (vl: VectorLineSnapTarget) => {
    const thickness = vl.thicknessPt || (vl.origin === 'line-equiv-text' ? 1.5 : 1);
    const topEdgeY = vl.posPt - thickness / 2;
    const isUnderscoreLine = vl.origin === 'line-equiv-text' && vl.baselineYPt !== undefined;
    if (isUnderscoreLine) {
      const expectedWritingY =
        vl.baselineYPt! - (SIGNATURE_REF_TEXT_HEIGHT_PT * sigOffsets.underscoreOffsetPct) / 100;
      return { expectedWritingY, visualGuideY: vl.baselineYPt!, topEdgeY };
    }
    const expectedWritingY =
      topEdgeY - (SIGNATURE_REF_TEXT_HEIGHT_PT * sigOffsets.vectorOffsetPct) / 100;
    return { expectedWritingY, visualGuideY: topEdgeY, topEdgeY };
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
    visibleBoundsPt,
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
    visibleBoundsPt,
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
    visibleBoundsPt,
  });

  let nextX = xPt;
  let resizeAnchorX: number | undefined = undefined;
  let resizeAnchorY: number | undefined = undefined;
  const vCandidates = [
    leftV ? { match: leftV, x: leftV.snappedPt, anchorX: 0 } : null,
    centerV ? { match: centerV, x: centerV.snappedPt - cx * wPt, anchorX: cx } : null,
    rightV ? { match: rightV, x: rightV.snappedPt - wPt, anchorX: 1 } : null,
  ].filter(Boolean) as Array<{ match: NonNullable<typeof leftV>; x: number; anchorX: number }>;

  if (vCandidates.length > 0) {
    vCandidates.sort((a, b) => a.match.distPt - b.match.distPt);
    const best = vCandidates[0];
    nextX = best.x;
    resizeAnchorX = best.anchorX;
    guides.push({
      kind: 'v',
      x1Pt: best.match.guidePosPt,
      y1Pt: 0,
      x2Pt: best.match.guidePosPt,
      y2Pt: pageHeightPt,
      ...(best.match.printMarginEdge
        ? { isPrintMargin: true, printMarginEdge: best.match.printMarginEdge }
        : {}),
    });
  }

  // Also check nearby horizontal target line (Writing Line vs visible Horizontal Line)
  const candidateLineY = yPt + wy * hPt;
  let targetMatch: {
    vl: VectorLineSnapTarget;
    mode: 'writing-line' | 'horizontal-line';
    targetY: number;
    visualGuideY: number;
  } | null = null;
  if (useBaseline || useHorizontalLines) {
    let bestScore = Infinity;
    for (const vl of targets.vectorLines) {
      if (vl.orientation !== 'h' || vl.origin === 'print-margin') continue;
      if (!isTargetWithinVisibleBounds(vl.startPt, vl.posPt, vl.endPt, vl.posPt, visibleBoundsPt)) {
        continue;
      }
      if (
        nextX + wPt < vl.startPt - lineExtensionReachPt ||
        nextX > vl.endPt + lineExtensionReachPt
      ) {
        continue;
      }
      const inside = nextX + wPt >= vl.startPt - 2 && nextX <= vl.endPt + 2;
      const distOut = Math.max(0, vl.startPt - nextX, nextX - vl.endPt);
      const rangePenalty = inside ? 0 : 2 + distOut * 0.25;
      const { expectedWritingY, visualGuideY, topEdgeY } = resolveStampLineTargets(vl);

      if (useBaseline) {
        const dy = Math.abs(candidateLineY - expectedWritingY);
        if (dy <= lineThresholdPt) {
          const score = dy + rangePenalty;
          if (score < bestScore) {
            bestScore = score;
            targetMatch = {
              vl,
              mode: 'writing-line',
              targetY: expectedWritingY,
              visualGuideY,
            };
          }
        }
      }
      if (useHorizontalLines) {
        const dy = Math.abs(candidateLineY - topEdgeY);
        if (dy <= lineThresholdPt) {
          const score = dy + rangePenalty;
          // Prefer 'writing-line' on exact ties
          if (score < bestScore - 1e-4) {
            bestScore = score;
            targetMatch = {
              vl,
              mode: 'horizontal-line',
              targetY: topEdgeY,
              visualGuideY: topEdgeY,
            };
          }
        }
      }
    }
  }

  let nextY = yPt;
  if (targetMatch) {
    const targetLine = targetMatch.vl;
    const { targetY, visualGuideY } = targetMatch;
    nextY = targetY - wy * hPt;
    resizeAnchorY = wy;
    guides.push({
      kind: 'target-line',
      x1Pt: targetLine.startPt,
      y1Pt: visualGuideY,
      x2Pt: targetLine.endPt,
      y2Pt: visualGuideY,
    });
    // Also snap to target line start, center, or end if close and no vertical line already matched
    if (vCandidates.length === 0 && (targetMatch.mode === 'writing-line' || useLineSnap)) {
      const lineMid = (targetLine.startPt + targetLine.endPt) / 2;
      const sigCenter = nextX + cx * wPt;
      if (targetMatch.mode === 'writing-line' && Math.abs(sigCenter - lineMid) <= lineThresholdPt) {
        nextX = lineMid - cx * wPt;
        resizeAnchorX = cx;
        guides.push({ kind: 'v', x1Pt: lineMid, y1Pt: 0, x2Pt: lineMid, y2Pt: pageHeightPt });
      } else if (Math.abs(nextX - targetLine.startPt) <= lineThresholdPt) {
        nextX = targetLine.startPt;
        resizeAnchorX = 0;
        guides.push({
          kind: 'v',
          x1Pt: targetLine.startPt,
          y1Pt: 0,
          x2Pt: targetLine.startPt,
          y2Pt: pageHeightPt,
        });
      } else if (Math.abs(nextX + wPt - targetLine.endPt) <= lineThresholdPt) {
        nextX = targetLine.endPt - wPt;
        resizeAnchorX = 1;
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
      visibleBoundsPt,
    });
    if (hMatch) {
      nextY = hMatch.snappedPt - wy * hPt;
      resizeAnchorY = wy;
      guides.push({
        kind: 'h',
        x1Pt: 0,
        y1Pt: hMatch.guidePosPt,
        x2Pt: pageWidthPt,
        y2Pt: hMatch.guidePosPt,
        ...(hMatch.printMarginEdge
          ? { isPrintMargin: true, printMarginEdge: hMatch.printMarginEdge }
          : {}),
      });
    }
  }

  nextX = Math.max(0, Math.min(pageWidthPt - wPt, nextX));
  nextY = Math.max(0, Math.min(pageHeightPt - hPt, nextY));

  return { xPt: nextX, yPt: nextY, guides, resizeAnchorX, resizeAnchorY };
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
      annot.type === 'form-dropdown' ||
      annot.type === 'form-listbox' ||
      annot.type === 'form-button' ||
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
      const twPadPt =
        annot.type === 'typewriter' ? getTypewriterPaddingPt(annot.style) : 0;
      const twTopTrimPt =
        annot.type === 'typewriter'
          ? getTypewriterTopTrimPt(
              annot.style?.fontSize || 12,
              annot.style?.lineHeight,
              annot.style?.fontFamily,
              annot.style?.fontWeight,
              annot.style?.fontStyle
            ) * twFitScale
          : 0;
      const baselineOffsetPt =
        twBorderPt +
        twPadPt +
        getTypewriterBaselineOffsetPt(
          fontSizePt,
          annot.style?.lineHeight,
          annot.style?.fontFamily,
          annot.style?.fontWeight,
          annot.style?.fontStyle
        ) -
        twTopTrimPt +
        (annot.style?.spaceBefore ?? 0) * twFitScale;
      const baselineYPt = yPt + baselineOffsetPt;
      const ascenderYPt = annot.type === 'textbox' ? vY : yPt;
      const descenderYPt = annot.type === 'textbox' ? vY + vH : yPt + hPt;

      let effLeftPt = annot.type === 'textbox' ? vX : xPt;
      let effRightPt = annot.type === 'textbox' ? vX + vW : xPt + wPt;

      // For placed typewriter boxes, align left and right snap edges to actual rendered text bounds
      if (annot.type === 'typewriter' && (annot.text || '').length > 0) {
        const align = annot.style?.textAlign || annot.textAlign || 'left';
        const sideInsetPt = twBorderPt + twPadPt;
        const indentPt = (annot.style?.textIndentLevel ?? 0) * 14 * twFitScale;
        const padLeftPt = sideInsetPt + indentPt;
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
        const innerAvailW = Math.max(4, wPt - sideInsetPt * 2 - indentPt);
        const clampedTextW = Math.min(Math.max(4, measuredW), innerAvailW);
        if (align === 'center') {
          const midPt = xPt + wPt / 2;
          effLeftPt = Math.max(xPt + sideInsetPt, midPt - clampedTextW / 2);
          effRightPt = Math.min(xPt + wPt - sideInsetPt, midPt + clampedTextW / 2);
        } else if (align === 'right') {
          effRightPt = Math.max(xPt + sideInsetPt, xPt + wPt - sideInsetPt);
          effLeftPt = Math.max(xPt + sideInsetPt, effRightPt - clampedTextW);
        } else {
          effLeftPt = Math.min(xPt + wPt - sideInsetPt, xPt + padLeftPt);
          effRightPt = Math.min(xPt + wPt - sideInsetPt, effLeftPt + clampedTextW);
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

/**
 * Injects the active page's 4 printable margin lines into snap targets when
 * `snapToPrintMargins` is enabled (and Ctrl bypass is not held).
 */
export function augmentSnapTargetsWithPrintMargins(
  baseTargets: PageSnapTargets,
  pageWidthPt: number,
  pageHeightPt: number,
  marginsPt: PrintMarginSidesIn | null | undefined,
  enabled: boolean
): PageSnapTargets {
  if (!enabled || !marginsPt || pageWidthPt <= 0 || pageHeightPt <= 0) {
    return baseTargets;
  }

  const leftPt = Math.max(0, Math.min(pageWidthPt, marginsPt.left));
  const rightPt = Math.max(0, Math.min(pageWidthPt, marginsPt.right));
  const topPt = Math.max(0, Math.min(pageHeightPt, marginsPt.top));
  const bottomPt = Math.max(0, Math.min(pageHeightPt, marginsPt.bottom));

  const rightX = Math.max(0, pageWidthPt - rightPt);
  const bottomY = Math.max(0, pageHeightPt - bottomPt);

  const marginLines: VectorLineSnapTarget[] = [];

  if (leftPt > 0 && leftPt < pageWidthPt) {
    marginLines.push({
      orientation: 'v',
      posPt: leftPt,
      startPt: 0,
      endPt: pageHeightPt,
      source: 'vector',
      origin: 'print-margin',
      printMarginEdge: 'left',
      thicknessPt: 0,
    });
  }
  if (rightPt > 0 && rightX > 0 && rightX < pageWidthPt && Math.abs(rightX - leftPt) > 0.5) {
    marginLines.push({
      orientation: 'v',
      posPt: rightX,
      startPt: 0,
      endPt: pageHeightPt,
      source: 'vector',
      origin: 'print-margin',
      printMarginEdge: 'right',
      thicknessPt: 0,
    });
  }
  if (topPt > 0 && topPt < pageHeightPt) {
    marginLines.push({
      orientation: 'h',
      posPt: topPt,
      startPt: 0,
      endPt: pageWidthPt,
      source: 'vector',
      origin: 'print-margin',
      printMarginEdge: 'top',
      thicknessPt: 0,
    });
  }
  if (bottomPt > 0 && bottomY > 0 && bottomY < pageHeightPt && Math.abs(bottomY - topPt) > 0.5) {
    marginLines.push({
      orientation: 'h',
      posPt: bottomY,
      startPt: 0,
      endPt: pageWidthPt,
      source: 'vector',
      origin: 'print-margin',
      printMarginEdge: 'bottom',
      thicknessPt: 0,
    });
  }

  if (marginLines.length === 0) return baseTargets;

  return {
    textLines: baseTargets.textLines,
    textChunks: baseTargets.textChunks,
    vectorLines: [...baseTargets.vectorLines, ...marginLines],
  };
}

/**
 * Extracts unique print margin edges currently snapped in a guide list.
 */
export function extractSnappedPrintMarginEdges(guides: SnapGuideLine[]): PrintMarginEdge[] {
  if (!guides || guides.length === 0) return [];
  const edges: PrintMarginEdge[] = [];
  for (const g of guides) {
    if (g.isPrintMargin && g.printMarginEdge && !edges.includes(g.printMarginEdge)) {
      edges.push(g.printMarginEdge);
    }
  }
  return edges;
}

/**
 * Checks whether an object's bounding box (or point) is within snap proximity of any of
 * the 4 active print margin lines. Used to latch the reveal-and-hold amber overlay.
 */
export function detectPrintMarginProximity(params: {
  xMinPt: number;
  yMinPt: number;
  xMaxPt: number;
  yMaxPt: number;
  pageWidthPt: number;
  pageHeightPt: number;
  marginsPt: PrintMarginSidesIn | null | undefined;
  scale: number;
  proximity?: SnapProximitySettings;
  enabled: boolean;
}): { nearPrintMargin: boolean; nearEdges: PrintMarginEdge[] } {
  const {
    xMinPt,
    yMinPt,
    xMaxPt,
    yMaxPt,
    pageWidthPt,
    pageHeightPt,
    marginsPt,
    scale,
    proximity = DEFAULT_SNAP_PROXIMITY,
    enabled,
  } = params;

  if (!enabled || !marginsPt || pageWidthPt <= 0 || pageHeightPt <= 0) {
    return { nearPrintMargin: false, nearEdges: [] };
  }

  const thresholdPt =
    resolveEffectiveSnapThresholdPt(proximity.lineSnapRadiusPx, scale, MAX_LINE_SNAP_PAPER_PT) *
    1.25;
  const nearEdges: PrintMarginEdge[] = [];

  const leftPt = Math.max(0, marginsPt.left);
  const rightPt = Math.max(0, marginsPt.right);
  const topPt = Math.max(0, marginsPt.top);
  const bottomPt = Math.max(0, marginsPt.bottom);

  const rightX = pageWidthPt - rightPt;
  const bottomY = pageHeightPt - bottomPt;

  if (
    leftPt > 0 &&
    (Math.abs(xMinPt - leftPt) <= thresholdPt || Math.abs(xMaxPt - leftPt) <= thresholdPt)
  ) {
    nearEdges.push('left');
  }
  if (
    rightPt > 0 &&
    (Math.abs(xMaxPt - rightX) <= thresholdPt || Math.abs(xMinPt - rightX) <= thresholdPt)
  ) {
    nearEdges.push('right');
  }
  if (
    topPt > 0 &&
    (Math.abs(yMinPt - topPt) <= thresholdPt || Math.abs(yMaxPt - topPt) <= thresholdPt)
  ) {
    nearEdges.push('top');
  }
  if (
    bottomPt > 0 &&
    (Math.abs(yMaxPt - bottomY) <= thresholdPt || Math.abs(yMinPt - bottomY) <= thresholdPt)
  ) {
    nearEdges.push('bottom');
  }

  return { nearPrintMargin: nearEdges.length > 0, nearEdges };
}

export interface MultiAnnotationSnapVerticalEdge {
  posPt: number;
  refYMinPt: number;
  refYMaxPt: number;
  useLineSnap: boolean;
  useUnderscoreLines: boolean;
  useTextEdges: boolean;
  thicknessOffsetPt: number;
  printMarginInsetPt?: number;
}

export interface MultiAnnotationSnapHorizontalEdge {
  posPt: number;
  refXMinPt: number;
  refXMaxPt: number;
  kind: 'standard' | 'typewriter-baseline' | 'stamp-writing-line';
  useBaseline: boolean;
  useBelowText: boolean;
  useTopOfText: boolean;
  useLineSnap: boolean;
  useHorizontalLines: boolean;
  useUnderscoreLines: boolean;
  thicknessOffsetPt: number;
  printMarginInsetPt?: number;
  fontSizePt?: number;
  fontFamily?: string;
  fontWeight?: string;
  fontStyle?: string;
  lineHeight?: number;
}

/**
 * Multi-annotation cursor-paste snap solver:
 * Evaluates ONLY the 4 outermost tool-native edges of the group
 * (leftmost vertical, rightmost vertical, topmost horizontal, bottommost horizontal)
 * so dense multi-item selections stay calm and never jitter on internal edges while
 * outer items still snap faithfully by their own tool rules (e.g. typewriter baseline,
 * rectangle/textbox border centerlines, stamp writing line, or line endpoints).
 */
export function solveMultiAnnotationOuterEdgesSnap(params: {
  verticalEdges: MultiAnnotationSnapVerticalEdge[];
  horizontalEdges: MultiAnnotationSnapHorizontalEdge[];
  pageWidthPt: number;
  pageHeightPt: number;
  scale: number;
  targets: PageSnapTargets;
  proximity?: SnapProximitySettings;
  snapOffsetSettings?: SnapOffsetSettings;
  visibleBoundsPt?: VisibleBoundsPt;
}): { snapDxPt: number; snapDyPt: number; guides: SnapGuideLine[] } {
  const {
    verticalEdges,
    horizontalEdges,
    pageWidthPt,
    pageHeightPt,
    scale,
    targets,
    proximity = DEFAULT_SNAP_PROXIMITY,
    snapOffsetSettings = DEFAULT_SNAP_OFFSET_SETTINGS,
    visibleBoundsPt,
  } = params;

  const textThresholdPt = resolveEffectiveSnapThresholdPt(
    proximity.textLineRadiusPx,
    scale,
    MAX_TEXT_LINE_SNAP_PAPER_PT
  );
  const lineThresholdPt = resolveEffectiveSnapThresholdPt(
    proximity.lineSnapRadiusPx,
    scale,
    MAX_LINE_SNAP_PAPER_PT
  );
  const textEdgeThresholdPt = resolveEffectiveSnapThresholdPt(
    proximity.textEdgeRadiusPx,
    scale,
    MAX_TEXT_EDGE_SNAP_PAPER_PT
  );
  const lineExtensionReachPt = proximity.lineExtensionReachPt;
  const guides: SnapGuideLine[] = [];

  // 1. Pick ONLY the 2 outermost vertical edges (leftmost & rightmost)
  let leftmostV: MultiAnnotationSnapVerticalEdge | null = null;
  let rightmostV: MultiAnnotationSnapVerticalEdge | null = null;
  for (const edge of verticalEdges) {
    if (!leftmostV || edge.posPt < leftmostV.posPt) leftmostV = edge;
    if (!rightmostV || edge.posPt > rightmostV.posPt) rightmostV = edge;
  }

  const outerVEdges: MultiAnnotationSnapVerticalEdge[] = [];
  if (leftmostV) outerVEdges.push(leftmostV);
  if (rightmostV && rightmostV !== leftmostV) outerVEdges.push(rightmostV);

  let snapDxPt = 0;
  let bestV: {
    distPt: number;
    dxPt: number;
    guide: SnapGuideLine;
  } | null = null;

  for (const edge of outerVEdges) {
    if (!edge.useLineSnap && !edge.useTextEdges) continue;
    const match = findBestVerticalTarget({
      candidateXPt: edge.posPt,
      refYMinPt: edge.refYMinPt,
      refYMaxPt: edge.refYMaxPt,
      targets,
      lineThresholdPt,
      textEdgeThresholdPt,
      lineExtensionReachPt,
      useLineSnap: edge.useLineSnap,
      useUnderscoreLines: edge.useUnderscoreLines,
      useTextEdges: edge.useTextEdges,
      thicknessOffsetPt: edge.thicknessOffsetPt,
      printMarginInsetPt: edge.printMarginInsetPt ?? 0,
      visibleBoundsPt,
    });
    if (match && (!bestV || match.distPt < bestV.distPt)) {
      bestV = {
        distPt: match.distPt,
        dxPt: match.snappedPt - edge.posPt,
        guide: {
          kind: 'v',
          x1Pt: match.guidePosPt,
          y1Pt: 0,
          x2Pt: match.guidePosPt,
          y2Pt: pageHeightPt,
          ...(match.printMarginEdge
            ? { isPrintMargin: true, printMarginEdge: match.printMarginEdge }
            : {}),
        },
      };
    }
  }

  if (bestV) {
    snapDxPt = bestV.dxPt;
    guides.push(bestV.guide);
  }

  // 2. Pick ONLY the 2 outermost horizontal edges (topmost & bottommost)
  let topmostH: MultiAnnotationSnapHorizontalEdge | null = null;
  let bottommostH: MultiAnnotationSnapHorizontalEdge | null = null;
  for (const edge of horizontalEdges) {
    if (!topmostH || edge.posPt < topmostH.posPt) topmostH = edge;
    if (!bottommostH || edge.posPt > bottommostH.posPt) bottommostH = edge;
  }

  const outerHEdges: MultiAnnotationSnapHorizontalEdge[] = [];
  if (topmostH) outerHEdges.push(topmostH);
  if (bottommostH && bottommostH !== topmostH) outerHEdges.push(bottommostH);

  let snapDyPt = 0;
  let bestH: {
    distPt: number;
    dyPt: number;
    guide: SnapGuideLine;
  } | null = null;

  const twOffsets = snapOffsetSettings.typewriter || DEFAULT_SNAP_OFFSET_SETTINGS.typewriter;
  const sigOffsets = snapOffsetSettings.signature || DEFAULT_SNAP_OFFSET_SETTINGS.signature;

  for (const edge of outerHEdges) {
    const shiftedXMin = edge.refXMinPt + snapDxPt;
    const shiftedXMax = edge.refXMaxPt + snapDxPt;

    if (edge.kind === 'typewriter-baseline') {
      const fontSizePt = Math.max(4, edge.fontSizePt ?? 12);
      const lineHeight = Math.max(0.8, edge.lineHeight ?? 1);
      const singleLineHeightPt = fontSizePt * lineHeight;
      const autoVectorOffsetPt =
        getFontDescentPt(fontSizePt, edge.fontFamily, edge.fontWeight, edge.fontStyle) / 3;

      let matchedRuleLine = false;
      if (edge.useBaseline || edge.useHorizontalLines) {
        let bestLineScore = Infinity;
        let bestLineCandidate: {
          distPt: number;
          dyPt: number;
          guide: SnapGuideLine;
        } | null = null;

        for (const vl of targets.vectorLines) {
          if (vl.orientation !== 'h' || vl.origin === 'print-margin') continue;
          if (!isTargetWithinVisibleBounds(vl.startPt, vl.posPt, vl.endPt, vl.posPt, visibleBoundsPt)) {
            continue;
          }
          if (
            shiftedXMax < vl.startPt - lineExtensionReachPt ||
            shiftedXMin > vl.endPt + lineExtensionReachPt
          ) {
            continue;
          }
          const inside = shiftedXMax >= vl.startPt - 2 && shiftedXMin <= vl.endPt + 2;
          const distOut = Math.max(0, vl.startPt - shiftedXMax, shiftedXMin - vl.endPt);
          const rangePenalty = inside ? 0 : 2 + distOut * 0.25;

          const thickness = vl.thicknessPt || (vl.origin === 'line-equiv-text' ? 1.5 : 1);
          const topEdgeY = vl.posPt - thickness / 2;
          const isUnderscoreLine = vl.origin === 'line-equiv-text' && vl.baselineYPt !== undefined;
          const adjBaselineY = isUnderscoreLine
            ? null
            : resolveAdjacentLabelBaselineForVectorLine(vl, targets.textLines);
          const expectedBaselineY = isUnderscoreLine
            ? vl.baselineYPt! - (singleLineHeightPt * twOffsets.underscoreOffsetPct) / 100
            : adjBaselineY !== null
              ? adjBaselineY - (singleLineHeightPt * twOffsets.vectorOffsetPct) / 100
              : topEdgeY - autoVectorOffsetPt - (singleLineHeightPt * twOffsets.vectorOffsetPct) / 100;
          const visualGuideY = isUnderscoreLine ? vl.baselineYPt! : topEdgeY;

          if (edge.useBaseline) {
            const dy = Math.abs(edge.posPt - expectedBaselineY);
            if (dy <= lineThresholdPt && dy + rangePenalty < bestLineScore) {
              bestLineScore = dy + rangePenalty;
              bestLineCandidate = {
                distPt: dy,
                dyPt: expectedBaselineY - edge.posPt,
                guide: {
                  kind: 'target-line',
                  x1Pt: vl.startPt,
                  y1Pt: visualGuideY,
                  x2Pt: vl.endPt,
                  y2Pt: visualGuideY,
                },
              };
            }
          }
          if (edge.useHorizontalLines) {
            const dy = Math.abs(edge.posPt - topEdgeY);
            if (dy <= lineThresholdPt && dy + rangePenalty < bestLineScore - 1e-4) {
              bestLineScore = dy + rangePenalty;
              bestLineCandidate = {
                distPt: dy,
                dyPt: topEdgeY - edge.posPt,
                guide: {
                  kind: 'target-line',
                  x1Pt: vl.startPt,
                  y1Pt: topEdgeY,
                  x2Pt: vl.endPt,
                  y2Pt: topEdgeY,
                },
              };
            }
          }
        }

        if (bestLineCandidate) {
          matchedRuleLine = true;
          if (!bestH || bestLineCandidate.distPt < bestH.distPt) {
            bestH = bestLineCandidate;
          }
        }
      }

      if (!matchedRuleLine && (edge.useBaseline || edge.useBelowText || edge.useTopOfText)) {
        const match = findBestHorizontalTarget({
          candidateYPt: edge.posPt,
          refXMinPt: shiftedXMin,
          refXMaxPt: shiftedXMax,
          targets,
          textThresholdPt,
          lineThresholdPt,
          textBandReachPt: proximity.textBandReachPt,
          lineExtensionReachPt,
          useBaseline: edge.useBaseline,
          useBelowText: edge.useBelowText,
          useTopOfText: edge.useTopOfText,
          useLineSnap: false,
          useUnderscoreLines: false,
          thicknessOffsetPt: edge.thicknessOffsetPt,
          printMarginInsetPt: edge.printMarginInsetPt ?? 0,
          baselineExtraRatio: 0,
          visibleBoundsPt,
        });
        if (match && (!bestH || match.distPt < bestH.distPt)) {
          bestH = {
            distPt: match.distPt,
            dyPt: match.snappedPt - edge.posPt,
            guide: {
              kind: 'h',
              x1Pt: 0,
              y1Pt: match.guidePosPt,
              x2Pt: pageWidthPt,
              y2Pt: match.guidePosPt,
              ...(match.printMarginEdge
                ? { isPrintMargin: true, printMarginEdge: match.printMarginEdge }
                : {}),
            },
          };
        }
      }
      continue;
    }

    if (edge.kind === 'stamp-writing-line') {
      let matchedRuleLine = false;
      if (edge.useBaseline || edge.useHorizontalLines) {
        let bestLineScore = Infinity;
        let bestLineCandidate: {
          distPt: number;
          dyPt: number;
          guide: SnapGuideLine;
        } | null = null;
        for (const vl of targets.vectorLines) {
          if (vl.orientation !== 'h' || vl.origin === 'print-margin') continue;
          if (!isTargetWithinVisibleBounds(vl.startPt, vl.posPt, vl.endPt, vl.posPt, visibleBoundsPt)) {
            continue;
          }
          if (
            shiftedXMax < vl.startPt - lineExtensionReachPt ||
            shiftedXMin > vl.endPt + lineExtensionReachPt
          ) {
            continue;
          }
          const inside = shiftedXMax >= vl.startPt - 2 && shiftedXMin <= vl.endPt + 2;
          const distOut = Math.max(0, vl.startPt - shiftedXMax, shiftedXMin - vl.endPt);
          const rangePenalty = inside ? 0 : 2 + distOut * 0.25;

          const thickness = vl.thicknessPt || (vl.origin === 'line-equiv-text' ? 1.5 : 1);
          const topEdgeY = vl.posPt - thickness / 2;
          const isUnderscoreLine = vl.origin === 'line-equiv-text' && vl.baselineYPt !== undefined;
          const expectedWritingY = isUnderscoreLine
            ? vl.baselineYPt! - (SIGNATURE_REF_TEXT_HEIGHT_PT * sigOffsets.underscoreOffsetPct) / 100
            : topEdgeY - (SIGNATURE_REF_TEXT_HEIGHT_PT * sigOffsets.vectorOffsetPct) / 100;
          const visualGuideY = isUnderscoreLine ? vl.baselineYPt! : topEdgeY;

          if (edge.useBaseline) {
            const dy = Math.abs(edge.posPt - expectedWritingY);
            if (dy <= lineThresholdPt && dy + rangePenalty < bestLineScore) {
              bestLineScore = dy + rangePenalty;
              bestLineCandidate = {
                distPt: dy,
                dyPt: expectedWritingY - edge.posPt,
                guide: {
                  kind: 'target-line',
                  x1Pt: vl.startPt,
                  y1Pt: visualGuideY,
                  x2Pt: vl.endPt,
                  y2Pt: visualGuideY,
                },
              };
            }
          }
          if (edge.useHorizontalLines) {
            const dy = Math.abs(edge.posPt - topEdgeY);
            if (dy <= lineThresholdPt && dy + rangePenalty < bestLineScore - 1e-4) {
              bestLineScore = dy + rangePenalty;
              bestLineCandidate = {
                distPt: dy,
                dyPt: topEdgeY - edge.posPt,
                guide: {
                  kind: 'target-line',
                  x1Pt: vl.startPt,
                  y1Pt: topEdgeY,
                  x2Pt: vl.endPt,
                  y2Pt: topEdgeY,
                },
              };
            }
          }
        }
        if (bestLineCandidate) {
          matchedRuleLine = true;
          if (!bestH || bestLineCandidate.distPt < bestH.distPt) {
            bestH = bestLineCandidate;
          }
        }
      }

      if (!matchedRuleLine && (edge.useBaseline || edge.useBelowText || edge.useTopOfText)) {
        const match = findBestHorizontalTarget({
          candidateYPt: edge.posPt,
          refXMinPt: shiftedXMin,
          refXMaxPt: shiftedXMax,
          targets,
          textThresholdPt,
          lineThresholdPt,
          textBandReachPt: proximity.textBandReachPt,
          lineExtensionReachPt,
          useBaseline: edge.useBaseline,
          useBelowText: edge.useBelowText,
          useTopOfText: edge.useTopOfText,
          useLineSnap: false,
          useUnderscoreLines: false,
          thicknessOffsetPt: 0,
          baselineExtraRatio: 0,
          visibleBoundsPt,
        });
        if (match && (!bestH || match.distPt < bestH.distPt)) {
          bestH = {
            distPt: match.distPt,
            dyPt: match.snappedPt - edge.posPt,
            guide: {
              kind: 'h',
              x1Pt: 0,
              y1Pt: match.guidePosPt,
              x2Pt: pageWidthPt,
              y2Pt: match.guidePosPt,
              ...(match.printMarginEdge
                ? { isPrintMargin: true, printMarginEdge: match.printMarginEdge }
                : {}),
            },
          };
        }
      }
      continue;
    }

    // Standard border centerline / endpoint edge
    if (!edge.useLineSnap && !edge.useBaseline && !edge.useBelowText && !edge.useTopOfText) {
      continue;
    }
    const match = findBestHorizontalTarget({
      candidateYPt: edge.posPt,
      refXMinPt: shiftedXMin,
      refXMaxPt: shiftedXMax,
      targets,
      textThresholdPt,
      lineThresholdPt,
      textBandReachPt: proximity.textBandReachPt,
      lineExtensionReachPt,
      useBaseline: edge.useBaseline,
      useBelowText: edge.useBelowText,
      useTopOfText: edge.useTopOfText,
      useLineSnap: edge.useLineSnap,
      useUnderscoreLines: edge.useUnderscoreLines,
      thicknessOffsetPt: edge.thicknessOffsetPt,
      printMarginInsetPt: edge.printMarginInsetPt ?? 0,
      visibleBoundsPt,
    });
    if (match && (!bestH || match.distPt < bestH.distPt)) {
      bestH = {
        distPt: match.distPt,
        dyPt: match.snappedPt - edge.posPt,
        guide: {
          kind: 'h',
          x1Pt: 0,
          y1Pt: match.guidePosPt,
          x2Pt: pageWidthPt,
          y2Pt: match.guidePosPt,
          ...(match.printMarginEdge
            ? { isPrintMargin: true, printMarginEdge: match.printMarginEdge }
            : {}),
        },
      };
    }
  }

  if (bestH) {
    snapDyPt = bestH.dyPt;
    guides.push(bestH.guide);
  }

  return { snapDxPt, snapDyPt, guides };
}


