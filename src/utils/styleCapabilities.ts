import {
  AlignOperation,
  AnnotationStyle,
  AnnotationType,
  FormatPreset,
  LineCapStyle,
  LineStyle,
  PdfAnnotation,
  StyleOverrideKey,
  TextCaseMode,
  TextListType,
  ToolId,
  ToolPresetsMap,
  ToolStyleMap,
} from '../types/pdf';

export const STANDARD_PDF_FONT_HELVETICA = 'Helvetica, Arial, sans-serif';
export const STANDARD_PDF_FONT_TIMES = '"Times New Roman", Times, serif';
export const STANDARD_PDF_FONT_COURIER = '"Courier New", Courier, monospace';

export function normalizeToStandardPdfFontFamily(fontFamily?: string): string {
  const fam = (fontFamily || '').toLowerCase();
  if (fam.includes('times') || fam.includes('georgia') || fam.includes('serif')) {
    if (!fam.includes('sans-serif') && !fam.includes('sans serif')) {
      return STANDARD_PDF_FONT_TIMES;
    }
  }
  if (fam.includes('courier') || fam.includes('mono') || fam.includes('jetbrains')) {
    return STANDARD_PDF_FONT_COURIER;
  }
  return STANDARD_PDF_FONT_HELVETICA;
}

export function extractPrimaryFontFamilyName(fontFamily?: string): string {
  if (!fontFamily) return '';
  const first = fontFamily.split(',')[0]?.trim() || '';
  return first.replace(/^["']+/, '').replace(/["']+$/, '').trim();
}

export function isStandardPdfFontFamily(fontFamily?: string): boolean {
  const raw = (fontFamily || '').trim();
  if (!raw) return true;
  if (
    raw === STANDARD_PDF_FONT_HELVETICA ||
    raw === STANDARD_PDF_FONT_TIMES ||
    raw === STANDARD_PDF_FONT_COURIER
  ) {
    return true;
  }
  const primary = extractPrimaryFontFamilyName(raw).toLowerCase();
  return (
    primary === 'helvetica' ||
    primary === 'times' ||
    primary === 'times new roman' ||
    primary === 'times-roman' ||
    primary === 'courier' ||
    primary === 'courier new'
  );
}

/**
 * Maps a Standard 14 PDF font family (WinAnsi-only) to its metric-compatible
 * system TrueType family for desktop Unicode subset embedding when a run contains
 * non-WinAnsi characters (e.g. >=, <=, arrows, checkmarks, Greek, Cyrillic, CJK).
 */
export function resolveStandardPdfUnicodeFallbackFamily(fontFamily?: string): string {
  const norm = normalizeToStandardPdfFontFamily(fontFamily);
  if (norm === STANDARD_PDF_FONT_TIMES) return 'Times New Roman';
  if (norm === STANDARD_PDF_FONT_COURIER) return 'Courier New';
  return 'Arial';
}

export function resolveAnnotationCssFontFamily(fontFamily?: string): string {
  const raw = (fontFamily || '').trim();
  if (!raw) return STANDARD_PDF_FONT_HELVETICA;
  if (isStandardPdfFontFamily(raw)) {
    return normalizeToStandardPdfFontFamily(raw);
  }
  const primary = extractPrimaryFontFamilyName(raw).replace(/"/g, '').trim();
  if (!primary) return STANDARD_PDF_FONT_HELVETICA;
  const lower = primary.toLowerCase();
  const isMono =
    /\bmono\b|monospace|consolas|menlo|fira code|jetbrains|lucida console|cascadia|source code|inconsolata|\bhack\b|sf mono|monaco|andale|fixedsys/i.test(
      lower
    );
  const isSerif =
    !isMono &&
    !/sans[- ]?serif/i.test(lower) &&
    /times|georgia|garamond|cambria|palatino|baskerville|book antiqua|century|didot|bodoni|constantia|minion|caslon|goudy|charter|hoefler|rockwell|slab|merriweather|\blora\b|playfair|pt serif|noto serif|source serif|liberation serif|dejavu serif|\bserif\b/i.test(
      lower
    );
  const fallback = isMono ? 'monospace' : isSerif ? 'serif' : 'sans-serif';
  return `"${primary}", ${fallback}`;
}

export function formatFontFamilyDisplayLabel(fontFamily?: string): string {
  const raw = (fontFamily || '').trim();
  if (!raw) return 'Helvetica';
  if (isStandardPdfFontFamily(raw)) {
    const norm = normalizeToStandardPdfFontFamily(raw);
    if (norm === STANDARD_PDF_FONT_TIMES) return 'Times New Roman';
    if (norm === STANDARD_PDF_FONT_COURIER) return 'Courier';
    return 'Helvetica';
  }
  return extractPrimaryFontFamilyName(raw) || 'Helvetica';
}

export const DEFAULT_STYLE: AnnotationStyle = {
  strokeColor: '#2563EB',
  fillColor: 'transparent',
  opacity: 1,
  borderOpacity: 1,
  fillOpacity: 1,
  highlightTextOpacity: 0,
  strokeWidth: 2,
  lineStyle: 'solid',
  paddingPt: 2,
  lineStartCap: 'none',
  lineEndCap: 'none',
  lineStartCapAlign: undefined,
  lineEndCapAlign: undefined,
  fontSize: 12,
  fontFamily: STANDARD_PDF_FONT_HELVETICA,
  fontWeight: 'normal',
  fontStyle: 'normal',
  underline: false,
  strikethrough: false,
  textScript: 'normal',
  charScaleX: 100,
  letterSpacing: 0,
  wordSpacing: 0,
  textColor: '#0F172A',
  textOpacity: 1,
  textHighlightColor: 'transparent',
  textAlign: 'left',
  verticalAlign: 'top',
  lineHeight: 1,
  spaceBefore: 0,
  spaceAfter: 0,
  textIndentLevel: 0,
  listType: 'none',
  autoGrowRight: false,
  autoGrowDown: false,
};

export const INITIAL_TOOL_STYLES: ToolStyleMap = {
  highlight: {
    ...DEFAULT_STYLE,
    strokeColor: 'transparent',
    fillColor: '#FFF300',
    opacity: 1,
    borderOpacity: 0,
    fillOpacity: 1,
    highlightTextOpacity: 0,
    strokeWidth: 0,
  },
  'area-highlight': {
    ...DEFAULT_STYLE,
    strokeColor: 'transparent',
    fillColor: '#FFF300',
    opacity: 1,
    borderOpacity: 0,
    fillOpacity: 1,
    highlightTextOpacity: 0,
    strokeWidth: 0,
  },
  rect: {
    ...DEFAULT_STYLE,
    strokeColor: '#DC2626',
    fillColor: 'transparent',
    opacity: 1,
    borderOpacity: 1,
    fillOpacity: 0,
    strokeWidth: 2,
    lineStyle: 'solid',
  },
  oval: {
    ...DEFAULT_STYLE,
    strokeColor: '#DC2626',
    fillColor: 'transparent',
    opacity: 1,
    borderOpacity: 1,
    fillOpacity: 0,
    strokeWidth: 2,
    lineStyle: 'solid',
  },
  cloud: {
    ...DEFAULT_STYLE,
    strokeColor: '#DC2626',
    fillColor: 'transparent',
    opacity: 1,
    borderOpacity: 1,
    fillOpacity: 0,
    strokeWidth: 2,
    lineStyle: 'solid',
  },
  line: {
    ...DEFAULT_STYLE,
    strokeColor: '#DC2626',
    fillColor: 'transparent',
    opacity: 1,
    borderOpacity: 1,
    fillOpacity: 0,
    strokeWidth: 2,
    lineStyle: 'solid',
    lineStartCap: 'none',
    lineEndCap: 'none',
  },
  arrow: {
    ...DEFAULT_STYLE,
    strokeColor: '#DC2626',
    fillColor: 'transparent',
    opacity: 1,
    borderOpacity: 1,
    fillOpacity: 0,
    strokeWidth: 2,
    lineStyle: 'solid',
    lineStartCap: 'none',
    lineEndCap: 'closed-arrow',
    lineEndCapAlign: 'edge',
  },
  distance: {
    ...DEFAULT_STYLE,
    strokeColor: '#DC2626',
    fillColor: 'transparent',
    opacity: 1,
    borderOpacity: 1,
    fillOpacity: 0,
    strokeWidth: 2,
    lineStyle: 'solid',
    lineStartCap: 'half-stroke',
    lineEndCap: 'half-stroke',
    lineStartCapAlign: 'edge',
    lineEndCapAlign: 'edge',
    fontSize: 12,
  },
  typewriter: {
    ...DEFAULT_STYLE,
    strokeColor: 'transparent',
    fillColor: 'transparent',
    opacity: 1,
    borderOpacity: 0,
    fillOpacity: 0,
    textColor: '#0F172A',
    textOpacity: 1,
    strokeWidth: 1,
    lineStyle: 'solid',
    paddingPt: 2,
    fontSize: 12,
    baselinePaddingPct: 1,
    autoShrink: true,
  },
  textbox: {
    ...DEFAULT_STYLE,
    strokeColor: '#DC2626',
    fillColor: '#FFFFFF',
    opacity: 1,
    borderOpacity: 1,
    fillOpacity: 1,
    textColor: '#0F172A',
    textOpacity: 1,
    strokeWidth: 2,
    paddingPt: 2,
    fontSize: 12,
  },
  callout: {
    ...DEFAULT_STYLE,
    strokeColor: '#DC2626',
    fillColor: '#FFFFFF',
    opacity: 1,
    borderOpacity: 1,
    fillOpacity: 1,
    textColor: '#0F172A',
    textOpacity: 1,
    strokeWidth: 2,
    paddingPt: 2,
    fontSize: 12,
  },
  'form-textfield': {
    ...DEFAULT_STYLE,
    strokeColor: 'transparent',
    fillColor: 'transparent',
    borderOpacity: 0,
    fillOpacity: 0,
    textColor: '#0F172A',
    textOpacity: 1,
    strokeWidth: 1,
    fontSize: 11,
  },
  'form-checkbox': {
    ...DEFAULT_STYLE,
    strokeColor: 'transparent',
    fillColor: 'transparent',
    borderOpacity: 0,
    fillOpacity: 0,
    textColor: '#0F172A',
    textOpacity: 1,
    strokeWidth: 1,
    fontSize: 11,
  },
  'form-radio': {
    ...DEFAULT_STYLE,
    strokeColor: 'transparent',
    fillColor: 'transparent',
    borderOpacity: 0,
    fillOpacity: 0,
    textColor: '#0F172A',
    textOpacity: 1,
    strokeWidth: 1,
    fontSize: 11,
  },
  'form-dropdown': {
    ...DEFAULT_STYLE,
    strokeColor: 'transparent',
    fillColor: 'transparent',
    borderOpacity: 0,
    fillOpacity: 0,
    textColor: '#0F172A',
    textOpacity: 1,
    strokeWidth: 1,
    fontSize: 11,
  },
  'form-listbox': {
    ...DEFAULT_STYLE,
    strokeColor: 'transparent',
    fillColor: 'transparent',
    borderOpacity: 0,
    fillOpacity: 0,
    textColor: '#0F172A',
    textOpacity: 1,
    strokeWidth: 1,
    fontSize: 11,
  },
  'form-button': {
    ...DEFAULT_STYLE,
    strokeColor: '#94A3B8',
    fillColor: '#F1F5F9',
    borderOpacity: 1,
    fillOpacity: 1,
    textColor: '#0F172A',
    textOpacity: 1,
    strokeWidth: 1,
    fontSize: 11,
    textAlign: 'center',
  },
  'form-signature': {
    ...DEFAULT_STYLE,
    strokeColor: 'transparent',
    fillColor: 'transparent',
    borderOpacity: 0,
    fillOpacity: 0,
    textColor: '#0F172A',
    textOpacity: 1,
    strokeWidth: 1,
    fontSize: 11,
  },
  signature: {
    ...DEFAULT_STYLE,
    strokeColor: 'transparent',
    fillColor: 'transparent',
    opacity: 1,
    borderOpacity: 0,
    fillOpacity: 0,
    strokeWidth: 0,
  },
  stamp: {
    ...DEFAULT_STYLE,
    strokeColor: '#DC2626',
    fillColor: '#FFFFFF',
    opacity: 1,
    borderOpacity: 1,
    fillOpacity: 1,
    textColor: '#DC2626',
    textOpacity: 1,
    strokeWidth: 2,
  },
};

export const LOCKED_TYPEWRITER_PRESET: FormatPreset = {
  id: 'preset-typewriter-default',
  name: 'Typewriter (Default)',
  borderColor: 'transparent',
  fillColor: 'transparent',
  borderOpacity: 0,
  fillOpacity: 0,
  textColor: '#0F172A',
  textOpacity: 1,
  isDefault: true,
  isLocked: true,
  saveMoreOptions: true,
  allowMainTabSync: false,
  overrideKeys: ['strokeColor', 'fillColor', 'textColor', 'borderOpacity', 'fillOpacity', 'textOpacity', 'autoShrink'],
  overrideValues: {
    strokeColor: 'transparent',
    fillColor: 'transparent',
    textColor: '#0F172A',
    borderOpacity: 0,
    fillOpacity: 0,
    textOpacity: 1,
    autoShrink: true,
  },
};

export type FormFieldToolKey =
  | 'form-textfield'
  | 'form-checkbox'
  | 'form-radio'
  | 'form-dropdown'
  | 'form-listbox'
  | 'form-button'
  | 'form-signature';

function makeLockedFormPreset(prefix: string, variant: 'clear' | 'gray-button'): FormatPreset {
  if (variant === 'gray-button') {
    return {
      id: `preset-${prefix}-gray-default`,
      name: 'Gray Button (Default)',
      isCustomName: true,
      borderColor: '#94A3B8',
      fillColor: '#F1F5F9',
      borderOpacity: 1,
      fillOpacity: 1,
      textColor: '#0F172A',
      textOpacity: 1,
      isDefault: true,
      isLocked: true,
      saveMoreOptions: true,
      allowMainTabSync: false,
      overrideKeys: [
        'strokeColor',
        'fillColor',
        'textColor',
        'borderOpacity',
        'fillOpacity',
        'textOpacity',
      ],
      overrideValues: {
        strokeColor: '#94A3B8',
        fillColor: '#F1F5F9',
        textColor: '#0F172A',
        borderOpacity: 1,
        fillOpacity: 1,
        textOpacity: 1,
      },
    };
  }
  return {
    id: `preset-${prefix}-black-text-clear`,
    name: 'Black Text / Clear',
    isCustomName: true,
    borderColor: 'transparent',
    fillColor: 'transparent',
    borderOpacity: 0,
    fillOpacity: 0,
    textColor: '#0F172A',
    textOpacity: 1,
    isDefault: true,
    isLocked: true,
    saveMoreOptions: true,
    allowMainTabSync: false,
    overrideKeys: [
      'strokeColor',
      'fillColor',
      'textColor',
      'borderOpacity',
      'fillOpacity',
      'textOpacity',
    ],
    overrideValues: {
      strokeColor: 'transparent',
      fillColor: 'transparent',
      textColor: '#0F172A',
      borderOpacity: 0,
      fillOpacity: 0,
      textOpacity: 1,
    },
  };
}

export const LOCKED_FORM_TOOL_PRESETS: Record<FormFieldToolKey, FormatPreset> = {
  'form-textfield': makeLockedFormPreset('field', 'clear'),
  'form-checkbox': makeLockedFormPreset('checkbox', 'clear'),
  'form-radio': makeLockedFormPreset('radio', 'clear'),
  'form-dropdown': makeLockedFormPreset('dropdown', 'clear'),
  'form-listbox': makeLockedFormPreset('listbox', 'clear'),
  'form-button': makeLockedFormPreset('button', 'gray-button'),
  'form-signature': makeLockedFormPreset('signature', 'clear'),
};

export function getLockedPresetForTool(tool: ToolId | null | undefined): FormatPreset | null {
  if (!tool) return null;
  if (tool === 'typewriter') return LOCKED_TYPEWRITER_PRESET;
  if (tool in LOCKED_FORM_TOOL_PRESETS) {
    return LOCKED_FORM_TOOL_PRESETS[tool as FormFieldToolKey];
  }
  return null;
}

const KNOWN_HEX_COLOR_NAMES: Record<string, string> = {
  '#0F172A': 'Black',
  '#000000': 'Black',
  '#475569': 'Slate Gray',
  '#64748B': 'Gray',
  '#94A3B8': 'Light Gray',
  '#E2E8F0': 'Light Gray',
  '#FFFFFF': 'White',
  '#DC2626': 'Red',
  '#EF4444': 'Red',
  '#FEE2E2': 'Light Red',
  '#FEF2F2': 'Light Red',
  '#EA580C': 'Orange',
  '#FFEDD5': 'Light Orange',
  '#D97706': 'Amber',
  '#FEF3C7': 'Light Amber',
  '#FFFBEB': 'Cream',
  '#FFF300': 'Yellow',
  '#FFED00': 'Yellow',
  '#FEF08A': 'Light Yellow',
  '#16A34A': 'Green',
  '#76FF7A': 'Green',
  '#DCFCE7': 'Light Green',
  '#86EFAC': 'Light Green',
  '#0891B2': 'Cyan',
  '#CFFAFE': 'Light Cyan',
  '#2563EB': 'Blue',
  '#70D6FF': 'Blue',
  '#60A5FA': 'Light Blue',
  '#93C5FD': 'Light Blue',
  '#DBEAFE': 'Light Blue',
  '#EFF6FF': 'Light Blue',
  '#7C3AED': 'Purple',
  '#EDE9FE': 'Light Purple',
  '#DB2777': 'Pink',
  '#FF85C8': 'Pink',
  '#F9A8D4': 'Light Pink',
  '#FCE7F3': 'Light Pink',
};

export function describeHexColor(color: string | undefined): string {
  if (!color || color === 'transparent' || color === 'none') return 'None';
  const upper = color.trim().toUpperCase();
  if (KNOWN_HEX_COLOR_NAMES[upper]) return KNOWN_HEX_COLOR_NAMES[upper];

  const clean = upper.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  if (!/^[0-9A-F]{6}$/.test(full)) return upper;

  const r = parseInt(full.slice(0, 2), 16) / 255;
  const g = parseInt(full.slice(2, 4), 16) / 255;
  const b = parseInt(full.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;

  if (d < 0.08) {
    if (l <= 0.14) return 'Black';
    if (l >= 0.94) return 'White';
    if (l < 0.4) return 'Dark Gray';
    if (l > 0.72) return 'Light Gray';
    return 'Gray';
  }

  const s = d / (1 - Math.abs(2 * l - 1));
  if (s < 0.16) {
    if (l < 0.35) return 'Charcoal';
    if (l > 0.78) return 'Off White';
    return 'Slate';
  }

  let h = 0;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
  else if (max === g) h = ((b - r) / d + 2) * 60;
  else h = ((r - g) / d + 4) * 60;

  let hueName = 'Red';
  if (h >= 15 && h < 36) hueName = 'Orange';
  else if (h >= 36 && h < 48) hueName = 'Amber';
  else if (h >= 48 && h < 68) hueName = 'Yellow';
  else if (h >= 68 && h < 95) hueName = 'Lime';
  else if (h >= 95 && h < 160) hueName = 'Green';
  else if (h >= 160 && h < 185) hueName = 'Teal';
  else if (h >= 185 && h < 205) hueName = 'Cyan';
  else if (h >= 205 && h < 248) hueName = 'Blue';
  else if (h >= 248 && h < 270) hueName = 'Indigo';
  else if (h >= 270 && h < 298) hueName = 'Purple';
  else if (h >= 298 && h < 328) hueName = 'Magenta';
  else if (h >= 328 && h < 348) hueName = 'Pink';

  if (l <= 0.3) return `Dark ${hueName}`;
  if (l >= 0.72) return `Light ${hueName}`;
  return hueName;
}

export function generatePresetAutoName(
  borderColor: string | undefined,
  fillColor: string | undefined,
  fillOpacity: number | undefined,
  textColor?: string
): string {
  const hasBorder = Boolean(borderColor && borderColor !== 'transparent' && borderColor !== 'none');
  const borderPart = hasBorder ? describeHexColor(borderColor) : 'No Border';

  const hasFillColor = Boolean(fillColor && fillColor !== 'transparent' && fillColor !== 'none');
  const opPct = Math.max(
    0,
    Math.min(100, Math.round((fillOpacity ?? (hasFillColor ? 1 : 0)) * 100))
  );

  let baseName: string;
  if (!hasFillColor || opPct <= 0) {
    baseName = `${borderPart} w/ No Fill`;
  } else {
    const fillName = describeHexColor(fillColor);
    baseName =
      opPct >= 100 ? `${borderPart} w/ ${fillName}` : `${borderPart} w/ ${opPct}% ${fillName}`;
  }

  const hasTextColor = Boolean(textColor && textColor !== 'transparent' && textColor !== 'none');
  if (hasTextColor) {
    return `${baseName}, ${describeHexColor(textColor)} Text`;
  }
  return baseName;
}

export const LEGACY_STOCK_PRESET_NAMES = new Set([
  'Blueprint Blue',
  'Red Markup',
  'Amber Note',
  'Emerald Approved',
  'Red Callout',
  'Emerald Line',
  'Charcoal Black',
  'Canary Yellow',
  'Mint Green',
  'Sky Blue',
  'Rose Pink',
  'Blueprint Box',
  'Red Alert Box',
  'Amber Note Box',
  'Classic Charcoal',
]);

function makeRectPresets(prefix: string): FormatPreset[] {
  const defs: Array<{ suffix: string; borderColor: string; fillColor: string; fillOpacity: number }> = [
    { suffix: 'red-nofill', borderColor: '#DC2626', fillColor: 'transparent', fillOpacity: 0 },
    { suffix: 'red-white', borderColor: '#DC2626', fillColor: '#FFFFFF', fillOpacity: 1 },
    { suffix: 'blue-nofill', borderColor: '#2563EB', fillColor: 'transparent', fillOpacity: 0 },
    { suffix: 'black-nofill', borderColor: '#0F172A', fillColor: 'transparent', fillOpacity: 0 },
  ];
  return defs.map((d) => ({
    id: `preset-${prefix}-${d.suffix}`,
    name: generatePresetAutoName(d.borderColor, d.fillColor, d.fillOpacity),
    isCustomName: false,
    borderColor: d.borderColor,
    fillColor: d.fillColor,
    borderOpacity: 1,
    fillOpacity: d.fillOpacity,
    isDefault: true,
    saveMoreOptions: false,
    allowMainTabSync: false,
    overrideKeys: [],
    overrideValues: {},
  }));
}

function makeLinePresets(prefix: string): FormatPreset[] {
  const defs: Array<{ suffix: string; borderColor: string }> = [
    { suffix: 'red', borderColor: '#DC2626' },
    { suffix: 'blue', borderColor: '#2563EB' },
    { suffix: 'black', borderColor: '#0F172A' },
    { suffix: 'green', borderColor: '#16A34A' },
  ];
  return defs.map((d) => ({
    id: `preset-${prefix}-${d.suffix}`,
    name: generatePresetAutoName(d.borderColor, 'transparent', 0),
    isCustomName: false,
    borderColor: d.borderColor,
    fillColor: 'transparent',
    borderOpacity: 1,
    fillOpacity: 0,
    isDefault: true,
    saveMoreOptions: false,
    allowMainTabSync: false,
    overrideKeys: [],
    overrideValues: {},
  }));
}

function makeHighlightPresets(prefix: string): FormatPreset[] {
  const defs: Array<{ suffix: string; fillColor: string; fillOpacity: number }> = [
    { suffix: 'yellow', fillColor: '#FFF300', fillOpacity: 1 },
    { suffix: 'green', fillColor: '#76FF7A', fillOpacity: 1 },
    { suffix: 'blue', fillColor: '#70D6FF', fillOpacity: 1 },
    { suffix: 'pink', fillColor: '#FF85C8', fillOpacity: 1 },
  ];
  return defs.map((d) => ({
    id: `preset-${prefix}-${d.suffix}`,
    name: generatePresetAutoName('transparent', d.fillColor, d.fillOpacity),
    isCustomName: false,
    borderColor: 'transparent',
    fillColor: d.fillColor,
    borderOpacity: 0,
    fillOpacity: d.fillOpacity,
    highlightTextOpacity: 0,
    isDefault: true,
    saveMoreOptions: false,
    allowMainTabSync: false,
    overrideKeys: [],
    overrideValues: {},
  }));
}

function makeTextboxPresets(prefix: string): FormatPreset[] {
  const defs: Array<{ suffix: string; borderColor: string; fillColor: string; textColor: string }> = [
    { suffix: 'red-white-black', borderColor: '#DC2626', fillColor: '#FFFFFF', textColor: '#0F172A' },
    { suffix: 'red-white-red', borderColor: '#DC2626', fillColor: '#FFFFFF', textColor: '#DC2626' },
    { suffix: 'black-white-black', borderColor: '#0F172A', fillColor: '#FFFFFF', textColor: '#0F172A' },
    { suffix: 'blue-blue-white', borderColor: '#2563EB', fillColor: '#2563EB', textColor: '#FFFFFF' },
  ];
  return defs.map((d) => ({
    id: `preset-${prefix}-${d.suffix}`,
    name: generatePresetAutoName(d.borderColor, d.fillColor, 1, d.textColor),
    isCustomName: false,
    borderColor: d.borderColor,
    fillColor: d.fillColor,
    borderOpacity: 1,
    fillOpacity: 1,
    textColor: d.textColor,
    textOpacity: 1,
    isDefault: true,
    saveMoreOptions: false,
    allowMainTabSync: false,
    overrideKeys: [],
    overrideValues: {},
  }));
}

function makeFormFieldPresets(prefix: string, tool: FormFieldToolKey): FormatPreset[] {
  const lockedPreset = LOCKED_FORM_TOOL_PRESETS[tool];
  const editableDefs: Array<{
    suffix: string;
    name: string;
    borderColor: string;
    borderOpacity: number;
    fillColor: string;
    fillOpacity: number;
    textColor: string;
  }> = [
    {
      suffix: 'black-border-white',
      name: 'Black Border / White Fill',
      borderColor: '#0F172A',
      borderOpacity: 1,
      fillColor: '#FFFFFF',
      fillOpacity: 1,
      textColor: '#0F172A',
    },
    {
      suffix: 'blue-border-tint',
      name: 'Blue Border / Light Tint',
      borderColor: '#2563EB',
      borderOpacity: 1,
      fillColor: '#EFF6FF',
      fillOpacity: 1,
      textColor: '#0F172A',
    },
    {
      suffix: 'red-border-white',
      name: 'Red Border / White Fill',
      borderColor: '#DC2626',
      borderOpacity: 1,
      fillColor: '#FFFFFF',
      fillOpacity: 1,
      textColor: '#DC2626',
    },
  ];
  return [
    {
      ...lockedPreset,
      overrideKeys: [...lockedPreset.overrideKeys],
      overrideValues: { ...lockedPreset.overrideValues },
    },
    ...editableDefs.map((d) => ({
      id: `preset-${prefix}-${d.suffix}`,
      name: d.name,
      isCustomName: true,
      borderColor: d.borderColor,
      fillColor: d.fillColor,
      borderOpacity: d.borderOpacity,
      fillOpacity: d.fillOpacity,
      textColor: d.textColor,
      textOpacity: 1,
      isDefault: true,
      saveMoreOptions: false,
      allowMainTabSync: false,
      overrideKeys: [],
      overrideValues: {},
    })),
  ];
}

function makeTypewriterPresets(): FormatPreset[] {
  const editableDefs: Array<{
    suffix: string;
    borderColor: string;
    borderOpacity: number;
    fillColor: string;
    fillOpacity: number;
    textColor: string;
  }> = [
    {
      suffix: 'white-black',
      borderColor: 'transparent',
      borderOpacity: 0,
      fillColor: '#FFFFFF',
      fillOpacity: 1,
      textColor: '#0F172A',
    },
    {
      suffix: 'white-red',
      borderColor: 'transparent',
      borderOpacity: 0,
      fillColor: '#FFFFFF',
      fillOpacity: 1,
      textColor: '#DC2626',
    },
    {
      suffix: 'red-box',
      borderColor: '#DC2626',
      borderOpacity: 1,
      fillColor: '#FFFFFF',
      fillOpacity: 1,
      textColor: '#DC2626',
    },
  ];
  return [
    {
      ...LOCKED_TYPEWRITER_PRESET,
      overrideKeys: [...LOCKED_TYPEWRITER_PRESET.overrideKeys],
      overrideValues: { ...LOCKED_TYPEWRITER_PRESET.overrideValues },
    },
    ...editableDefs.map((d) => ({
      id: `preset-typewriter-${d.suffix}`,
      name: generatePresetAutoName(d.borderColor, d.fillColor, d.fillOpacity, d.textColor),
      isCustomName: false,
      borderColor: d.borderColor,
      fillColor: d.fillColor,
      borderOpacity: d.borderOpacity,
      fillOpacity: d.fillOpacity,
      textColor: d.textColor,
      textOpacity: 1,
      isDefault: true,
      saveMoreOptions: false,
      allowMainTabSync: false,
      overrideKeys: [],
      overrideValues: {},
    })),
  ];
}

export const DEFAULT_FORMAT_PRESETS: FormatPreset[] = makeRectPresets('default');

export const DEFAULT_TOOL_PRESETS: ToolPresetsMap = {
  rect: makeRectPresets('rect'),
  oval: makeLinePresets('oval'),
  cloud: makeLinePresets('cloud'),
  line: makeLinePresets('line'),
  arrow: makeLinePresets('arrow'),
  distance: makeLinePresets('distance'),
  highlight: makeHighlightPresets('hl'),
  'area-highlight': makeHighlightPresets('ahl'),
  typewriter: makeTypewriterPresets(),
  textbox: makeTextboxPresets('textbox'),
  callout: makeTextboxPresets('callout'),
  'form-textfield': makeFormFieldPresets('field', 'form-textfield'),
  'form-checkbox': makeFormFieldPresets('checkbox', 'form-checkbox'),
  'form-radio': makeFormFieldPresets('radio', 'form-radio'),
  'form-dropdown': makeFormFieldPresets('dropdown', 'form-dropdown'),
  'form-listbox': makeFormFieldPresets('listbox', 'form-listbox'),
  'form-button': makeFormFieldPresets('button', 'form-button'),
  'form-signature': makeFormFieldPresets('signature', 'form-signature'),
  stamp: makeLinePresets('stamp'),
};

export function getPresetTargetBucketTool(tool: ToolId | null): ToolId | null {
  if (!tool) return 'rect';
  if (tool === 'flat-edit') return null;
  if (tool === 'hand' || tool === 'text-select' || tool === 'annot-select' || tool === 'snapshot') {
    return 'rect';
  }
  return tool;
}

export function getPresetsForTool(
  tool: ToolId | null,
  toolPresets: ToolPresetsMap
): FormatPreset[] {
  const bucket = getPresetTargetBucketTool(tool);
  if (!bucket) return [];
  const list = toolPresets[bucket] || DEFAULT_TOOL_PRESETS[bucket] || DEFAULT_FORMAT_PRESETS;
  const lockedPreset = getLockedPresetForTool(bucket);
  if (lockedPreset) {
    const withoutLocked = list.filter((p) => p.id !== lockedPreset.id);
    return [
      {
        ...lockedPreset,
        overrideKeys: [...lockedPreset.overrideKeys],
        overrideValues: { ...lockedPreset.overrideValues },
      },
      ...withoutLocked,
    ];
  }
  return list;
}

function normalizePresetColorToken(color?: string): string {
  const c = (color || '').trim().toLowerCase();
  if (!c || c === 'none' || c === 'transparent') return 'transparent';
  return c;
}

function isPresetNumberClose(a: number | undefined, b: number | undefined, fallback: number): boolean {
  return Math.abs((a ?? fallback) - (b ?? fallback)) < 0.02;
}

/**
 * Compares an annotation's effective style against a FormatPreset (border/fill/text colors &
 * opacities, plus any `overrideValues` when `preset.saveMoreOptions` is enabled).
 */
export function doesAnnotationMatchPreset(
  annot: Pick<PdfAnnotation, 'type' | 'style'>,
  preset: FormatPreset
): boolean {
  const style = annot.style;
  const type = annot.type;

  // Border color & opacity
  if (isStylePropertyValidForType(type, 'strokeColor')) {
    const aBorderCol = normalizePresetColorToken(style.strokeColor);
    const pBorderCol = normalizePresetColorToken(preset.borderColor);
    const aBorderOp = style.borderOpacity ?? (aBorderCol === 'transparent' ? 0 : 1);
    const pBorderOp = preset.borderOpacity ?? (pBorderCol === 'transparent' ? 0 : 1);
    const aBorderInvisible = aBorderCol === 'transparent' || aBorderOp <= 0.005;
    const pBorderInvisible = pBorderCol === 'transparent' || pBorderOp <= 0.005;
    if (aBorderInvisible !== pBorderInvisible) return false;
    if (!aBorderInvisible) {
      if (aBorderCol !== pBorderCol) return false;
      if (Math.abs(aBorderOp - pBorderOp) >= 0.02) return false;
    }
  }

  // Fill color & opacity
  if (isStylePropertyValidForType(type, 'fillColor')) {
    const aFillCol = normalizePresetColorToken(style.fillColor);
    const pFillCol = normalizePresetColorToken(preset.fillColor);
    const aFillOp = style.fillOpacity ?? (aFillCol === 'transparent' ? 0 : 1);
    const pFillOp = preset.fillOpacity ?? (pFillCol === 'transparent' ? 0 : 1);
    const aFillInvisible = aFillCol === 'transparent' || aFillOp <= 0.005;
    const pFillInvisible = pFillCol === 'transparent' || pFillOp <= 0.005;
    if (aFillInvisible !== pFillInvisible) return false;
    if (!aFillInvisible) {
      if (aFillCol !== pFillCol) return false;
      if (Math.abs(aFillOp - pFillOp) >= 0.02) return false;
    }
  }

  // Highlight text opacity
  if (type === 'highlight' || type === 'area-highlight') {
    const pHlTextOp = preset.highlightTextOpacity ?? preset.overrideValues?.highlightTextOpacity;
    if (pHlTextOp !== undefined && !isPresetNumberClose(style.highlightTextOpacity, pHlTextOp, 0)) {
      return false;
    }
  }

  // Text / mark color & opacity
  if (isTextOrMarkColorCapable(type)) {
    const pTextColRaw = preset.textColor ?? preset.overrideValues?.textColor;
    if (pTextColRaw !== undefined) {
      const aTextCol = normalizePresetColorToken(style.textColor || '#0F172A');
      const pTextCol = normalizePresetColorToken(pTextColRaw);
      if (aTextCol !== pTextCol) return false;
    }
    const pTextOp = preset.textOpacity ?? preset.overrideValues?.textOpacity;
    if (pTextOp !== undefined && !isPresetNumberClose(style.textOpacity, pTextOp, 1)) {
      return false;
    }
    // Typewriter presets clear textHighlightColor unless explicitly overridden
    if (type === 'typewriter') {
      const hasExplicitHlOverride =
        preset.saveMoreOptions &&
        preset.overrideKeys.includes('textHighlightColor') &&
        preset.overrideValues.textHighlightColor !== undefined;
      const expectedHl = normalizePresetColorToken(
        hasExplicitHlOverride ? preset.overrideValues.textHighlightColor : 'transparent'
      );
      const actualHl = normalizePresetColorToken(style.textHighlightColor);
      if (actualHl !== expectedHl) return false;
    }
  }

  // Additional saved override keys when saveMoreOptions is active
  if (preset.saveMoreOptions) {
    for (const key of preset.overrideKeys) {
      if (
        key === 'strokeColor' ||
        key === 'fillColor' ||
        key === 'borderOpacity' ||
        key === 'fillOpacity' ||
        key === 'highlightTextOpacity' ||
        key === 'textColor' ||
        key === 'textOpacity'
      ) {
        continue;
      }
      const pVal = preset.overrideValues[key];
      if (pVal === undefined) continue;
      if (!isStylePropertyValidForType(type, key)) continue;
      const aVal = style[key];
      if (key === 'textHighlightColor') {
        if (normalizePresetColorToken(aVal as string | undefined) !== normalizePresetColorToken(pVal as string)) {
          return false;
        }
      } else if (key === 'autoShrink') {
        if ((aVal ?? true) !== Boolean(pVal)) return false;
      } else if (typeof pVal === 'number') {
        if (typeof aVal !== 'number' || Math.abs(aVal - pVal) >= 0.02) return false;
      } else if (typeof pVal === 'boolean') {
        if (Boolean(aVal) !== pVal) return false;
      } else {
        if (aVal !== pVal) return false;
      }
    }
  }

  return true;
}

/**
 * Resolves the preset ID for an existing annotation:
 * returns `annot.presetId` if it still exists in `presets`, otherwise falls back to
 * matching `annot.style` against `presets` for older or imported annotations.
 */
export function resolveAnnotationPresetId(
  annot: Pick<PdfAnnotation, 'type' | 'style' | 'presetId'>,
  presets: FormatPreset[]
): string | null {
  if (annot.presetId && presets.some((p) => p.id === annot.presetId)) {
    return annot.presetId;
  }
  const matched = presets.find((p) => doesAnnotationMatchPreset(annot, p));
  return matched ? matched.id : null;
}

export const FONT_FAMILY_OPTIONS: Array<{ label: string; value: string }> = [
  { label: 'Helvetica', value: STANDARD_PDF_FONT_HELVETICA },
  { label: 'Times New Roman', value: STANDARD_PDF_FONT_TIMES },
  { label: 'Courier', value: STANDARD_PDF_FONT_COURIER },
];

export const FONT_SIZE_OPTIONS = [8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 28, 36, 48, 72];

export const LINE_THICKNESS_OPTIONS = [0.5, 1, 1.5, 2, 3, 4, 6, 8];

export const LINE_STYLE_OPTIONS: Array<{ value: LineStyle; label: string }> = [
  { value: 'solid', label: 'Solid' },
  { value: 'dashed', label: 'Dashed' },
  { value: 'dotted', label: 'Dotted' },
];

export const LINE_CAP_OPTIONS: Array<{ value: LineCapStyle; label: string }> = [
  { value: 'none', label: 'None' },
  { value: 'closed-arrow', label: 'Closed Arrow' },
  { value: 'open-arrow', label: 'Open Arrow' },
  { value: 'stealth-arrow', label: 'Stealth Arrow' },
  { value: 'reverse-closed-arrow', label: 'Reverse Closed Arrow' },
  { value: 'reverse-open-arrow', label: 'Reverse Open Arrow' },
  { value: 'reverse-stealth-arrow', label: 'Reverse Stealth Arrow' },
  { value: 'dot', label: 'Solid Dot' },
  { value: 'open-dot', label: 'Open Dot' },
  { value: 'square', label: 'Square' },
  { value: 'diamond', label: 'Diamond' },
  { value: 'tick', label: 'Dimension Tee' },
  { value: 'arch-slash', label: 'Architectural Stroke' },
  { value: 'half-stroke', label: 'Half Stroke' },
];

export function formatToolOrTypeLabel(raw: string): string {
  if (raw === 'distance') return 'Measure';
  if (raw === 'area-highlight') return 'Area Highlight';
  if (raw === 'form-textfield') return 'Text Field';
  if (raw === 'form-checkbox') return 'Checkbox';
  if (raw === 'form-radio') return 'Radio Button';
  if (raw === 'form-dropdown') return 'Dropdown';
  if (raw === 'form-listbox') return 'List Box';
  if (raw === 'form-button') return 'Button';
  if (raw === 'form-signature') return 'Signature Field';
  if (raw === 'text-select') return 'Text Select';
  if (raw === 'annot-select') return 'Annot Select';
  if (raw === 'flat-edit') return 'Edit Flat PDF';
  if (raw === 'stamp') return 'Stamp';
  if (raw === 'signature') return 'Signature';
  if (raw === 'image-stamp') return 'Stamp / Image';
  if (raw === 'text-stamp') return 'Stamp';
  return raw.replace('-', ' ');
}

export function formatReadableAnnotationTypeName(annot: PdfAnnotation): string {
  switch (annot.type) {
    case 'typewriter':
      return 'Typewriter';
    case 'textbox':
      return 'Textbox';
    case 'callout':
      return 'Callout';
    case 'highlight':
      return 'Highlight';
    case 'area-highlight':
      return 'Area Highlight';
    case 'rect':
      return 'Rectangle';
    case 'oval':
      return 'Oval';
    case 'cloud':
      return 'Cloud';
    case 'line':
      return 'Line';
    case 'arrow':
      return 'Arrow';
    case 'distance':
      return 'Measure';
    case 'ink':
      return 'Ink';
    case 'signature':
      return 'Signature';
    case 'image-stamp':
      return annot.stampId || annot.stampSymbolId
        ? 'Stamp'
        : annot.imageDataUrl
        ? 'Image'
        : 'Stamp';
    case 'form-textfield':
      return 'Text Field';
    case 'form-checkbox':
      return 'Checkbox';
    case 'form-radio':
      return 'Radio Button';
    case 'form-dropdown':
      return 'Dropdown';
    case 'form-listbox':
      return 'List Box';
    case 'form-button':
      return 'Button';
    case 'form-signature':
      return 'Signature Field';
    default: {
      const base = formatToolOrTypeLabel(String(annot.type));
      return base.charAt(0).toUpperCase() + base.slice(1);
    }
  }
}

export function formatAnnotationBehindLabel(annot: PdfAnnotation): string {
  const typeName = formatReadableAnnotationTypeName(annot);
  const rawText =
    (annot.text && annot.text.trim()) ||
    (annot.runs && annot.runs.length > 0
      ? annot.runs.map((r) => r.text).join('')
      : '') ||
    (annot.formField?.buttonCaption && annot.formField.buttonCaption.trim()) ||
    (annot.fieldName ? annot.fieldName : '');
  const normalized = rawText.replace(/\s+/g, ' ').trim();
  if (!normalized) return typeName;
  const maxChars = 24;
  const snippet =
    normalized.length > maxChars
      ? `${normalized.slice(0, maxChars).trimEnd()}…`
      : normalized;
  return `${typeName}: "${snippet}"`;
}

export function isFormFieldType(type?: string | null): boolean {
  return (
    type === 'form-textfield' ||
    type === 'form-checkbox' ||
    type === 'form-radio' ||
    type === 'form-dropdown' ||
    type === 'form-listbox' ||
    type === 'form-button' ||
    type === 'form-signature'
  );
}

export function isTextCapableFormFieldType(type?: string | null): boolean {
  return (
    type === 'form-textfield' ||
    type === 'form-dropdown' ||
    type === 'form-listbox' ||
    type === 'form-button'
  );
}

export function toExcelSafeMappingName(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, '_')
    .replace(/[^A-Za-z0-9_]/g, '')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
}

export const QUICK_TEXT_COLORS = [
  '#0F172A',
  '#DC2626',
  '#2563EB',
  '#16A34A',
  '#D97706',
  '#7C3AED',
  '#0891B2',
  '#FFFFFF',
];

export const QUICK_HIGHLIGHT_COLORS = [
  'transparent',
  '#FFF300',
  '#BBF7D0',
  '#BFDBFE',
  '#FBCFE8',
  '#FED7AA',
  '#E9D5FF',
  '#E2E8F0',
];

export function isTextCapableToolOrType(t: string): boolean {
  return (
    t === 'typewriter' ||
    t === 'textbox' ||
    t === 'callout' ||
    t === 'form-textfield' ||
    t === 'form-dropdown' ||
    t === 'form-listbox' ||
    t === 'form-button'
  );
}

export function isTextOrMarkColorCapable(t?: string | null): boolean {
  if (!t) return false;
  return isTextCapableToolOrType(t) || t === 'form-checkbox' || t === 'form-radio';
}

export function isLineCapToolOrType(t: string): boolean {
  return t === 'line' || t === 'arrow' || t === 'distance';
}

/**
 * Explicit capability filter: returns true ONLY if property `prop` is valid for annotation/tool `type`.
 */
export function isStylePropertyValidForType(
  rawType: AnnotationType | ToolId | 'raster-image' | 'text-stamp',
  prop: StyleOverrideKey
): boolean {
  const type = rawType === 'stamp' ? 'text-stamp' : rawType;

  if (
    type === 'hand' ||
    type === 'text-select' ||
    type === 'annot-select' ||
    type === 'snapshot' ||
    type === 'flat-edit'
  ) {
    return false;
  }

  if (type === 'signature') {
    return prop === 'opacity';
  }

  switch (prop) {
    case 'opacity':
      return true;

    case 'borderOpacity':
      return type !== 'highlight' && type !== 'area-highlight';

    case 'fillOpacity':
      return (
        type === 'rect' ||
        type === 'oval' ||
        type === 'cloud' ||
        type === 'highlight' ||
        type === 'area-highlight' ||
        type === 'textbox' ||
        type === 'callout' ||
        type === 'typewriter' ||
        isFormFieldType(type)
      );

    case 'highlightTextOpacity':
      return type === 'highlight' || type === 'area-highlight';

    case 'strokeColor':
      return type !== 'highlight' && type !== 'area-highlight';

    case 'fillColor':
      return (
        type === 'rect' ||
        type === 'oval' ||
        type === 'cloud' ||
        type === 'highlight' ||
        type === 'area-highlight' ||
        type === 'textbox' ||
        type === 'callout' ||
        type === 'typewriter' ||
        isFormFieldType(type)
      );

    case 'strokeWidth':
      return (
        type === 'line' ||
        type === 'arrow' ||
        type === 'distance' ||
        type === 'rect' ||
        type === 'oval' ||
        type === 'cloud' ||
        type === 'ink' ||
        type === 'typewriter' ||
        type === 'textbox' ||
        type === 'callout' ||
        isFormFieldType(type)
      );

    case 'lineStyle':
      return (
        type === 'line' ||
        type === 'arrow' ||
        type === 'distance' ||
        type === 'rect' ||
        type === 'oval' ||
        type === 'cloud' ||
        type === 'ink' ||
        type === 'typewriter' ||
        type === 'textbox' ||
        type === 'callout' ||
        isFormFieldType(type)
      );

    case 'formBorderStyle':
      return isFormFieldType(type);

    case 'lineStartCap':
    case 'lineEndCap':
    case 'lineStartCapAlign':
    case 'lineEndCapAlign':
      return type === 'line' || type === 'arrow' || type === 'distance';

    case 'fontSize':
      return isTextCapableToolOrType(type) || type === 'distance';

    case 'fontFamily':
    case 'fontWeight':
    case 'fontStyle':
    case 'textAlign':
      return isTextCapableToolOrType(type);

    case 'textColor':
    case 'textOpacity':
      return isTextOrMarkColorCapable(type);

    case 'underline':
    case 'strikethrough':
    case 'textScript':
    case 'charScaleX':
    case 'letterSpacing':
    case 'wordSpacing':
    case 'textHighlightColor':
    case 'verticalAlign':
    case 'lineHeight':
    case 'spaceBefore':
    case 'spaceAfter':
    case 'textIndentLevel':
    case 'listType':
      return isTextCapableToolOrType(type) && !isTextCapableFormFieldType(type);

    case 'autoGrowRight':
    case 'autoGrowDown':
      return type === 'textbox';

    case 'paddingPt':
      return type === 'typewriter' || type === 'textbox' || type === 'callout';

    case 'autoShrink':
    case 'baselinePaddingPct':
      return type === 'typewriter';

    default:
      return false;
  }
}

export function filterStylePatchForType(
  type: AnnotationType | ToolId,
  patch: Partial<AnnotationStyle>
): Partial<AnnotationStyle> {
  const filtered: Partial<AnnotationStyle> = {};
  (Object.keys(patch) as StyleOverrideKey[]).forEach((key) => {
    if (patch[key] !== undefined && isStylePropertyValidForType(type, key)) {
      (filtered as Record<string, unknown>)[key] = patch[key];
    }
  });
  return filtered;
}

export interface StyleSettingDescriptor {
  key: StyleOverrideKey;
  label: string;
  category: 'Appearance' | 'Line & Caps' | 'Typography' | 'Paragraph';
}

export const ALL_STYLE_DESCRIPTORS: StyleSettingDescriptor[] = [
  { key: 'strokeColor', label: 'Border / Stroke Color', category: 'Appearance' },
  { key: 'borderOpacity', label: 'Border Opacity (%)', category: 'Appearance' },
  { key: 'fillColor', label: 'Fill / Background Color', category: 'Appearance' },
  { key: 'fillOpacity', label: 'Fill Opacity (%)', category: 'Appearance' },
  { key: 'highlightTextOpacity', label: 'Highlight Text Overlay Opacity (%)', category: 'Appearance' },
  { key: 'strokeWidth', label: 'Line Thickness (pt)', category: 'Line & Caps' },
  { key: 'lineStyle', label: 'Line Style (Solid/Dashed/Dotted)', category: 'Line & Caps' },
  { key: 'paddingPt', label: 'Box Padding (pt)', category: 'Line & Caps' },
  { key: 'formBorderStyle', label: 'Form Border Style (Solid/Dashed/Beveled/Inset/Underline)', category: 'Line & Caps' },
  { key: 'lineStartCap', label: 'Start Line Cap', category: 'Line & Caps' },
  { key: 'lineStartCapAlign', label: 'Start Cap Alignment (Center / Edge)', category: 'Line & Caps' },
  { key: 'lineEndCap', label: 'End Line Cap', category: 'Line & Caps' },
  { key: 'lineEndCapAlign', label: 'End Cap Alignment (Center / Edge)', category: 'Line & Caps' },
  { key: 'fontFamily', label: 'Font Family', category: 'Typography' },
  { key: 'fontSize', label: 'Font Size (pt)', category: 'Typography' },
  { key: 'autoShrink', label: 'Auto Shrink to Fit', category: 'Typography' },
  { key: 'fontWeight', label: 'Bold', category: 'Typography' },
  { key: 'fontStyle', label: 'Italic', category: 'Typography' },
  { key: 'underline', label: 'Underline', category: 'Typography' },
  { key: 'strikethrough', label: 'Strikethrough', category: 'Typography' },
  { key: 'textScript', label: 'Superscript / Subscript', category: 'Typography' },
  { key: 'charScaleX', label: 'Horizontal Character Scale (%)', category: 'Typography' },
  { key: 'letterSpacing', label: 'Character Spacing (pt)', category: 'Typography' },
  { key: 'wordSpacing', label: 'Word Spacing (pt)', category: 'Typography' },
  { key: 'textColor', label: 'Text Ink Color', category: 'Typography' },
  { key: 'textOpacity', label: 'Text Opacity (%)', category: 'Typography' },
  { key: 'textHighlightColor', label: 'Text Highlight Color', category: 'Typography' },
  { key: 'textAlign', label: 'Horizontal Alignment', category: 'Paragraph' },
  { key: 'verticalAlign', label: 'Vertical Alignment', category: 'Paragraph' },
  { key: 'listType', label: 'List Style (Bullet / Numbered)', category: 'Paragraph' },
  { key: 'lineHeight', label: 'Line Spacing', category: 'Paragraph' },
  { key: 'spaceBefore', label: 'Space Before Paragraph (pt)', category: 'Paragraph' },
  { key: 'spaceAfter', label: 'Space After Paragraph (pt)', category: 'Paragraph' },
  { key: 'textIndentLevel', label: 'Indentation Level', category: 'Paragraph' },
  { key: 'autoGrowRight', label: 'Auto Grow Sides', category: 'Paragraph' },
  { key: 'autoGrowDown', label: 'Auto Grow Height', category: 'Paragraph' },
];

export const PRESET_TOP_LEVEL_COLOR_OPACITY_KEYS: ReadonlySet<StyleOverrideKey> = new Set<StyleOverrideKey>([
  'strokeColor',
  'fillColor',
  'textColor',
  'borderOpacity',
  'fillOpacity',
  'textOpacity',
  'highlightTextOpacity',
]);

export function getAvailableStyleDescriptorsForTool(tool: ToolId | null): StyleSettingDescriptor[] {
  if (!tool) return ALL_STYLE_DESCRIPTORS;
  return ALL_STYLE_DESCRIPTORS.filter((d) => isStylePropertyValidForType(tool, d.key));
}

export function getStrokeDashArray(
  lineStyle: LineStyle | undefined,
  strokeWidth: number,
  scale = 1
): string | undefined {
  const sw = Math.max(1, strokeWidth || 2);
  if (lineStyle === 'dashed') {
    return `${(sw * 4 * scale).toFixed(2)} ${(sw * 2.5 * scale).toFixed(2)}`;
  }
  if (lineStyle === 'dotted') {
    return `${(Math.max(1.5, sw) * scale).toFixed(2)} ${(sw * 2.2 * scale).toFixed(2)}`;
  }
  return undefined;
}

export function getPdfDashArray(lineStyle: LineStyle | undefined, strokeWidth: number): number[] | undefined {
  const sw = Math.max(1, strokeWidth || 2);
  if (lineStyle === 'dashed') return [sw * 4, sw * 2.5];
  if (lineStyle === 'dotted') return [Math.max(1.2, sw), sw * 2.2];
  return undefined;
}

export function applyTextCase(input: string, mode: TextCaseMode): string {
  if (!input) return input;
  switch (mode) {
    case 'lower':
      return input.toLowerCase();
    case 'upper':
      return input.toUpperCase();
    case 'title':
      return input.replace(/\w\S*/g, (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
    case 'toggle':
      return input
        .split('')
        .map((ch) => (ch === ch.toUpperCase() ? ch.toLowerCase() : ch.toUpperCase()))
        .join('');
    case 'sentence':
      return input
        .toLowerCase()
        .replace(/(^\s*\w|[.!?]\s+\w|\n\s*\w)/g, (m) => m.toUpperCase());
  }
}

export function toggleListFormatting(input: string, targetType: TextListType): string {
  const lines = (input || '').split('\n');
  const stripPrefix = (line: string) =>
    line.replace(/^\s*(?:•|-|\*|\d+[.)])\s+/, '');

  if (targetType === 'none') {
    return lines.map(stripPrefix).join('\n');
  }
  if (targetType === 'bullet') {
    return lines.map((line) => `• ${stripPrefix(line)}`).join('\n');
  }
  return lines.map((line, idx) => `${idx + 1}. ${stripPrefix(line)}`).join('\n');
}

export interface NormalizedBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
  cx: number;
  cy: number;
}

export function getNormalizedAnnotationBounds(a: PdfAnnotation): NormalizedBounds {
  if (a.type === 'line' || a.type === 'arrow' || a.type === 'distance') {
    const x2 = a.x2 ?? a.x + a.width;
    const y2 = a.y2 ?? a.y + a.height;
    const minX = Math.min(a.x, x2);
    const maxX = Math.max(a.x, x2);
    const minY = Math.min(a.y, y2);
    const maxY = Math.max(a.y, y2);
    return {
      minX,
      minY,
      maxX,
      maxY,
      width: maxX - minX,
      height: maxY - minY,
      cx: (minX + maxX) / 2,
      cy: (minY + maxY) / 2,
    };
  }
  if (a.type === 'callout' && a.pointerX !== undefined && a.pointerY !== undefined) {
    const minX = Math.min(a.x, a.pointerX);
    const minY = Math.min(a.y, a.pointerY);
    const maxX = Math.max(a.x + a.width, a.pointerX);
    const maxY = Math.max(a.y + a.height, a.pointerY);
    return {
      minX,
      minY,
      maxX,
      maxY,
      width: maxX - minX,
      height: maxY - minY,
      cx: (minX + maxX) / 2,
      cy: (minY + maxY) / 2,
    };
  }
  const minX = a.x;
  const minY = a.y;
  const maxX = a.x + a.width;
  const maxY = a.y + a.height;
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: a.width,
    height: a.height,
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
  };
}

function shiftAnnotationBy(a: PdfAnnotation, dx: number, dy: number): PdfAnnotation {
  const b = getNormalizedAnnotationBounds(a);
  const targetDx = a.horizontalCenterLocked ? 0 : dx;
  const clampedDx = Math.max(-b.minX, Math.min(1 - b.maxX, targetDx));
  const clampedDy = Math.max(-b.minY, Math.min(1 - b.maxY, dy));

  return {
    ...a,
    x: a.x + clampedDx,
    y: a.y + clampedDy,
    rects: a.rects
      ? a.rects.map((r) => ({ ...r, x: r.x + clampedDx, y: r.y + clampedDy }))
      : undefined,
    inkPaths: a.inkPaths
      ? a.inkPaths.map((path) => path.map((pt) => ({ x: pt.x + clampedDx, y: pt.y + clampedDy })))
      : undefined,
    x2: a.x2 !== undefined ? a.x2 + clampedDx : undefined,
    y2: a.y2 !== undefined ? a.y2 + clampedDy : undefined,
    pointerX: a.pointerX !== undefined ? a.pointerX + clampedDx : undefined,
    pointerY: a.pointerY !== undefined ? a.pointerY + clampedDy : undefined,
  };
}

export function alignAnnotations(
  allAnnotations: PdfAnnotation[],
  selectedIds: string[],
  op: AlignOperation,
  treatAsIndividuals: boolean
): PdfAnnotation[] {
  const idSet = new Set(selectedIds);
  const selected = allAnnotations.filter((a) => idSet.has(a.id));
  if (selected.length === 0) return allAnnotations;

  const isPageCenter =
    op === 'page-center-h' || op === 'page-center-v' || op === 'page-center-both';
  const isDistribute = op === 'distribute-h' || op === 'distribute-v';

  if (!isPageCenter && selected.length < 2) return allAnnotations;
  if (isDistribute && selected.length < 3) return allAnnotations;

  // Group selected items by pageNumber so operations behave cleanly per page
  const byPage = new Map<number, PdfAnnotation[]>();
  selected.forEach((a) => {
    const arr = byPage.get(a.pageNumber) || [];
    arr.push(a);
    byPage.set(a.pageNumber, arr);
  });

  const updatedMap = new Map<string, PdfAnnotation>();

  byPage.forEach((items) => {
    const bounds = items.map((a) => ({ annot: a, b: getNormalizedAnnotationBounds(a) }));
    const groupMinX = Math.min(...bounds.map((x) => x.b.minX));
    const groupMaxX = Math.max(...bounds.map((x) => x.b.maxX));
    const groupMinY = Math.min(...bounds.map((x) => x.b.minY));
    const groupMaxY = Math.max(...bounds.map((x) => x.b.maxY));
    const groupCx = (groupMinX + groupMaxX) / 2;
    const groupCy = (groupMinY + groupMaxY) / 2;

    if (op === 'align-left') {
      bounds.forEach(({ annot, b }) => {
        updatedMap.set(annot.id, shiftAnnotationBy(annot, groupMinX - b.minX, 0));
      });
    } else if (op === 'align-right') {
      bounds.forEach(({ annot, b }) => {
        updatedMap.set(annot.id, shiftAnnotationBy(annot, groupMaxX - b.maxX, 0));
      });
    } else if (op === 'align-top') {
      bounds.forEach(({ annot, b }) => {
        updatedMap.set(annot.id, shiftAnnotationBy(annot, 0, groupMinY - b.minY));
      });
    } else if (op === 'align-bottom') {
      bounds.forEach(({ annot, b }) => {
        updatedMap.set(annot.id, shiftAnnotationBy(annot, 0, groupMaxY - b.maxY));
      });
    } else if (op === 'align-center-h') {
      bounds.forEach(({ annot, b }) => {
        updatedMap.set(annot.id, shiftAnnotationBy(annot, groupCx - b.cx, 0));
      });
    } else if (op === 'align-center-v') {
      bounds.forEach(({ annot, b }) => {
        updatedMap.set(annot.id, shiftAnnotationBy(annot, 0, groupCy - b.cy));
      });
    } else if (isPageCenter) {
      const centerX = op === 'page-center-h' || op === 'page-center-both';
      const centerY = op === 'page-center-v' || op === 'page-center-both';
      if (treatAsIndividuals) {
        bounds.forEach(({ annot, b }) => {
          const dx = centerX ? 0.5 - b.cx : 0;
          const dy = centerY ? 0.5 - b.cy : 0;
          updatedMap.set(annot.id, shiftAnnotationBy(annot, dx, dy));
        });
      } else {
        const dx = centerX ? 0.5 - groupCx : 0;
        const dy = centerY ? 0.5 - groupCy : 0;
        bounds.forEach(({ annot }) => {
          updatedMap.set(annot.id, shiftAnnotationBy(annot, dx, dy));
        });
      }
    } else if (op === 'distribute-h' && bounds.length >= 3) {
      const sorted = [...bounds].sort((a, b) => a.b.minX - b.b.minX || a.b.cx - b.b.cx);
      const first = sorted[0];
      const last = sorted[sorted.length - 1];
      const totalSpan = last.b.maxX - first.b.minX;
      const sumWidths = sorted.reduce((acc, item) => acc + item.b.width, 0);
      const gap = (totalSpan - sumWidths) / (sorted.length - 1);

      if (gap >= -0.002) {
        let cursor = first.b.minX + first.b.width + gap;
        for (let i = 1; i < sorted.length - 1; i++) {
          const item = sorted[i];
          const dx = cursor - item.b.minX;
          updatedMap.set(item.annot.id, shiftAnnotationBy(item.annot, dx, 0));
          cursor += item.b.width + gap;
        }
      } else {
        // Fallback to equal center spacing if boxes heavily overlap
        const firstCx = first.b.cx;
        const lastCx = last.b.cx;
        const step = (lastCx - firstCx) / (sorted.length - 1);
        for (let i = 1; i < sorted.length - 1; i++) {
          const item = sorted[i];
          const targetCx = firstCx + step * i;
          updatedMap.set(item.annot.id, shiftAnnotationBy(item.annot, targetCx - item.b.cx, 0));
        }
      }
    } else if (op === 'distribute-v' && bounds.length >= 3) {
      const sorted = [...bounds].sort((a, b) => a.b.minY - b.b.minY || a.b.cy - b.b.cy);
      const first = sorted[0];
      const last = sorted[sorted.length - 1];
      const totalSpan = last.b.maxY - first.b.minY;
      const sumHeights = sorted.reduce((acc, item) => acc + item.b.height, 0);
      const gap = (totalSpan - sumHeights) / (sorted.length - 1);

      if (gap >= -0.002) {
        let cursor = first.b.minY + first.b.height + gap;
        for (let i = 1; i < sorted.length - 1; i++) {
          const item = sorted[i];
          const dy = cursor - item.b.minY;
          updatedMap.set(item.annot.id, shiftAnnotationBy(item.annot, 0, dy));
          cursor += item.b.height + gap;
        }
      } else {
        const firstCy = first.b.cy;
        const lastCy = last.b.cy;
        const step = (lastCy - firstCy) / (sorted.length - 1);
        for (let i = 1; i < sorted.length - 1; i++) {
          const item = sorted[i];
          const targetCy = firstCy + step * i;
          updatedMap.set(item.annot.id, shiftAnnotationBy(item.annot, 0, targetCy - item.b.cy));
        }
      }
    }
  });

  if (updatedMap.size === 0) return allAnnotations;
  return allAnnotations.map((a) => updatedMap.get(a.id) || a);
}
