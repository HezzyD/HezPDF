import {
  DistanceScale,
  FormatPreset,
  GeneralAppSettings,
  LineCapAlign,
  LineCapStyle,
  LineCapLinkSettings,
  MeasureSettings,
  PredefinedStamp,
  QuickTagSettings,
  SavedTextEntry,
  ToolActivePresetMap,
  ToolCapLinkSettingsMap,
  ToolId,
  ToolLineCapListMap,
  ToolPresetsMap,
  ToolSnapSettings,
  ToolSnapSettingsMap,
  ToolStyleMap,
  SnapOffsetSettings,
  SnapProximitySettings,
} from '../types/pdf';
import {
  DEFAULT_SNAP_OFFSET_SETTINGS,
  DEFAULT_SNAP_PROXIMITY,
  DEFAULT_TOOL_SNAP,
  INITIAL_TOOL_SNAP_SETTINGS,
} from './snapEngine';
import {
  DEFAULT_CAP_LINK_SETTINGS,
  DEFAULT_MEASURE_SETTINGS,
  DEFAULT_SYMBOL_ALIGNMENTS,
  INITIAL_TOOL_CAP_LINK_SETTINGS,
  createDefaultLineCapListConfig,
  getLineCapListConfigForTool,
} from './lineCaps';
import { createDefaultSavedTextEntries, sanitizeDateConfig } from './savedText';
import {
  DEFAULT_TOOL_PRESETS,
  INITIAL_TOOL_STYLES,
  LEGACY_STOCK_PRESET_NAMES,
  LOCKED_TYPEWRITER_PRESET,
  generatePresetAutoName,
  isTextCapableToolOrType,
  normalizeToStandardPdfFontFamily,
} from './styleCapabilities';

const KEYS = {
  toolSnap: 'hezpdf.toolSnapSettings.v1',
  globalSnap: 'hezpdf.globalSnapEnabled.v1',
  proximity: 'hezpdf.snapProximity.v1',
  snapOffsets: 'hezpdf.snapOffsets.v1',
  toolStyles: 'hezpdf.toolStyles.v1',
  nudgeStep: 'hezpdf.nudgeStepPt.v1',
  calNudgeStep: 'hezpdf.calNudgeStepPx.v1',
  distanceScale: 'hezpdf.distanceScale.v1',
  measureSettings: 'hezpdf.measureSettings.v1',
  capLinkSettings: 'hezpdf.capLinkSettings.v1',
  toolCapLinkSettings: 'hezpdf.toolCapLinkSettings.v1',
  toolLineCapLists: 'hezpdf.toolLineCapLists.v1',
  symbolAlignments: 'hezpdf.symbolAlignments.v1',
  formatPresets: 'hezpdf.formatPresets.v1',
  activePresetId: 'hezpdf.activePresetId.v1',
  toolPresets: 'hezpdf.toolPresets.v1',
  toolActivePresets: 'hezpdf.toolActivePresets.v1',
  savedTextEntries: 'hezpdf.savedTextEntries.v1',
  savedTextPins: 'hezpdf.savedTextPins.v1',
  pagesPanel: 'hezpdf.pagesPanel.v1',
  quickTagSettings: 'hezpdf.quickTagSettings.v1',
  generalSettings: 'hezpdf.generalSettings.v1',
  stamps: 'hezpdf.stamps.v1',
  defaultsV2Applied: 'hezpdf.defaultsMigration.v2',
  defaultsV3Applied: 'hezpdf.defaultsMigration.v3',
  defaultsV4Applied: 'hezpdf.defaultsMigration.v4',
  measureCapsV1Applied: 'hezpdf.measureCapsMigration.v1',
} as const;

const V4_STYLE_MIGRATION_TOOLS: ToolId[] = [
  'typewriter',
  'textbox',
  'callout',
  'rect',
  'oval',
  'cloud',
  'line',
  'arrow',
  'distance',
  'highlight',
  'area-highlight',
];

function needsV2DefaultsMigration(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    return window.localStorage.getItem(KEYS.defaultsV2Applied) !== '1';
  } catch {
    return false;
  }
}

function needsV3DefaultsMigration(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    return window.localStorage.getItem(KEYS.defaultsV3Applied) !== '1';
  } catch {
    return false;
  }
}

function markV2DefaultsMigratedIfReady(): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(KEYS.defaultsV2Applied, '1');
  } catch {
    // ignore
  }
}

function markV3DefaultsMigrated(): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(KEYS.defaultsV3Applied, '1');
  } catch {
    // ignore
  }
}

function cloneToolPresetsMap(source: ToolPresetsMap): ToolPresetsMap {
  const cloned: ToolPresetsMap = {};
  (Object.keys(source) as ToolId[]).forEach((k) => {
    const list = source[k];
    if (Array.isArray(list)) {
      cloned[k] = list.map((p) => ({
        ...p,
        overrideKeys: [...p.overrideKeys],
        overrideValues: { ...p.overrideValues },
      }));
    }
  });
  return cloned;
}

export function ensureV4DefaultsMigration(): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    if (window.localStorage.getItem(KEYS.defaultsV4Applied) === '1') return;

    // 1. Reset persisted toolPresets to new v4 defaults
    const refreshedPresets = cloneToolPresetsMap(DEFAULT_TOOL_PRESETS);
    safeWriteJson(KEYS.toolPresets, refreshedPresets);

    // 2. Reset persisted toolActivePresets so stale preset IDs do not linger
    safeWriteJson(KEYS.toolActivePresets, {});

    // 3. Refresh style colors/opacities for updated default tools while preserving non-color preferences
    const savedStyles = safeReadJson<ToolStyleMap>(KEYS.toolStyles);
    const refreshedStyles: ToolStyleMap = {};
    const styleKeys = new Set<ToolId>([
      ...(Object.keys(INITIAL_TOOL_STYLES) as ToolId[]),
      ...(savedStyles && typeof savedStyles === 'object' ? (Object.keys(savedStyles) as ToolId[]) : []),
    ]);
    const migrationToolSet = new Set<ToolId>(V4_STYLE_MIGRATION_TOOLS);

    styleKeys.forEach((k) => {
      const def = INITIAL_TOOL_STYLES[k];
      const stored = savedStyles && typeof savedStyles === 'object' ? savedStyles[k] : undefined;
      if (stored && typeof stored === 'object') {
        const merged = def ? { ...def, ...stored } : { ...stored };
        if (def && migrationToolSet.has(k)) {
          merged.strokeColor = def.strokeColor;
          merged.fillColor = def.fillColor;
          merged.opacity = def.opacity;
          merged.borderOpacity = def.borderOpacity;
          merged.fillOpacity = def.fillOpacity;
          merged.textColor = def.textColor;
          merged.textOpacity = def.textOpacity;
          if (k === 'highlight' || k === 'area-highlight') {
            merged.highlightTextOpacity = def.highlightTextOpacity ?? 0;
          }
        }
        refreshedStyles[k] = merged;
      } else if (def) {
        refreshedStyles[k] = { ...def };
      }
    });
    safeWriteJson(KEYS.toolStyles, refreshedStyles);

    // 4. Mark v4 (and superseded v2/v3) migrations complete
    window.localStorage.setItem(KEYS.defaultsV2Applied, '1');
    window.localStorage.setItem(KEYS.defaultsV3Applied, '1');
    window.localStorage.setItem(KEYS.defaultsV4Applied, '1');
  } catch {
    // ignore storage quota or private-mode errors
  }
}

export function ensureMeasureCapsV1Migration(): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    if (window.localStorage.getItem(KEYS.measureCapsV1Applied) === '1') return;

    // 1. Update stored toolLineCapLists.distance to Measure's custom cap order
    const savedCapLists = safeReadJson<ToolLineCapListMap>(KEYS.toolLineCapLists);
    const nextCapLists: ToolLineCapListMap =
      savedCapLists && typeof savedCapLists === 'object' ? { ...savedCapLists } : {};
    nextCapLists.distance = createDefaultLineCapListConfig('distance');
    safeWriteJson(KEYS.toolLineCapLists, nextCapLists);

    // 2. Flip stored symbolAlignments['arch-slash'] to 'center'
    const savedAlignments = safeReadJson<Partial<Record<LineCapStyle, LineCapAlign>>>(
      KEYS.symbolAlignments
    );
    const nextAlignments: Record<LineCapStyle, LineCapAlign> = {
      ...DEFAULT_SYMBOL_ALIGNMENTS,
      ...(savedAlignments && typeof savedAlignments === 'object' ? savedAlignments : {}),
      'arch-slash': 'center',
    };
    safeWriteJson(KEYS.symbolAlignments, nextAlignments);

    // 3. Update stored toolStyles.distance caps to half-stroke + edge alignment
    const savedStyles = safeReadJson<ToolStyleMap>(KEYS.toolStyles);
    const nextStyles: ToolStyleMap =
      savedStyles && typeof savedStyles === 'object' ? { ...savedStyles } : {};
    const existingDistance =
      nextStyles.distance && typeof nextStyles.distance === 'object'
        ? nextStyles.distance
        : INITIAL_TOOL_STYLES.distance;
    if (existingDistance) {
      nextStyles.distance = {
        ...existingDistance,
        lineStartCap: 'half-stroke',
        lineEndCap: 'half-stroke',
        lineStartCapAlign: 'edge',
        lineEndCapAlign: 'edge',
      };
      safeWriteJson(KEYS.toolStyles, nextStyles);
    }

    // 4. Mark migration complete
    window.localStorage.setItem(KEYS.measureCapsV1Applied, '1');
  } catch {
    // ignore storage quota or private-mode errors
  }
}

function safeReadJson<T>(key: string): T | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function safeWriteJson(key: string, value: unknown): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export function loadToolSnapSettings(): ToolSnapSettingsMap {
  const saved = safeReadJson<ToolSnapSettingsMap>(KEYS.toolSnap);
  if (!saved || typeof saved !== 'object') {
    return { ...INITIAL_TOOL_SNAP_SETTINGS };
  }
  const merged: ToolSnapSettingsMap = {};
  const allKeys = new Set<ToolId>([
    ...(Object.keys(INITIAL_TOOL_SNAP_SETTINGS) as ToolId[]),
    ...(Object.keys(saved) as ToolId[]),
  ]);
  allKeys.forEach((k) => {
    const base = INITIAL_TOOL_SNAP_SETTINGS[k] || DEFAULT_TOOL_SNAP;
    const isLegacySignatureMigration =
      k === 'signature' && !saved.signature && Boolean(saved.stamp && typeof saved.stamp === 'object');
    const stored = isLegacySignatureMigration ? saved.stamp : saved[k];
    if (stored && typeof stored === 'object') {
      const next = {
        ...base,
        ...stored,
        snapUnderscoreLines: stored.snapUnderscoreLines ?? base.snapUnderscoreLines ?? true,
        snapHorizontalLines: stored.snapHorizontalLines ?? base.snapHorizontalLines ?? false,
        snapCellCenter: stored.snapCellCenter ?? base.snapCellCenter ?? false,
      };
      // Upgrade legacy stamp defaults migrated into signature before smart alignment & writing-line snap
      if (isLegacySignatureMigration && stored.smartAlignEnabled === undefined) {
        next.snapBaseline = true;
        next.smartAlignEnabled = true;
      }
      if ((k === 'typewriter' || k === 'signature' || k === 'stamp') && !next.snapBaseline) {
        next.smartAlignEnabled = false;
      }
      merged[k] = next;
    } else {
      merged[k] = { ...base };
    }
  });
  return merged;
}

export function saveToolSnapSettings(settings: ToolSnapSettingsMap): void {
  safeWriteJson(KEYS.toolSnap, settings);
}

export function loadGlobalSnapEnabled(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return true;
    const raw = window.localStorage.getItem(KEYS.globalSnap);
    if (raw === null) return true;
    return raw !== 'false';
  } catch {
    return true;
  }
}

export function saveGlobalSnapEnabled(enabled: boolean): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(KEYS.globalSnap, enabled ? 'true' : 'false');
  } catch {
    // ignore
  }
}

export function loadSnapProximity(): SnapProximitySettings {
  const saved = safeReadJson<Partial<SnapProximitySettings>>(KEYS.proximity);
  if (!saved || typeof saved !== 'object') {
    return { ...DEFAULT_SNAP_PROXIMITY };
  }
  const num = (v: unknown, fallback: number, min: number, max: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : fallback;
  return {
    textLineRadiusPx: num(saved.textLineRadiusPx, DEFAULT_SNAP_PROXIMITY.textLineRadiusPx, 1, 60),
    textEdgeRadiusPx: num(saved.textEdgeRadiusPx, DEFAULT_SNAP_PROXIMITY.textEdgeRadiusPx, 1, 60),
    lineSnapRadiusPx: num(saved.lineSnapRadiusPx, DEFAULT_SNAP_PROXIMITY.lineSnapRadiusPx, 1, 60),
    textBandReachPt: num(saved.textBandReachPt, DEFAULT_SNAP_PROXIMITY.textBandReachPt, 0, 300),
    lineExtensionReachPt: num(
      saved.lineExtensionReachPt,
      DEFAULT_SNAP_PROXIMITY.lineExtensionReachPt,
      0,
      300
    ),
  };
}

export function saveSnapProximity(settings: SnapProximitySettings): void {
  safeWriteJson(KEYS.proximity, settings);
}

export function loadSnapOffsetSettings(): SnapOffsetSettings {
  const saved = safeReadJson<Partial<SnapOffsetSettings>>(KEYS.snapOffsets);
  if (!saved || typeof saved !== 'object') {
    return {
      typewriter: { ...DEFAULT_SNAP_OFFSET_SETTINGS.typewriter },
      signature: { ...DEFAULT_SNAP_OFFSET_SETTINGS.signature },
    };
  }
  const pct = (v: unknown, fb = 0) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return fb;
    return Math.round(Math.max(-200, Math.min(200, v)) * 100) / 100;
  };
  return {
    typewriter: {
      underscoreOffsetPct: pct(
        saved.typewriter?.underscoreOffsetPct,
        DEFAULT_SNAP_OFFSET_SETTINGS.typewriter.underscoreOffsetPct
      ),
      vectorOffsetPct: pct(
        saved.typewriter?.vectorOffsetPct,
        DEFAULT_SNAP_OFFSET_SETTINGS.typewriter.vectorOffsetPct
      ),
    },
    signature: {
      underscoreOffsetPct: pct(
        saved.signature?.underscoreOffsetPct,
        DEFAULT_SNAP_OFFSET_SETTINGS.signature.underscoreOffsetPct
      ),
      vectorOffsetPct: pct(
        saved.signature?.vectorOffsetPct,
        DEFAULT_SNAP_OFFSET_SETTINGS.signature.vectorOffsetPct
      ),
    },
  };
}

export function saveSnapOffsetSettings(settings: SnapOffsetSettings): void {
  safeWriteJson(KEYS.snapOffsets, settings);
}

export function loadToolStyles(defaults: ToolStyleMap): ToolStyleMap {
  ensureV4DefaultsMigration();
  ensureMeasureCapsV1Migration();
  const saved = safeReadJson<ToolStyleMap>(KEYS.toolStyles);
  if (!saved || typeof saved !== 'object') {
    return { ...defaults };
  }
  const migrateV2 = needsV2DefaultsMigration();
  const migrateV3 = needsV3DefaultsMigration();
  const merged: ToolStyleMap = { ...defaults };
  (Object.keys(saved) as ToolId[]).forEach((k) => {
    const base = defaults[k];
    const stored = saved[k];
    if (stored && typeof stored === 'object') {
      const combined = base ? { ...base, ...stored } : { ...stored };
      if (combined.fontFamily) {
        combined.fontFamily = normalizeToStandardPdfFontFamily(combined.fontFamily);
      }
      if (migrateV2) {
        if (k === 'checkmark') {
          if (combined.strokeColor?.toUpperCase() === '#16A34A') combined.strokeColor = '#000000';
          if (combined.textColor?.toUpperCase() === '#16A34A') combined.textColor = '#000000';
        } else if (k === 'rect') {
          if (combined.fillOpacity === 0.35) combined.fillOpacity = 1;
          combined.opacity = 1;
        } else if (k === 'textbox') {
          if (combined.fillOpacity === 0.95) combined.fillOpacity = 1;
          combined.opacity = 1;
        } else if (k === 'stamp') {
          combined.opacity = 1;
          combined.borderOpacity = 1;
          combined.fillOpacity = 1;
          combined.textOpacity = 1;
        }
      }
      if (migrateV3 && combined.lineHeight === 1.25) {
        combined.lineHeight = 1;
      }
      if (k === 'typewriter') {
        delete combined.autoGrowRight;
        delete combined.autoGrowDown;
      } else {
        delete combined.baselinePaddingPct;
      }
      merged[k] = combined;
    }
  });
  if (migrateV3) {
    markV3DefaultsMigrated();
    safeWriteJson(KEYS.toolStyles, merged);
  }
  return merged;
}

export function saveToolStyles(styles: ToolStyleMap): void {
  safeWriteJson(KEYS.toolStyles, styles);
}

export function loadNudgeStepPt(fallback = 2): number {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return fallback;
    const raw = window.localStorage.getItem(KEYS.nudgeStep);
    if (!raw) return fallback;
    const parsed = parseFloat(raw);
    return Number.isFinite(parsed) && parsed > 0 && parsed <= 200 ? parsed : fallback;
  } catch {
    return fallback;
  }
}

export function saveNudgeStepPt(stepPt: number): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(KEYS.nudgeStep, String(stepPt));
  } catch {
    // ignore
  }
}

export function loadCalNudgeStepPx(fallback = 2): number {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return fallback;
    const raw = window.localStorage.getItem(KEYS.calNudgeStep);
    if (!raw) return fallback;
    const parsed = parseFloat(raw);
    return Number.isFinite(parsed) && parsed > 0 && parsed <= 50 ? parsed : fallback;
  } catch {
    return fallback;
  }
}

export function saveCalNudgeStepPx(stepPx: number): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(KEYS.calNudgeStep, String(stepPx));
  } catch {
    // ignore
  }
}

export function loadDistanceScale(fallback: DistanceScale): DistanceScale {
  const saved = safeReadJson<Partial<DistanceScale>>(KEYS.distanceScale);
  if (!saved || typeof saved !== 'object') return fallback;
  if (
    typeof saved.paperValue === 'number' &&
    saved.paperValue > 0 &&
    typeof saved.realValue === 'number' &&
    saved.realValue > 0 &&
    typeof saved.paperUnit === 'string' &&
    typeof saved.realUnit === 'string'
  ) {
    return saved as DistanceScale;
  }
  return fallback;
}

export function saveDistanceScale(scale: DistanceScale): void {
  safeWriteJson(KEYS.distanceScale, scale);
}

export function loadMeasureSettings(fallback: MeasureSettings = DEFAULT_MEASURE_SETTINGS): MeasureSettings {
  const saved = safeReadJson<Partial<MeasureSettings>>(KEYS.measureSettings);
  if (!saved || typeof saved !== 'object') return { ...fallback };
  const validPrecisions = new Set(['none', '64', '32', '16', '8', '4', '2', '1']);
  const validFont = (v: unknown, fb: number) =>
    typeof v === 'number' && Number.isFinite(v) && v >= 6 && v <= 96 ? v : fb;
  const scaleWithZoom =
    typeof saved.scaleWithZoom === 'boolean' ? saved.scaleWithZoom : fallback.scaleWithZoom;
  const baseFontSize = validFont(saved.fontSize, fallback.fontSize);
  const pdfFontSize = validFont(
    saved.pdfFontSize,
    scaleWithZoom ? baseFontSize : fallback.pdfFontSize ?? 12
  );
  const screenFontSize = validFont(
    saved.screenFontSize,
    !scaleWithZoom ? baseFontSize : fallback.screenFontSize ?? 12
  );
  return {
    displayMode: saved.displayMode === 'fraction' ? 'fraction' : 'decimal',
    fractionPrecision:
      typeof saved.fractionPrecision === 'string' && validPrecisions.has(saved.fractionPrecision)
        ? saved.fractionPrecision
        : fallback.fractionPrecision,
    fontSize: scaleWithZoom ? pdfFontSize : screenFontSize,
    pdfFontSize,
    screenFontSize,
    scaleWithZoom,
    textRotationMode: saved.textRotationMode === 'upright' ? 'upright' : 'line',
    recalculateOnRotate:
      typeof saved.recalculateOnRotate === 'boolean'
        ? saved.recalculateOnRotate
        : fallback.recalculateOnRotate,
  };
}

export function saveMeasureSettings(settings: MeasureSettings): void {
  safeWriteJson(KEYS.measureSettings, settings);
}

export function sanitizeToolSnapPatch(
  tool: ToolId,
  patch: Partial<ToolSnapSettings>,
  current?: ToolSnapSettings
): ToolSnapSettings {
  const base = current || INITIAL_TOOL_SNAP_SETTINGS[tool] || DEFAULT_TOOL_SNAP;
  const next = { ...base, ...patch };
  if (tool === 'typewriter' || tool === 'signature' || tool === 'stamp') {
    if (!next.snapBaseline) {
      next.smartAlignEnabled = false;
    }
  }
  return next;
}

export function loadFormatPresets(defaults: FormatPreset[]): FormatPreset[] {
  const saved = safeReadJson<FormatPreset[]>(KEYS.formatPresets);
  if (!Array.isArray(saved) || saved.length === 0) {
    return defaults.map((p) => ({
      ...p,
      overrideKeys: [...p.overrideKeys],
      overrideValues: { ...p.overrideValues },
    }));
  }
  return saved.map((p) => ({
    ...p,
    saveMoreOptions: Boolean(p.saveMoreOptions),
    allowMainTabSync: Boolean(p.allowMainTabSync),
    overrideKeys: Array.isArray(p.overrideKeys) ? p.overrideKeys : [],
    overrideValues: p.overrideValues && typeof p.overrideValues === 'object' ? p.overrideValues : {},
  }));
}

export function saveFormatPresets(presets: FormatPreset[]): void {
  safeWriteJson(KEYS.formatPresets, presets);
}

export function loadActivePresetId(): string | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage.getItem(KEYS.activePresetId) || null;
  } catch {
    return null;
  }
}

export function saveActivePresetId(id: string | null): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    if (id) {
      window.localStorage.setItem(KEYS.activePresetId, id);
    } else {
      window.localStorage.removeItem(KEYS.activePresetId);
    }
  } catch {
    // ignore
  }
}

export function loadToolPresets(defaults: ToolPresetsMap): ToolPresetsMap {
  ensureV4DefaultsMigration();
  const saved = safeReadJson<ToolPresetsMap>(KEYS.toolPresets);
  const migrateV2 = needsV2DefaultsMigration();
  const result: ToolPresetsMap = {};
  const allKeys = new Set<ToolId>([
    ...(Object.keys(defaults) as ToolId[]),
    ...(saved && typeof saved === 'object' ? (Object.keys(saved) as ToolId[]) : []),
  ]);

  allKeys.forEach((k) => {
    const defList = defaults[k] || [];
    const savedList = saved && typeof saved === 'object' ? saved[k] : undefined;
    const isTextTool = isTextCapableToolOrType(k);
    const isHighlightTool = k === 'highlight' || k === 'area-highlight';
    if (Array.isArray(savedList) && savedList.length > 0) {
      result[k] = savedList.map((p) => {
        const borderOpacity =
          p.borderOpacity ?? (p.borderColor === 'transparent' ? 0 : 1);
        let fillOpacity = p.fillOpacity ?? (p.fillColor === 'transparent' ? 0 : 1);
        if (migrateV2 && p.isDefault) {
          if (k === 'rect' && fillOpacity === 0.45) fillOpacity = 1;
          if (k === 'textbox' && fillOpacity === 0.95) fillOpacity = 1;
        }
        const overrideValues =
          p.overrideValues && typeof p.overrideValues === 'object' ? { ...p.overrideValues } : {};
        if (overrideValues.fontFamily) {
          overrideValues.fontFamily = normalizeToStandardPdfFontFamily(overrideValues.fontFamily);
        }
        const resolvedTextColor =
          typeof p.textColor === 'string' && p.textColor.trim()
            ? p.textColor
            : typeof overrideValues.textColor === 'string' && overrideValues.textColor.trim()
            ? overrideValues.textColor
            : isTextTool
            ? '#0F172A'
            : undefined;
        const resolvedTextOpacity =
          typeof p.textOpacity === 'number' && Number.isFinite(p.textOpacity)
            ? Math.max(0, Math.min(1, p.textOpacity))
            : typeof overrideValues.textOpacity === 'number' && Number.isFinite(overrideValues.textOpacity)
            ? Math.max(0, Math.min(1, overrideValues.textOpacity))
            : isTextTool
            ? 1
            : undefined;
        const resolvedHighlightTextOpacity =
          typeof p.highlightTextOpacity === 'number' && Number.isFinite(p.highlightTextOpacity)
            ? Math.max(0, Math.min(1, p.highlightTextOpacity))
            : typeof overrideValues.highlightTextOpacity === 'number' &&
              Number.isFinite(overrideValues.highlightTextOpacity)
            ? Math.max(0, Math.min(1, overrideValues.highlightTextOpacity))
            : isHighlightTool
            ? 0
            : undefined;
        const autoName = generatePresetAutoName(
          p.borderColor,
          p.fillColor,
          fillOpacity,
          isTextTool ? resolvedTextColor : undefined
        );
        const isLocked = Boolean(p.isLocked);
        const shouldMigrateLegacyName =
          !isLocked && !p.isCustomName && (!p.name || LEGACY_STOCK_PRESET_NAMES.has(p.name));
        const shouldRefreshAutoName =
          !isLocked && migrateV2 && Boolean(p.isDefault) && !p.isCustomName;
        return {
          ...p,
          name: shouldMigrateLegacyName || shouldRefreshAutoName ? autoName : p.name || autoName,
          isCustomName:
            typeof p.isCustomName === 'boolean'
              ? p.isCustomName
              : !isLocked && Boolean(p.name) && !LEGACY_STOCK_PRESET_NAMES.has(p.name) && p.name !== autoName,
          borderOpacity,
          fillOpacity,
          ...(isHighlightTool || resolvedHighlightTextOpacity !== undefined
            ? { highlightTextOpacity: resolvedHighlightTextOpacity }
            : {}),
          ...(isTextTool || resolvedTextColor !== undefined ? { textColor: resolvedTextColor } : {}),
          ...(isTextTool || resolvedTextOpacity !== undefined
            ? { textOpacity: resolvedTextOpacity }
            : {}),
          saveMoreOptions: Boolean(p.saveMoreOptions),
          allowMainTabSync: Boolean(p.allowMainTabSync),
          overrideKeys: Array.isArray(p.overrideKeys) ? p.overrideKeys : [],
          overrideValues,
        };
      });
      if (k === 'typewriter') {
        const secondaryPresets = result[k]!.filter((p) => p.id !== LOCKED_TYPEWRITER_PRESET.id);
        result[k] = [
          {
            ...LOCKED_TYPEWRITER_PRESET,
            overrideKeys: [...LOCKED_TYPEWRITER_PRESET.overrideKeys],
            overrideValues: { ...LOCKED_TYPEWRITER_PRESET.overrideValues },
          },
          ...secondaryPresets,
        ];
      }
    } else {
      result[k] = defList.map((p) => ({
        ...p,
        overrideKeys: [...p.overrideKeys],
        overrideValues: { ...p.overrideValues },
      }));
    }
  });

  if (migrateV2) {
    markV2DefaultsMigratedIfReady();
  }
  return result;
}

export function saveToolPresets(presetsMap: ToolPresetsMap): void {
  safeWriteJson(KEYS.toolPresets, presetsMap);
}

export function loadToolActivePresets(): ToolActivePresetMap {
  ensureV4DefaultsMigration();
  const saved = safeReadJson<ToolActivePresetMap>(KEYS.toolActivePresets);
  if (!saved || typeof saved !== 'object') return {};
  return { ...saved };
}

export function saveToolActivePresets(activePresets: ToolActivePresetMap): void {
  safeWriteJson(KEYS.toolActivePresets, activePresets);
}

function sanitizeCapLinkEntry(
  raw: Partial<LineCapLinkSettings> | undefined,
  fallback: LineCapLinkSettings
): LineCapLinkSettings {
  if (!raw || typeof raw !== 'object') return { ...fallback };
  return {
    linked: typeof raw.linked === 'boolean' ? raw.linked : fallback.linked,
    linkCapType: typeof raw.linkCapType === 'boolean' ? raw.linkCapType : fallback.linkCapType,
    linkCapAlign: typeof raw.linkCapAlign === 'boolean' ? raw.linkCapAlign : fallback.linkCapAlign,
    ribbonButtonAction:
      raw.ribbonButtonAction === 'type-only' || raw.ribbonButtonAction === 'align-only'
        ? raw.ribbonButtonAction
        : 'both',
  };
}

export function loadCapLinkSettings(
  fallback = DEFAULT_CAP_LINK_SETTINGS
): LineCapLinkSettings {
  const saved = safeReadJson<Partial<LineCapLinkSettings>>(KEYS.capLinkSettings);
  return sanitizeCapLinkEntry(saved || undefined, fallback);
}

export function saveCapLinkSettings(settings: LineCapLinkSettings): void {
  safeWriteJson(KEYS.capLinkSettings, settings);
}

export function loadToolCapLinkSettings(
  fallback: ToolCapLinkSettingsMap = INITIAL_TOOL_CAP_LINK_SETTINGS
): ToolCapLinkSettingsMap {
  const saved = safeReadJson<ToolCapLinkSettingsMap>(KEYS.toolCapLinkSettings);
  const result: ToolCapLinkSettingsMap = {};
  const allKeys = new Set<ToolId>([
    ...(Object.keys(fallback) as ToolId[]),
    ...(saved && typeof saved === 'object' ? (Object.keys(saved) as ToolId[]) : []),
  ]);
  allKeys.forEach((k) => {
    const base = fallback[k] || DEFAULT_CAP_LINK_SETTINGS;
    const stored = saved && typeof saved === 'object' ? saved[k] : undefined;
    result[k] = sanitizeCapLinkEntry(stored, base);
  });
  return result;
}

export function saveToolCapLinkSettings(settings: ToolCapLinkSettingsMap): void {
  safeWriteJson(KEYS.toolCapLinkSettings, settings);
}

export function loadSymbolAlignments(
  fallback = DEFAULT_SYMBOL_ALIGNMENTS
): Record<LineCapStyle, LineCapAlign> {
  ensureMeasureCapsV1Migration();
  const saved = safeReadJson<Partial<Record<LineCapStyle, LineCapAlign>>>(KEYS.symbolAlignments);
  if (!saved || typeof saved !== 'object') return { ...fallback };
  const merged: Record<LineCapStyle, LineCapAlign> = { ...fallback };
  (Object.keys(fallback) as LineCapStyle[]).forEach((k) => {
    if (saved[k] === 'center' || saved[k] === 'edge') {
      merged[k] = saved[k]!;
    }
  });
  return merged;
}

export function saveSymbolAlignments(alignments: Record<LineCapStyle, LineCapAlign>): void {
  safeWriteJson(KEYS.symbolAlignments, alignments);
}

const CAP_TOOLS: ToolId[] = ['line', 'arrow', 'distance'];

export function loadToolLineCapLists(): ToolLineCapListMap {
  ensureMeasureCapsV1Migration();
  const saved = safeReadJson<ToolLineCapListMap>(KEYS.toolLineCapLists);
  const result: ToolLineCapListMap = {};
  const keys = new Set<ToolId>([
    ...CAP_TOOLS,
    ...(saved && typeof saved === 'object' ? (Object.keys(saved) as ToolId[]) : []),
  ]);
  keys.forEach((t) => {
    result[t] = getLineCapListConfigForTool(saved || {}, t);
  });
  return result;
}

export function saveToolLineCapLists(map: ToolLineCapListMap): void {
  safeWriteJson(KEYS.toolLineCapLists, map);
}

export function loadSavedTextEntries(): SavedTextEntry[] {
  const saved = safeReadJson<SavedTextEntry[]>(KEYS.savedTextEntries);
  if (!Array.isArray(saved) || saved.length === 0) {
    return createDefaultSavedTextEntries();
  }
  return saved
    .filter((item) => item && typeof item === 'object' && typeof item.id === 'string')
    .map((item) => {
      const kind: SavedTextEntry['kind'] =
        item.kind === 'date' ? 'date' : item.kind === 'address' ? 'address' : 'text';
      const rawParts = Array.isArray(item.addressParts) ? item.addressParts : [];
      const addressParts =
        kind === 'address'
          ? Array.from({ length: 6 }, (_, i) => (typeof rawParts[i] === 'string' ? rawParts[i] : ''))
          : undefined;
      return {
        id: item.id,
        kind,
        text: typeof item.text === 'string' ? item.text : '',
        dateFormat: item.dateFormat || 'MM/DD/YYYY',
        ...(kind === 'date' ? { dateConfig: sanitizeDateConfig(item.dateConfig) } : {}),
        ...(addressParts ? { addressParts } : {}),
        visible: typeof item.visible === 'boolean' ? item.visible : true,
        allowSplitting: typeof item.allowSplitting === 'boolean' ? item.allowSplitting : true,
      };
    });
}

export function saveSavedTextEntries(entries: SavedTextEntry[]): void {
  safeWriteJson(KEYS.savedTextEntries, entries);
}

export interface SavedTextPinSettings {
  docked: boolean;
  detached: boolean;
}

export const DEFAULT_SAVED_TEXT_PINS: SavedTextPinSettings = {
  docked: false,
  detached: true,
};

export function loadSavedTextPins(): SavedTextPinSettings {
  const saved = safeReadJson<Partial<SavedTextPinSettings>>(KEYS.savedTextPins);
  if (!saved || typeof saved !== 'object') {
    return { ...DEFAULT_SAVED_TEXT_PINS };
  }
  return {
    docked: typeof saved.docked === 'boolean' ? saved.docked : DEFAULT_SAVED_TEXT_PINS.docked,
    detached:
      typeof saved.detached === 'boolean' ? saved.detached : DEFAULT_SAVED_TEXT_PINS.detached,
  };
}

export function saveSavedTextPins(pins: SavedTextPinSettings): void {
  safeWriteJson(KEYS.savedTextPins, pins);
}

export function loadStamps(defaults: PredefinedStamp[]): PredefinedStamp[] {
  const saved = safeReadJson<PredefinedStamp[]>(KEYS.stamps);
  if (!Array.isArray(saved) || saved.length === 0) {
    return defaults.map((s) => {
      const hasVisibleBorder = Boolean(
        s.borderColor !== 'transparent' &&
          (s.borderOpacity ?? 1) > 0 &&
          (s.borderWidth ?? 2) > 0
      );
      return {
        ...s,
        visible: s.visible !== false,
        borderOpacity: s.borderOpacity ?? 1,
        fillOpacity: s.fillOpacity ?? 1,
        textOpacity: s.textOpacity ?? 1,
        defaultWidthPt:
          s.defaultWidthPt ?? (s.kind === 'signature-image' ? 150 : s.kind === 'symbol-stamp' ? 48 : 120),
        defaultHeightPt:
          s.defaultHeightPt ?? (s.kind === 'signature-image' ? 54 : s.kind === 'symbol-stamp' ? 48 : 30),
        writingLineOffsetY:
          s.writingLineOffsetY ??
          (s.kind === 'signature-image' ? 0.85 : s.kind === 'text-stamp' ? 0.68 : 1.0),
        centerOffsetX: s.centerOffsetX ?? 0.5,
        ...(s.kind === 'symbol-stamp'
          ? {
              cellCenterOffsetX:
                typeof s.cellCenterOffsetX === 'number' && Number.isFinite(s.cellCenterOffsetX)
                  ? Math.max(-0.25, Math.min(1.25, s.cellCenterOffsetX))
                  : 0.5,
              cellCenterOffsetY:
                typeof s.cellCenterOffsetY === 'number' && Number.isFinite(s.cellCenterOffsetY)
                  ? Math.max(-0.25, Math.min(1.25, s.cellCenterOffsetY))
                  : 0.5,
            }
          : {}),
        ...(s.kind === 'text-stamp'
          ? {
              snapWritingLine: typeof s.snapWritingLine === 'boolean' ? s.snapWritingLine : true,
              snapBorders: typeof s.snapBorders === 'boolean' ? s.snapBorders : hasVisibleBorder,
              borderSnapAlign: s.borderSnapAlign === 'center' ? 'center' : 'outer-edge',
            }
          : {}),
        autoShrink: typeof s.autoShrink === 'boolean' ? s.autoShrink : false,
        autoExpand: s.autoExpand ?? false,
        updateSizeOnPdfResize: s.updateSizeOnPdfResize ?? true,
        dimensionsLinked: s.dimensionsLinked ?? true,
      };
    });
  }
  return saved
    .filter((s) => s && typeof s === 'object' && typeof s.id === 'string')
    .map((s) => {
      const kind: PredefinedStamp['kind'] =
        s.kind === 'signature-image' || s.kind === 'checkmark' || s.kind === 'symbol-stamp'
          ? s.kind
          : 'text-stamp';
      const hasVisibleBorder = Boolean(
        s.borderColor !== 'transparent' &&
          (s.borderOpacity ?? 1) > 0 &&
          (s.borderWidth ?? 2) > 0
      );
      return {
        ...s,
        kind,
        label: typeof s.label === 'string' && s.label.trim() ? s.label : 'Signature / Stamp',
        visible: typeof s.visible === 'boolean' ? s.visible : true,
        borderOpacity: typeof s.borderOpacity === 'number' ? s.borderOpacity : 1,
        fillOpacity: typeof s.fillOpacity === 'number' ? s.fillOpacity : 1,
        textOpacity: typeof s.textOpacity === 'number' ? s.textOpacity : 1,
        defaultWidthPt:
          typeof s.defaultWidthPt === 'number' && Number.isFinite(s.defaultWidthPt) && s.defaultWidthPt >= 12
            ? s.defaultWidthPt
            : kind === 'signature-image'
            ? 150
            : kind === 'symbol-stamp'
            ? 48
            : 120,
        defaultHeightPt:
          typeof s.defaultHeightPt === 'number' && Number.isFinite(s.defaultHeightPt) && s.defaultHeightPt >= 4
            ? s.defaultHeightPt
            : kind === 'signature-image'
            ? 54
            : kind === 'symbol-stamp'
            ? 48
            : 30,
        writingLineOffsetY:
          typeof s.writingLineOffsetY === 'number' && Number.isFinite(s.writingLineOffsetY)
            ? Math.max(0.05, Math.min(1.25, s.writingLineOffsetY))
            : kind === 'signature-image'
            ? 0.85
            : kind === 'text-stamp'
            ? 0.68
            : 1.0,
        centerOffsetX:
          typeof s.centerOffsetX === 'number' && Number.isFinite(s.centerOffsetX)
            ? Math.max(0.05, Math.min(0.95, s.centerOffsetX))
            : 0.5,
        ...(kind === 'symbol-stamp'
          ? {
              cellCenterOffsetX:
                typeof s.cellCenterOffsetX === 'number' && Number.isFinite(s.cellCenterOffsetX)
                  ? Math.max(-0.25, Math.min(1.25, s.cellCenterOffsetX))
                  : 0.5,
              cellCenterOffsetY:
                typeof s.cellCenterOffsetY === 'number' && Number.isFinite(s.cellCenterOffsetY)
                  ? Math.max(-0.25, Math.min(1.25, s.cellCenterOffsetY))
                  : 0.5,
            }
          : {}),
        ...(kind === 'text-stamp'
          ? {
              snapWritingLine: typeof s.snapWritingLine === 'boolean' ? s.snapWritingLine : true,
              snapBorders: typeof s.snapBorders === 'boolean' ? s.snapBorders : hasVisibleBorder,
              borderSnapAlign: s.borderSnapAlign === 'center' ? 'center' : 'outer-edge',
            }
          : {}),
        autoShrink: typeof s.autoShrink === 'boolean' ? s.autoShrink : false,
        autoExpand: typeof s.autoExpand === 'boolean' ? s.autoExpand : false,
        updateSizeOnPdfResize:
          typeof s.updateSizeOnPdfResize === 'boolean' ? s.updateSizeOnPdfResize : true,
        dimensionsLinked:
          typeof s.dimensionsLinked === 'boolean' ? s.dimensionsLinked : true,
      };
    });
}

export function saveStamps(stamps: PredefinedStamp[]): void {
  safeWriteJson(KEYS.stamps, stamps);
}

export interface PagesPanelState {
  x: number;
  y: number;
  isDetached: boolean;
  isPinned: boolean;
  isCollapsed: boolean;
}

export const DEFAULT_PAGES_PANEL_STATE: PagesPanelState = {
  x: 24,
  y: 148,
  isDetached: false,
  isPinned: false,
  isCollapsed: false,
};

export function loadPagesPanelState(): PagesPanelState {
  const saved = safeReadJson<Partial<PagesPanelState>>(KEYS.pagesPanel);
  if (!saved || typeof saved !== 'object') {
    return { ...DEFAULT_PAGES_PANEL_STATE };
  }
  const winW = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const winH = typeof window !== 'undefined' ? window.innerHeight : 800;
  const rawX = typeof saved.x === 'number' && Number.isFinite(saved.x) ? saved.x : DEFAULT_PAGES_PANEL_STATE.x;
  const rawY = typeof saved.y === 'number' && Number.isFinite(saved.y) ? saved.y : DEFAULT_PAGES_PANEL_STATE.y;
  return {
    x: Math.max(8, Math.min(Math.max(8, winW - 316), rawX)),
    y: Math.max(8, Math.min(Math.max(8, winH - 64), rawY)),
    isDetached:
      typeof saved.isDetached === 'boolean'
        ? saved.isDetached
        : DEFAULT_PAGES_PANEL_STATE.isDetached,
    isPinned:
      typeof saved.isPinned === 'boolean' ? saved.isPinned : DEFAULT_PAGES_PANEL_STATE.isPinned,
    isCollapsed:
      typeof saved.isCollapsed === 'boolean'
        ? saved.isCollapsed
        : DEFAULT_PAGES_PANEL_STATE.isCollapsed,
  };
}

export function savePagesPanelState(state: PagesPanelState): void {
  safeWriteJson(KEYS.pagesPanel, state);
}

export const DEFAULT_QUICK_TAG_SETTINGS: QuickTagSettings = {
  topMarginPt: 36, // 0.5 in
  unit: 'in',
  fontSize: 32,
  textColor: '#DC2626',
  background: 'transparent',
};

export function loadQuickTagSettings(): QuickTagSettings {
  const saved = safeReadJson<Partial<QuickTagSettings>>(KEYS.quickTagSettings);
  if (!saved || typeof saved !== 'object') {
    return { ...DEFAULT_QUICK_TAG_SETTINGS };
  }
  const topMarginPt =
    typeof saved.topMarginPt === 'number' && Number.isFinite(saved.topMarginPt)
      ? Math.max(0, Math.min(720, saved.topMarginPt))
      : DEFAULT_QUICK_TAG_SETTINGS.topMarginPt;
  const fontSize =
    typeof saved.fontSize === 'number' && Number.isFinite(saved.fontSize)
      ? Math.max(6, Math.min(144, saved.fontSize))
      : DEFAULT_QUICK_TAG_SETTINGS.fontSize;
  return {
    topMarginPt,
    unit: saved.unit === 'pt' ? 'pt' : 'in',
    fontSize,
    textColor:
      typeof saved.textColor === 'string' && saved.textColor.trim()
        ? saved.textColor
        : DEFAULT_QUICK_TAG_SETTINGS.textColor,
    background: saved.background === 'white' ? 'white' : 'transparent',
  };
}

export function saveQuickTagSettings(settings: QuickTagSettings): void {
  safeWriteJson(KEYS.quickTagSettings, settings);
}

export const ALLOWED_PAGE_CACHE_BUDGETS_MB = [256, 512, 1024, 2048] as const;

export const DEFAULT_GENERAL_APP_SETTINGS: GeneralAppSettings = {
  showExportButton: true,
  showTagInput: true,
  saveAsFilenameTemplate: '{name}',
  exportFilenameTemplate: '{name}_edited',
  pageCacheBudgetMb: 512,
};

export function loadGeneralAppSettings(): GeneralAppSettings {
  const saved = safeReadJson<Partial<GeneralAppSettings>>(KEYS.generalSettings);
  if (!saved || typeof saved !== 'object') {
    return { ...DEFAULT_GENERAL_APP_SETTINGS };
  }
  const savedBudget =
    typeof saved.pageCacheBudgetMb === 'number' &&
    (ALLOWED_PAGE_CACHE_BUDGETS_MB as readonly number[]).includes(saved.pageCacheBudgetMb)
      ? saved.pageCacheBudgetMb
      : DEFAULT_GENERAL_APP_SETTINGS.pageCacheBudgetMb;
  return {
    showExportButton:
      typeof saved.showExportButton === 'boolean'
        ? saved.showExportButton
        : DEFAULT_GENERAL_APP_SETTINGS.showExportButton,
    showTagInput:
      typeof saved.showTagInput === 'boolean'
        ? saved.showTagInput
        : DEFAULT_GENERAL_APP_SETTINGS.showTagInput,
    saveAsFilenameTemplate:
      typeof saved.saveAsFilenameTemplate === 'string'
        ? saved.saveAsFilenameTemplate
        : DEFAULT_GENERAL_APP_SETTINGS.saveAsFilenameTemplate,
    exportFilenameTemplate:
      typeof saved.exportFilenameTemplate === 'string'
        ? saved.exportFilenameTemplate
        : DEFAULT_GENERAL_APP_SETTINGS.exportFilenameTemplate,
    pageCacheBudgetMb: savedBudget,
  };
}

export function saveGeneralAppSettings(settings: GeneralAppSettings): void {
  safeWriteJson(KEYS.generalSettings, settings);
}

export function resolveOutputPdfFilename(
  template: string,
  originalFileName: string,
  fallbackTemplate: string = '{name}'
): string {
  const base = (originalFileName || '').replace(/(_edited)?\.pdf$/i, '').trim() || 'document';
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const localDate = `${yyyy}-${mm}-${dd}`;

  const applyTemplate = (rawTpl: string): string => {
    const replaced = rawTpl
      .replace(/\{name\}/gi, base)
      .replace(/\{date\}/gi, localDate)
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
      .trim()
      .replace(/^\.+|\.+$/g, '')
      .trim();
    const stem = replaced
      .replace(/\.pdf$/i, '')
      .trim()
      .replace(/^\.+|\.+$/g, '')
      .trim();
    if (!stem) return '';
    return `${stem}.pdf`;
  };

  return (
    applyTemplate(template || '') ||
    applyTemplate(fallbackTemplate || '{name}') ||
    `${base}.pdf`
  );
}

