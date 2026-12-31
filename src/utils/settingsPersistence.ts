import {
  AnnotationStyle,
  DistanceScale,
  DocumentViewMode,
  FormModeEditTrigger,
  FormatPreset,
  GeneralAppSettings,
  InspectZoomSettings,
  LineCapAlign,
  LineCapStyle,
  LineCapLinkSettings,
  MeasureSettings,
  NamedPrintPreset,
  PredefinedStamp,
  PrintCustomPaperSize,
  PrintOrientationMode,
  PrintPagePlacement,
  PrintRegionNorm,
  PrintScaleMode,
  PrintScopeMode,
  PrintSettings,
  PrintSubsetMode,
  PrintWhatMode,
  QuickTagSettings,
  SavedTextEntry,
  ToolActivePresetMap,
  ToolCapLinkSettingsMap,
  ToolFormFieldDefaultsMap,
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
  generatePresetAutoName,
  getLockedPresetForTool,
  isFormFieldType,
  isTextOrMarkColorCapable,
  normalizeToStandardPdfFontFamily,
  resolveAnnotationCssFontFamily,
} from './styleCapabilities';
import { DEFAULT_BLUEPRINT_CACHE_SORT_ORDER } from './blueprintSheetIndex';
import {
  BLUEPRINT_MAIN_RIBBON_LAYOUT,
  DEFAULT_MAIN_RIBBON_LAYOUT,
  MainRibbonEntry,
  MainRibbonItemId,
  MainRibbonLayoutPrefs,
  collapseMainRibbonDividers,
  createDefaultMainRibbonLayoutPrefs,
  getAllDefaultMainRibbonItemIds,
  getUsedMainRibbonItemIds,
  sanitizeMainRibbonEntries,
} from './ribbonConfig';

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
  blueprintDistanceScale: 'hezpdf.blueprintDistanceScale.v1',
  blueprintMeasureSettings: 'hezpdf.blueprintMeasureSettings.v1',
  blueprintDistanceToolStyle: 'hezpdf.blueprintDistanceToolStyle.v1',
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
  inspectZoomSettings: 'hezpdf.inspectZoomSettings.v1',
  tempFormFieldColor: 'hezpdf.tempFormFieldColor.v1',
  formModeEditTrigger: 'hezpdf.formModeEditTrigger.v1',
  toolFormFieldDefaults: 'hezpdf.toolFormFieldDefaults.v1',
  pageQueueHotkeys: 'hezpdf.pageQueueHotkeys.v1',
  stamps: 'hezpdf.stamps.v1',
  lockStampsByDefault: 'hezpdf.lockStampsByDefault.v1',
  checkmarkStampId: 'hezpdf.checkmarkStampId.v1',
  defaultsV2Applied: 'hezpdf.defaultsMigration.v2',
  defaultsV3Applied: 'hezpdf.defaultsMigration.v3',
  defaultsV4Applied: 'hezpdf.defaultsMigration.v4',
  measureCapsV1Applied: 'hezpdf.measureCapsMigration.v1',
  formToolDefaultsV1Applied: 'hezpdf.formToolDefaultsMigrated.v1',
  formToolDefaultsV2Applied: 'hezpdf.formToolDefaultsMigrated.v2',
  mainRibbonLayout: 'hezpdf.mainRibbonLayout.v1',
} as const;

const FORM_TOOL_KEYS: ToolId[] = [
  'form-textfield',
  'form-checkbox',
  'form-radio',
  'form-dropdown',
  'form-listbox',
  'form-button',
];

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

export function ensureFormToolDefaultsV1Migration(): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const v1Done = window.localStorage.getItem(KEYS.formToolDefaultsV1Applied) === '1';
    const v2Done = window.localStorage.getItem(KEYS.formToolDefaultsV2Applied) === '1';
    if (v1Done && v2Done) return;

    // 1. Refresh ONLY the 6 form-* keys inside persisted toolPresets (leave all non-form tools untouched)
    const savedPresets = safeReadJson<ToolPresetsMap>(KEYS.toolPresets);
    if (savedPresets && typeof savedPresets === 'object') {
      const nextPresets: ToolPresetsMap = { ...savedPresets };
      FORM_TOOL_KEYS.forEach((k) => {
        const defList = DEFAULT_TOOL_PRESETS[k];
        if (Array.isArray(defList)) {
          nextPresets[k] = defList.map((p) => ({
            ...p,
            overrideKeys: [...p.overrideKeys],
            overrideValues: { ...p.overrideValues },
          }));
        }
      });
      safeWriteJson(KEYS.toolPresets, nextPresets);
    }

    // 2. Refresh ONLY the 6 form-* keys inside persisted toolSnapSettings if v1 has not run yet
    if (!v1Done) {
      const savedSnap = safeReadJson<ToolSnapSettingsMap>(KEYS.toolSnap);
      if (savedSnap && typeof savedSnap === 'object') {
        const nextSnap: ToolSnapSettingsMap = { ...savedSnap };
        FORM_TOOL_KEYS.forEach((k) => {
          nextSnap[k] = { ...(INITIAL_TOOL_SNAP_SETTINGS[k] || DEFAULT_TOOL_SNAP) };
        });
        safeWriteJson(KEYS.toolSnap, nextSnap);
      }
    }

    // 3. Ensure borderless form-* toolStyles keep a 1 pt default border width so switching to a bordered preset works immediately
    const savedStyles = safeReadJson<ToolStyleMap>(KEYS.toolStyles);
    if (savedStyles && typeof savedStyles === 'object') {
      let stylesChanged = false;
      const nextStyles: ToolStyleMap = { ...savedStyles };
      FORM_TOOL_KEYS.forEach((k) => {
        const st = nextStyles[k];
        if (
          st &&
          typeof st === 'object' &&
          st.strokeColor === 'transparent' &&
          (st.strokeWidth === 0 || st.strokeWidth === undefined)
        ) {
          nextStyles[k] = { ...st, strokeWidth: 1 };
          stylesChanged = true;
        }
      });
      if (stylesChanged) {
        safeWriteJson(KEYS.toolStyles, nextStyles);
      }
    }

    // 4. Mark one-time migration complete so future user customizations persist normally
    window.localStorage.setItem(KEYS.formToolDefaultsV1Applied, '1');
    window.localStorage.setItem(KEYS.formToolDefaultsV2Applied, '1');
  } catch {
    // ignore storage quota or private-mode errors
  }
}

export function loadToolSnapSettings(): ToolSnapSettingsMap {
  ensureFormToolDefaultsV1Migration();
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
      const clampOversize = (val: unknown, fallback: number): number => {
        const n = Number(val);
        if (!Number.isFinite(n)) return fallback;
        return Math.max(0, Math.min(40, Math.round(n)));
      };
      const isCbOrRadio = k === 'form-checkbox' || k === 'form-radio';
      const next: ToolSnapSettings = {
        ...base,
        ...stored,
        snapUnderscoreLines: stored.snapUnderscoreLines ?? base.snapUnderscoreLines ?? true,
        snapHorizontalLines: stored.snapHorizontalLines ?? base.snapHorizontalLines ?? false,
        snapCellCenter: stored.snapCellCenter ?? base.snapCellCenter ?? false,
        ...(isCbOrRadio
          ? {
              circleSnapEnabled: stored.circleSnapEnabled ?? base.circleSnapEnabled ?? true,
              autoShrink: stored.autoShrink ?? base.autoShrink ?? true,
              autoExpand: stored.autoExpand ?? base.autoExpand ?? false,
              borderlessOversizePct: clampOversize(
                stored.borderlessOversizePct,
                base.borderlessOversizePct ?? 20
              ),
            }
          : {}),
      };
      // Upgrade legacy stamp defaults migrated into signature before smart alignment & writing-line snap
      if (isLegacySignatureMigration && stored.smartAlignEnabled === undefined) {
        next.snapBaseline = true;
        next.smartAlignEnabled = true;
      }
      if (
        (k === 'typewriter' ||
          k === 'signature' ||
          k === 'stamp' ||
          k === 'form-textfield' ||
          k === 'form-dropdown') &&
        !next.snapBaseline
      ) {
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
    snapToPrintMargins:
      typeof saved.snapToPrintMargins === 'boolean'
        ? saved.snapToPrintMargins
        : DEFAULT_SNAP_PROXIMITY.snapToPrintMargins ?? true,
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
      typewriterTabIndentIn: DEFAULT_SNAP_OFFSET_SETTINGS.typewriterTabIndentIn,
    };
  }
  const pct = (v: unknown, fb = 0) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return fb;
    return Math.round(Math.max(-200, Math.min(200, v)) * 100) / 100;
  };
  const tabIn = (v: unknown, fb = DEFAULT_SNAP_OFFSET_SETTINGS.typewriterTabIndentIn) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return fb;
    return Math.round(Math.max(0, Math.min(4, v)) * 1000) / 1000;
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
    typewriterTabIndentIn: tabIn(
      saved.typewriterTabIndentIn,
      DEFAULT_SNAP_OFFSET_SETTINGS.typewriterTabIndentIn
    ),
  };
}

export function saveSnapOffsetSettings(settings: SnapOffsetSettings): void {
  safeWriteJson(KEYS.snapOffsets, settings);
}

export function loadToolStyles(defaults: ToolStyleMap): ToolStyleMap {
  ensureV4DefaultsMigration();
  ensureMeasureCapsV1Migration();
  ensureFormToolDefaultsV1Migration();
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
        combined.fontFamily = isFormFieldType(k)
          ? normalizeToStandardPdfFontFamily(combined.fontFamily)
          : resolveAnnotationCssFontFamily(combined.fontFamily);
      }
      if (migrateV2) {
        if (k === 'rect') {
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

export const DEFAULT_BLUEPRINT_DISTANCE_SCALE: DistanceScale = {
  paperValue: 0.25,
  paperUnit: 'in',
  realValue: 1,
  realUnit: 'ft',
};

function loadDistanceScaleFromKey(key: string, fallback: DistanceScale): DistanceScale {
  const saved = safeReadJson<Partial<DistanceScale>>(key);
  if (!saved || typeof saved !== 'object') return { ...fallback };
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
  return { ...fallback };
}

export function loadDistanceScale(fallback: DistanceScale): DistanceScale {
  return loadDistanceScaleFromKey(KEYS.distanceScale, fallback);
}

export function saveDistanceScale(scale: DistanceScale): void {
  safeWriteJson(KEYS.distanceScale, scale);
}

export function loadBlueprintDistanceScale(
  fallback: DistanceScale = DEFAULT_BLUEPRINT_DISTANCE_SCALE
): DistanceScale {
  return loadDistanceScaleFromKey(KEYS.blueprintDistanceScale, fallback);
}

export function saveBlueprintDistanceScale(scale: DistanceScale): void {
  safeWriteJson(KEYS.blueprintDistanceScale, scale);
}

function loadMeasureSettingsFromKey(
  key: string,
  fallback: MeasureSettings = DEFAULT_MEASURE_SETTINGS
): MeasureSettings {
  const saved = safeReadJson<Partial<MeasureSettings>>(key);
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

export function loadMeasureSettings(fallback: MeasureSettings = DEFAULT_MEASURE_SETTINGS): MeasureSettings {
  return loadMeasureSettingsFromKey(KEYS.measureSettings, fallback);
}

export function saveMeasureSettings(settings: MeasureSettings): void {
  safeWriteJson(KEYS.measureSettings, settings);
}

export function loadBlueprintMeasureSettings(
  fallback: MeasureSettings = DEFAULT_MEASURE_SETTINGS
): MeasureSettings {
  return loadMeasureSettingsFromKey(KEYS.blueprintMeasureSettings, fallback);
}

export function saveBlueprintMeasureSettings(settings: MeasureSettings): void {
  safeWriteJson(KEYS.blueprintMeasureSettings, settings);
}

export function loadBlueprintDistanceToolStyle(fallback: AnnotationStyle): AnnotationStyle {
  const saved = safeReadJson<Partial<AnnotationStyle>>(KEYS.blueprintDistanceToolStyle);
  if (!saved || typeof saved !== 'object') return { ...fallback };
  const combined: AnnotationStyle = { ...fallback, ...saved };
  if (combined.fontFamily) {
    combined.fontFamily = normalizeToStandardPdfFontFamily(combined.fontFamily);
  }
  delete combined.baselinePaddingPct;
  return combined;
}

export function saveBlueprintDistanceToolStyle(style: AnnotationStyle): void {
  safeWriteJson(KEYS.blueprintDistanceToolStyle, style);
}

export function sanitizeToolSnapPatch(
  tool: ToolId,
  patch: Partial<ToolSnapSettings>,
  current?: ToolSnapSettings
): ToolSnapSettings {
  const base = current || INITIAL_TOOL_SNAP_SETTINGS[tool] || DEFAULT_TOOL_SNAP;
  const next = { ...base, ...patch };
  if (
    tool === 'typewriter' ||
    tool === 'signature' ||
    tool === 'stamp' ||
    tool === 'form-textfield' ||
    tool === 'form-dropdown'
  ) {
    if (!next.snapBaseline) {
      next.smartAlignEnabled = false;
    }
  }
  if (tool === 'form-checkbox' || tool === 'form-radio') {
    const rawPct = Number(next.borderlessOversizePct);
    next.borderlessOversizePct = Number.isFinite(rawPct)
      ? Math.max(0, Math.min(40, Math.round(rawPct)))
      : 20;
    next.autoShrink = next.autoShrink !== false;
    next.autoExpand = Boolean(next.autoExpand);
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
  ensureFormToolDefaultsV1Migration();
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
    const isTextTool = isTextOrMarkColorCapable(k);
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
          overrideValues.fontFamily = isFormFieldType(k)
            ? normalizeToStandardPdfFontFamily(overrideValues.fontFamily)
            : resolveAnnotationCssFontFamily(overrideValues.fontFamily);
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
      const lockedPreset = getLockedPresetForTool(k);
      if (lockedPreset) {
        const secondaryPresets = result[k]!.filter((p) => p.id !== lockedPreset.id);
        result[k] = [
          {
            ...lockedPreset,
            overrideKeys: [...lockedPreset.overrideKeys],
            overrideValues: { ...lockedPreset.overrideValues },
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
  const result: ToolActivePresetMap = { ...saved };
  delete result.typewriter;
  return result;
}

export function saveToolActivePresets(activePresets: ToolActivePresetMap): void {
  const toPersist: ToolActivePresetMap = { ...activePresets };
  delete toPersist.typewriter;
  safeWriteJson(KEYS.toolActivePresets, toPersist);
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
  if (!Array.isArray(saved)) {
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
        ...(item.isDefaultPreset === true ? { isDefaultPreset: true } : {}),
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
      const isLegacyCheckmark = (s.kind as string) === 'checkmark';
      const kind: PredefinedStamp['kind'] =
        s.kind === 'signature-image' || s.kind === 'symbol-stamp'
          ? s.kind
          : isLegacyCheckmark
          ? 'symbol-stamp'
          : 'text-stamp';
      const hasVisibleBorder = Boolean(
        s.borderColor !== 'transparent' &&
          (s.borderOpacity ?? 1) > 0 &&
          (s.borderWidth ?? 2) > 0
      );
      return {
        ...s,
        kind,
        ...(isLegacyCheckmark && !s.symbolId ? { symbolId: 'plain-check' } : {}),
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

export function loadLockStampsByDefault(): boolean {
  const saved = safeReadJson<boolean>(KEYS.lockStampsByDefault);
  return saved === true;
}

export function saveLockStampsByDefault(locked: boolean): void {
  safeWriteJson(KEYS.lockStampsByDefault, locked);
}

export const DEFAULT_CHECKMARK_STAMP_ID = 'stamp-wd2-check';

export function loadCheckmarkStampId(): string | null {
  try {
    const raw = window.localStorage.getItem(KEYS.checkmarkStampId);
    if (raw === null) return DEFAULT_CHECKMARK_STAMP_ID;
    const parsed = JSON.parse(raw) as unknown;
    if (parsed === null || parsed === 'plain' || parsed === '__builtin-simple-checkmark__') {
      return null;
    }
    if (typeof parsed === 'string') {
      const trimmed = parsed.trim();
      return trimmed.length > 0 &&
        trimmed !== 'plain' &&
        trimmed !== '__builtin-simple-checkmark__'
        ? trimmed
        : null;
    }
    return DEFAULT_CHECKMARK_STAMP_ID;
  } catch {
    return DEFAULT_CHECKMARK_STAMP_ID;
  }
}

export function saveCheckmarkStampId(stampId: string | null): void {
  const normalized =
    stampId && stampId !== 'plain' && stampId !== '__builtin-simple-checkmark__' ? stampId : null;
  safeWriteJson(KEYS.checkmarkStampId, normalized);
}

export const DEFAULT_PAGES_PANEL_WIDTH = 312;
export const DEFAULT_PAGES_PANEL_HEIGHT = 460;
export const MIN_PAGES_PANEL_WIDTH = 260;
export const MAX_PAGES_PANEL_WIDTH = 680;
export const MIN_PAGES_PANEL_HEIGHT = 220;
export const MAX_PAGES_PANEL_HEIGHT = 1200;

export interface PagesPanelState {
  x: number;
  y: number;
  width?: number;
  height?: number;
  isDetached: boolean;
  isPinned: boolean;
  isCollapsed: boolean;
}

export const DEFAULT_PAGES_PANEL_STATE: PagesPanelState = {
  x: 24,
  y: 148,
  width: DEFAULT_PAGES_PANEL_WIDTH,
  height: DEFAULT_PAGES_PANEL_HEIGHT,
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
  const width =
    typeof saved.width === 'number' && Number.isFinite(saved.width)
      ? Math.round(Math.max(MIN_PAGES_PANEL_WIDTH, Math.min(MAX_PAGES_PANEL_WIDTH, saved.width)))
      : DEFAULT_PAGES_PANEL_WIDTH;
  const height =
    typeof saved.height === 'number' && Number.isFinite(saved.height)
      ? Math.round(Math.max(MIN_PAGES_PANEL_HEIGHT, Math.min(MAX_PAGES_PANEL_HEIGHT, saved.height)))
      : DEFAULT_PAGES_PANEL_HEIGHT;
  const rawX = typeof saved.x === 'number' && Number.isFinite(saved.x) ? saved.x : DEFAULT_PAGES_PANEL_STATE.x;
  const rawY = typeof saved.y === 'number' && Number.isFinite(saved.y) ? saved.y : DEFAULT_PAGES_PANEL_STATE.y;
  return {
    x: Math.max(8, Math.min(Math.max(8, winW - width - 8), rawX)),
    y: Math.max(8, Math.min(Math.max(8, winH - 64), rawY)),
    width,
    height,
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
  showExportButton: false,
  showTagInput: true,
  saveAsFilenameTemplate: '{name}',
  exportFilenameTemplate: '{name}_edited',
  pageCacheBudgetMb: 512,
  tabWidthByFilename: false,
  openPdfsInNewWindow: false,
  openDraggedImportedInNewWindow: true,
  permanentInsertionMode: true,
  restoreTabsOnStartup: true,
  confirmCloseUnsavedTabs: true,
  autoInstallUpdatesSilently: true,
  blueprintCacheSortEnabled: false,
  blueprintCacheSortOrder: [...DEFAULT_BLUEPRINT_CACHE_SORT_ORDER],
  themeMode: 'system',
  revealTextLayerOnSelection: false,
};

function sanitizeBlueprintCacheSortOrder(raw: unknown): string[] {
  const validSet = new Set<string>(DEFAULT_BLUEPRINT_CACHE_SORT_ORDER);
  const seen = new Set<string>();
  const result: string[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item !== 'string') continue;
      const norm = item.trim().toUpperCase();
      if (validSet.has(norm) && !seen.has(norm)) {
        seen.add(norm);
        result.push(norm);
      }
    }
  }
  for (const defKey of DEFAULT_BLUEPRINT_CACHE_SORT_ORDER) {
    if (!seen.has(defKey)) {
      seen.add(defKey);
      result.push(defKey);
    }
  }
  return result;
}

export function loadGeneralAppSettings(): GeneralAppSettings {
  const saved = safeReadJson<Partial<GeneralAppSettings>>(KEYS.generalSettings);
  if (!saved || typeof saved !== 'object') {
    return {
      ...DEFAULT_GENERAL_APP_SETTINGS,
      blueprintCacheSortOrder: [...DEFAULT_BLUEPRINT_CACHE_SORT_ORDER],
    };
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
    ramBudgetMode:
      saved.ramBudgetMode === 'auto' || saved.ramBudgetMode === 'manual'
        ? saved.ramBudgetMode
        : undefined,
    tabWidthByFilename:
      typeof saved.tabWidthByFilename === 'boolean'
        ? saved.tabWidthByFilename
        : DEFAULT_GENERAL_APP_SETTINGS.tabWidthByFilename,
    openPdfsInNewWindow:
      typeof saved.openPdfsInNewWindow === 'boolean'
        ? saved.openPdfsInNewWindow
        : DEFAULT_GENERAL_APP_SETTINGS.openPdfsInNewWindow,
    openDraggedImportedInNewWindow:
      typeof saved.openDraggedImportedInNewWindow === 'boolean'
        ? saved.openDraggedImportedInNewWindow
        : DEFAULT_GENERAL_APP_SETTINGS.openDraggedImportedInNewWindow,
    permanentInsertionMode:
      typeof saved.permanentInsertionMode === 'boolean'
        ? saved.permanentInsertionMode
        : DEFAULT_GENERAL_APP_SETTINGS.permanentInsertionMode,
    restoreTabsOnStartup:
      typeof saved.restoreTabsOnStartup === 'boolean'
        ? saved.restoreTabsOnStartup
        : DEFAULT_GENERAL_APP_SETTINGS.restoreTabsOnStartup,
    confirmCloseUnsavedTabs:
      typeof saved.confirmCloseUnsavedTabs === 'boolean'
        ? saved.confirmCloseUnsavedTabs
        : DEFAULT_GENERAL_APP_SETTINGS.confirmCloseUnsavedTabs,
    autoInstallUpdatesSilently:
      typeof saved.autoInstallUpdatesSilently === 'boolean'
        ? saved.autoInstallUpdatesSilently
        : DEFAULT_GENERAL_APP_SETTINGS.autoInstallUpdatesSilently,
    blueprintCacheSortEnabled:
      typeof saved.blueprintCacheSortEnabled === 'boolean'
        ? saved.blueprintCacheSortEnabled
        : DEFAULT_GENERAL_APP_SETTINGS.blueprintCacheSortEnabled,
    blueprintCacheSortOrder: sanitizeBlueprintCacheSortOrder(saved.blueprintCacheSortOrder),
    themeMode:
      saved.themeMode === 'light' || saved.themeMode === 'dark' || saved.themeMode === 'system'
        ? saved.themeMode
        : 'system',
    revealTextLayerOnSelection:
      typeof saved.revealTextLayerOnSelection === 'boolean'
        ? saved.revealTextLayerOnSelection
        : DEFAULT_GENERAL_APP_SETTINGS.revealTextLayerOnSelection,
  };
}

export function saveGeneralAppSettings(settings: GeneralAppSettings): void {
  safeWriteJson(KEYS.generalSettings, settings);
}

export const DEFAULT_INSPECT_ZOOM_SETTINGS: InspectZoomSettings = {
  default12ptPx: 24,
  blueprint12ptPx: 24,
  linked: true,
};

function sanitizeInspect12ptPx(val: unknown, fallback = 24): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.round(Math.max(12, Math.min(48, val)));
}

export function loadInspectZoomSettings(): InspectZoomSettings {
  const saved = safeReadJson<Partial<InspectZoomSettings>>(KEYS.inspectZoomSettings);
  if (!saved || typeof saved !== 'object') {
    return { ...DEFAULT_INSPECT_ZOOM_SETTINGS };
  }
  const linked =
    typeof saved.linked === 'boolean' ? saved.linked : DEFAULT_INSPECT_ZOOM_SETTINGS.linked;
  const default12ptPx = sanitizeInspect12ptPx(
    saved.default12ptPx,
    DEFAULT_INSPECT_ZOOM_SETTINGS.default12ptPx
  );
  const blueprint12ptPx = linked
    ? default12ptPx
    : sanitizeInspect12ptPx(
        saved.blueprint12ptPx,
        DEFAULT_INSPECT_ZOOM_SETTINGS.blueprint12ptPx
      );
  return {
    default12ptPx,
    blueprint12ptPx,
    linked,
  };
}

export function saveInspectZoomSettings(settings: InspectZoomSettings): void {
  const linked = Boolean(settings.linked);
  const default12ptPx = sanitizeInspect12ptPx(
    settings.default12ptPx,
    DEFAULT_INSPECT_ZOOM_SETTINGS.default12ptPx
  );
  const blueprint12ptPx = linked
    ? default12ptPx
    : sanitizeInspect12ptPx(
        settings.blueprint12ptPx,
        DEFAULT_INSPECT_ZOOM_SETTINGS.blueprint12ptPx
      );
  safeWriteJson(KEYS.inspectZoomSettings, {
    default12ptPx,
    blueprint12ptPx,
    linked,
  });
}

export const DEFAULT_TEMP_FORM_FIELD_COLOR = '#3B82F6';

function sanitizeTempFormFieldColor(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_TEMP_FORM_FIELD_COLOR;
  const trimmed = raw.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const r = trimmed[1];
    const g = trimmed[2];
    const b = trimmed[3];
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  return DEFAULT_TEMP_FORM_FIELD_COLOR;
}

export function loadTempFormFieldColor(): string {
  const saved = safeReadJson<unknown>(KEYS.tempFormFieldColor);
  if (typeof saved === 'string') {
    return sanitizeTempFormFieldColor(saved);
  }
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(KEYS.tempFormFieldColor);
      if (raw) return sanitizeTempFormFieldColor(raw);
    }
  } catch {
    // Ignore storage read errors
  }
  return DEFAULT_TEMP_FORM_FIELD_COLOR;
}

export function saveTempFormFieldColor(color: string): void {
  safeWriteJson(KEYS.tempFormFieldColor, sanitizeTempFormFieldColor(color));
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

export const DEFAULT_PAGE_QUEUE_HOTKEYS: string[] = ['Enter', 'q', 'p'];

export function normalizePageQueueHotkey(rawKey: string): string | null {
  if (typeof rawKey !== 'string') return null;
  if (rawKey === ' ') return 'Space';
  const trimmed = rawKey.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (
    lower === 'shift' ||
    lower === 'control' ||
    lower === 'alt' ||
    lower === 'meta' ||
    lower === 'escape' ||
    lower === 'dead' ||
    lower === 'unidentified'
  ) {
    return null;
  }
  if (lower === 'enter') return 'Enter';
  if (lower === 'space' || lower === 'spacebar') return 'Space';
  if (trimmed.length === 1) return lower;
  return trimmed;
}

export function loadPageQueueHotkeys(): string[] {
  const saved = safeReadJson<unknown>(KEYS.pageQueueHotkeys);
  if (!Array.isArray(saved)) {
    return [...DEFAULT_PAGE_QUEUE_HOTKEYS];
  }
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (let i = 0; i < saved.length; i++) {
    const k = normalizePageQueueHotkey(String(saved[i] ?? ''));
    if (!k) continue;
    const dedupeKey = k.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    normalized.push(k);
  }
  return normalized;
}

export function savePageQueueHotkeys(keys: string[]): void {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (let i = 0; i < keys.length; i++) {
    const k = normalizePageQueueHotkey(keys[i]);
    if (!k) continue;
    const dedupeKey = k.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    normalized.push(k);
  }
  safeWriteJson(KEYS.pageQueueHotkeys, normalized);
}

// =============================================================================
// Print Studio Persistence (Mode-Isolated Defaults, Presets & Custom Paper Sizes)
// =============================================================================

const PRINT_STORAGE_KEYS = {
  defaultModeDefaults: 'hezpdf_print_defaults_default_v1',
  blueprintModeDefaults: 'hezpdf_print_defaults_blueprint_v1',
  defaultModeLastUsed: 'hezpdf_print_last_used_default_v1',
  blueprintModeLastUsed: 'hezpdf_print_last_used_blueprint_v1',
  namedPresets: 'hezpdf_print_presets_v1',
  customPapers: 'hezpdf_print_custom_papers_v1',
  printAsImagePrefs: 'hezpdf_print_as_image_prefs_v1',
} as const;

export interface BuiltinPrintPaperSize {
  id: 'match-pdf' | 'letter' | 'arch-d';
  label: string;
  shortLabel: string;
  widthIn: number | null;
  heightIn: number | null;
}

export const BUILTIN_PRINT_PAPER_SIZES: readonly BuiltinPrintPaperSize[] = [
  {
    id: 'match-pdf',
    label: 'Match PDF',
    shortLabel: 'Match PDF',
    widthIn: null,
    heightIn: null,
  },
  {
    id: 'letter',
    label: 'Letter (8.5 × 11")',
    shortLabel: '8.5 × 11"',
    widthIn: 8.5,
    heightIn: 11,
  },
  {
    id: 'arch-d',
    label: 'Arch D (24 × 36")',
    shortLabel: '24 × 36"',
    widthIn: 24,
    heightIn: 36,
  },
] as const;

export function getDefaultPrintSettingsForMode(mode: DocumentViewMode): PrintSettings {
  if (mode === 'blueprint') {
    return {
      scope: 'current',
      selectedQueueId: '',
      customRange: '1',
      paperSizeId: 'match-pdf',
      choosePaperSourceByPdfSize: false,
      pagePlacement: 'center',
      scaleMode: 'original',
      customScalePct: 100,
      consistentScaleAcrossPages: false,
      printWhat: 'document-and-markups',
      subset: 'all',
      reversePages: false,
      grayscale: false,
      blackAndWhite: false,
      trueBlackScannedText: false,
      trueBlackIncludeBlueprints: false,
      fitToContent: false,
      tileLargePages: false,
      tileOverlapIn: 0.25,
      printerMarginIn: 0.18,
      printRegion: null,
      regionPageScope: 'current',
      regionCustomRange: '',
      regionQueueId: '',
      autoRotate: true,
      autoCenter: true,
      orientation: 'auto',
      bleedMarks: false,
      printAsImageDpi: 'auto',
    };
  }
  return {
    scope: 'all',
    selectedQueueId: '',
    customRange: '1',
    paperSizeId: 'letter',
    choosePaperSourceByPdfSize: false,
    pagePlacement: 'center',
    scaleMode: 'original',
    customScalePct: 100,
    consistentScaleAcrossPages: false,
    printWhat: 'document-and-markups',
    subset: 'all',
    reversePages: false,
    grayscale: false,
    blackAndWhite: false,
    trueBlackScannedText: false,
    trueBlackIncludeBlueprints: false,
    fitToContent: false,
    tileLargePages: false,
    tileOverlapIn: 0.25,
    printerMarginIn: 0.18,
    printRegion: null,
    regionPageScope: 'current',
    regionCustomRange: '',
    regionQueueId: '',
    autoRotate: true,
    autoCenter: true,
    orientation: 'auto',
    bleedMarks: false,
    printAsImageDpi: 'auto',
  };
}

const VALID_PRINT_SCOPES = new Set<PrintScopeMode>([
  'current',
  'all',
  'queue',
  'custom',
  'region',
]);
const VALID_PRINT_SCALE_MODES = new Set<PrintScaleMode>([
  'original',
  'custom',
  'reduce-to-fit',
  'expand-to-fill',
  'fit',
]);
const VALID_PRINT_PAGE_PLACEMENTS = new Set<PrintPagePlacement>([
  'top-left',
  'top-center',
  'top-right',
  'middle-left',
  'center',
  'middle-right',
  'bottom-left',
  'bottom-center',
  'bottom-right',
]);
const VALID_PRINT_WHAT = new Set<PrintWhatMode>([
  'document-and-markups',
  'annotations-only',
  'document-only',
  'document-and-stamps',
  'form-fields-only',
]);
const VALID_PRINT_SUBSETS = new Set<PrintSubsetMode>(['all', 'odd', 'even']);
const VALID_PRINT_ORIENTATIONS = new Set<PrintOrientationMode>(['auto', 'portrait', 'landscape']);
const VALID_REGION_PAGE_SCOPES = new Set<'current' | 'queue' | 'custom'>([
  'current',
  'queue',
  'custom',
]);

function sanitizePrintRegion(raw: unknown): PrintRegionNorm | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<PrintRegionNorm>;
  if (
    typeof r.pageNumber !== 'number' ||
    !Number.isInteger(r.pageNumber) ||
    r.pageNumber < 1 ||
    typeof r.x !== 'number' ||
    !Number.isFinite(r.x) ||
    typeof r.y !== 'number' ||
    !Number.isFinite(r.y) ||
    typeof r.width !== 'number' ||
    !Number.isFinite(r.width) ||
    typeof r.height !== 'number' ||
    !Number.isFinite(r.height)
  ) {
    return null;
  }
  const x = Math.max(0, Math.min(0.99, r.x));
  const y = Math.max(0, Math.min(0.99, r.y));
  const width = Math.max(0.01, Math.min(1 - x, r.width));
  const height = Math.max(0.01, Math.min(1 - y, r.height));
  return { pageNumber: r.pageNumber, x, y, width, height };
}

function sanitizePrintSettings(
  raw: Partial<PrintSettings> | null | undefined,
  fallback: PrintSettings
): PrintSettings {
  if (!raw || typeof raw !== 'object') {
    return { ...fallback };
  }
  const dpi =
    raw.printAsImageDpi === 'auto' ||
    raw.printAsImageDpi === 150 ||
    raw.printAsImageDpi === 240 ||
    raw.printAsImageDpi === 300 ||
    raw.printAsImageDpi === 600
      ? raw.printAsImageDpi
      : fallback.printAsImageDpi;
  const customScalePct =
    typeof raw.customScalePct === 'number' &&
    Number.isFinite(raw.customScalePct) &&
    raw.customScalePct >= 1 &&
    raw.customScalePct <= 1000
      ? Math.round(raw.customScalePct * 1000) / 1000
      : fallback.customScalePct;
  const blackAndWhite =
    typeof raw.blackAndWhite === 'boolean' ? raw.blackAndWhite : fallback.blackAndWhite;
  const grayscale = blackAndWhite
    ? false
    : typeof raw.grayscale === 'boolean'
    ? raw.grayscale
    : fallback.grayscale;
  const tileOverlapIn =
    typeof raw.tileOverlapIn === 'number' &&
    Number.isFinite(raw.tileOverlapIn) &&
    raw.tileOverlapIn >= 0 &&
    raw.tileOverlapIn <= 4
      ? Math.round(raw.tileOverlapIn * 1000) / 1000
      : fallback.tileOverlapIn;
  const printerMarginIn =
    typeof raw.printerMarginIn === 'number' &&
    Number.isFinite(raw.printerMarginIn) &&
    raw.printerMarginIn >= 0 &&
    raw.printerMarginIn <= 2
      ? Math.round(raw.printerMarginIn * 1000) / 1000
      : fallback.printerMarginIn;
  const regionPageScope =
    typeof raw.regionPageScope === 'string' &&
    VALID_REGION_PAGE_SCOPES.has(raw.regionPageScope as 'current' | 'queue' | 'custom')
      ? (raw.regionPageScope as 'current' | 'queue' | 'custom')
      : fallback.regionPageScope ?? 'current';
  const autoCenter =
    typeof raw.autoCenter === 'boolean' ? raw.autoCenter : fallback.autoCenter;
  const pagePlacement: PrintPagePlacement =
    typeof raw.pagePlacement === 'string' &&
    VALID_PRINT_PAGE_PLACEMENTS.has(raw.pagePlacement as PrintPagePlacement)
      ? (raw.pagePlacement as PrintPagePlacement)
      : autoCenter
      ? 'center'
      : 'top-left';
  return {
    scope:
      typeof raw.scope === 'string' && VALID_PRINT_SCOPES.has(raw.scope as PrintScopeMode)
        ? (raw.scope as PrintScopeMode)
        : fallback.scope,
    selectedQueueId:
      typeof raw.selectedQueueId === 'string' ? raw.selectedQueueId : fallback.selectedQueueId,
    customRange: typeof raw.customRange === 'string' ? raw.customRange : fallback.customRange,
    paperSizeId:
      typeof raw.paperSizeId === 'string' && raw.paperSizeId.trim()
        ? raw.paperSizeId.trim()
        : fallback.paperSizeId,
    choosePaperSourceByPdfSize:
      typeof raw.choosePaperSourceByPdfSize === 'boolean'
        ? raw.choosePaperSourceByPdfSize
        : fallback.choosePaperSourceByPdfSize ?? false,
    pagePlacement,
    scaleMode:
      typeof raw.scaleMode === 'string' &&
      VALID_PRINT_SCALE_MODES.has(raw.scaleMode as PrintScaleMode)
        ? (raw.scaleMode as PrintScaleMode)
        : fallback.scaleMode,
    customScalePct,
    consistentScaleAcrossPages:
      typeof raw.consistentScaleAcrossPages === 'boolean'
        ? raw.consistentScaleAcrossPages
        : fallback.consistentScaleAcrossPages ?? false,
    printWhat:
      typeof raw.printWhat === 'string' && VALID_PRINT_WHAT.has(raw.printWhat as PrintWhatMode)
        ? (raw.printWhat as PrintWhatMode)
        : fallback.printWhat,
    subset:
      typeof raw.subset === 'string' && VALID_PRINT_SUBSETS.has(raw.subset as PrintSubsetMode)
        ? (raw.subset as PrintSubsetMode)
        : fallback.subset,
    reversePages:
      typeof raw.reversePages === 'boolean' ? raw.reversePages : fallback.reversePages,
    grayscale,
    blackAndWhite,
    trueBlackScannedText:
      typeof raw.trueBlackScannedText === 'boolean'
        ? raw.trueBlackScannedText
        : fallback.trueBlackScannedText ?? false,
    trueBlackIncludeBlueprints:
      typeof raw.trueBlackIncludeBlueprints === 'boolean'
        ? raw.trueBlackIncludeBlueprints
        : fallback.trueBlackIncludeBlueprints ?? false,
    fitToContent:
      typeof raw.fitToContent === 'boolean' ? raw.fitToContent : fallback.fitToContent,
    tileLargePages:
      typeof raw.tileLargePages === 'boolean' ? raw.tileLargePages : fallback.tileLargePages,
    tileOverlapIn,
    printerMarginIn,
    printRegion: sanitizePrintRegion(raw.printRegion),
    regionPageScope,
    regionCustomRange:
      typeof raw.regionCustomRange === 'string'
        ? raw.regionCustomRange
        : fallback.regionCustomRange ?? '',
    regionQueueId:
      typeof raw.regionQueueId === 'string' ? raw.regionQueueId : fallback.regionQueueId ?? '',
    autoRotate: typeof raw.autoRotate === 'boolean' ? raw.autoRotate : fallback.autoRotate,
    autoCenter: pagePlacement === 'center',
    orientation:
      typeof raw.orientation === 'string' &&
      VALID_PRINT_ORIENTATIONS.has(raw.orientation as PrintOrientationMode)
        ? (raw.orientation as PrintOrientationMode)
        : fallback.orientation,
    bleedMarks: typeof raw.bleedMarks === 'boolean' ? raw.bleedMarks : fallback.bleedMarks,
    printAsImageDpi: dpi,
    ...(typeof raw.printerName === 'string' && raw.printerName.trim()
      ? { printerName: raw.printerName.trim() }
      : typeof fallback.printerName === 'string' && fallback.printerName.trim()
      ? { printerName: fallback.printerName.trim() }
      : {}),
    ...(typeof raw.copies === 'number' && Number.isFinite(raw.copies)
      ? { copies: Math.max(1, Math.min(999, Math.round(raw.copies))) }
      : typeof fallback.copies === 'number' && Number.isFinite(fallback.copies)
      ? { copies: Math.max(1, Math.min(999, Math.round(fallback.copies))) }
      : {}),
    ...(typeof raw.collate === 'boolean'
      ? { collate: raw.collate }
      : typeof fallback.collate === 'boolean'
      ? { collate: fallback.collate }
      : {}),
    ...(raw.duplex === 'none' || raw.duplex === 'long-edge' || raw.duplex === 'short-edge'
      ? { duplex: raw.duplex }
      : fallback.duplex === 'none' ||
        fallback.duplex === 'long-edge' ||
        fallback.duplex === 'short-edge'
      ? { duplex: fallback.duplex }
      : {}),
    ...(typeof raw.paperTray === 'string' && raw.paperTray.trim()
      ? { paperTray: raw.paperTray.trim() }
      : typeof fallback.paperTray === 'string' && fallback.paperTray.trim()
      ? { paperTray: fallback.paperTray.trim() }
      : {}),
    ...(typeof raw.printAsImage === 'boolean' ? { printAsImage: raw.printAsImage } : {}),
  };
}

function getPrintDefaultsKeyForMode(mode: DocumentViewMode): string {
  return mode === 'blueprint'
    ? PRINT_STORAGE_KEYS.blueprintModeDefaults
    : PRINT_STORAGE_KEYS.defaultModeDefaults;
}

function getPrintLastUsedKeyForMode(mode: DocumentViewMode): string {
  return mode === 'blueprint'
    ? PRINT_STORAGE_KEYS.blueprintModeLastUsed
    : PRINT_STORAGE_KEYS.defaultModeLastUsed;
}

export function hasSavedPrintDefaults(mode: DocumentViewMode): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    return window.localStorage.getItem(getPrintDefaultsKeyForMode(mode)) !== null;
  } catch {
    return false;
  }
}

export function loadPrintDefaults(mode: DocumentViewMode): PrintSettings {
  const fallback = getDefaultPrintSettingsForMode(mode);
  const saved = safeReadJson<Partial<PrintSettings>>(getPrintDefaultsKeyForMode(mode));
  return sanitizePrintSettings(saved, fallback);
}

export function savePrintDefaults(mode: DocumentViewMode, settings: PrintSettings): void {
  const fallback = getDefaultPrintSettingsForMode(mode);
  safeWriteJson(getPrintDefaultsKeyForMode(mode), sanitizePrintSettings(settings, fallback));
}

export function loadLastUsedPrintSettings(mode: DocumentViewMode): PrintSettings | null {
  const saved = safeReadJson<Partial<PrintSettings>>(getPrintLastUsedKeyForMode(mode));
  if (!saved || typeof saved !== 'object') {
    return null;
  }
  const fallback = getDefaultPrintSettingsForMode(mode);
  return sanitizePrintSettings(saved, fallback);
}

export function saveLastUsedPrintSettings(mode: DocumentViewMode, settings: PrintSettings): void {
  const fallback = getDefaultPrintSettingsForMode(mode);
  safeWriteJson(getPrintLastUsedKeyForMode(mode), sanitizePrintSettings(settings, fallback));
}

export function loadNamedPrintPresets(): NamedPrintPreset[] {
  const saved = safeReadJson<unknown>(PRINT_STORAGE_KEYS.namedPresets);
  if (!Array.isArray(saved)) return [];
  const baseline = getDefaultPrintSettingsForMode('default');
  const results: NamedPrintPreset[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < saved.length; i++) {
    const item = saved[i] as Partial<NamedPrintPreset> | null;
    if (!item || typeof item !== 'object') continue;
    const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : '';
    const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : '';
    if (!id || !name || seenIds.has(id)) continue;
    seenIds.add(id);
    results.push({
      id,
      name,
      settings: sanitizePrintSettings(item.settings, baseline),
    });
  }
  return results;
}

export function saveNamedPrintPresets(presets: NamedPrintPreset[]): void {
  const baseline = getDefaultPrintSettingsForMode('default');
  const cleaned: NamedPrintPreset[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < presets.length; i++) {
    const p = presets[i];
    if (!p || !p.id?.trim() || !p.name?.trim() || seenIds.has(p.id.trim())) continue;
    seenIds.add(p.id.trim());
    cleaned.push({
      id: p.id.trim(),
      name: p.name.trim(),
      settings: sanitizePrintSettings(p.settings, baseline),
    });
  }
  safeWriteJson(PRINT_STORAGE_KEYS.namedPresets, cleaned);
}

export function loadCustomPrintPaperSizes(): PrintCustomPaperSize[] {
  const saved = safeReadJson<unknown>(PRINT_STORAGE_KEYS.customPapers);
  if (!Array.isArray(saved)) return [];
  const results: PrintCustomPaperSize[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < saved.length; i++) {
    const item = saved[i] as Partial<PrintCustomPaperSize> | null;
    if (!item || typeof item !== 'object') continue;
    const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : '';
    const widthIn =
      typeof item.widthIn === 'number' && Number.isFinite(item.widthIn) && item.widthIn > 0
        ? Math.round(item.widthIn * 1000) / 1000
        : 0;
    const heightIn =
      typeof item.heightIn === 'number' && Number.isFinite(item.heightIn) && item.heightIn > 0
        ? Math.round(item.heightIn * 1000) / 1000
        : 0;
    if (!id || widthIn <= 0 || heightIn <= 0 || seenIds.has(id)) continue;
    seenIds.add(id);
    const label =
      typeof item.label === 'string' && item.label.trim()
        ? item.label.trim()
        : `${widthIn} × ${heightIn}"`;
    results.push({ id, label, widthIn, heightIn });
  }
  return results;
}

export function saveCustomPrintPaperSizes(sizes: PrintCustomPaperSize[]): void {
  const cleaned: PrintCustomPaperSize[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < sizes.length; i++) {
    const s = sizes[i];
    if (
      !s ||
      !s.id?.trim() ||
      seenIds.has(s.id.trim()) ||
      !Number.isFinite(s.widthIn) ||
      s.widthIn <= 0 ||
      !Number.isFinite(s.heightIn) ||
      s.heightIn <= 0
    ) {
      continue;
    }
    seenIds.add(s.id.trim());
    const w = Math.round(s.widthIn * 1000) / 1000;
    const h = Math.round(s.heightIn * 1000) / 1000;
    cleaned.push({
      id: s.id.trim(),
      label: s.label?.trim() || `${w} × ${h}"`,
      widthIn: w,
      heightIn: h,
    });
  }
  safeWriteJson(PRINT_STORAGE_KEYS.customPapers, cleaned);
}

export type PrintAsImageRememberScope = 'job' | 'printer' | 'all';

export interface PrintAsImagePreferences {
  alwaysForAllPrinters: boolean;
  alwaysForPrinters: Record<string, boolean>;
}

export function loadPrintAsImagePreferences(): PrintAsImagePreferences {
  const saved = safeReadJson<Partial<PrintAsImagePreferences>>(PRINT_STORAGE_KEYS.printAsImagePrefs);
  if (!saved || typeof saved !== 'object') {
    return { alwaysForAllPrinters: false, alwaysForPrinters: {} };
  }
  const alwaysForAllPrinters = Boolean(saved.alwaysForAllPrinters);
  const alwaysForPrinters: Record<string, boolean> = {};
  if (saved.alwaysForPrinters && typeof saved.alwaysForPrinters === 'object') {
    for (const [key, val] of Object.entries(saved.alwaysForPrinters)) {
      if (typeof key === 'string' && key.trim() && val === true) {
        alwaysForPrinters[key.trim()] = true;
      }
    }
  }
  return { alwaysForAllPrinters, alwaysForPrinters };
}

export function savePrintAsImagePreferences(prefs: PrintAsImagePreferences): void {
  const cleanPrinters: Record<string, boolean> = {};
  for (const [key, val] of Object.entries(prefs.alwaysForPrinters || {})) {
    if (typeof key === 'string' && key.trim() && val === true) {
      cleanPrinters[key.trim()] = true;
    }
  }
  safeWriteJson(PRINT_STORAGE_KEYS.printAsImagePrefs, {
    alwaysForAllPrinters: Boolean(prefs.alwaysForAllPrinters),
    alwaysForPrinters: cleanPrinters,
  });
}

export function getEffectivePrintAsImagePreference(
  printerName: string | undefined,
  prefs?: PrintAsImagePreferences
): { enabled: boolean; scope: PrintAsImageRememberScope } {
  const resolved = prefs ?? loadPrintAsImagePreferences();
  if (resolved.alwaysForAllPrinters) {
    return { enabled: true, scope: 'all' };
  }
  const trimmed = printerName?.trim();
  if (trimmed && resolved.alwaysForPrinters[trimmed] === true) {
    return { enabled: true, scope: 'printer' };
  }
  return { enabled: false, scope: 'job' };
}

export function updatePrintAsImagePreference(
  printerName: string | undefined,
  enabled: boolean,
  scope: PrintAsImageRememberScope
): PrintAsImagePreferences {
  const current = loadPrintAsImagePreferences();
  const nextPrinters = { ...current.alwaysForPrinters };
  const trimmed = printerName?.trim();

  if (!enabled) {
    if (trimmed) {
      delete nextPrinters[trimmed];
    }
    const next: PrintAsImagePreferences = {
      alwaysForAllPrinters: false,
      alwaysForPrinters: nextPrinters,
    };
    savePrintAsImagePreferences(next);
    return next;
  }

  if (scope === 'all') {
    const next: PrintAsImagePreferences = {
      alwaysForAllPrinters: true,
      alwaysForPrinters: nextPrinters,
    };
    savePrintAsImagePreferences(next);
    return next;
  }

  if (scope === 'printer') {
    if (trimmed) {
      nextPrinters[trimmed] = true;
    }
    const next: PrintAsImagePreferences = {
      alwaysForAllPrinters: false,
      alwaysForPrinters: nextPrinters,
    };
    savePrintAsImagePreferences(next);
    return next;
  }

  // scope === 'job'
  if (trimmed) {
    delete nextPrinters[trimmed];
  }
  const next: PrintAsImagePreferences = {
    alwaysForAllPrinters: false,
    alwaysForPrinters: nextPrinters,
  };
  savePrintAsImagePreferences(next);
  return next;
}

export function loadFormModeEditTrigger(): FormModeEditTrigger {
  try {
    const raw = localStorage.getItem(KEYS.formModeEditTrigger);
    if (raw === 'alt-click' || raw === 'double-click') {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return 'double-click';
}

export function saveFormModeEditTrigger(trigger: FormModeEditTrigger): void {
  try {
    localStorage.setItem(KEYS.formModeEditTrigger, trigger);
  } catch {
    // ignore storage errors
  }
}

export function loadToolFormFieldDefaults(): ToolFormFieldDefaultsMap {
  const saved = safeReadJson<ToolFormFieldDefaultsMap>(KEYS.toolFormFieldDefaults);
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
    return {};
  }
  const result: ToolFormFieldDefaultsMap = {};
  const validKeys: Array<keyof ToolFormFieldDefaultsMap> = [
    'form-textfield',
    'form-checkbox',
    'form-radio',
    'form-dropdown',
    'form-listbox',
    'form-button',
  ];
  for (const k of validKeys) {
    const val = saved[k];
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      result[k] = { ...val };
    }
  }
  return result;
}

export function saveToolFormFieldDefaults(defaults: ToolFormFieldDefaultsMap): void {
  safeWriteJson(KEYS.toolFormFieldDefaults, defaults);
}

function appendNewlyIntroducedDefaults(
  sanitized: MainRibbonEntry[],
  factoryLayout: readonly MainRibbonEntry[],
  knownIds: Set<string>
): MainRibbonEntry[] {
  const existingIds = getUsedMainRibbonItemIds(sanitized);
  const appended: MainRibbonEntry[] = [...sanitized];
  for (const entry of factoryLayout) {
    if (entry.type !== 'item') continue;
    if (!knownIds.has(entry.id) && !existingIds.has(entry.id)) {
      const subId =
        entry.size === 'large' &&
        entry.subItemId &&
        !existingIds.has(entry.subItemId)
          ? entry.subItemId
          : undefined;
      appended.push(
        subId
          ? { type: 'item', id: entry.id, size: entry.size, subItemId: subId }
          : { type: 'item', id: entry.id, size: entry.size }
      );
      existingIds.add(entry.id);
      if (subId) existingIds.add(subId);
    }
  }
  return collapseMainRibbonDividers(appended);
}

export function loadMainRibbonLayoutPrefs(): MainRibbonLayoutPrefs {
  const currentDefaultIds = getAllDefaultMainRibbonItemIds();
  const saved = safeReadJson<Partial<MainRibbonLayoutPrefs>>(KEYS.mainRibbonLayout);
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
    return createDefaultMainRibbonLayoutPrefs();
  }

  const knownSet = new Set<string>(
    Array.isArray(saved.knownDefaultItemIds)
      ? saved.knownDefaultItemIds.filter((id): id is string => typeof id === 'string')
      : currentDefaultIds
  );

  const defaultMode = Array.isArray(saved.defaultMode)
    ? appendNewlyIntroducedDefaults(
        sanitizeMainRibbonEntries(saved.defaultMode),
        DEFAULT_MAIN_RIBBON_LAYOUT,
        knownSet
      )
    : null;

  const blueprintMode = Array.isArray(saved.blueprintMode)
    ? appendNewlyIntroducedDefaults(
        sanitizeMainRibbonEntries(saved.blueprintMode),
        BLUEPRINT_MAIN_RIBBON_LAYOUT,
        knownSet
      )
    : null;

  const nextKnownIds = Array.from(new Set<string>([...knownSet, ...currentDefaultIds]));

  return {
    schemaVersion: 1,
    defaultMode,
    blueprintMode,
    knownDefaultItemIds: nextKnownIds,
  };
}

export function saveMainRibbonLayoutPrefs(prefs: MainRibbonLayoutPrefs): void {
  const currentDefaultIds = getAllDefaultMainRibbonItemIds();
  const knownIds = Array.from(
    new Set<string>([
      ...(Array.isArray(prefs.knownDefaultItemIds)
        ? prefs.knownDefaultItemIds.filter((id): id is string => typeof id === 'string')
        : []),
      ...currentDefaultIds,
    ])
  );
  const payload: MainRibbonLayoutPrefs = {
    schemaVersion: 1,
    defaultMode: Array.isArray(prefs.defaultMode)
      ? sanitizeMainRibbonEntries(prefs.defaultMode)
      : null,
    blueprintMode: Array.isArray(prefs.blueprintMode)
      ? sanitizeMainRibbonEntries(prefs.blueprintMode)
      : null,
    knownDefaultItemIds: knownIds,
  };
  safeWriteJson(KEYS.mainRibbonLayout, payload);
}
