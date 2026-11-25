import {
  AnnotationStyle,
  LineCapAlign,
  LineCapLinkSettings,
  LineCapListConfig,
  LineCapStyle,
  MeasureSettings,
  MeasureTextRotationMode,
  PdfAnnotation,
  ToolCapLinkSettingsMap,
  ToolId,
  ToolLineCapListMap,
} from '../types/pdf';

export const DEFAULT_MEASURE_SETTINGS: MeasureSettings = {
  displayMode: 'decimal',
  fractionPrecision: '16',
  fontSize: 12,
  pdfFontSize: 12,
  screenFontSize: 12,
  scaleWithZoom: true,
  textRotationMode: 'line',
  recalculateOnRotate: true,
};

/**
 * Applies a MeasureSettings patch while preserving independent font sizes
 * per zoom mode ("Fixed to PDF" vs "Fixed size on screen").
 */
export function applyMeasureSettingsPatch(
  base: MeasureSettings,
  patch: Partial<MeasureSettings>
): MeasureSettings {
  const prevScaleWithZoom = base.scaleWithZoom;
  let pdfFontSize = base.pdfFontSize ?? (prevScaleWithZoom ? base.fontSize : 12);
  let screenFontSize = base.screenFontSize ?? (!prevScaleWithZoom ? base.fontSize : 12);

  const nextScaleWithZoom =
    patch.scaleWithZoom !== undefined ? patch.scaleWithZoom : prevScaleWithZoom;

  if (patch.fontSize !== undefined) {
    if (nextScaleWithZoom) {
      pdfFontSize = patch.fontSize;
    } else {
      screenFontSize = patch.fontSize;
    }
  }

  const nextFontSize = nextScaleWithZoom ? pdfFontSize : screenFontSize;

  return {
    ...base,
    ...patch,
    scaleWithZoom: nextScaleWithZoom,
    pdfFontSize,
    screenFontSize,
    fontSize: nextFontSize,
  };
}

export const DEFAULT_CAP_LINK_SETTINGS: LineCapLinkSettings = {
  linked: true,
  linkCapType: true,
  linkCapAlign: true,
  ribbonButtonAction: 'both' as const,
};

export const INITIAL_TOOL_CAP_LINK_SETTINGS: ToolCapLinkSettingsMap = {
  line: { ...DEFAULT_CAP_LINK_SETTINGS },
  distance: { ...DEFAULT_CAP_LINK_SETTINGS },
  arrow: {
    linked: false,
    linkCapType: false,
    linkCapAlign: false,
    ribbonButtonAction: 'both',
  },
};

export function getCapLinkSettingsForTool(
  map: ToolCapLinkSettingsMap,
  tool: ToolId | null | undefined
): LineCapLinkSettings {
  if (tool && map[tool]) {
    return map[tool]!;
  }
  if (tool && INITIAL_TOOL_CAP_LINK_SETTINGS[tool]) {
    return INITIAL_TOOL_CAP_LINK_SETTINGS[tool]!;
  }
  return DEFAULT_CAP_LINK_SETTINGS;
}

export function getEffectiveAnnotStartCap(
  annot: Pick<PdfAnnotation, 'type' | 'style'>
): LineCapStyle {
  return annot.style.lineStartCap ?? (annot.type === 'distance' ? 'half-stroke' : 'none');
}

export function getEffectiveAnnotEndCap(
  annot: Pick<PdfAnnotation, 'type' | 'style'>
): LineCapStyle {
  return (
    annot.style.lineEndCap ??
    (annot.type === 'arrow' ? 'closed-arrow' : annot.type === 'distance' ? 'half-stroke' : 'none')
  );
}

export function expandCapPatchWithLink(
  patch: Partial<AnnotationStyle>,
  linkSettings: LineCapLinkSettings,
  fromPreset?: boolean
): Partial<AnnotationStyle> {
  const effPatch = { ...patch };
  if (!fromPreset) {
    if (linkSettings.linkCapType) {
      if (effPatch.lineStartCap !== undefined && effPatch.lineEndCap === undefined) {
        effPatch.lineEndCap = effPatch.lineStartCap;
      } else if (effPatch.lineEndCap !== undefined && effPatch.lineStartCap === undefined) {
        effPatch.lineStartCap = effPatch.lineEndCap;
      }
    }
    if (linkSettings.linkCapAlign) {
      if (effPatch.lineStartCapAlign !== undefined && effPatch.lineEndCapAlign === undefined) {
        effPatch.lineEndCapAlign = effPatch.lineStartCapAlign;
      } else if (effPatch.lineEndCapAlign !== undefined && effPatch.lineStartCapAlign === undefined) {
        effPatch.lineStartCapAlign = effPatch.lineEndCapAlign;
      }
    }
  }
  return effPatch;
}

export const ALL_LINE_CAP_STYLES: LineCapStyle[] = [
  'none',
  'closed-arrow',
  'open-arrow',
  'stealth-arrow',
  'reverse-closed-arrow',
  'reverse-open-arrow',
  'reverse-stealth-arrow',
  'dot',
  'open-dot',
  'square',
  'diamond',
  'tick',
  'arch-slash',
  'half-stroke',
];

export const MEASURE_LINE_CAP_ORDER: LineCapStyle[] = [
  'none',
  'half-stroke',
  'arch-slash',
  'tick',
  'closed-arrow',
  'open-arrow',
  'stealth-arrow',
  'reverse-closed-arrow',
  'reverse-open-arrow',
  'reverse-stealth-arrow',
  'dot',
  'open-dot',
  'square',
  'diamond',
];

export const DEFAULT_LINE_CAP_VISIBLE: Record<LineCapStyle, boolean> = {
  none: true,
  'closed-arrow': true,
  'open-arrow': true,
  'stealth-arrow': true,
  'reverse-closed-arrow': false,
  'reverse-open-arrow': false,
  'reverse-stealth-arrow': false,
  dot: true,
  'open-dot': true,
  square: true,
  diamond: true,
  tick: true,
  'arch-slash': true,
  'half-stroke': true,
};

export function createDefaultLineCapListConfig(tool?: ToolId): LineCapListConfig {
  return {
    order: tool === 'distance' ? [...MEASURE_LINE_CAP_ORDER] : [...ALL_LINE_CAP_STYLES],
    visible: { ...DEFAULT_LINE_CAP_VISIBLE },
  };
}

export function getLineCapListConfigForTool(
  map: ToolLineCapListMap,
  tool: ToolId | null | undefined
): LineCapListConfig {
  const defaultOrder = tool === 'distance' ? MEASURE_LINE_CAP_ORDER : ALL_LINE_CAP_STYLES;
  const raw = tool && map[tool] ? map[tool]! : createDefaultLineCapListConfig(tool ?? undefined);
  const seen = new Set<LineCapStyle>();
  const order: LineCapStyle[] = [];
  for (const cap of raw.order || []) {
    if (ALL_LINE_CAP_STYLES.includes(cap) && !seen.has(cap)) {
      seen.add(cap);
      order.push(cap);
    }
  }
  for (const cap of defaultOrder) {
    if (!seen.has(cap)) {
      order.push(cap);
    }
  }
  const visible = { ...DEFAULT_LINE_CAP_VISIBLE };
  for (const cap of ALL_LINE_CAP_STYLES) {
    if (raw.visible && typeof raw.visible[cap] === 'boolean') {
      visible[cap] = raw.visible[cap];
    }
  }
  return { order, visible };
}

export const DEFAULT_SYMBOL_ALIGNMENTS: Record<LineCapStyle, LineCapAlign> = {
  none: 'center',
  'closed-arrow': 'edge',
  'open-arrow': 'edge',
  'stealth-arrow': 'edge',
  'reverse-closed-arrow': 'edge',
  'reverse-open-arrow': 'edge',
  'reverse-stealth-arrow': 'edge',
  dot: 'center',
  'open-dot': 'center',
  square: 'center',
  diamond: 'center',
  tick: 'center',
  'arch-slash': 'center',
  'half-stroke': 'edge',
};

export function getDefaultCapAlign(cap: LineCapStyle | undefined): LineCapAlign | undefined {
  if (!cap || cap === 'none') return undefined;
  switch (cap) {
    case 'closed-arrow':
    case 'open-arrow':
    case 'stealth-arrow':
    case 'reverse-closed-arrow':
    case 'reverse-open-arrow':
    case 'reverse-stealth-arrow':
    case 'half-stroke':
      return 'edge';
    case 'dot':
    case 'open-dot':
    case 'square':
    case 'diamond':
    case 'tick':
    case 'arch-slash':
      return 'center';
    default:
      return 'center';
  }
}

export function resolveCapAlign(
  cap: LineCapStyle | undefined,
  align: LineCapAlign | undefined
): LineCapAlign {
  if (align === 'center' || align === 'edge') return align;
  return getDefaultCapAlign(cap) || 'center';
}

export interface CapMetrics {
  sw: number;
  capSw: number;
  arrowLen: number;
  arrowHalfW: number;
  dotR: number;
  openDotR: number;
  openDotSw: number;
  squareSide: number;
  diamondHalfLen: number;
  diamondHalfW: number;
  tickHalfLen: number;
  archHalfSpan: number;
}

export function getCapMetrics(strokeWidth: number, scale = 1): CapMetrics {
  const sw = Math.max(1, strokeWidth || 2);
  const arrowLen = Math.max(8, sw * 3.5);
  const diamondHalfLen = Math.max(4.5, sw * 1.8);
  return {
    sw: sw * scale,
    capSw: Math.max(1.5, sw) * scale,
    arrowLen: arrowLen * scale,
    arrowHalfW: arrowLen * 0.48 * scale,
    dotR: Math.max(3.2, sw * 1.35) * scale,
    openDotR: Math.max(3, sw * 1.25) * scale,
    openDotSw: Math.max(1.5, sw * 0.85) * scale,
    squareSide: Math.max(6, sw * 2.4) * scale,
    diamondHalfLen: diamondHalfLen * scale,
    diamondHalfW: diamondHalfLen * 0.75 * scale,
    tickHalfLen: Math.max(6, sw * 2.5) * scale,
    archHalfSpan: Math.max(6, sw * 2.5) * scale,
  };
}

/**
 * Computes longitudinal pullback distance along the inward line vector when Edge mode is active
 * so the underlying stroke never protrudes past the cap tip or bleeds through hollow markers.
 */
export function getCapPullback(
  cap: LineCapStyle | undefined,
  align: LineCapAlign | undefined,
  strokeWidth: number,
  scale = 1
): number {
  if (!cap || cap === 'none') return 0;
  const resolved = resolveCapAlign(cap, align);
  if (resolved !== 'edge') return 0;

  const m = getCapMetrics(strokeWidth, scale);
  switch (cap) {
    case 'closed-arrow':
      return m.arrowLen;
    case 'open-arrow':
      return Math.min(m.arrowLen * 0.45, m.capSw * 1.15);
    case 'stealth-arrow':
      return m.arrowLen * 0.72;
    case 'reverse-closed-arrow':
      return m.arrowLen;
    case 'reverse-open-arrow':
      return Math.max(0, m.arrowLen - m.capSw * 0.35);
    case 'reverse-stealth-arrow':
      return m.arrowLen * 1.12;
    case 'dot':
      return m.dotR * 2;
    case 'open-dot':
      return m.openDotR * 2 + m.openDotSw * 0.5;
    case 'square':
      return m.squareSide;
    case 'diamond':
      return m.diamondHalfLen;
    case 'tick':
    case 'half-stroke':
      return m.capSw * 0.5;
    case 'arch-slash':
      return (m.capSw * Math.sqrt(2)) / 2;
    default:
      return 0;
  }
}

export function computeClippedLineEndpoints(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  startCap: LineCapStyle | undefined,
  startAlign: LineCapAlign | undefined,
  endCap: LineCapStyle | undefined,
  endAlign: LineCapAlign | undefined,
  strokeWidth: number,
  scale = 1
): { sx1: number; sy1: number; sx2: number; sy2: number } {
  const len = Math.hypot(x2 - x1, y2 - y1);
  if (len <= 0.001) {
    return { sx1: x1, sy1: y1, sx2: x2, sy2: y2 };
  }
  const pullStart = getCapPullback(startCap, startAlign, strokeWidth, scale);
  const pullEnd = getCapPullback(endCap, endAlign, strokeWidth, scale);
  const totalPull = pullStart + pullEnd;
  if (totalPull <= 0) {
    return { sx1: x1, sy1: y1, sx2: x2, sy2: y2 };
  }
  const ux = (x2 - x1) / len;
  const uy = (y2 - y1) / len;
  const factor = totalPull >= len * 0.98 ? (len * 0.98) / totalPull : 1;
  return {
    sx1: x1 + ux * pullStart * factor,
    sy1: y1 + uy * pullStart * factor,
    sx2: x2 - ux * pullEnd * factor,
    sy2: y2 - uy * pullEnd * factor,
  };
}

/**
 * Computes clockwise SVG rotation degrees for a Measure annotation text label in screen Y-down coords.
 * - Horizontal lines always read left-to-right (0°).
 * - Angled lines always read left-to-right (-90° < deg < 90°), never upside down.
 * - Perfectly vertical lines read bottom-to-top (-90°).
 * - Upright mode always returns 0°.
 * - If lockedTextAngleDeg is set (from rotating a page while fix-on-rotate is OFF), returns it verbatim.
 */
export function computeMeasureTextAngleDeg(
  x1Screen: number,
  y1Screen: number,
  x2Screen: number,
  y2Screen: number,
  mode: MeasureTextRotationMode,
  lockedTextAngleDeg?: number
): number {
  if (lockedTextAngleDeg !== undefined && Number.isFinite(lockedTextAngleDeg)) {
    return lockedTextAngleDeg;
  }
  if (mode === 'upright') return 0;

  const dx = x2Screen - x1Screen;
  const dy = y2Screen - y1Screen;
  if (Math.hypot(dx, dy) < 1e-4) return 0;
  if (Math.abs(dx) < 0.5) return -90;
  if (Math.abs(dy) < 0.5) return 0;

  let deg = (Math.atan2(dy, dx) * 180) / Math.PI;
  if (deg > 90) deg -= 180;
  else if (deg <= -90) deg += 180;
  return deg;
}
